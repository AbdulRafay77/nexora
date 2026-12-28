import Safepay from "@sfpy/node-core";
import { env } from "./env.js";

export function createSafepayClient() {
    if (!env.SAFEPAY_SECRET_KEY || !env.SAFEPAY_API_KEY) {
        throw new Error("Safepay credentials are missing");
    }

    return new Safepay(env.SAFEPAY_SECRET_KEY, {
        authType: "secret",
        host: "https://sandbox.api.getsafepay.com",
        timeout: 10000
    });
}