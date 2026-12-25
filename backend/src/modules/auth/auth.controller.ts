import type { Request, Response } from "express";
import { loginSchema, registerSchema } from "./auth.validation.js";
import { getProfile, loginUser, registerUser } from "./auth.service.js";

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
        res.status(400).json({ success: false, message: "Validation failed" });
        return;
    }
    const accessToken = await loginUser(result.data);
    if (!accessToken) {
        res.status(401).json({ success: false, message: "Invalid credentials" });
        return;
    }
    res.set("Cache-Control", "no-store").json({ success: true, data: { accessToken } });
}

export async function me(_req: Request, res: Response) {
    const user = await getProfile(res.locals.auth.sub);
    if (!user) {
        res.status(401).set("WWW-Authenticate", "Bearer").json({ success: false, message: "Unauthorized" });
        return;
    }
    res.set("Cache-Control", "no-store").json({ success: true, data: user });
}
