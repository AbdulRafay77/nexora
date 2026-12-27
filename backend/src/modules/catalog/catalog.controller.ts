import type { Request, Response } from "express";
import { prisma } from "../../config/database.js";
import { categorySchema, productSchema, updateProductSchema, idSchema, listSchema } from "./catalog.validation.js";
import { listProducts } from "./catalog.service.js";

export async function categories(_req: Request, res: Response) {
    res.json({ success: true, data: await prisma.category.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] }) });
}

export async function createCategory(req: Request, res: Response) {
    const data = categorySchema.parse(req.body);
    res.status(201).json({ success: true, data: await prisma.category.create({ data }) });
}

export async function products(req: Request, res: Response) {
    res.json(await listProducts(listSchema.parse(req.query), false));
}

export async function adminProducts(req: Request, res: Response) {
    res.json(await listProducts(listSchema.parse(req.query), true));
}

export async function product(req: Request, res: Response) {
    const id = idSchema.parse(req.params.id);
    const data = await prisma.product.findFirst({ where: { id, isActive: true } });
    if (!data) {
        res.status(404).json({ success: false, message: "Product not found" });
        return;
    }
    res.json({ success: true, data });
}

export async function createProduct(req: Request, res: Response) {
    const data = productSchema.parse(req.body);
    const category = await prisma.category.findUnique({ where: { id: data.categoryId }, select: { id: true } });
    if (!category) {
        res.status(404).json({ success: false, message: "Category not found" });
        return;
    }
    res.status(201).json({ success: true, data: await prisma.product.create({ data }) });
}

export async function updateProduct(req: Request, res: Response) {
    const id = idSchema.parse(req.params.id);
    const data = updateProductSchema.parse(req.body);
    if (data.categoryId) {
        const category = await prisma.category.findUnique({ where: { id: data.categoryId }, select: { id: true } });
        if (!category) {
            res.status(404).json({ success: false, message: "Category not found" });
            return;
        }
    }
    res.json({ success: true, data: await prisma.product.update({ where: { id }, data }) });
}

export async function archiveProduct(req: Request, res: Response) {
    const id = idSchema.parse(req.params.id);
    await prisma.product.update({ where: { id }, data: { isActive: false } });
    res.status(204).end();
}
