import { prisma } from "../../config/database.js";

export async function getCart(userId: string) {
    const rows = await prisma.cartItem.findMany({
        where: { userId },
        include: { product: true },
        orderBy: [{ createdAt: "asc" }, { productId: "asc" }]
    });
    const items = rows.map(({ product, ...item }) => ({
        productId: item.productId,
        quantity: item.quantity,
        name: product.name,
        sku: product.sku,
        imageUrl: product.imageUrl,
        priceMinor: product.priceMinor,
        lineTotalMinor: product.priceMinor * item.quantity,
        unavailable: !product.isActive,
        insufficientStock: product.stock < item.quantity
    }));
    return { items, currency: "PKR", subtotalMinor: items.reduce((sum, item) => sum + item.lineTotalMinor, 0) };
}

export async function setQuantity(userId: string, productId: string, quantity: number) {
    return prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
        // Serialize against stock/availability changes while checking eligibility and writing the cart.
        const products = await tx.$queryRaw<{ isActive: boolean; stock: number }[]>`
            SELECT "isActive", stock FROM products WHERE id = ${productId}::uuid FOR UPDATE
        `;
        const product = products[0];
        if (!product) return "not_found" as const;
        if (!product.isActive || product.stock < quantity) return "unavailable" as const;
        await tx.cartItem.upsert({
            where: { userId_productId: { userId, productId } },
            create: { userId, productId, quantity },
            update: { quantity }
        });
        return "ok" as const;
    });
}

export async function removeItem(userId: string, productId: string) {
    await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
        await tx.cartItem.deleteMany({ where: { userId, productId } });
    });
}
