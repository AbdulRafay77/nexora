import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../src/app.js";

describe("Health endpoint", () => {
    it("returns 200 when the API is running", async () => {
        const response = await request(app)
            .get("/api/health");

        expect(response.status).toBe(200);
        expect(response.body.status).toBe("ok");
    });
});

describe("nonexistent endpoint", () => {
    it("returns 404 when the endpoint does not exist", async () => {
        const response = await request(app)
            .get("/api/nonexistent");

        expect(response.status).toBe(404);
        expect(response.body.success).toBe(false);
        expect(response.body.message).toBe("Route not found");
    });
});