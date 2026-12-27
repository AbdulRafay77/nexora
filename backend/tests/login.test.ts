import { createHash, randomBytes, randomUUID } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import { authenticate } from "../src/middleware/auth.middleware.js";
import { requireRole } from "../src/middleware/role.middleware.js";
import { signAccessToken } from "../src/modules/auth/access-token.js";
import { registrationLimiter, loginLimiter, refreshLimiter } from "../src/middleware/rate-limit.middleware.js";
import app from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { env } from "../src/config/env.js";
import { REFRESH_TOKEN_LIFETIME_MS } from "../src/modules/auth/refresh-token.js";

function readRefreshCookie(response: request.Response) {
    const headers: string[] = response.get("Set-Cookie") ?? [];
    const cookies = headers.filter(header => header.startsWith("refreshToken="));
    expect(cookies.length).toBe(1);
    const [pair, ...attributes] = cookies[0].split(/;\s*/);
    const token = pair.slice("refreshToken=".length);
    expect(/^[0-9a-f]{64}$/.test(token)).toBe(true);
    expect(JSON.stringify(response.body).includes(token)).toBe(false);
    const digest = createHash("sha256").update(token).digest("hex");
    return { pair, token, digest, attributes };
}

function checkCookieAttributes(attributes: string[], expiresAt: Date) {
    for (const required of ["HttpOnly", "SameSite=Strict", "Path=/api/auth", `Expires=${expiresAt.toUTCString()}`]) {
        expect(attributes.includes(required), required).toBe(true);
    }
}

function refresh(cookie?: string) {
    const post = request(app).post("/api/auth/refresh");
    return cookie === undefined ? post : post.set("Cookie", cookie);
}

function sessionState(id: string) {
    return prisma.session.findUniqueOrThrow({ where: { id }, include: { refreshTokens: true } });
}

async function logout(cookie?: string) {
    const post = request(app).post("/api/auth/logout");
    const response = await (cookie === undefined ? post : post.set("Cookie", cookie)).expect(204);
    expect(response.text).toBe("");
    expect(response.get("Cache-Control")).toBe("no-store");
    const cookies = (response.get("Set-Cookie") ?? [])
        .filter(header => header.startsWith("refreshToken="));
    expect(cookies.length).toBe(1);
    const [pair, ...attributes] = cookies[0].split(/;\s*/);
    expect(pair === "refreshToken=").toBe(true);
    checkCookieAttributes(attributes, new Date(0));
}

