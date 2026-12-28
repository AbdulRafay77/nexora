import { z } from "zod";
import { createSafepayClient } from "../../config/safepay.js";
import { env } from "../../config/env.js";

interface PaymentSessionInput {
    orderId: string;
    amountMinor: bigint;
}

const trackerSchema = z.object({
    data: z.object({
        tracker: z.object({
            token: z.string().min(1),
            environment: z.literal("sandbox"),
            state: z.string().min(1)
        })
    })
});

export async function createPaymentSession(
    input: PaymentSessionInput
) {
    const { orderId, amountMinor } = input;

    if (!env.SAFEPAY_API_KEY) {
        throw new Error("Safepay API key is missing");
    }

    if (
        amountMinor <= 0n ||
        amountMinor > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
        throw new Error("Invalid payment amount");
    }

    const safepay = createSafepayClient();

    const response = await safepay.payments.session.setup({
        merchant_api_key: env.SAFEPAY_API_KEY,
        intent: "CYBERSOURCE",
        mode: "payment",
        entry_mode: "raw",
        currency: "PKR",
        amount: Number(amountMinor),
        metadata: {
            source: "hosted",
            order_id: orderId
        },
        include_fees: false
    });

    const result = trackerSchema.parse(response);

    return {
        tracker: result.data.tracker.token,
        state: result.data.tracker.state
    };
}