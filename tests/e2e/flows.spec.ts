import { test, expect } from "@playwright/test";
test("Gatherlane React client intake and human approval", async ({ page }) => {
  const key = process.env.DEMO_ADMIN_KEY ?? "codex-local-e2e-only-secret-48-characters";
  const label = "Client copy " + test.info().project.name;
  await page.goto("/");
  await page.getByLabel("Development admin key").fill(key);
  await page.getByRole("button", { name: "Unlock demo" }).click();
  await expect(page.getByRole("heading", { name: "New request" })).toBeVisible();
  const title = "Playwright client intake " + test.info().project.name;
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Client").fill("Northstar E2E");
  await page
    .getByLabel("One line per item: label|text, label|url, label|file")
    .fill(label + "|text");
  await page.getByRole("button", { name: "Create request" }).click();
  const card = page.locator("article").filter({ has: page.getByText(title, { exact: true }) });
  const href = await card.getByRole("link", { name: "Client link" }).getAttribute("href");
  expect(href).toMatch(/^\/request\//);
  await page.goto(href!);
  await expect(page.getByText(label)).toBeVisible();
  await page.getByLabel("Your submission").fill("Approved customer copy");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText("Submitted for review.")).toBeVisible();
  await page.goto("/");
  await page.getByLabel("Development admin key").fill(key);
  await page.getByRole("button", { name: "Unlock demo" }).click();
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(label + " · approved")).toBeVisible();
});
test("Gatherlane unauthorized API and cross-origin requests rejected", async ({ request }) => {
  const unauthorized = await request.get("/api/admin/requests");
  expect(unauthorized.status()).toBe(401);
  const csrf = await request.post("/api/admin/requests", {
    headers: { origin: "https://attacker.invalid", "content-type": "application/json" },
    data: {},
  });
  expect(csrf.status()).toBe(403);
});
