import { describe, it, expect } from "vitest";
import {
    hashPassword,
    verifyPassword
} from "../src/utils/password.js";

describe("Password utility", () => {
    it("does not store the original password", async () => {
        const password = "Nexora123";
        const hash = await hashPassword(password);

        expect(hash).not.toBe(password);
    });

    it("verifies the correct password", async () => {
        const password = "Nexora123";
        const hash = await hashPassword(password);

        const result = await verifyPassword(password, hash);

        expect(result).toBe(true);
    });

    it("verifies an incorrect password", async () => {
        const password = "Nexora123";
        const hash = await hashPassword(password);

        const result = await verifyPassword("WrongPassword", hash);

        expect(result).toBe(false);
    });

    it("hashes the same password differently each time", async () => {
        const password = "Nexora123";
        const hash1 = await hashPassword(password);
        const hash2 = await hashPassword(password);

        expect(hash1).not.toBe(hash2);
    }); 
});