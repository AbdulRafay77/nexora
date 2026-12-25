import { defineConfig } from "vitest/config";
import dotenv from "dotenv";
import { randomBytes } from "node:crypto";

dotenv.config({
    path: ".env.test",
    override: true
});

const databaseUrl = process.env.DATABASE_URL;

if (
    !databaseUrl ||
    new URL(databaseUrl).pathname !== "/nexora_test"
) {
    throw new Error("Tests must use the nexora_test database");
}

export default defineConfig({
    test: {
        environment: "node",
        env: { JWT_SECRET: randomBytes(32).toString("hex") }
    }
});
