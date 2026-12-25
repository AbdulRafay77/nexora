import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { env } from "../../config/env.js";
import { Role } from "../../generated/prisma/enums.js";

const key = Buffer.from(env.JWT_SECRET, "hex");
const lifetimeSeconds = 15 * 60;
const claimsSchema = z.object({
    sub: z.uuid(),
    role: z.enum(Role),
    iat: z.number().int(),
    exp: z.number().int()
}).refine(({ iat, exp }) => exp > iat && exp - iat <= lifetimeSeconds);

export function signAccessToken(user: { id: string; role: Role }) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ role: user.role })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(user.id)
        .setIssuedAt(now)
        .setExpirationTime(now + lifetimeSeconds)
        .sign(key);
}

export async function verifyAccessToken(token: string) {
    const { payload } = await jwtVerify(token, key, {
        algorithms: ["HS256"],
        requiredClaims: ["sub", "iat", "exp", "role"],
        maxTokenAge: lifetimeSeconds
    });
    return claimsSchema.parse(payload);
}
