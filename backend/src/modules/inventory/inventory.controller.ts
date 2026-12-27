import type { Request, Response } from "express";
import { prisma } from "../../config/database.js";
import { idSchema } from "../catalog/catalog.validation.js";
import { adjustStock } from "./inventory.service.js";
import { adjustmentSchema, historySchema } from "./inventory.validation.js";

export async function adjust(req: Request, res: Response) {
    const productId = idSchema.parse(req.params.id);
    const input = adjustmentSchema.parse(req.body);
    const result = await adjustStock({ ...input, productId, actorId: res.locals.auth.sub });
    switch (result.status) {
        case "invalid":
            res.status(400).json({ success: false, message: "Invalid adjustment" });
            return;
        case "not_found":
            res.status(404).json({ success: false, message: "Product not found" });
            return;
        case "conflict":
            res.status(409).json({ success: false, message: "Insufficient stock or stock overflow" });
            return;
        case "ok":
            res.status(201).json({ success: true, data: { stock: result.stock, movement: result.movement } });
    }
}

export async function history(req: Request, res: Response) {
    const productId = idSchema.parse(req.params.id);
    const { page, pageSize } = historySchema.parse(req.query);
    const [product, total, movements] = await prisma.$transaction([
        prisma.product.findUnique({ where: { id: productId }, select: { id: true } }),
        prisma.inventoryMovement.count({ where: { productId } }),
        prisma.inventoryMovement.findMany({
            where: { productId }, orderBy: [{ createdAt: "desc" }, { id: "asc" }],
            skip: (page - 1) * pageSize, take: pageSize
        })
    ], { isolationLevel: "RepeatableRead" });
    if (!product) {
        res.status(404).json({ success: false, message: "Product not found" });
        return;
    }
    res.json({ success: true, data: movements, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
}
