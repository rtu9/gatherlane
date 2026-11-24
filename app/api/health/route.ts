import { env as runtimeEnv } from "node:process";
import { handle } from "../../../src/api.ts";
import { handleProductionRequest } from "../../../src/production-bootstrap.ts";

export const GET = (request: Request) =>
  runtimeEnv.NODE_ENV === "production" ? handleProductionRequest(request) : handle(request);
