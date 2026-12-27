import type { Request, Response } from "express";
import { idSchema } from "../catalog/catalog.validation.js";
import { quantitySchema } from "./cart.validation.js";
import { getCart, setQuantity, removeItem } from "./cart.service.js";

export async function get(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json({ success: true, data: await getCart(res.locals.auth.sub) });
}

export async function put(req: Request, res: Response) {
    const productId = idSchema.parse(req.params.productId);
    const { quantity } = quantitySchema.parse(req.body);
    const result = await setQuantity(res.locals.auth.sub, productId, quantity);
    if (result === "not_found") {
        res.status(404).json({ success: false, message: "Product not found" });
        return;
    }
    if (result === "unavailable") {
        res.status(409).json({ success: false, message: "Product unavailable or insufficient stock" });
        return;
    }
    res.set("Cache-Control", "no-store").status(204).end();
}

export async function remove(req: Request, res: Response) {
    const productId = idSchema.parse(req.params.productId);
    await removeItem(res.locals.auth.sub, productId);
    res.status(204).end();
}
