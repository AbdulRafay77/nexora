import { prisma } from "../../config/database.js";
import { hashPassword, verifyPassword } from "../../utils/password.js";
import type { LoginInput, RegisterInput } from "./auth.validation.js";
import { signAccessToken } from "./access-token.js";
import { createSession } from "./session.service.js";

const profileSelect = { id: true, email: true, role: true, createdAt: true } as const;
// Matches the work factor in hashPassword so unknown accounts also pay the bcrypt cost.
const dummyHash = "$2b$12$9fqlnnzstvCn2x8qi3/mr.rcu/7uo9KJEMXsUkkiXLeAcVR56CM/y";

export async function registerUser(input: RegisterInput) {
    const passwordHash = await hashPassword(input.password);

    const user = await prisma.user.create({
        data: {
            email: input.email,
            passwordHash,
            role: "CUSTOMER"
        },
        select: profileSelect
    });

    return user;
}

export async function loginUser(input: LoginInput) {
    const user = await prisma.user.findUnique({
        where: { email: input.email },
        select: {
            id: true,
            role: true,
            passwordHash: true
        }
    });

    const valid = await verifyPassword(
        input.password,
        user?.passwordHash ?? dummyHash
    );

    if (!user || !valid) return null;

    const accessToken = await signAccessToken(user);
    const session = await createSession(user.id);

    return {
        accessToken,
        ...session
    };
}

export function getProfile(id: string) {
    return prisma.user.findUnique({ where: { id }, select: profileSelect });
}
