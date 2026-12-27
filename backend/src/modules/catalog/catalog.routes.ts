import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware.js";
import { requireRole } from "../../middleware/role.middleware.js";
import * as controller from "./catalog.controller.js";

const router = Router();
const admin = [authenticate, requireRole("ADMIN")];
router.get("/categories", controller.categories);
router.post("/categories", ...admin, controller.createCategory);
router.get("/products", controller.products);
router.get("/products/:id", controller.product);
router.get("/admin/products", ...admin, controller.adminProducts);
router.post("/products", ...admin, controller.createProduct);
router.patch("/products/:id", ...admin, controller.updateProduct);
router.delete("/products/:id", ...admin, controller.archiveProduct);
export default router;
