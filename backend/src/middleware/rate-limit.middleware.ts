import { rateLimit } from "express-rate-limit";

function createLimiter(limit: number, windowMs: number) {
    return rateLimit({
        limit,
        windowMs,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { success: false, message: "Too many requests" }
    });
}

export const registrationLimiter = createLimiter(5, 15 * 60 * 1000);
export const loginLimiter = createLimiter(10, 15 * 60 * 1000);
export const refreshLimiter = createLimiter(60, 60 * 1000);
