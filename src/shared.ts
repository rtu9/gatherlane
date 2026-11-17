import { env as runtimeEnv } from "node:process";
import { randomBytes, timingSafeEqual } from "node:crypto";
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "HttpError";
  }
}
export function ensure(ok: unknown, message: string, status = 400): asserts ok {
  if (!ok) throw new HttpError(status, message);
}
export function limited(value: unknown, max = 160): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
export type Link = { token: string; expiresAt: string; revokedAt: string | null };
export function newLink(days = 14): Link {
  ensure(Number.isInteger(days) && days >= 1 && days <= 30, "Invalid link lifetime");
  return {
    token: randomBytes(32).toString("base64url"),
    expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
    revokedAt: null,
  };
}
export function active<T extends Link>(r: T | undefined): T {
  ensure(r, "Link not found", 404);
  ensure(!r.revokedAt, "Link revoked", 410);
  ensure(Date.parse(r.expiresAt) > Date.now(), "Link expired", 410);
  return r;
}
export type Audit = { at: string; event: string; entityId: string };
export function audit(events: Audit[], event: string, entityId: string): void {
  events.push({ at: new Date().toISOString(), event, entityId });
  if (events.length > 10000) events.shift();
}
export function upload(nameValue: unknown, encodedValue: unknown) {
  const name = limited(nameValue, 100).replace(/[\\/]/g, "_"),
    encoded = typeof encodedValue === "string" ? encodedValue : "";
  ensure(/\.(pdf|png|jpe?g|txt)$/i.test(name), "Unsupported file extension");
  ensure(
    encoded.length > 0 &&
      encoded.length <= 1_500_000 &&
      /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded),
    "Invalid file encoding",
  );
  const bytes = Buffer.from(encoded, "base64");
  ensure(
    bytes.length > 0 && bytes.length <= 1_000_000 && bytes.toString("base64") === encoded,
    "Invalid file size or encoding",
  );
  const ext = name.split(".").at(-1)?.toLowerCase();
  let valid = false;
  if (ext === "pdf") valid = bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  if (ext === "png") valid = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (ext === "jpg" || ext === "jpeg")
    valid = bytes.length > 2 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (ext === "txt")
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      valid = !bytes.includes(0);
    } catch {
      valid = false;
    }
  ensure(valid, "File signature does not match extension");
  return { name, byteLength: bytes.length, content: encoded };
}
export async function body(req: Request, limit = 2_200_000): Promise<Record<string, unknown>> {
  ensure(
    req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() === "application/json",
    "Expected JSON",
    415,
  );
  const lengthHeader = req.headers.get("content-length");
  if (lengthHeader !== null) {
    ensure(/^\d+$/.test(lengthHeader), "Invalid content length");
    ensure(Number(lengthHeader) <= limit, "Body too large", 413);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel().catch(() => {});
          throw new HttpError(413, "Body too large");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
  ensure(data && typeof data === "object" && !Array.isArray(data), "Expected JSON object");
  return data as Record<string, unknown>;
}
const security: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};
export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...security, "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}
export function csv(data: string): Response {
  return new Response(data, {
    status: 200,
    headers: {
      ...security,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="approved-extras.csv"',
    },
  });
}
export function onlyDemo(): void {
  ensure(
    runtimeEnv.NODE_ENV !== "production" && runtimeEnv.GATHERLANE_TEST_MODE === "true",
    "Unavailable: production identity and durable storage are not configured; test mode must be explicitly enabled",
    503,
  );
}
export function requireAdmin(req: Request): void {
  const expected = process.env.DEMO_ADMIN_KEY;
  ensure(
    expected && Buffer.byteLength(expected) >= 32,
    "Development authentication is not configured",
    503,
  );
  const supplied = req.headers.get("x-demo-admin-key") || "";
  const a = Buffer.from(expected),
    b = Buffer.from(supplied);
  ensure(a.length === b.length && timingSafeEqual(a, b), "Unauthorized demo request", 401);
}
export function requireOrigin(req: Request): void {
  const o = req.headers.get("origin");
  if (!o) return;
  let url: URL;
  try {
    url = new URL(o);
  } catch {
    throw new HttpError(403, "Invalid origin");
  }
  ensure(url.origin === new URL(req.url).origin, "Cross-origin request blocked", 403);
}
const attempts = new Map<string, { start: number; count: number }>();
export function throttle(req: Request): void {
  const id = req.headers.get("x-demo-session") || "shared",
    now = Date.now();
  let x = attempts.get(id);
  if (!x || now - x.start > 60000) {
    x = { start: now, count: 0 };
    attempts.set(id, x);
  }
  x.count++;
  ensure(x.count <= 500, "Demo rate limit reached", 429);
  if (attempts.size > 2000) attempts.clear();
}
export async function dispatch(
  req: Request,
  handler: (req: Request, path: string, verb: string) => Promise<Response>,
): Promise<Response> {
  try {
    onlyDemo();
    throttle(req);
    requireOrigin(req);
    return await handler(req, new URL(req.url).pathname, req.method);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    return json({ error: "Internal error" }, 500);
  }
}
