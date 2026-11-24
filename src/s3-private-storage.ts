import { createHash, createHmac } from "node:crypto";
import type { VerifiedPrivateUpload } from "./private-upload.ts";

export interface PrivateObjectStorage {
  put(key: string, file: VerifiedPrivateUpload): Promise<void>;
  delete(key: string): Promise<void>;
  get?(key: string): Promise<Uint8Array>;
}
export interface S3Credentials {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** Upper bound on each private storage request, including response body. */
  timeoutMs?: number;
}
const UUID_COMPONENT = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const validKey = new RegExp("^" + UUID_COMPONENT + "(?:/" + UUID_COMPONENT + "){3}$", "i");
function sha(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}
function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

// Cancel unread bodies without making a rejected request wait on provider cleanup.
function discardBody(response: Response): void {
  if (response.body) void response.body.cancel().catch(() => {});
}

/** Signed, private, AES-256 server-side encrypted S3-compatible object writes. */
export function createS3PrivateStorage(config: S3Credentials): PrivateObjectStorage {
  const endpoint = new URL(config.endpoint);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.pathname !== "/" || endpoint.search || endpoint.hash)
    throw new Error("invalid_private_storage_endpoint");
  if (!/^[a-z0-9][a-z0-9.-]{2,62}$/.test(config.bucket) ||
      !/^[a-z0-9-]{5,32}$/.test(config.region) ||
      !/^[A-Za-z0-9_-]{10,128}$/.test(config.accessKeyId) ||
      config.secretAccessKey.length < 24)
    throw new Error("invalid_private_storage_configuration");
  const fetchImpl = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? 12000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 30000)
    throw new Error("invalid_private_storage_timeout");
  const now = config.now ?? (() => new Date());
  async function execute(method: "PUT" | "DELETE" | "GET", key: string, file?: VerifiedPrivateUpload): Promise<Response> {
    if (!validKey.test(key) || key.includes("..")) throw new Error("invalid_private_object_key");
    const uri = "/" + [config.bucket, ...key.split("/")].map(encodeURIComponent).join("/");
    const requestUrl = new URL(uri, endpoint);
    const date = now().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const shortDate = date.slice(0, 8);
    const payloadHash = sha(file?.bytes ?? new Uint8Array());
    const signed: Record<string, string> = {
      host: endpoint.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": date,
    };
    if (file) {
      signed["content-type"] = file.mediaType;
      signed["x-amz-server-side-encryption"] = "AES256";
    }
    if (config.sessionToken) signed["x-amz-security-token"] = config.sessionToken;
    const names = Object.keys(signed).sort();
    const canonicalHeaders = names.map(name => name + ":" + signed[name]!.trim() + "\n").join("");
    const signedHeaders = names.join(";");
    const canonical = [method, uri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const scope = shortDate + "/" + config.region + "/s3/aws4_request";
    const toSign = ["AWS4-HMAC-SHA256", date, scope, sha(canonical)].join("\n");
    const dateKey = hmac("AWS4" + config.secretAccessKey, shortDate);
    const regionKey = hmac(dateKey, config.region);
    const serviceKey = hmac(regionKey, "s3");
    const signingKey = hmac(serviceKey, "aws4_request");
    const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
    const headers: Record<string, string> = { ...signed };
    delete headers.host;
    headers.authorization = "AWS4-HMAC-SHA256 Credential=" + config.accessKeyId + "/" +
      scope + ", SignedHeaders=" + signedHeaders + ", Signature=" + signature;
    const response = await fetchImpl(requestUrl, {
      method, headers, redirect: "error",
      // The same deadline remains attached while GET streams its body.
      // A stalled S3 operation must not hold a tenant transaction forever.
      signal: AbortSignal.timeout(timeoutMs),
      ...(file ? { body: Buffer.from(file.bytes) as unknown as BodyInit } : {}),
    });
    if (!response.ok) {
      discardBody(response);
      throw new Error("private_storage_operation_failed");
    }
    return response;
  }
  return {
    async put(key, file) { discardBody(await execute("PUT", key, file)); },
    async delete(key) { discardBody(await execute("DELETE", key)); },
    async get(key) {
      const response = await execute("GET", key);
      const advertised = Number(response.headers.get("content-length") || 0);
      if (advertised > 1_000_000) {
        discardBody(response);
        throw new Error("private_storage_read_too_large");
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("private_storage_empty_response");
      const parts: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 1_000_000) {
            await reader.cancel().catch(() => {});
            throw new Error("private_storage_read_too_large");
          }
          parts.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      if (length === 0) throw new Error("private_storage_empty_response");
      const out = new Uint8Array(length);
      let at = 0;
      for (const part of parts) { out.set(part, at); at += part.length; }
      return out;
    },
  };
}
