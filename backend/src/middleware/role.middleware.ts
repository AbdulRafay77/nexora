import type { RequestHandler } from "express";
import type { Role } from "../generated/prisma/enums.js";
import { prisma } from "../config/database.js";

export function requireRole(...allowedRoles: Role[]): RequestHandler {
    return async (req, res, next) => {
        const auth = res.locals.auth;

        if (!auth) {
            res.status(401).json({
                success: false,
                message: "Unauthorized"
            });
            return;
        }

        const user = await prisma.user.findUnique({
            where: { id: auth.sub },
            select: { role: true }
        });

        if (!user) {
            res.status(401).json({
                success: false,
                message: "Unauthorized"
            });
            return;
        }

        if (!allowedRoles.includes(user.role)) {
            res.status(403).json({
                success: false,
                message: "Forbidden"
            });
            return;
        }

        next();
    };
}