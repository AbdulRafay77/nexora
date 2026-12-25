import { randomBytes, randomUUID } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { env } from "../src/config/env.js";

describe("Login and authenticated profile", () => {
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
