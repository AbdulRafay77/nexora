import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { signAccessToken } from "../src/modules/auth/access-token.js";
import { adjustStock } from "../src/modules/inventory/inventory.service.js";

describe("Inventory", () => {
    const userIds: string[] = [];
    const productIds: string[] = [];
    let categoryId: string | undefined;
    let admin: string;
    let customer: string;

    beforeAll(async () => {
        const result = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
        expect(result[0]?.name).toBe("nexora_test");
        for (const role of ["ADMIN", "CUSTOMER"] as const) {
            const user = await prisma.user.create({
                data: { email: `${randomUUID()}@example.com`, passwordHash: "unused-test-hash", role }
            });
            userIds.push(user.id);
            const token = await signAccessToken(user);
            if (role === "ADMIN") admin = token;
            else customer = token;
        }
        const category = await prisma.category.create({ data: { name: "Inventory test", slug: randomUUID() } });
        categoryId = category.id;
    });

    afterAll(async () => {
        try {
            await prisma.inventoryMovement.deleteMany({ where: { productId: { in: productIds } } });
            await prisma.product.deleteMany({ where: { id: { in: productIds } } });
            if (categoryId) await prisma.category.delete({ where: { id: categoryId } });
            await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        } finally {
            await prisma.$disconnect();
        }
    });

    async function product(stock = 5, isActive = true) {
        const row = await prisma.product.create({
            data: { categoryId: categoryId!, sku: randomUUID(), name: "Inventory fixture",
                description: "Test product", priceMinor: 100, stock, isActive }
        });
        productIds.push(row.id);
        return row;
    }
    const adjust = (id: string, delta: number) => request(app).post(`/api/products/${id}/stock-adjustments`)
        .set("Authorization", `Bearer ${admin}`).send({ delta, reason: "  Stock correction  " });
    const history = (id: string) => request(app).get(`/api/products/${id}/inventory-movements`)
        .set("Authorization", `Bearer ${admin}`);
    const stored = (id: string) => prisma.product.findUniqueOrThrow({
        where: { id }, include: { inventoryMovements: true }
    });

    it("requires administrator access on both endpoints", async () => {
        const row = await product();
        for (const token of [undefined, customer]) {
            const operations = [
                request(app).post(`/api/products/${row.id}/stock-adjustments`).send({ delta: 1, reason: "Restock" }),
                request(app).get(`/api/products/${row.id}/inventory-movements`)
            ];
            for (const operation of operations) {
                if (token) operation.set("Authorization", `Bearer ${token}`);
                await operation.expect(token ? 403 : 401);
            }
        }
        expect((await stored(row.id)).stock).toBe(5);
        expect((await stored(row.id)).inventoryMovements).toHaveLength(0);
    });

    it("restocks and reduces archived products with authenticated actor attribution", async () => {
        const row = await product(5, false);
        const added = await adjust(row.id, 4).expect(201);
        expect(added.body.data.stock).toBe(9);
        const reduced = await adjust(row.id, -9).expect(201);
        expect(reduced.body.data.stock).toBe(0);
        const state = await stored(row.id);
        expect(state.stock).toBe(0);
        expect(state.inventoryMovements).toHaveLength(2);
        for (const movement of state.inventoryMovements) {
            expect(movement.actorId).toBe(userIds[0]);
            expect(movement.reason).toBe("Stock correction");
        }
        expect(state.inventoryMovements.map(m => [m.delta, m.stockAfter]).sort())
            .toEqual([[-9, 0], [4, 9]].sort());
        await request(app).get(`/api/products/${row.id}`).expect(404);
    });

    it("rejects insufficient stock and overflow without recording movements", async () => {
        for (const [stock, delta] of [[2, -3], [2147483647, 1]]) {
            const row = await product(stock);
            await adjust(row.id, delta).expect(409);
            const state = await stored(row.id);
            expect(state.stock).toBe(stock);
            expect(state.inventoryMovements).toHaveLength(0);
        }
    });

    it("validates input strictly and reports missing products", async () => {
        const row = await product();
        for (const body of [
            { delta: 0, reason: "Invalid" }, { delta: 1.5, reason: "Invalid" },
            { delta: 1000001, reason: "Invalid" }, { delta: -1000001, reason: "Invalid" },
            { delta: "1", reason: "Invalid" }, { delta: 1, reason: "  x " },
            { delta: 1, reason: "x".repeat(201) }, { delta: 1 },
            { delta: 1, reason: "Spoofed", actorId: userIds[1] }
        ]) {
            await request(app).post(`/api/products/${row.id}/stock-adjustments`)
                .set("Authorization", `Bearer ${admin}`).send(body).expect(400);
        }
        await adjust("invalid", 1).expect(400);
        await history("invalid").expect(400);
        await adjust(randomUUID(), 1).expect(404);
        await history(randomUUID()).expect(404);
        expect((await stored(row.id)).stock).toBe(5);
        expect((await stored(row.id)).inventoryMovements).toHaveLength(0);
    });

    it("allows only one of two competing reductions", async () => {
        const row = await product(5);
        const responses = await Promise.all([adjust(row.id, -4), adjust(row.id, -4)]);
        expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
        const state = await stored(row.id);
        expect(state.stock).toBe(1);
        expect(state.inventoryMovements).toHaveLength(1);
        expect(state.inventoryMovements[0].stockAfter).toBe(1);
    });

    it("preserves both concurrent additions and their movement balances", async () => {
        const row = await product(0);
        const responses = await Promise.all([adjust(row.id, 3), adjust(row.id, 3)]);
        expect(responses.map(r => r.status)).toEqual([201, 201]);
        const state = await stored(row.id);
        expect(state.stock).toBe(6);
        expect(state.inventoryMovements.map(m => m.stockAfter).sort()).toEqual([3, 6]);
    });

    it("rolls back the stock update when movement creation fails", async () => {
        const row = await product();
        // A nonexistent actor fails the movement FK after the stock update in the real transaction.
        await expect(adjustStock({ productId: row.id, actorId: randomUUID(), delta: 3, reason: "Rollback test" }))
            .rejects.toMatchObject({ code: "P2003" });
        const state = await stored(row.id);
        expect(state.stock).toBe(5);
        expect(state.inventoryMovements).toHaveLength(0);
    });

    it("enforces inventory CHECK constraints directly in PostgreSQL", async () => {
        const row = await product();
        const data = { productId: row.id, actorId: userIds[0], delta: 1, stockAfter: 5, reason: "Constraint test" };
        await expect(prisma.inventoryMovement.create({ data: { ...data, delta: 0 } }))
            .rejects.toThrow("inventory_delta_nonzero");
        await expect(prisma.inventoryMovement.create({ data: { ...data, stockAfter: -1 } }))
            .rejects.toThrow("inventory_stock_nonnegative");
        await expect(prisma.product.update({ where: { id: row.id }, data: { stock: -1 } }))
            .rejects.toThrow("products_stock_nonnegative");
        expect((await stored(row.id)).inventoryMovements).toHaveLength(0);
    });

    it("paginates only the requested product movements deterministically", async () => {
        const row = await product();
        const other = await product();
        await adjust(other.id, 1).expect(201);
        for (let index = 0; index < 3; index++) await adjust(row.id, 1).expect(201);
        const first = await history(row.id).query({ pageSize: 2 }).expect(200);
        const second = await history(row.id).query({ pageSize: 2, page: 2 }).expect(200);
        expect(first.body.pagination).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
        expect(second.body.data).toHaveLength(1);
        const all = [...first.body.data, ...second.body.data];
        expect(new Set(all.map(m => m.id)).size).toBe(3);
        expect(all.every(m => m.productId === row.id)).toBe(true);
        const repeat = await history(row.id).query({ pageSize: 2 }).expect(200);
        expect(repeat.body.data).toEqual(first.body.data);
        expect((await history(row.id).expect(200)).body.pagination.pageSize).toBe(20);
        for (const query of [{ page: 0 }, { pageSize: 101 }, { extra: 1 }]) {
            await history(row.id).query(query).expect(400);
        }
    });
});
