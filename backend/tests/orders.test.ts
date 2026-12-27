import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { signAccessToken } from "../src/modules/auth/access-token.js";
import { cancelOrder } from "../src/modules/orders/order.service.js";

describe("Transactional checkout", () => {
    const users: string[] = [];
    const products: string[] = [];
    let categoryId: string;

    beforeAll(async () => {
        const database = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
        expect(database[0]?.name).toBe("nexora_test");
        const category = await prisma.category.create({ data: { name: "Checkout tests", slug: randomUUID() } });
        categoryId = category.id;
    });
    afterAll(async () => {
        try {
            await prisma.inventoryMovement.deleteMany({ where: { productId: { in: products } } });
            await prisma.order.deleteMany({ where: { userId: { in: users } } });
            await prisma.user.deleteMany({ where: { id: { in: users } } });
            await prisma.product.deleteMany({ where: { id: { in: products } } });
            if (categoryId) await prisma.category.delete({ where: { id: categoryId } });
        } finally {
            await prisma.$disconnect();
        }
    });
    async function customer(role: "ADMIN" | "CUSTOMER" = "CUSTOMER") {
        const user = await prisma.user.create({
            data: { email: `${randomUUID()}@example.com`, passwordHash: "unused-test-hash", role }
        });
        users.push(user.id);
        return { id: user.id, token: await signAccessToken(user) };
    }
    async function product(stock = 10, priceMinor = 100) {
        const row = await prisma.product.create({
            data: { categoryId, sku: randomUUID(), name: "Checkout fixture",
                description: "Test product", stock, priceMinor }
        });
        products.push(row.id);
        return row;
    }
    async function cart(userId: string, productId: string, quantity = 2, unitPriceMinor = 100) {
        await prisma.cartItem.create({ data: { userId, productId, quantity } });
        return { productId, quantity, unitPriceMinor };
    }
    const checkout = (token: string, expectedItems: unknown[], key: string = randomUUID()) =>
        request(app).post("/api/orders/checkout").set("Authorization", `Bearer ${token}`)
            .set("Idempotency-Key", key).send({ expectedItems });
    const stock = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).stock;

    it("creates a multi-product order, snapshots prices, records movements and clears the cart", async () => {
        const user = await customer();
        const first = await product(10, 2147483647);
        const second = await product(10, 250);
        const expected = [
            await cart(user.id, first.id, 2, first.priceMinor),
            await cart(user.id, second.id, 3, second.priceMinor)
        ];
        const response = await checkout(user.token, expected).expect(201);
        const order = await prisma.order.findUniqueOrThrow({ where: { id: response.body.data.id }, include: { items: true } });
        expect(order.totalMinor).toBe(4294968044n);
        expect(response.body.data.totalMinor).toBe("4294968044");
        expect(order.items).toHaveLength(2);
        expect(order.items.find(item => item.productId === first.id)).toMatchObject({
            unitPriceMinor: first.priceMinor, quantity: 2, productName: first.name, sku: first.sku
        });
        expect(await stock(first.id)).toBe(8);
        expect(await stock(second.id)).toBe(7);
        const movements = await prisma.inventoryMovement.findMany({ where: { orderId: order.id } });
        expect(movements).toHaveLength(2);
        expect(movements).toEqual(expect.arrayContaining([
            expect.objectContaining({ productId: first.id, actorId: user.id, delta: -2, stockAfter: 8 }),
            expect.objectContaining({ productId: second.id, actorId: user.id, delta: -3, stockAfter: 7 })
        ]));
        expect(await prisma.cartItem.count({ where: { userId: user.id } })).toBe(0);
        await prisma.product.update({ where: { id: first.id }, data: { priceMinor: 1, name: "Changed name" } });
        const retrieved = await request(app).get(`/api/orders/${order.id}`)
            .set("Authorization", `Bearer ${user.token}`).expect(200);
        expect(retrieved.body.data.totalMinor).toBe("4294968044");
        expect(retrieved.body.data.items.find((item: { productId: string }) => item.productId === first.id).productName).toBe(first.name);
    });

    it.each(["stock", "price", "archived"])("rolls back earlier decrements on a later %s conflict", async cause => {
        const user = await customer();
        const rows = [await product(), await product()].sort((a, b) => a.id.localeCompare(b.id));
        const expected = await Promise.all(rows.map(row => cart(user.id, row.id)));
        await prisma.product.update({
            where: { id: rows[1].id },
            data: cause === "stock" ? { stock: 1 } : cause === "price" ? { priceMinor: 101 } : { isActive: false }
        });
        await checkout(user.token, expected).expect(409);
        expect(await stock(rows[0].id)).toBe(10);
        expect(await stock(rows[1].id)).toBe(cause === "stock" ? 1 : 10);
        expect(await prisma.order.count({ where: { userId: user.id } })).toBe(0);
        expect(await prisma.inventoryMovement.count({ where: { actorId: user.id } })).toBe(0);
        expect(await prisma.cartItem.count({ where: { userId: user.id } })).toBe(2);
    });

    it("normalizes UUIDs and replays matching requests while rejecting changed payloads", async () => {
        const user = await customer();
        const row = await product();
        const item = await cart(user.id, row.id);
        const key = randomUUID();
        const created = await checkout(user.token, [{ ...item, productId: row.id.toUpperCase() }], key.toUpperCase()).expect(201);
        const replayed = await checkout(user.token, [item], key).expect(200);
        expect(replayed.body.data.id).toBe(created.body.data.id);
        await checkout(user.token, [{ ...item, quantity: 1 }], key).expect(409);
        await checkout(user.token, [{ ...item, unitPriceMinor: 1 }], key).expect(409);
        expect(await stock(row.id)).toBe(8);
        expect(await prisma.order.count({ where: { userId: user.id } })).toBe(1);
        expect(await prisma.inventoryMovement.count({ where: { actorId: user.id } })).toBe(1);
    });

    it("serializes same-customer retries and competing keys", async () => {
        for (const sameKey of [true, false]) {
            const user = await customer();
            const row = await product();
            const item = await cart(user.id, row.id);
            const key = randomUUID();
            const responses = await Promise.all([
                checkout(user.token, [item], key),
                checkout(user.token, [item], sameKey ? key : randomUUID())
            ]);
            expect(responses.map(response => response.status).sort()).toEqual(sameKey ? [200, 201] : [201, 409]);
            expect(await stock(row.id)).toBe(8);
            expect(await prisma.order.count({ where: { userId: user.id } })).toBe(1);
            expect(await prisma.cartItem.count({ where: { userId: user.id } })).toBe(0);
        }
    });

    it("prevents overselling between customers and preserves the losing cart", async () => {
        const first = await customer();
        const second = await customer();
        const row = await product(3);
        const firstItem = await cart(first.id, row.id);
        const secondItem = await cart(second.id, row.id);
        const responses = await Promise.all([checkout(first.token, [firstItem]), checkout(second.token, [secondItem])]);
        expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
        expect(await stock(row.id)).toBe(1);
        const winner = responses[0].status === 201 ? first : second;
        const loser = winner === first ? second : first;
        expect(await prisma.cartItem.count({ where: { userId: winner.id } })).toBe(0);
        expect(await prisma.cartItem.count({ where: { userId: loser.id } })).toBe(1);
        expect(await prisma.inventoryMovement.count({ where: { productId: row.id } })).toBe(1);
    });

    it("isolates order history and individual reads, with deterministic pagination", async () => {
        const owner = await customer();
        const other = await customer();
        const ids: string[] = [];
        for (let index = 0; index < 3; index++) {
            const row = await product();
            const item = await cart(owner.id, row.id);
            const result = await checkout(owner.token, [item]).expect(201);
            ids.push(result.body.data.id);
        }
        await request(app).get(`/api/orders/${ids[0]}`).set("Authorization", `Bearer ${other.token}`).expect(404);
        const empty = await request(app).get("/api/orders").set("Authorization", `Bearer ${other.token}`).expect(200);
        expect(empty.body.data).toEqual([]);
        const first = await request(app).get("/api/orders?pageSize=2").set("Authorization", `Bearer ${owner.token}`).expect(200);
        const second = await request(app).get("/api/orders?pageSize=2&page=2").set("Authorization", `Bearer ${owner.token}`).expect(200);
        expect(first.body.pagination).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
        expect(new Set([...first.body.data, ...second.body.data].map(order => order.id)).size).toBe(3);
        expect(first.body.data.every((order: { totalMinor: unknown }) => typeof order.totalMinor === "string")).toBe(true);
    });

    it("rejects unauthorized access and strict validation failures", async () => {
        const admin = await customer("ADMIN");
        const user = await customer();
        const row = await product();
        const item = await cart(user.id, row.id);
        for (const token of [undefined, admin.token]) {
            for (const operation of [
                request(app).post("/api/orders/checkout").send({ expectedItems: [item] }),
                request(app).get("/api/orders"), request(app).get(`/api/orders/${randomUUID()}`)
            ]) {
                if (token) operation.set("Authorization", `Bearer ${token}`);
                await operation.expect(token ? 403 : 401);
            }
        }
        for (const items of [
            [], Array.from({ length: 101 }, () => ({ ...item, productId: randomUUID() })),
            [item, { ...item, productId: item.productId.toUpperCase() }],
            [{ ...item, quantity: 0 }], [{ ...item, quantity: 100 }], [{ ...item, quantity: 1.5 }],
            [{ ...item, unitPriceMinor: 0 }], [{ ...item, unitPriceMinor: 2147483648 }],
            [{ ...item, unitPriceMinor: 1.5 }], [{ ...item, productId: "invalid" }],
            [{ ...item, extra: true }]
        ]) await checkout(user.token, items).expect(400);
        await checkout(user.token, [item], "invalid").expect(400);
        await request(app).post("/api/orders/checkout").set("Authorization", `Bearer ${user.token}`)
            .send({ expectedItems: [item] }).expect(400);
        await request(app).post("/api/orders/checkout").set("Authorization", `Bearer ${user.token}`)
            .set("Idempotency-Key", randomUUID()).send({ expectedItems: [item], userId: admin.id }).expect(400);
        await request(app).get("/api/orders?pageSize=101").set("Authorization", `Bearer ${user.token}`).expect(400);
        await request(app).get("/api/orders/invalid").set("Authorization", `Bearer ${user.token}`).expect(400);
        expect(await stock(row.id)).toBe(10);
        expect(await prisma.cartItem.count({ where: { userId: user.id } })).toBe(1);
    });

    it("makes both cart mutations wait for checkout's user row lock", async () => {
        const user = await customer();
        const row = await product();
        await cart(user.id, row.id);
        for (const method of ["put", "delete"] as const) {
            let pending: Promise<request.Response> | undefined;
            try {
                await prisma.$transaction(async tx => {
                    await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
                    const operation = request(app)[method](`/api/cart/items/${row.id}`)
                        .set("Authorization", `Bearer ${user.token}`);
                    if (method === "put") operation.send({ quantity: 3 });
                    pending = operation.then(response => response);
                    let blocked = false;
                    for (let attempt = 0; attempt < 50 && !blocked; attempt++) {
                        const result = await tx.$queryRaw<{ blocked: boolean }[]>`
                            SELECT EXISTS (
                                SELECT 1 FROM pg_stat_activity
                                WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
                            ) AS blocked
                        `;
                        blocked = result[0].blocked;
                        if (!blocked) await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    expect(blocked).toBe(true);
                });
            } finally {
                if (pending) expect((await pending).status).toBe(204);
            }
        }
        expect(await prisma.cartItem.count({ where: { userId: user.id } })).toBe(0);
        expect(await stock(row.id)).toBe(10);
    });

    it("cancels once under concurrent and repeated requests and attributes restoration", async () => {
        const user = await customer();
        const row = await product();
        const item = await cart(user.id, row.id);
        const placed = await checkout(user.token, [item]).expect(201);
        const id = placed.body.data.id as string;
        const cancel = () => request(app).post(`/api/orders/${id}/cancel`)
            .set("Authorization", `Bearer ${user.token}`);
        const responses = await Promise.all([cancel(), cancel()]);
        expect(responses.map(response => response.status)).toEqual([204, 204]);
        await cancel().expect(204);
        expect(await stock(row.id)).toBe(10);
        expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe("CANCELLED");
        const movements = await prisma.inventoryMovement.findMany({ where: { orderId: id, delta: { gt: 0 } } });
        expect(movements).toHaveLength(1);
        expect(movements[0]).toMatchObject({ actorId: user.id, delta: 2, stockAfter: 10, reason: "Order cancelled" });
    });

    it("enforces cancellation ownership and eligibility", async () => {
        const owner = await customer();
        const other = await customer();
        const admin = await customer("ADMIN");
        const row = await product();
        const item = await cart(owner.id, row.id);
        const placed = await checkout(owner.token, [item]).expect(201);
        const id = placed.body.data.id as string;
        const url = `/api/orders/${id}/cancel`;
        await request(app).post(url).expect(401);
        await request(app).post(url).set("Authorization", `Bearer ${admin.token}`).expect(403);
        await request(app).post(url).set("Authorization", `Bearer ${other.token}`).expect(404);
        await request(app).post(`/api/orders/${randomUUID()}/cancel`)
            .set("Authorization", `Bearer ${owner.token}`).expect(404);
        for (const status of ["PAID", "SHIPPED", "DELIVERED"] as const) {
            await prisma.order.update({ where: { id }, data: { status } });
            await request(app).post(url).set("Authorization", `Bearer ${owner.token}`).expect(409);
            expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe(status);
        }
        expect(await stock(row.id)).toBe(8);
        expect(await prisma.inventoryMovement.count({ where: { orderId: id } })).toBe(1);
    });

    it("expires only overdue pending orders and restores once under competing workers", async () => {
        for (const scenario of ["expired", "future", "paid"] as const) {
            const user = await customer();
            const row = await product();
            const item = await cart(user.id, row.id);
            const placed = await checkout(user.token, [item]).expect(201);
            const id = placed.body.data.id as string;
            await prisma.order.update({
                where: { id }, data: {
                    expiresAt: new Date(Date.now() + (scenario === "future" ? 60_000 : -60_000)),
                    status: scenario === "paid" ? "PAID" : "PENDING_PAYMENT"
                }
            });
            const results = await Promise.all([
                cancelOrder({ orderId: id, mode: "expired" }),
                cancelOrder({ orderId: id, mode: "expired" })
            ]);
            if (scenario === "expired") {
                expect(results.map(result => result.status).sort()).toEqual(["already_cancelled", "cancelled"]);
                expect(await stock(row.id)).toBe(10);
                const movements = await prisma.inventoryMovement.findMany({ where: { orderId: id, delta: { gt: 0 } } });
                expect(movements).toHaveLength(1);
                expect(movements[0]).toMatchObject({ actorId: null, delta: 2, stockAfter: 10, reason: "Order expired" });
            } else {
                expect(results.map(result => result.status)).toEqual(["conflict", "conflict"]);
                expect(await stock(row.id)).toBe(8);
                expect(await prisma.inventoryMovement.count({ where: { orderId: id } })).toBe(1);
            }
        }
    });

    it("rolls back status, earlier stock restorations and movements if later restoration fails", async () => {
        const user = await customer();
        const rows = [await product(), await product()].sort((a, b) => a.id.localeCompare(b.id));
        const items = await Promise.all(rows.map(row => cart(user.id, row.id)));
        const placed = await checkout(user.token, items).expect(201);
        const id = placed.body.data.id as string;
        await prisma.product.update({ where: { id: rows[1].id }, data: { stock: 2147483647 } });
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const response = await request(app).post(`/api/orders/${id}/cancel`)
                .set("Authorization", `Bearer ${user.token}`).expect(500);
            expect(response.body).toEqual({ success: false, message: "Internal server error" });
        } finally {
            log.mockRestore();
        }
        expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING_PAYMENT");
        expect(await stock(rows[0].id)).toBe(8);
        expect(await stock(rows[1].id)).toBe(2147483647);
        expect(await prisma.inventoryMovement.count({ where: { orderId: id, delta: { gt: 0 } } })).toBe(0);
    });

    it("enforces order and item constraints directly in PostgreSQL", async () => {
        const user = await customer();
        const row = await product();
        const item = await cart(user.id, row.id);
        const key = randomUUID();
        const response = await checkout(user.token, [item], key).expect(201);
        const id = response.body.data.id as string;
        await expect(prisma.order.update({ where: { id }, data: { totalMinor: 0n } })).rejects.toThrow("orders_total_positive");
        await expect(prisma.order.update({ where: { id }, data: { currency: "USD" } })).rejects.toThrow("orders_currency_valid");
        const where = { orderId_productId: { orderId: id, productId: row.id } };
        await expect(prisma.orderItem.update({ where, data: { unitPriceMinor: 0 } })).rejects.toThrow("order_items_price_positive");
        for (const quantity of [0, 100]) {
            await expect(prisma.orderItem.update({ where, data: { quantity } })).rejects.toThrow("order_items_quantity_valid");
        }
        await expect(prisma.order.create({
            data: { userId: user.id, idempotencyKey: key, totalMinor: 100n, expiresAt: new Date() }
        })).rejects.toMatchObject({ code: "P2002" });
        await expect(prisma.product.delete({ where: { id: row.id } })).rejects.toMatchObject({ code: "P2003" });
        expect((await prisma.order.findUniqueOrThrow({ where: { id } })).totalMinor).toBe(200n);
    });
});
