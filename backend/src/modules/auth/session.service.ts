import { prisma } from "../../config/database.js";
import {
    generateRefreshToken,
    REFRESH_TOKEN_LIFETIME_MS
} from "./refresh-token.js";
import { hashRefreshToken } from "./refresh-token.js";
import { signAccessToken } from "./access-token.js";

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

export async function rotateRefreshToken(rawToken: string) {
    if (!/^[0-9a-f]{64}$/.test(rawToken)) {
        return null;
    }

    const tokenHash = hashRefreshToken(rawToken);

    return prisma.$transaction(async (tx) => {
        const candidate = await tx.refreshToken.findUnique({
            where: { tokenHash },
            select: { sessionId: true }
        });

        if (!candidate) return null;

        // Lock the session until this transaction finishes.
        const locked = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM sessions
            WHERE id = ${candidate.sessionId}::uuid
            FOR UPDATE
        `;

        if (locked.length === 0) return null;

        // Read the latest state after acquiring the lock.
        const current = await tx.refreshToken.findUnique({
            where: { tokenHash },
            include: {
                session: {
                    include: {
                        user: {
                            select: { id: true, role: true }
                        }
                    }
                }
            }
        });

        if (!current) return null;

        const { session } = current;
        const now = new Date();

        if (session.revokedAt || session.expiresAt <= now) {
            return null;
        }

        // Detect reuse of an already consumed token.
        if (current.usedAt) {
            await tx.session.update({
                where: { id: session.id },
                data: { revokedAt: now }
            });

            return null;
        }

        const next = generateRefreshToken();

        await tx.refreshToken.update({
            where: { id: current.id },
            data: { usedAt: now }
        });

        await tx.refreshToken.create({
            data: {
                sessionId: session.id,
                tokenHash: next.tokenHash
            }
        });

        return {
            accessToken: await signAccessToken(session.user),
            refreshToken: next.token,
            expiresAt: session.expiresAt
        };
    }, {
        isolationLevel: "ReadCommitted"
    });
}

export async function revokeSession(rawToken: string) {
    if (!/^[0-9a-f]{64}$/.test(rawToken)) {
        return;
    }

    const tokenHash = hashRefreshToken(rawToken);

    const token = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        select: { sessionId: true }
    });

    if (!token) return;

    await prisma.session.updateMany({
        where: {
            id: token.sessionId,
            revokedAt: null
        },
        data: {
            revokedAt: new Date()
        }
    });
}