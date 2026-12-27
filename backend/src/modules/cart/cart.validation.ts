import { z } from "zod";

export const quantitySchema = z.strictObject({
    quantity: z.number().int().min(1).max(99)
});
