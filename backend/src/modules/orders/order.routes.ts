import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware.js";
import { requireRole } from "../../middleware/role.middleware.js";
import { create, list, get, cancel } from "./order.controller.js";

const router = Router();
router.use(authenticate, requireRole("CUSTOMER"));
router.post("/checkout", create);
router.post("/:id/cancel", cancel);
router.get("/", list);
router.get("/:id", get);
export default router;
