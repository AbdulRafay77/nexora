import { prisma } from "../../config/database.js";
import { createPaymentSession } from "./safepay.service.js";

interface PaymentInput {
    orderId: string;
    userId: string;
}

export async function preparePayment(input: PaymentInput) {
    const { orderId, userId } = input;

    return prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM orders
            WHERE id = ${orderId}::uuid
            AND "userId" = ${userId}::uuid
            FOR UPDATE
        `;

        if (!locked.length) {
            return { status: "not_found" } as const;
        }

        const order = await tx.order.findUniqueOrThrow({
            where: { id: orderId },
            include: { payment: true }
        });

        if (
            order.status !== "PENDING_PAYMENT" ||
            order.expiresAt <= new Date()
        ) {
            return { status: "ineligible" } as const;
        }

        if (order.payment) {
            return {
                status: "existing",
                payment: order.payment
            } as const;
        }

        const payment = await tx.payment.create({
            data: {
                orderId: order.id,
                amountMinor: order.totalMinor,
                currency: order.currency,
                status: "CREATING"
            }
        });

        return {
            status: "created",
            payment
        } as const;

    }, {
        isolationLevel: "ReadCommitted"
    });
}

export async function initiatePayment(input: PaymentInput) {
    const result = await preparePayment(input);

    if (result.status !== "created") {
        return result;
    }

    const payment = result.payment;

    try {
        const session = await createPaymentSession({
            orderId: payment.orderId,
            amountMinor: payment.amountMinor
        });

        const updated = await prisma.payment.updateMany({
            where: {
                id: payment.id,
                status: "CREATING"
            },
            data: {
                providerTracker: session.tracker,
                status: "PENDING"
            }
        });

        if (updated.count === 0) {
            return { status: "review_required" } as const;
        }

        return {
            status: "initiated",
            paymentId: payment.id
        } as const;

    } catch {
        await prisma.payment.updateMany({
            where: {
                id: payment.id,
                status: "CREATING"
            },
            data: {
                status: "REQUIRES_REVIEW"
            }
        });

        return {
            status: "review_required"
        } as const;
    }
}