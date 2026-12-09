import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { verifyPassword } from "../src/utils/password.js";

describe("Registration endpoint", () => {
    const email = `test-${randomUUID()}@nexora.com`;
    const password = "NexoraSecure12345";

    afterAll(async () => {
        await prisma.$disconnect();
    });

    it("registers a customer and stores a hashed password", async () => {
        const databases = await prisma.$queryRaw<{ name: string }[]>`
            SELECT current_database() AS name
        `;

        expect(databases[0]?.name).toBe("nexora_test");

        try {
            const response = await request(app)
                .post("/api/auth/register")
                .send({ email, password });

            expect(response.status).toBe(201);
            expect(response.body.success).toBe(true);
            expect(response.body.data.email).toBe(email);
            expect(response.body.data.role).toBe("CUSTOMER");
            expect(response.body.data).not.toHaveProperty("passwordHash");

            const user = await prisma.user.findUniqueOrThrow({
                where: { email }
            });

            expect(user.passwordHash).not.toBe(password);
            expect(
                await verifyPassword(password, user.passwordHash)
            ).toBe(true);
        } finally {
            await prisma.user.deleteMany({
                where: { email }
            });
        }
    });
});