import { prisma } from "../../config/database.js";

interface CheckoutItem {
    productId: string;
    quantity: number;
    unitPriceMinor: number;
}

interface CheckoutInput {
    userId: string;
    idempotencyKey: string;
    expectedItems: CheckoutItem[];
}

interface ReservedItem extends CheckoutItem {
    productName: string;
    sku: string;
    stockAfter: number;
}

class CheckoutConflict extends Error {}

export async function checkout(input: CheckoutInput) {
    const { userId, idempotencyKey, expectedItems } = input;

    const expected = new Map(
        expectedItems.map(item => [item.productId, item])
    );

    if (
        expectedItems.length === 0 ||
        expectedItems.length > 100 ||
        expected.size !== expectedItems.length
    ) {
        return { status: "invalid" } as const;
    }

    try {
        return await prisma.$transaction(async (tx) => {

            // Serialize checkouts belonging to the same user.
            const locked = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM users
                WHERE id = ${userId}::uuid
                FOR UPDATE
            `;

            if (!locked.length) {
                return { status: "not_found" } as const;
            }

            // Check idempotency before reading the cart.
            const existing = await tx.order.findUnique({
                where: {
                    userId_idempotencyKey: {
                        userId,
                        idempotencyKey
                    }
                },
                include: { items: true }
            });

            if (existing) {
                const matches =
                    existing.items.length === expected.size &&
                    existing.items.every(item => {
                        const requested = expected.get(item.productId);

                        return requested?.quantity === item.quantity &&
                            requested?.unitPriceMinor === item.unitPriceMinor;
                    });

                if (!matches) {
                    throw new CheckoutConflict(
                        "Idempotency key already used"
                    );
                }

                return {
                    status: "replayed",
                    order: existing
                } as const;
            }

            const cart = await tx.cartItem.findMany({
                where: { userId },
                orderBy: { productId: "asc" }
            });

            if (
                cart.length !== expected.size ||
                cart.some(item =>
                    expected.get(item.productId)?.quantity !== item.quantity
                )
            ) {
                throw new CheckoutConflict("Cart has changed");
            }

            const reserved: ReservedItem[] = [];

            for (const item of cart) {
                const requested = expected.get(item.productId)!;

                const [product] = await tx.product.updateManyAndReturn({
                    where: {
                        id: item.productId,
                        isActive: true,
                        priceMinor: requested.unitPriceMinor,
                        stock: { gte: item.quantity }
                    },
                    data: {
                        stock: { decrement: item.quantity }
                    },
                    select: {
                        id: true,
                        name: true,
                        sku: true,
                        priceMinor: true,
                        stock: true
                    }
                });

                if (!product) {
                    throw new CheckoutConflict(
                        "Product availability or price changed"
                    );
                }

                reserved.push({
                    productId: product.id,
                    productName: product.name,
                    sku: product.sku,
                    unitPriceMinor: product.priceMinor,
                    quantity: item.quantity,
                    stockAfter: product.stock
                });
            }

            const totalMinor = reserved.reduce(
                (total, item) =>
                    total + BigInt(item.unitPriceMinor) *
                    BigInt(item.quantity),
                0n
            );

            const order = await tx.order.create({
                data: {
                    userId,
                    idempotencyKey,
                    totalMinor,
                    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
                    items: {
                        create: reserved.map(item => ({
                            productId: item.productId,
                            productName: item.productName,
                            sku: item.sku,
                            unitPriceMinor: item.unitPriceMinor,
                            quantity: item.quantity
                        }))
                    }
                },
                include: { items: true }
            });

            await tx.inventoryMovement.createMany({
                data: reserved.map(item => ({
                    productId: item.productId,
                    actorId: userId,
                    orderId: order.id,
                    delta: -item.quantity,
                    stockAfter: item.stockAfter,
                    reason: "Order placed"
                }))
            });

            await tx.cartItem.deleteMany({
                where: { userId }
            });

            return { status: "created", order } as const;

        }, {
            isolationLevel: "ReadCommitted"
        });

    } catch (error) {
        if (error instanceof CheckoutConflict) {
            return {
                status: "conflict",
                message: error.message
            } as const;
        }

        throw error;
    }
}