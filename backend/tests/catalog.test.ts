import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { signAccessToken } from "../src/modules/auth/access-token.js";

describe("Catalog", () => {
    const suffix = randomUUID();
    const userIds: string[] = [];
    const categoryIds: string[] = [];
    let admin: string;
    let customer: string;
    let productId: string;
    const payload = () => ({
        categoryId: categoryIds[0], sku: `sku-${suffix}`,
        name: "Test catalog item", description: "Distinctive description",
        priceMinor: 12500, stock: 3, imageUrl: "https://example.com/item.jpg"
    });

    beforeAll(async () => {
        const database = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
        expect(database[0]?.name).toBe("nexora_test");
        for (const role of ["ADMIN", "CUSTOMER"] as const) {
            const user = await prisma.user.create({
                data: { email: `${role}-${suffix}@example.com`, passwordHash: "unused-test-hash", role }
            });
            userIds.push(user.id);
            const token = await signAccessToken(user);
            if (role === "ADMIN") admin = token;
            else customer = token;
        }
        for (let index = 0; index < 2; index++) {
            const category = await prisma.category.create({
                data: { name: "Test category", slug: `test-${suffix}-${index}` }
            });
            categoryIds.push(category.id);
        }
        const response = await request(app).post("/api/products")
            .set("Authorization", `Bearer ${admin}`).send(payload()).expect(201);
        productId = response.body.data.id;
    });

    afterAll(async () => {
        try {
            await prisma.product.deleteMany({ where: { categoryId: { in: categoryIds } } });
            await prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
            await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        } finally {
            await prisma.$disconnect();
        }
    });

    it("lists categories publicly and normalizes unique category slugs", async () => {
        const response = await request(app).post("/api/categories").set("Authorization", `Bearer ${admin}`)
            .send({ name: "  Audio  ", slug: `  AUDIO & Gear ${suffix}  ` }).expect(201);
        categoryIds.push(response.body.data.id);
        expect(response.body.data.name).toBe("Audio");
        expect(response.body.data.slug).toBe(`audio-gear-${suffix}`);
        await request(app).post("/api/categories").set("Authorization", `Bearer ${admin}`)
            .send({ name: "Duplicate", slug: `audio-gear-${suffix}` }).expect(409);
        const listing = await request(app).get("/api/categories").expect(200);
        expect(listing.body.data.some((row: { id: string }) => row.id === response.body.data.id)).toBe(true);
    });

    it("protects every administrative route", async () => {
        for (const token of [undefined, customer]) {
            const status = token ? 403 : 401;
            const requests = [
                request(app).post("/api/categories").send({ name: "Denied", slug: "denied" }),
                request(app).post("/api/products").send(payload()),
                request(app).patch(`/api/products/${productId}`).send({ name: "Denied" }),
                request(app).delete(`/api/products/${productId}`),
                request(app).get("/api/admin/products")
            ];
            for (const operation of requests) {
                if (token) operation.set("Authorization", `Bearer ${token}`);
                await operation.expect(status);
            }
        }
        await request(app).get("/api/admin/products").set("Authorization", `Bearer ${admin}`).expect(200);
    });

    it("normalizes SKU and rejects duplicate SKU on creation and updates", async () => {
        const response = await request(app).get(`/api/products/${productId}`).expect(200);
        expect(response.body.data.sku).toBe(payload().sku.toUpperCase());
        await request(app).post("/api/products").set("Authorization", `Bearer ${admin}`)
            .send({ ...payload(), sku: `  ${payload().sku.toLowerCase()}  ` }).expect(409);
        const other = await request(app).post("/api/products").set("Authorization", `Bearer ${admin}`)
            .send({ ...payload(), sku: `other-${suffix}`, stock: 0 }).expect(201);
        await request(app).patch(`/api/products/${other.body.data.id}`).set("Authorization", `Bearer ${admin}`)
            .send({ sku: payload().sku }).expect(409);
    });

    it("archives without deletion and allows administrator reactivation", async () => {
        await request(app).delete(`/api/products/${productId}`).set("Authorization", `Bearer ${admin}`).expect(204);
        expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).isActive).toBe(false);
        await request(app).get(`/api/products/${productId}`).expect(404);
        const publicList = await request(app).get("/api/products").query({ categoryId: categoryIds[0] }).expect(200);
        expect(publicList.body.data.some((row: { id: string }) => row.id === productId)).toBe(false);
        const adminList = await request(app).get("/api/admin/products").set("Authorization", `Bearer ${admin}`)
            .query({ categoryId: categoryIds[0] }).expect(200);
        expect(adminList.body.data.some((row: { id: string }) => row.id === productId)).toBe(true);
        await request(app).patch(`/api/products/${productId}`).set("Authorization", `Bearer ${admin}`)
            .send({ isActive: true, name: "Reactivated item", imageUrl: null }).expect(200);
        const restored = await request(app).get(`/api/products/${productId}`).expect(200);
        expect(restored.body.data.stock).toBe(3);
        expect(restored.body.data.name).toBe("Reactivated item");
    });

    it("filters and searches all three fields case-insensitively with stable pagination", async () => {
        const where = { categoryId: categoryIds[0] };
        for (const search of ["REACTIVATED", "DISTINCTIVE", payload().sku.toLowerCase()]) {
            const result = await request(app).get("/api/products").query({ ...where, search }).expect(200);
            expect(result.body.data.some((row: { id: string }) => row.id === productId)).toBe(true);
        }
        const empty = await request(app).get("/api/products").query({ categoryId: categoryIds[1] }).expect(200);
        expect(empty.body.data).toEqual([]);
        const first = await request(app).get("/api/products").query({ ...where, pageSize: 1 }).expect(200);
        const second = await request(app).get("/api/products").query({ ...where, pageSize: 1, page: 2 }).expect(200);
        expect(first.body.pagination).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 });
        expect(first.body.data[0].id).not.toBe(second.body.data[0].id);
        const repeat = await request(app).get("/api/products").query({ ...where, pageSize: 1 }).expect(200);
        expect(repeat.body.data).toEqual(first.body.data);
        const defaults = await request(app).get("/api/products").query(where).expect(200);
        expect(defaults.body.pagination.pageSize).toBe(20);
    });

    it("rejects missing records and invalid fields without changing stock", async () => {
        for (const patch of [
            { stock: 10 }, {}, { priceMinor: 0 }, { priceMinor: -1 }, { priceMinor: 1.5 },
            { priceMinor: 2147483648 }, { name: " " }, { name: "x".repeat(201) },
            { description: "x".repeat(5001) }, { imageUrl: "javascript:alert(1)" },
            { categoryId: "bad-id" }, { sku: "bad sku" }, { sku: "x".repeat(65) }, { extra: true }
        ]) {
            await request(app).patch(`/api/products/${productId}`).set("Authorization", `Bearer ${admin}`)
                .send(patch).expect(400);
        }
        await request(app).post("/api/products").set("Authorization", `Bearer ${admin}`)
            .send({ ...payload(), stock: -1 }).expect(400);
        for (const body of [{ name: "", slug: "valid" }, { name: "ok", slug: "!!!" }, { name: "ok", slug: "ok", extra: 1 }]) {
            await request(app).post("/api/categories").set("Authorization", `Bearer ${admin}`).send(body).expect(400);
        }
        for (const query of [{ page: "0" }, { page: "1.5" }, { pageSize: "101" }, { categoryId: "bad" }, { extra: "1" }]) {
            await request(app).get("/api/products").query(query).expect(400);
        }
        await request(app).get("/api/products/invalid").expect(400);
        await request(app).get(`/api/products/${randomUUID()}`).expect(404);
        await request(app).patch(`/api/products/${randomUUID()}`).set("Authorization", `Bearer ${admin}`)
            .send({ name: "Missing" }).expect(404);
        await request(app).post("/api/products").set("Authorization", `Bearer ${admin}`)
            .send({ ...payload(), categoryId: randomUUID() }).expect(404);
        await request(app).patch(`/api/products/${productId}`).set("Authorization", `Bearer ${admin}`)
            .send({ categoryId: randomUUID() }).expect(404);
        expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock).toBe(3);
    });

    it("enforces price, stock and category constraints directly in PostgreSQL", async () => {
        for (const data of [{ stock: -1 }, { priceMinor: 0 }, { priceMinor: -1 }]) {
            const constraint = "stock" in data ? "products_stock_nonnegative" : "products_price_positive";
            await expect(prisma.product.update({ where: { id: productId }, data })).rejects.toThrow(constraint);
        }
        await expect(prisma.category.delete({ where: { id: categoryIds[0] } })).rejects.toMatchObject({ code: "P2003" });
        const stored = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
        expect(stored.stock).toBe(3);
        expect(stored.priceMinor).toBe(12500);
    });
});
