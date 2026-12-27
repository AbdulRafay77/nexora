import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware.js";
import { requireRole } from "../../middleware/role.middleware.js";
import { get, put, remove } from "./cart.controller.js";

const router = Router();
router.use(authenticate, requireRole("CUSTOMER"));
router.get("/", get);
router.put("/items/:productId", put);
router.delete("/items/:productId", remove);
export default router;
