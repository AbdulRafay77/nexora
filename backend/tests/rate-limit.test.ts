import { beforeEach, expect, it } from "vitest";
import request from "supertest";
import app from "../src/app.js";
import { registrationLimiter, loginLimiter, refreshLimiter } from "../src/middleware/rate-limit.middleware.js";

beforeEach(() => {
    for (const limiter of [registrationLimiter, loginLimiter, refreshLimiter]) {
        limiter.resetKey("::/56");
        limiter.resetKey("127.0.0.1");
    }
});

it.each([
    ["register", 5, 900, 400],
    ["login", 10, 900, 400],
    ["refresh", 60, 60, 401]
] as const)("limits %s independently and leaves logout available", async (endpoint, limit, window, status) => {
    for (let index = 0; index < limit; index++) {
        const response = await request(app).post(`/api/auth/${endpoint}`).send({}).expect(status);
        expect(response.get("RateLimit")).toBeTruthy();
        expect(response.get("RateLimit-Policy")).toContain(`q=${limit}; w=${window}`);
        expect(response.get("X-RateLimit-Limit")).toBeUndefined();
    }
    const blocked = await request(app).post(`/api/auth/${endpoint}`).send({}).expect(429);
    expect(blocked.body).toEqual({ success: false, message: "Too many requests" });
    expect(Number(blocked.get("Retry-After"))).toBeGreaterThan(0);
    expect(app.get("trust proxy")).toBe(false);
    for (const other of ["register", "login", "refresh"].filter(value => value !== endpoint)) {
        await request(app).post(`/api/auth/${other}`).send({}).expect(other === "refresh" ? 401 : 400);
    }
    await request(app).post("/api/auth/logout").expect(204);
});
