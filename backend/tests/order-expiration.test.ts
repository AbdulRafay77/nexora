import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/config/database.js", () => ({ prisma: { order: { findMany: vi.fn() } } }));
vi.mock("../src/modules/orders/order.service.js", () => ({ cancelOrder: vi.fn() }));
import { prisma } from "../src/config/database.js";
import { cancelOrder } from "../src/modules/orders/order.service.js";
import { expireOrders } from "../src/modules/orders/order-expiration.service.js";
import { startExpirationWorker, stopExpirationWorker } from "../src/modules/orders/order-expiration.worker.js";

afterEach(() => {
    stopExpirationWorker();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
});

it("selects up to 100 expired pending orders and continues after individual failures", async () => {
    vi.mocked(prisma.order.findMany).mockResolvedValue([{ id: "first" }, { id: "second" }] as never);
    vi.mocked(cancelOrder).mockRejectedValueOnce(new Error("private failure")).mockResolvedValueOnce({ status: "cancelled" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expireOrders();
    expect(prisma.order.findMany).toHaveBeenCalledWith({
        where: { status: "PENDING_PAYMENT", expiresAt: { lte: expect.any(Date) } },
        take: 100, select: { id: true }, orderBy: [{ expiresAt: "asc" }, { id: "asc" }]
    });
    expect(cancelOrder).toHaveBeenNthCalledWith(1, { orderId: "first", mode: "expired" });
    expect(cancelOrder).toHaveBeenNthCalledWith(2, { orderId: "second", mode: "expired" });
    expect(log).toHaveBeenCalledExactlyOnceWith("Order expiration failed");
});

it("runs every minute, avoids overlap, recovers from failures and stops", async () => {
    vi.useFakeTimers();
    let rejectBatch!: (error: Error) => void;
    vi.mocked(prisma.order.findMany).mockImplementationOnce(() =>
        new Promise((_resolve, reject) => { rejectBatch = reject; }) as never
    ).mockResolvedValue([]);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    startExpirationWorker();
    startExpirationWorker();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(prisma.order.findMany).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(prisma.order.findMany).toHaveBeenCalledTimes(1);
    rejectBatch(new Error("private connection details"));
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toHaveBeenCalledExactlyOnceWith("Order expiration batch failed");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(prisma.order.findMany).toHaveBeenCalledTimes(2);
    stopExpirationWorker();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(prisma.order.findMany).toHaveBeenCalledTimes(2);
});
