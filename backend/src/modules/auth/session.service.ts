import { prisma } from "../../config/database.js";
import {
    generateRefreshToken,
    REFRESH_TOKEN_LIFETIME_MS
} from "./refresh-token.js";

export async function createSession(userId: string) {
    const { token, tokenHash } = generateRefreshToken();

    const expiresAt = new Date(
        Date.now() + REFRESH_TOKEN_LIFETIME_MS
    );

    await prisma.session.create({
        data: {
            userId,
            expiresAt,
            refreshTokens: {
                create: {
                    tokenHash
                }
            }
        }
    });

    return {
        refreshToken: token,
        expiresAt
    };
}