import { prisma } from "../../config/database.js";
import { cancelOrder } from "./order.service.js";

export async function expireOrders() {
    const orders = await prisma.order.findMany({
        where: { status: "PENDING_PAYMENT", expiresAt: { lte: new Date() } },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        take: 100,
        select: { id: true }
    });
    for (const order of orders) {
        try {
            await cancelOrder({ orderId: order.id, mode: "expired" });
        } catch {
            // Continue the batch; failed transactions remain eligible for a later retry.
            console.error("Order expiration failed");
        }
    }
}
