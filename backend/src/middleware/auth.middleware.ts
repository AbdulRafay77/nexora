import type { RequestHandler } from "express";
import { verifyAccessToken } from "../modules/auth/access-token.js";

export const authenticate: RequestHandler = async (req, res, next) => {
    const match = /^Bearer +([^\s,]+)$/i.exec(req.get("Authorization") ?? "");
    const claims = match && await verifyAccessToken(match[1]).catch(() => null);
    if (!claims) {
        res.status(401).set("WWW-Authenticate", "Bearer").json({ success: false, message: "Unauthorized" });
        return;
    }
    res.locals.auth = claims;
    next();
};
