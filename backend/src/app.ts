import express from "express";
import { errorHandler } from "./middleware/error.middleware.js";
import { prisma } from "./config/database.js";
import authRoutes from "./modules/auth/auth.routes.js";
import catalogRoutes from "./modules/catalog/catalog.routes.js";
import inventoryRoutes from "./modules/inventory/inventory.routes.js";
import cartRoutes from "./modules/cart/cart.routes.js";
import orderRoutes from "./modules/orders/order.routes.js";

const app = express();

app.use(express.json());
app.use("/api/auth", authRoutes);
app.use("/api", catalogRoutes);
app.use("/api/products", inventoryRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/orders", orderRoutes);

app.get("/api/health", (req, res) => {
    res.status(200).json({
        status: "ok",
        message: "Nexora API is running"
    });
});

app.get("/api/ready", async (req, res) => {
    try {
        await prisma.$queryRaw`SELECT 1`;

        res.status(200).json({
            status: "ready",
            database: "connected"
        });
    } catch (error) {
        res.status(503).json({
            status: "not_ready",
            database: "unavailable"
        });
    }
});

// Handle routes that do not exist
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "Route not found"
    });
});

// Centralized error handling
app.use(errorHandler);

export default app;
