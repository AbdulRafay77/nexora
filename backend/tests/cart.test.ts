import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { signAccessToken } from "../src/modules/auth/access-token.js";

describe("Persistent cart", () => {
    const users: string[] = [];
    const tokens: string[] = [];
    const products: string[] = [];
    let categoryId: string | undefined;

    beforeAll(async () => {
        const database = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
        expect(database[0]?.name).toBe("nexora_test");
        for (const role of ["CUSTOMER", "CUSTOMER", "ADMIN"] as const) {
            const user = await prisma.user.create({
                data: { email: `${randomUUID()}@example.com`, passwordHash: "unused-test-hash", role }
            });
            users.push(user.id);
            tokens.push(await signAccessToken(user));
        }
        const category = await prisma.category.create({ data: { name: "Cart test", slug: randomUUID() } });
        categoryId = category.id;
    });
    afterAll(async () => {
        try {
            await prisma.user.deleteMany({ where: { id: { in: users } } });
            await prisma.product.deleteMany({ where: { id: { in: products } } });
            if (categoryId) await prisma.category.delete({ where: { id: categoryId } });
        } finally {
            await prisma.$disconnect();
        }
    });
    async function product(stock = 100) {
        const row = await prisma.product.create({
            data: { categoryId: categoryId!, sku: randomUUID(), name: "Cart product",
                description: "Test fixture", priceMinor: 12345, stock }
        });
        products.push(row.id);
        return row;
    }
    const put = (id: string, body: unknown, owner = 0) => request(app).put(`/api/cart/items/${id}`)
        .set("Authorization", `Bearer ${tokens[owner]}`).send(body as object);
    const get = (owner = 0) => request(app).get("/api/cart").set("Authorization", `Bearer ${tokens[owner]}`);
    const remove = (id: string, owner = 0) => request(app).delete(`/api/cart/items/${id}`)
        .set("Authorization", `Bearer ${tokens[owner]}`);
    const item = (id: string, owner = 0) => prisma.cartItem.findUnique({
        where: { userId_productId: { userId: users[owner], productId: id } }
    });

    it("requires authenticated customers on every endpoint", async () => {
        const row = await product();
        for (const token of [undefined, tokens[2]]) {
            const operations = [
                request(app).get("/api/cart"),
                request(app).put(`/api/cart/items/${row.id}`).send({ quantity: 1 }),
                request(app).delete(`/api/cart/items/${row.id}`)
            ];
            for (const operation of operations) {
                if (token) operation.set("Authorization", `Bearer ${token}`);
                await operation.expect(token ? 403 : 401);
            }
        }
        expect(await item(row.id)).toBeNull();
    });

    it("isolates owners and ignores attempts to select another user's cart", async () => {
        const row = await product();
        await put(row.id, { quantity: 2 }).expect(204);
        await put(row.id, { quantity: 5 }, 1).expect(204);
        await put(row.id, { quantity: 3, userId: users[1] }).expect(400);
        const response = await get().query({ userId: users[1] }).expect(200);
        expect(response.body.data.items.find((entry: { productId: string }) => entry.productId === row.id).quantity).toBe(2);
        await remove(row.id).expect(204);
        await remove(row.id).expect(204);
        expect(await item(row.id)).toBeNull();
        expect((await item(row.id, 1))?.quantity).toBe(5);
        await remove(row.id, 1).expect(204);
    });

    it("sets quantities idempotently, prevents concurrent duplicates and leaves inventory unchanged", async () => {
        const row = await product();
        const responses = await Promise.all([put(row.id, { quantity: 3 }), put(row.id, { quantity: 3 })]);
        expect(responses.map(result => result.status)).toEqual([204, 204]);
        await put(row.id, { quantity: 3 }).expect(204);
        expect(await prisma.cartItem.count({ where: { userId: users[0], productId: row.id } })).toBe(1);
        expect((await item(row.id))?.quantity).toBe(3);
        await put(row.id, { quantity: 99 }).expect(204);
        expect((await item(row.id))?.quantity).toBe(99);
        await remove(row.id).expect(204);
        expect((await prisma.product.findUniqueOrThrow({ where: { id: row.id } })).stock).toBe(100);
        expect(await prisma.inventoryMovement.count({ where: { productId: row.id } })).toBe(0);
    });

    it("validates quantities, UUIDs and rejects client prices", async () => {
        const row = await product();
        for (const body of [
            {}, { quantity: 0 }, { quantity: -1 }, { quantity: 100 }, { quantity: 1.5 },
            { quantity: "2" }, { quantity: 1, priceMinor: 1 }, { quantity: 1, productId: row.id }
        ]) await put(row.id, body).expect(400);
        await put("invalid", { quantity: 1 }).expect(400);
        await remove("invalid").expect(400);
        await put(randomUUID(), { quantity: 1 }).expect(404);
        expect(await item(row.id)).toBeNull();
    });

    it("uses current prices and flags retained items when availability or stock changes", async () => {
        const first = await product(10);
        const second = await product(10);
        await put(first.id, { quantity: 2 }).expect(204);
        await put(second.id, { quantity: 3 }).expect(204);
        await prisma.product.update({ where: { id: first.id }, data: { priceMinor: 500, isActive: false } });
        await prisma.product.update({ where: { id: second.id }, data: { stock: 1 } });
        await put(first.id, { quantity: 1 }).expect(409);
        await put(second.id, { quantity: 2 }).expect(409);
        const response = await get().expect(200);
        expect(response.body.data.currency).toBe("PKR");
        expect(response.body.data.subtotalMinor).toBe(500 * 2 + 12345 * 3);
        expect(response.body.data.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ productId: first.id, quantity: 2, priceMinor: 500,
                lineTotalMinor: 1000, unavailable: true, insufficientStock: false }),
            expect.objectContaining({ productId: second.id, quantity: 3, insufficientStock: true })
        ]));
        expect((await item(first.id))?.quantity).toBe(2);
        expect((await item(second.id))?.quantity).toBe(3);
        await remove(first.id).expect(204);
        await remove(second.id).expect(204);
        await put(first.id, { quantity: 1 }).expect(409);
        const empty = await product(0);
        await put(empty.id, { quantity: 1 }).expect(409);
    });

    it("enforces quantity bounds, composite uniqueness, product restriction and user cascade in PostgreSQL", async () => {
        const row = await product();
        const data = { userId: users[0], productId: row.id, quantity: 1 };
        for (const quantity of [0, -1, 100]) {
            await expect(prisma.cartItem.create({ data: { ...data, quantity } })).rejects.toThrow("cart_quantity_range");
        }
        await prisma.cartItem.create({ data });
        await expect(prisma.cartItem.create({ data })).rejects.toMatchObject({ code: "P2002" });
        await expect(prisma.product.delete({ where: { id: row.id } })).rejects.toMatchObject({ code: "P2003" });
        await expect(prisma.cartItem.update({
            where: { userId_productId: { userId: users[0], productId: row.id } }, data: { quantity: 100 }
        })).rejects.toThrow("cart_quantity_range");
        expect((await item(row.id))?.quantity).toBe(1);
        await prisma.user.delete({ where: { id: users[0] } });
        expect(await item(row.id)).toBeNull();
    });
});
