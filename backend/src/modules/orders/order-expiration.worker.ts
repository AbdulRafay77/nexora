import { expireOrders } from "./order-expiration.service.js";

let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

export function startExpirationWorker() {
    if (timer) return;
    timer = setInterval(async () => {
        if (running) return;
        running = true;
        try {
            await expireOrders();
        } catch {
            console.error("Order expiration batch failed");
        } finally {
            running = false;
        }
    }, 60_000);
    timer.unref();
}

export function stopExpirationWorker() {
    clearInterval(timer);
    timer = undefined;
}
