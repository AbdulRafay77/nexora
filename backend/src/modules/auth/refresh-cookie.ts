import type { CookieOptions, Response } from "express";
import { env } from "../../config/env.js";

const cookieOptions: CookieOptions = {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/auth"
};

export function setRefreshCookie(
    res: Response,
    token: string,
    expiresAt: Date
) {
    res.cookie("refreshToken", token, {
        ...cookieOptions,
        expires: expiresAt
    });
}

export function clearRefreshCookie(res: Response) {
    res.clearCookie("refreshToken", cookieOptions);
}