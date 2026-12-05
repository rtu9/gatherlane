import assert from "node:assert/strict";
import { createServer, request as proxyRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, expect } from "@playwright/test";

export async function checkIntakeBrowser(
  builtApp: string,
  route: (request: Request) => Promise<Response>,
) {
  const upstream = new URL(builtApp);
  if (upstream.protocol !== "http:" || upstream.hostname !== "127.0.0.1" ||
      upstream.username || upstream.password || upstream.pathname !== "/" ||
      upstream.search || upstream.hash) throw Error("intake_browser_requires_loopback_build");

  const server = createServer(async (input, output) => {
    try {
      const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
      const path = new URL(input.url ?? "/", origin);
      if (path.origin !== origin) throw Error("invalid_fixture_request");
      if (path.pathname === "/identity/sign-in") {
        output.writeHead(302, {
          "set-cookie": "session=fixture-a; HttpOnly; SameSite=Lax; Path=/",
          location: "/workspace",
        }).end();
        return;
      }
      if (path.pathname.startsWith("/api/") && path.pathname !== "/api/workspace/sign-in") {
        const headers = new Headers();
        for (let index = 0; index < input.rawHeaders.length; index += 2) {
          headers.append(input.rawHeaders[index]!, input.rawHeaders[index + 1]!);
        }
        const chunks: Buffer[] = [];
        for await (const chunk of input) chunks.push(Buffer.from(chunk as Buffer));
        const response = await route(new Request(path, {
          method: input.method, headers,
          ...(chunks.length ? { body: Uint8Array.from(Buffer.concat(chunks)) } : {}),
        }));
        output.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        output.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const forward = proxyRequest(new URL(path.pathname + path.search, upstream), {
        method: input.method, headers: input.headers,
      }, response => {
        output.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(output);
      });
      forward.on("error", () => output.writeHead(502).end());
      input.pipe(forward);
    } catch {
      output.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    const browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    try {
      const admin = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await admin.goto(origin + "/workspace");
      await admin.getByRole("link", { name: "Sign in" }).click();
      await expect(admin.getByRole("heading", { name: "New request" })).toBeVisible();
      await admin.getByLabel("Project title").fill("Browser intake fixture");
      await admin.getByLabel("Client name").fill("Isolated client");
      await admin.getByLabel(/Client notification email/).fill("client@example.test");
      await admin.getByLabel(/Requested items/).fill("Browser attachment|file");
      await admin.getByRole("button", { name: "Create private intake link" }).click();
      const capability = admin.getByText(/\/request\//).filter({ hasText: origin });
      await expect(capability).toBeVisible();
      const link = (await capability.innerText()).replace(/\s/g, "");
      assert.equal(new URL(link).origin, origin);

      const client = await browser.newPage({ viewport: { width: 390, height: 800 } });
      await client.goto(link);
      await expect(client.getByRole("heading", { name: "Browser intake fixture" })).toBeVisible();
      async function submitFile(text: string) {
        await client.getByLabel("Your submission").setInputFiles({
          name: "isolated.txt", mimeType: "text/plain", buffer: Buffer.from(text),
        });
        await client.getByRole("button", { name: "Submit" }).click();
      }
      const rejected = client.waitForResponse(response =>
        response.url().endsWith("/submit") && response.request().method() === "POST");
      await submitFile("scanner-denied");
      assert.equal((await rejected).status(), 422);
      await submitFile("Clean browser fixture");
      await expect(client.getByText("Submitted for review.")).toBeVisible();
      assert(await client.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      await admin.reload();
      const entry = admin.locator("article").filter({ hasText: "Browser intake fixture" });
      await entry.getByRole("button", { name: "View submitted answers" }).click();
      const download = entry.getByRole("link", { name: "Download reviewed file" });
      await expect(download).toBeVisible();
      const href = await download.getAttribute("href");
      assert(href?.startsWith("/api/admin/requests/"));
      assert.equal(await (await admin.request.get(origin + href)).text(), "Clean browser fixture");
      const outsider = await browser.newPage();
      await outsider.context().addCookies([{ name: "session", value: "fixture-b", url: origin }]);
      await outsider.goto(origin + "/workspace");
      await expect(outsider.getByRole("heading", { name: /Client requests/ })).toBeVisible();
      await expect(outsider.getByText("Browser intake fixture")).toHaveCount(0);
      assert.equal((await outsider.request.get(origin + href)).status(), 404);
      await entry.getByRole("button", { name: "Approve" }).click();
      await expect(entry.getByText("Browser attachment · approved")).toBeVisible();
      const notices = admin.waitForResponse(response =>
        response.url().endsWith("/notifications/dispatch") && response.request().method() === "POST");
      await admin.getByRole("button", { name: "Send pending notices" }).click();
      assert.equal((await notices).status(), 200);
      console.log("PASS: built Chromium workspace and intake through isolated configured services");
    } finally {
      await browser.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
