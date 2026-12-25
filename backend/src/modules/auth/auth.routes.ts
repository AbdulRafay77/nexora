import { Router } from "express";
import { login, me, refresh, register } from "./auth.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";
import cookieParser from "cookie-parser";

const router = Router();

router.post("/refresh", cookieParser(), refresh);
router.post("/register", register);
router.post("/login", login);
router.get("/me", authenticate, me);

export default router;
