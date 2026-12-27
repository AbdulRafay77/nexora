import { prisma } from "../../config/database.js";

const MAX_STOCK = 2147483647;
export const MAX_ADJUSTMENT = 1000000;

interface StockAdjustment {
    productId: string;
    actorId: string;
    delta: number;
    reason: string;
}

export async function adjustStock(input: StockAdjustment) {
    const { productId, actorId, delta } = input;
    const reason = input.reason.trim();

    if (
        !Number.isInteger(delta) ||
        delta === 0 ||
        Math.abs(delta) > MAX_ADJUSTMENT ||
        reason.length < 3 ||
        reason.length > 200
    ) {
        return { status: "invalid" } as const;
    }

    return prisma.$transaction(async (tx) => {
        const updated = await tx.product.updateMany({
            where: {
                id: productId,
                stock: delta < 0
                    ? { gte: -delta }
                    : { lte: MAX_STOCK - delta }
            },
            data: {
                stock: { increment: delta }
            }
        });

        if (updated.count === 0) {
            const product = await tx.product.findUnique({
                where: { id: productId },
                select: { id: true }
            });

            return product
                ? { status: "conflict" } as const
                : { status: "not_found" } as const;
        }

        const product = await tx.product.findUniqueOrThrow({
            where: { id: productId },
            select: { id: true, stock: true }
        });

        const movement = await tx.inventoryMovement.create({
            data: {
                productId,
                actorId,
                delta,
                stockAfter: product.stock,
                reason
            }
        });

        return {
            status: "ok",
            stock: product.stock,
            movement
        } as const;

    }, {
        isolationLevel: "ReadCommitted"
    });
}
