import { z } from "zod";
import { idSchema, listSchema } from "../catalog/catalog.validation.js";

export const checkoutSchema = z.strictObject({
    expectedItems: z.array(z.strictObject({
        productId: idSchema,
        quantity: z.number().int().min(1).max(99),
        unitPriceMinor: z.number().int().positive().max(2147483647)
    })).min(1).max(100).refine(
        items => new Set(items.map(item => item.productId)).size === items.length,
        "Product IDs must be unique"
    )
});
export const orderHistorySchema = listSchema.pick({ page: true, pageSize: true });
