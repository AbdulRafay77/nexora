import type { Request, Response } from "express";
import { loginSchema, registerSchema } from "./auth.validation.js";
import { getProfile, loginUser, registerUser } from "./auth.service.js";
import { env } from "../../config/env.js";
import { rotateRefreshToken } from "./session.service.js";

export async function register(
    req: Request,
    res: Response
): Promise<void> {
    const result = registerSchema.safeParse(req.body);

    if (!result.success) {
        res.status(400).json({
            success: false,
            message: "Validation failed",
            errors: result.error.issues.map(issue => ({
                field: issue.path.join("."),
                message: issue.message
            }))
        });
        return;
    }

    const user = await registerUser(result.data);

    res.status(201).json({
        success: true,
        message: "Registration successful",
        data: user
    });
}

export async function login(req: Request, res: Response) {
    const result = loginSchema.safeParse(req.body);

    if (!result.success) {
        res.status(400).json({
            success: false,
            message: "Validation failed"
        });
        return;
    }

    const auth = await loginUser(result.data);

    if (!auth) {
        res.status(401).json({
            success: false,
            message: "Invalid credentials"
        });
        return;
    }

    res.cookie("refreshToken", auth.refreshToken, {
        httpOnly: true,
        secure: env.NODE_ENV === "production",
        sameSite: "strict",
        path: "/api/auth",
        expires: auth.expiresAt
    });

    res.set("Cache-Control", "no-store").json({
        success: true,
        data: {
            accessToken: auth.accessToken
        }
    });
}

export async function me(_req: Request, res: Response) {
    const user = await getProfile(res.locals.auth.sub);
    if (!user) {
        res.status(401).set("WWW-Authenticate", "Bearer").json({ success: false, message: "Unauthorized" });
        return;
    }
    res.set("Cache-Control", "no-store").json({ success: true, data: user });
}

export async function refresh(req: Request, res: Response) {
    res.set("Cache-Control", "no-store");

    const rawToken: unknown = req.cookies?.refreshToken;

    const auth = typeof rawToken === "string"
        ? await rotateRefreshToken(rawToken)
        : null;

    if (!auth) {
        res.clearCookie("refreshToken", {
            httpOnly: true,
            secure: env.NODE_ENV === "production",
            sameSite: "strict",
            path: "/api/auth"
        });

        res.status(401).json({
            success: false,
            message: "Invalid session"
        });
        return;
    }

    res.cookie("refreshToken", auth.refreshToken, {
        httpOnly: true,
        secure: env.NODE_ENV === "production",
        sameSite: "strict",
        path: "/api/auth",
        expires: auth.expiresAt
    });

    res.json({
        success: true,
        data: {
            accessToken: auth.accessToken
        }
    });
}