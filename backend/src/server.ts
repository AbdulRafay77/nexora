import app from "./app.js";
import { env } from "./config/env.js";
import { startExpirationWorker, stopExpirationWorker } from "./modules/orders/order-expiration.worker.js";

const server = app.listen(env.PORT, () => {
  console.log(`Nexora API is running on port ${env.PORT}`);
  console.log(`Environment: ${env.NODE_ENV}`);
  if (env.NODE_ENV !== "test") startExpirationWorker();
});

server.on("close", stopExpirationWorker);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopExpirationWorker();
    server.close();
  });
}
