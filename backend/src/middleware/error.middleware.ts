import type { ErrorRequestHandler } from "express";
import { Prisma } from "../generated/prisma/client.js";
import { ZodError } from "zod";

export const errorHandler: ErrorRequestHandler = (
    error: unknown,
    req,
    res,
    next
) => {
    if (res.headersSent) {
        next(error);
        return;
    }

    if (error instanceof ZodError) {
        res.status(400).json({
            success: false, message: "Validation failed",
            errors: error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message }))
        });
        return;
    }

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2025") {
            res.status(404).json({ success: false, message: "Record not found" });
            return;
        }
        if (error.code === "P2003") {
            res.status(409).json({ success: false, message: "Related record conflict" });
            return;
        }
    }

    if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
    ) {
        res.status(409).json({
            success: false,
            message: "A record with this value already exists"
        });
        return;
    }

    if (
        error instanceof SyntaxError &&
        "status" in error &&
        error.status === 400
    ) {
        res.status(400).json({
            success: false,
            message: "Invalid JSON request body"
        });
        return;
    }

    console.error("Unhandled request error");

    res.status(500).json({
        success: false,
        message: "Internal server error"
    });
};
