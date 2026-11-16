import { test, expect } from "@playwright/test";
const key = process.env.DEMO_ADMIN_KEY ?? "codex-local-e2e-only-secret-48-characters";
const headers = { "x-demo-admin-key": key };
test("request rejection, resubmission, replay, file validation and revocation over HTTP", async ({
  request,
}) => {
  const created = await request.post("/api/admin/requests", {
    headers,
    data: {
      title: "Security regression",
      client: "Local test",
      items: [
        { label: "Copy", type: "text" },
        { label: "File", type: "file" },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const r = await created.json();
  const submit = `/api/public/${r.token}/items/${r.items[0].id}/submit`;
  const attempts = await Promise.all([
    request.post(submit, { data: { value: "First revision" } }),
    request.post(submit, { data: { value: "Concurrent revision" } }),
  ]);
  expect(attempts.map((r) => r.status()).sort()).toEqual([200, 409]);
  expect(
    (
      await request.post(`/api/admin/requests/${r.id}/items/${r.items[0].id}/review`, {
        headers,
        data: { status: "rejected", note: "Please revise" },
      })
    ).status(),
  ).toBe(200);
  expect((await request.post(submit, { data: { value: "Revised copy" } })).status()).toBe(200);
  expect(
    (
      await request.post(`/api/admin/requests/${r.id}/items/${r.items[0].id}/review`, {
        headers,
        data: { status: "approved" },
      })
    ).status(),
  ).toBe(200);
  expect((await request.post(submit, { data: { value: "Overwrite approved" } })).status()).toBe(
    409,
  );
  const file = `/api/public/${r.token}/items/${r.items[1].id}/submit`;
  expect(
    (
      await request.post(file, {
        data: { name: "fake.png", base64: Buffer.from("not png").toString("base64") },
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await request.post(file, {
        data: { name: "note.txt", base64: Buffer.from("local test").toString("base64") },
      })
    ).status(),
  ).toBe(200);
  expect(
    (await request.post(`/api/admin/requests/${r.id}/revoke`, { headers, data: {} })).status(),
  ).toBe(200);
  expect((await request.get(`/api/public/${r.token}`)).status()).toBe(410);
  expect((await request.post(submit, { data: { value: "Revoked" } })).status()).toBe(410);
  expect((await request.get("/api/public/unknown-link")).status()).toBe(404);
  expect(
    (
      await request.post("/api/admin/requests", {
        headers: { ...headers, "content-type": "application/json" },
        data: "{bad",
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await request.post("/api/admin/requests", {
        headers: { ...headers, "content-type": "text/plain" },
        data: "{}",
      })
    ).status(),
  ).toBe(415);
});
test("landing page has labelled controls, landmarks and fits the viewport", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByLabel("Development admin key")).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
