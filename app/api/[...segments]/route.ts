import { env as runtimeEnv } from "node:process";
import { handle as demoHandle } from "../../../src/api.ts";
import { handleProductionRequest } from "../../../src/production-bootstrap.ts";

// Until a reviewed server-only Better Auth + PostgreSQL + limiter bootstrap
// configures production services, the public API continues to fail closed.
const route = (request: Request) =>
  runtimeEnv.NODE_ENV === "production"
    ? handleProductionRequest(request)
    : demoHandle(request);
export const GET = route;
export const POST = route;
