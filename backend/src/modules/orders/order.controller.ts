import type { Request, Response } from "express";
import { prisma } from "../../config/database.js";
import { idSchema } from "../catalog/catalog.validation.js";
import { checkoutSchema, orderHistorySchema } from "./order.validation.js";
import { checkout, cancelOrder } from "./order.service.js";

export async function cancel(req: Request, res: Response) {
    const orderId = idSchema.parse(req.params.id);
    const result = await cancelOrder({ orderId, mode: "customer", userId: res.locals.auth.sub });
    res.set("Cache-Control", "no-store");
    if (result.status === "not_found") {
        res.status(404).json({ success: false, message: "Order not found" });
        return;
    }
    if (result.status === "conflict") {
        res.status(409).json({ success: false, message: "Order cannot be cancelled" });
        return;
    }
    res.status(204).end();
}

function serializeOrder<T extends { totalMinor: bigint }>(order: T) {
    return { ...order, totalMinor: order.totalMinor.toString() };
}

export async function create(req: Request, res: Response) {
    const idempotencyKey = idSchema.parse(req.get("Idempotency-Key"));
    const input = checkoutSchema.parse(req.body);
    const result = await checkout({ ...input, idempotencyKey, userId: res.locals.auth.sub });
    res.set("Cache-Control", "no-store");
    switch (result.status) {
        case "invalid":
            res.status(400).json({ success: false, message: "Invalid checkout" });
            return;
        case "not_found":
            res.status(401).json({ success: false, message: "Unauthorized" });
            return;
        case "conflict":
            res.status(409).json({ success: false, message: result.message });
            return;
        case "created":
        case "replayed":
            res.status(result.status === "created" ? 201 : 200)
                .json({ success: true, data: serializeOrder(result.order) });
    }
}

export async function list(req: Request, res: Response) {
    const { page, pageSize } = orderHistorySchema.parse(req.query);
    const where = { userId: res.locals.auth.sub as string };
    const [total, orders] = await prisma.$transaction([
        prisma.order.count({ where }),
        prisma.order.findMany({
            where, orderBy: [{ createdAt: "desc" }, { id: "asc" }],
            skip: (page - 1) * pageSize, take: pageSize
        })
    ], { isolationLevel: "RepeatableRead" });
    res.set("Cache-Control", "no-store").json({
        success: true, data: orders.map(serializeOrder),
        pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) }
    });
}

export async function get(req: Request, res: Response) {
    const id = idSchema.parse(req.params.id);
    const order = await prisma.order.findFirst({
        where: { id, userId: res.locals.auth.sub }, include: { items: true }
    });
    if (!order) {
        res.status(404).json({ success: false, message: "Order not found" });
        return;
    }
    res.set("Cache-Control", "no-store").json({ success: true, data: serializeOrder(order) });
}
