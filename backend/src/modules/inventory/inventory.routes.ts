import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware.js";
import { requireRole } from "../../middleware/role.middleware.js";
import { adjust, history } from "./inventory.controller.js";

const router = Router();
router.use(authenticate, requireRole("ADMIN"));
router.post("/:id/stock-adjustments", adjust);
router.get("/:id/inventory-movements", history);
export default router;
