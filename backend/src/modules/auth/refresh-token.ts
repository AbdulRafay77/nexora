import { randomBytes, createHash } from "node:crypto";

export const REFRESH_TOKEN_LIFETIME_MS =
    7 * 24 * 60 * 60 * 1000;

export function hashRefreshToken(token: string): string {
    return createHash("sha256")
        .update(token)
        .digest("hex");
}

export function generateRefreshToken() {
    const token = randomBytes(32).toString("hex");

    return {
        token,
        tokenHash: hashRefreshToken(token)
    };
}