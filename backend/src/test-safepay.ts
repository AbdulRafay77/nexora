import { randomUUID } from "node:crypto";
import { createPaymentSession } from "./modules/payments/safepay.service.js";

async function testPayment() {
    try {
        const result = await createPaymentSession({
            orderId: randomUUID(),
            amountMinor: 100000n
        });

        console.log("Payment session created!");
        console.log("State:", result.state);
        console.log("Tracker received:", Boolean(result.tracker));

    } catch (error) {
        console.error("Payment session failed");

        if (error instanceof Error) {
            console.error("Error type:", error.name);

            if ("status" in error) {
                console.error("HTTP status:", error.status);
            }
        }

        process.exitCode = 1;
    }
}

testPayment();