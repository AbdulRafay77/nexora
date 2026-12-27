import { z } from "zod";

export const idSchema = z.uuid().toLowerCase();
export const categorySchema = z.strictObject({
    name: z.string().trim().min(1).max(100),
    slug: z.string().trim().max(200).transform(value => value
        .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""))
        .pipe(z.string().min(1).max(100))
});

export const productSchema = z.strictObject({
    categoryId: idSchema,
    sku: z.string().trim().toUpperCase().min(1).max(64).regex(/^[A-Z0-9_-]+$/),
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(5000),
    priceMinor: z.number().int().positive().max(2147483647),
    stock: z.number().int().min(0).max(2147483647).default(0),
    imageUrl: z.url({ protocol: /^https?$/ }).max(2048).nullable().optional(),
    isActive: z.boolean().optional()
});
export const updateProductSchema = productSchema.omit({ stock: true }).partial()
    .refine(value => Object.keys(value).length > 0, "At least one field is required");

const positiveQueryInteger = z.string().regex(/^[1-9]\d*$/).transform(Number);
export const listSchema = z.strictObject({
    page: positiveQueryInteger.pipe(z.number().int().max(21474836)).default(1),
    pageSize: positiveQueryInteger.pipe(z.number().int().max(100)).default(20),
    search: z.string().trim().min(1).max(200).optional(),
    categoryId: idSchema.optional()
});
