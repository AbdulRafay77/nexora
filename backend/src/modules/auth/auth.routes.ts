import { Router } from "express";
import { login, logout, me, refresh, register } from "./auth.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";
import cookieParser from "cookie-parser";
import { registrationLimiter, loginLimiter, refreshLimiter } from "../../middleware/rate-limit.middleware.js";

const router = Router();

router.post("/refresh", refreshLimiter, cookieParser(), refresh);
router.post("/register", registrationLimiter, register);
router.post("/login", loginLimiter, login);
router.get("/me", authenticate, me);
router.post("/logout", cookieParser(), logout);

export default router;
