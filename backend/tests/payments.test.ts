import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Replace the provider module before service imports, so the SDK and its credentials are never loaded.
vi.mock("../src/modules/payments/safepay.service.js", () => ({
    createPaymentSession: vi.fn()
}));
import { createPaymentSession } from "../src/modules/payments/safepay.service.js";
import { preparePayment, initiatePayment } from "../src/modules/payments/payment.service.js";
import { prisma } from "../src/config/database.js";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

describe("Payment preparation and initiation", () => {
    const userIds: string[] = [];
    const orderIds: string[] = [];
    const provider = vi.mocked(createPaymentSession);

    beforeAll(async () => {
        const database = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
        expect(database[0]?.name).toBe("nexora_test");
        for (let index = 0; index < 2; index++) {
            const user = await prisma.user.create({
                data: { email: `${randomUUID()}@example.com`, passwordHash: "unused-test-hash" }
            });
            userIds.push(user.id);
        }
    });
    beforeEach(() => {
        provider.mockReset();
        provider.mockRejectedValue(new Error("Unexpected provider call"));
    });
    afterAll(async () => {
        try {
            await prisma.payment.deleteMany({ where: { orderId: { in: orderIds } } });
            await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
            await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        } finally {
            await prisma.$disconnect();
        }
    });
    async function order() {
        const row = await prisma.order.create({
            data: {
                userId: userIds[0], idempotencyKey: randomUUID(),
                totalMinor: 4294968044n, expiresAt: new Date(Date.now() + 600_000)
            }
        });
        orderIds.push(row.id);
        return row;
    }
    const stored = (orderId: string) => prisma.payment.findUniqueOrThrow({ where: { orderId } });
    const session = () => ({ tracker: `test-${randomUUID()}`, state: "TRACKER_STARTED" });

    it("prepares one CREATING payment with the stored order amount without calling Safepay", async () => {
        const row = await order();
        const input = { orderId: row.id, userId: row.userId };
        const first = await preparePayment(input);
        expect(first.status).toBe("created");
        expect(await stored(row.id)).toMatchObject({
            amountMinor: row.totalMinor, currency: "PKR", status: "CREATING", providerTracker: null
        });
        const second = await preparePayment(input);
        expect(second.status).toBe("existing");
        expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
        expect(provider).not.toHaveBeenCalled();
    });

    it("initiates successfully and persists the provider tracker with server-owned amounts", async () => {
        const row = await order();
        const response = session();
        provider.mockResolvedValue(response);
        // Extra runtime properties cannot influence the service's authoritative order amount.
        const input = { orderId: row.id, userId: row.userId, amountMinor: 1n, currency: "USD" };
        const result = await initiatePayment(input);
        expect(result.status).toBe("initiated");
        const payment = await stored(row.id);
        expect(result).toEqual({ status: "initiated", paymentId: payment.id });
        expect(payment).toMatchObject({
            status: "PENDING", providerTracker: response.tracker,
            amountMinor: row.totalMinor, currency: row.currency
        });
        expect(provider).toHaveBeenCalledExactlyOnceWith({ orderId: row.id, amountMinor: row.totalMinor });
        expect((await prisma.order.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("PENDING_PAYMENT");
    });

    it.each(["missing", "unowned", "expired", "cancelled", "paid"] as const)(
        "rejects %s orders in both services without provider calls",
        async scenario => {
            const row = await order();
            if (scenario === "expired") {
                await prisma.order.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
            }
            if (scenario === "cancelled" || scenario === "paid") {
                await prisma.order.update({ where: { id: row.id }, data: { status: scenario === "paid" ? "PAID" : "CANCELLED" } });
            }
            const input = {
                orderId: scenario === "missing" ? randomUUID() : row.id,
                userId: scenario === "unowned" ? userIds[1] : row.userId
            };
            const status = scenario === "missing" || scenario === "unowned" ? "not_found" : "ineligible";
            expect(await preparePayment(input)).toEqual({ status });
            expect(await initiatePayment(input)).toEqual({ status });
            expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(0);
            expect(provider).not.toHaveBeenCalled();
        }
    );

    it("repeated initiation returns the same persisted payment and calls the provider once", async () => {
        const row = await order();
        const input = { orderId: row.id, userId: row.userId };
        provider.mockResolvedValue(session());
        expect((await initiatePayment(input)).status).toBe("initiated");
        const payment = await stored(row.id);
        expect(await initiatePayment(input)).toEqual({ status: "existing", payment });
        expect(await stored(row.id)).toEqual(payment);
        expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
        expect(provider).toHaveBeenCalledTimes(1);
    });

    it("concurrent initiation makes one provider call while the other observes CREATING", async () => {
        const row = await order();
        const input = { orderId: row.id, userId: row.userId };
        const started = deferred<void>();
        const pending = deferred<Awaited<ReturnType<typeof createPaymentSession>>>();
        provider.mockImplementation(() => { started.resolve(); return pending.promise; });
        const first = initiatePayment(input);
        try {
            await started.promise;
            const second = await initiatePayment(input);
            expect(second).toMatchObject({ status: "existing", payment: { status: "CREATING" } });
            expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
            expect(provider).toHaveBeenCalledTimes(1);
        } finally {
            pending.resolve(session());
            expect((await first).status).toBe("initiated");
        }
        expect((await stored(row.id)).status).toBe("PENDING");
    });

    it("marks timeouts REQUIRES_REVIEW and does not retry an uncertain request", async () => {
        const row = await order();
        const input = { orderId: row.id, userId: row.userId };
        provider.mockRejectedValue(Object.assign(new Error("Provider timed out"), { code: "ETIMEDOUT" }));
        expect(await initiatePayment(input)).toEqual({ status: "review_required" });
        const payment = await stored(row.id);
        expect(payment).toMatchObject({ status: "REQUIRES_REVIEW", providerTracker: null, amountMinor: row.totalMinor });
        expect(await initiatePayment(input)).toEqual({ status: "existing", payment });
        expect(await stored(row.id)).toEqual(payment);
        expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
        expect(provider).toHaveBeenCalledTimes(1);
    });

    it.each(["CREATING", "REQUIRES_REVIEW"] as const)("does not reissue an existing %s payment", async status => {
        const row = await order();
        const payment = await prisma.payment.create({
            data: { orderId: row.id, amountMinor: row.totalMinor, status }
        });
        expect(await initiatePayment({ orderId: row.id, userId: row.userId })).toEqual({ status: "existing", payment });
        expect(await stored(row.id)).toEqual(payment);
        expect(provider).not.toHaveBeenCalled();
    });

    it.each(["success", "timeout"] as const)("preserves a concurrent SUCCEEDED transition after provider %s", async outcome => {
        const row = await order();
        const started = deferred<void>();
        const pending = deferred<Awaited<ReturnType<typeof createPaymentSession>>>();
        provider.mockImplementation(() => { started.resolve(); return pending.promise; });
        const initiation = initiatePayment({ orderId: row.id, userId: row.userId });
        let confirmed;
        try {
            await started.promise;
            confirmed = await prisma.payment.update({
                where: { orderId: row.id },
                data: { status: "SUCCEEDED", confirmedAt: new Date(), providerTracker: session().tracker }
            });
        } finally {
            if (outcome === "success") pending.resolve(session());
            else pending.reject(new Error("Provider timed out"));
            expect(await initiation).toEqual({ status: "review_required" });
        }
        expect(await stored(row.id)).toEqual(confirmed);
        expect(provider).toHaveBeenCalledTimes(1);
        expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
    });
});
