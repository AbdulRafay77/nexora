import { prisma } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { z } from "zod";
import type { listSchema } from "./catalog.validation.js";

export async function listProducts(query: z.infer<typeof listSchema>, includeInactive: boolean) {
    const where: Prisma.ProductWhereInput = {
        ...(includeInactive ? {} : { isActive: true }),
        categoryId: query.categoryId
    };
    if (query.search) {
        // Escape SQL LIKE wildcards so search terms are interpreted literally.
        const contains = query.search.replace(/[\\%_]/g, "\\$&");
        where.OR = ["name", "description", "sku"].map(field => ({
            [field]: { contains, mode: "insensitive" }
        }));
    }
    const [total, products] = await prisma.$transaction([
        prisma.product.count({ where }),
        prisma.product.findMany({
            where, orderBy: [{ createdAt: "desc" }, { id: "asc" }],
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize
        })
    ], { isolationLevel: "RepeatableRead" });
    return {
        success: true, data: products,
        pagination: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) }
    };
}