describe("Login and authenticated profile", () => {
    beforeEach(() => {
        for (const limiter of [registrationLimiter, loginLimiter, refreshLimiter]) {
            limiter.resetKey("::/56");
            limiter.resetKey("127.0.0.1");
        }
    });
    const email = `login-${randomUUID()}@example.com`;
    const password = "Example login password";
    const key = Buffer.from(env.JWT_SECRET, "hex");
    let profile: { id: string; email: string; role: string; createdAt: string };

    beforeAll(async () => {
        const databases = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
        expect(databases[0]?.name).toBe("nexora_test");
        const response = await request(app).post("/api/auth/register").send({ email, password }).expect(201);
        profile = response.body.data;
    });

    afterAll(async () => {
        try {
            if (profile) await prisma.user.delete({ where: { id: profile.id } });
        } finally {
            await prisma.$disconnect();
        }
    });

    it("enforces current database roles and rejects deleted users on a test-only route", async () => {
        const protectedApp = express();
        protectedApp.get("/admin", authenticate, requireRole("ADMIN"), (_req, res) => res.sendStatus(204));
        protectedApp.get("/role-only", requireRole("ADMIN"), (_req, res) => res.sendStatus(204));
        await request(protectedApp).get("/admin").expect(401);
        await request(protectedApp).get("/role-only").expect(401);
        const customerToken = await signAccessToken({ id: profile.id, role: "CUSTOMER" });
        const access = (token: string) => request(protectedApp).get("/admin").set("Authorization", `Bearer ${token}`);
        await access(customerToken).expect(403);
        try {
            await prisma.user.update({ where: { id: profile.id }, data: { role: "ADMIN" } });
            await access(customerToken).expect(204);
            const adminToken = await signAccessToken({ id: profile.id, role: "ADMIN" });
            await access(adminToken).expect(204);
            await prisma.user.update({ where: { id: profile.id }, data: { role: "CUSTOMER" } });
            await access(adminToken).expect(403);
        } finally {
            await prisma.user.update({ where: { id: profile.id }, data: { role: "CUSTOMER" } });
        }
        const deleted = await prisma.user.create({
            data: { email: `deleted-${randomUUID()}@example.com`, passwordHash: "unused", role: "ADMIN" }
        });
        try {
            const token = await signAccessToken(deleted);
            await prisma.user.delete({ where: { id: deleted.id } });
            await access(token).expect(401);
        } finally {
            await prisma.user.deleteMany({ where: { id: deleted.id } });
        }
    });

    async function loginSession() {
        const userSessions = { userId: profile.id };
        const count = await prisma.session.count({ where: userSessions });
        const started = Date.now();
        const response = await request(app).post("/api/auth/login").send({ email, password }).expect(200);
        const finished = Date.now();
        const cookie = readRefreshCookie(response);
        expect(await prisma.session.count({ where: userSessions })).toBe(count + 1);
        const session = await prisma.session.findFirstOrThrow({
            where: { ...userSessions, refreshTokens: { some: { tokenHash: cookie.digest } } },
            include: { refreshTokens: true }
        });
        return { cookie, session, started, finished };
    }

    it("creates a session with only the SHA-256 digest and a scoped, expiring refresh cookie", async () => {
        const { cookie, session, started, finished } = await loginSession();
        expect(session.refreshTokens.length).toBe(1);
        expect(session.refreshTokens[0].tokenHash === cookie.digest).toBe(true);
        expect(JSON.stringify(session).includes(cookie.token)).toBe(false);
        expect(session.refreshTokens[0].usedAt).toBeNull();
        expect(session.revokedAt).toBeNull();
        expect(session.expiresAt.getTime()).toBeGreaterThanOrEqual(started + REFRESH_TOKEN_LIFETIME_MS);
        expect(session.expiresAt.getTime()).toBeLessThanOrEqual(finished + REFRESH_TOKEN_LIFETIME_MS);
        checkCookieAttributes(cookie.attributes, session.expiresAt);
    });

    it("rotates once, preserves expiration, and permanently revokes the session on replay", async () => {
        const { cookie, session } = await loginSession();
        // Give this session a distinct remaining lifetime so a sliding expiry is detectable.
        const expiresAt = new Date(session.expiresAt.getTime() - 60_000);
        await prisma.session.update({ where: { id: session.id }, data: { expiresAt } });
        const response = await refresh(cookie.pair).expect(200);
        const replacement = readRefreshCookie(response);
        expect(replacement.token !== cookie.token).toBe(true);
        checkCookieAttributes(replacement.attributes, expiresAt);
        const rotated = await sessionState(session.id);
        expect(rotated.expiresAt).toEqual(expiresAt);
        expect(rotated.revokedAt).toBeNull();
        expect(rotated.refreshTokens.length).toBe(2);
        expect(rotated.refreshTokens.find(row => row.tokenHash === cookie.digest)?.usedAt).toBeInstanceOf(Date);
        expect(rotated.refreshTokens.find(row => row.tokenHash === replacement.digest)?.usedAt).toBeNull();

        await refresh(cookie.pair).expect(401);
        const revoked = await sessionState(session.id);
        expect(revoked.revokedAt).toBeInstanceOf(Date);
        await refresh(replacement.pair).expect(401);
        const final = await sessionState(session.id);
        expect(final.revokedAt).toEqual(revoked.revokedAt);
        expect(final.refreshTokens.length).toBe(2);
        expect(final.refreshTokens.find(row => row.tokenHash === replacement.digest)?.usedAt).toBeNull();
    });

    it("rejects missing, malformed, and unknown refresh tokens", async () => {
        await refresh().expect(401);
        await refresh("refreshToken=malformed").expect(401);
        await refresh(`refreshToken=${randomBytes(32).toString("hex")}`).expect(401);
    });

    it("rejects an expired session without consuming or replacing its token", async () => {
        const { cookie, session } = await loginSession();
        await prisma.session.update({ where: { id: session.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
        await refresh(cookie.pair).expect(401);
        const expired = await sessionState(session.id);
        expect(expired.refreshTokens.length).toBe(1);
        expect(expired.refreshTokens[0].id).toBe(session.refreshTokens[0].id);
        expect(expired.refreshTokens[0].usedAt).toBeNull();
    });

    it("allows one concurrent refresh and revokes the session after the competing request", async () => {
        const { cookie, session } = await loginSession();
        const responses = await Promise.all([refresh(cookie.pair), refresh(cookie.pair)]);
        expect(responses.map(response => response.status).sort()).toEqual([200, 401]);
        const replacement = readRefreshCookie(responses.find(response => response.status === 200)!);
        const revoked = await sessionState(session.id);
        expect(revoked.revokedAt).toBeInstanceOf(Date);
        expect(revoked.refreshTokens.length).toBe(2);
        expect(revoked.refreshTokens.find(row => row.tokenHash === cookie.digest)?.usedAt).toBeInstanceOf(Date);
        expect(revoked.refreshTokens.find(row => row.tokenHash === replacement.digest)?.usedAt).toBeNull();
        await refresh(replacement.pair).expect(401);
    });

    describe("Logout", () => {
        it("clears the cookie, revokes the session, and rejects the captured token", async () => {
            const { cookie, session } = await loginSession();
            expect(session.revokedAt).toBeNull();
            await logout(cookie.pair);
            const revoked = await sessionState(session.id);
            expect(revoked.revokedAt).toBeInstanceOf(Date);
            await refresh(cookie.pair).expect(401);
            const final = await sessionState(session.id);
            expect(final.revokedAt).toEqual(revoked.revokedAt);
            expect(final.refreshTokens.length).toBe(1);
            expect(final.refreshTokens[0].usedAt).toBeNull();
        });

        it("returns 204 on repeated logout and preserves the original revocation", async () => {
            const { cookie, session } = await loginSession();
            await logout(cookie.pair);
            const revoked = await sessionState(session.id);
            expect(revoked.revokedAt).toBeInstanceOf(Date);
            await logout(cookie.pair);
            await logout();
            expect((await sessionState(session.id)).revokedAt).toEqual(revoked.revokedAt);
        });

        it.each(["missing", "malformed", "unknown"])("handles a %s refresh token gracefully", async kind => {
            const { session } = await loginSession();
            let cookie: string | undefined;
            if (kind === "malformed") cookie = "refreshToken=malformed";
            if (kind === "unknown") cookie = `refreshToken=${randomBytes(32).toString("hex")}`;
            await logout(cookie);
            const active = await sessionState(session.id);
            expect(active.revokedAt).toBeNull();
            expect(active.refreshTokens.length).toBe(1);
            expect(active.refreshTokens[0].usedAt).toBeNull();
        });

        it("keeps another session for the same user active", async () => {
            const first = await loginSession();
            const second = await loginSession();
            expect(first.session.userId).toBe(second.session.userId);
            expect(first.session.id).not.toBe(second.session.id);
            await logout(first.cookie.pair);
            expect((await sessionState(first.session.id)).revokedAt).toBeInstanceOf(Date);
            expect((await sessionState(second.session.id)).revokedAt).toBeNull();
            const response = await refresh(second.cookie.pair).expect(200);
            const replacement = readRefreshCookie(response);
            const active = await sessionState(second.session.id);
            expect(active.revokedAt).toBeNull();
            expect(active.refreshTokens.find(row => row.tokenHash === replacement.digest)?.usedAt).toBeNull();
        });

        it("revokes the session when logout uses a token consumed by refresh", async () => {
            const { cookie, session } = await loginSession();
            const response = await refresh(cookie.pair).expect(200);
            const replacement = readRefreshCookie(response);
            await logout(cookie.pair);
            expect((await sessionState(session.id)).revokedAt).toBeInstanceOf(Date);
            await refresh(replacement.pair).expect(401);
        });

        it("leaves the session revoked after concurrent logout and refresh", async () => {
            const { cookie, session } = await loginSession();
            const [, response] = await Promise.all([logout(cookie.pair), refresh(cookie.pair)]);
            // Either request may acquire the session lock first.
            expect([200, 401]).toContain(response.status);
            const revoked = await sessionState(session.id);
            expect(revoked.revokedAt).toBeInstanceOf(Date);
            expect(revoked.refreshTokens.length).toBe(response.status === 200 ? 2 : 1);
            if (response.status === 200) {
                const replacement = readRefreshCookie(response);
                expect(revoked.refreshTokens.find(row => row.tokenHash === cookie.digest)?.usedAt).toBeInstanceOf(Date);
                await refresh(replacement.pair).expect(401);
            }
            await refresh(cookie.pair).expect(401);
            expect((await sessionState(session.id)).revokedAt).toEqual(revoked.revokedAt);
        });
    });

    it("issues a 15-minute HS256 token and returns the current safe profile", async () => {
        const login = await request(app).post("/api/auth/login")
            .send({ email: `  ${email.toUpperCase()}  `, password }).expect(200);
        const { accessToken } = login.body.data;
        expect(login.body.data).toEqual({ accessToken });
        const { payload } = await jwtVerify(accessToken, key, { algorithms: ["HS256"] });
        expect(payload).toEqual({
            sub: profile.id, role: "CUSTOMER", iat: expect.any(Number), exp: payload.iat! + 900
        });
        const response = await request(app).get("/api/auth/me")
            .set("Authorization", `Bearer ${accessToken}`).expect(200);
        expect(response.body.data).toEqual({
            id: profile.id, email, role: "CUSTOMER", createdAt: profile.createdAt
        });
    });

    it("returns identical invalid-credential responses for wrong passwords and missing users", async () => {
        for (const address of [email, `missing-${email}`]) {
            const response = await request(app).post("/api/auth/login")
                .send({ email: address, password: "incorrect password" }).expect(401);
            expect(response.body).toEqual({ success: false, message: "Invalid credentials" });
        }
    });

    it.each([
        { email: "invalid", password }, { email }, { email, password: "" },
        { email, password: "é".repeat(37) }, { email, password, role: "ADMIN" }
    ])("rejects invalid login input", async body => {
        await request(app).post("/api/auth/login").send(body).expect(400);
    });

    it("requires a Bearer token", async () => {
        await request(app).get("/api/auth/me").expect(401);
        await request(app).get("/api/auth/me").set("Authorization", "Basic invalid").expect(401);
        await request(app).get("/api/auth/me").set("Authorization", "Bearer malformed").expect(401);
    });

    it("rejects expired, incorrectly signed, and invalid-claim tokens", async () => {
        const now = Math.floor(Date.now() / 1000);
        const claims = { sub: profile.id, role: "CUSTOMER", iat: now, exp: now + 900 };
        const tokens = [
            new SignJWT({ ...claims, iat: now - 1000, exp: now - 100 }),
            new SignJWT({ ...claims, sub: "invalid" }),
            new SignJWT({ ...claims, sub: randomUUID() }),
            new SignJWT({ ...claims, role: "UNKNOWN" }),
            new SignJWT({ sub: profile.id, role: "CUSTOMER", iat: now })
        ].map(jwt => jwt.setProtectedHeader({ alg: "HS256" }).sign(key));
        tokens.push(new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).sign(randomBytes(32)));
        tokens.push(new SignJWT(claims).setProtectedHeader({ alg: "HS384" }).sign(key));
        for (const token of await Promise.all(tokens)) {
            await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`).expect(401);
        }
    });
});
