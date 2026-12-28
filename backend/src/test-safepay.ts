import { createSafepayClient } from "./config/safepay.js";
import { z } from "zod";

const passportSchema = z.object({
    data: z.string().min(1)
});

async function testPassport() {
    try {
        const safepay = createSafepayClient();

        const response =
            await safepay.client.passport.create();

        const result = passportSchema.safeParse(response);

        if (!result.success) {
            console.log("Unexpected response structure");
            return;
        }

        console.log("Passport created successfully!");
        console.log("Token received:", Boolean(result.data));

    } catch (error) {
        console.error("Passport creation failed");

        if (error instanceof Error) {
            console.error("Error type:", error.name);

            if ("status" in error) {
                console.error("HTTP status:", error.status);
            }
        }

        process.exitCode = 1;
    }
}

testPassport();