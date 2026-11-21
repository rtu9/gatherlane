import { handle as demoHandle } from "../../../src/api.ts";
import { productionIntakeHandle } from "../../../src/production-router.ts";

// Until a reviewed server-only Better Auth + PostgreSQL + limiter bootstrap
// configures production services, the public API continues to fail closed.
const route = (request: Request) =>
  process.env.NODE_ENV === "production"
    ? productionIntakeHandle(request)
    : demoHandle(request);
export const GET = route;
export const POST = route;
