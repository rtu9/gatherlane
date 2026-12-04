import { env as runtimeEnv } from "node:process";
import { json } from "../../../../src/shared.ts";

export function GET() {
  const path = runtimeEnv.BETTER_AUTH_SIGN_IN_PATH;
  if (!path || !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?$/.test(path) ||
      path === "/api/workspace/sign-in" || path === "/api/workspace/sign-in/") {
    return json({ error: "workspace_sign_in_not_configured" }, 503);
  }
  return new Response(null, {
    status: 302,
    headers: { location: path, "cache-control": "no-store" },
  });
}
