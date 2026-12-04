import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";

// Exercise the built HTTP transport, not just Request/Response domain handlers.
const adminPath =
  process.env.npm_package_name === "marginlock" ? "/api/admin/projects" : "/api/admin/requests";
for (const mode of ["production", "development"] as const) {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const address = reservation.address();
  assert(address && typeof address === "object");
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  const key = randomBytes(32).toString("hex");
  const child = spawn(process.execPath, [".output/server/index.mjs"], {
    env: {
      ...process.env,
      NODE_ENV: mode,
      GATHERLANE_TEST_MODE: "true",
      HOST: "127.0.0.1",
      PORT: String(port),
      NITRO_PORT: String(port),
      DEMO_ADMIN_KEY: key,
      BETTER_AUTH_SIGN_IN_PATH: mode === "production" ? "/identity/sign-in" : "//external.example.test",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (data) => {
    errors += String(data);
  });
  const origin = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error(`Runtime exited: ${errors}`);
      try {
        await fetch(origin + "/api/health", { signal: AbortSignal.timeout(500) });
        ready = true;
        break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert(ready, "built runtime did not start");
    const health = await fetch(origin + "/api/health");
    assert.equal(health.status, mode === "production" ? 503 : 200);
    assert.match(health.headers.get("cache-control") ?? "", /no-store/);
    const unauthorized = await fetch(origin + adminPath);
    assert.equal(unauthorized.status, mode === "production" ? 503 : 401);
    const authorized = await fetch(origin + adminPath, { headers: { "x-demo-admin-key": key } });
    assert.equal(authorized.status, mode === "production" ? 503 : 200);
    const signIn = await fetch(origin + "/api/workspace/sign-in", { redirect: "manual" });
    assert.equal(signIn.status, mode === "production" ? 302 : 503);
    assert.equal(signIn.headers.get("location"), mode === "production" ? "/identity/sign-in" : null);
    assert.match(signIn.headers.get("cache-control") ?? "", /no-store/);
    const csrf = await fetch(origin + adminPath, {
      method: "POST",
      headers: {
        origin: "https://attacker.invalid",
        "content-type": "application/json",
        "x-demo-admin-key": key,
      },
      body: "{}",
    });
    assert.equal(csrf.status, mode === "production" ? 503 : 403);
    const malformed = await fetch(origin + adminPath, {
      method: "POST",
      headers: { "content-type": "application/json", "x-demo-admin-key": key },
      body: "{broken",
    });
    assert.equal(malformed.status, mode === "production" ? 503 : 400);
    console.log(
      `PASS: built ${mode} HTTP health, authorization, origin, JSON and security headers`,
    );
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
  }
}
