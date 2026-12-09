import { prisma } from "../../config/database.js";
import { hashPassword } from "../../utils/password.js";
import type { RegisterInput } from "./auth.validation.js";

export async function registerUser(input: RegisterInput) {
    const passwordHash = await hashPassword(input.password);

    const user = await prisma.user.create({
        data: {
            email: input.email,
            passwordHash,
            role: "CUSTOMER"
        },
        select: {
            id: true,
            email: true,
            role: true,
            createdAt: true
        }
    });

    return user;
}