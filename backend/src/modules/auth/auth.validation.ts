import { z } from "zod";

export const registerSchema = z.strictObject({
    email: z.string()
        .trim()
        .toLowerCase()
        .pipe(z.email()),

    password: z.string()
        .min(15, "Password must contain at least 15 characters")
        .refine(
            password => Buffer.byteLength(password, "utf8") <= 72,
            "Password must not exceed 72 bytes"
        )
});

export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.strictObject({
    email: registerSchema.shape.email,
    password: z.string().min(1).refine(
        password => Buffer.byteLength(password, "utf8") <= 72,
        "Password must not exceed 72 bytes"
    )
});

export type LoginInput = z.infer<typeof loginSchema>;
