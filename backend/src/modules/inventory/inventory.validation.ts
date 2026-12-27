import { z } from "zod";
import { listSchema } from "../catalog/catalog.validation.js";
import { MAX_ADJUSTMENT } from "./inventory.service.js";

export const adjustmentSchema = z.strictObject({
    delta: z.number().int().min(-MAX_ADJUSTMENT).max(MAX_ADJUSTMENT)
        .refine(value => value !== 0, "Delta must be nonzero"),
    reason: z.string().trim().min(3).max(200)
});
export const historySchema = listSchema.pick({ page: true, pageSize: true });
