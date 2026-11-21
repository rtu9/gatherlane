import { createHash, createHmac } from "node:crypto";
import type { VerifiedPrivateUpload } from "./private-upload.ts";

export interface PrivateObjectStorage {
  put(key: string, file: VerifiedPrivateUpload): Promise<void>;
  delete(key: string): Promise<void>;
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
}
const UUID_COMPONENT = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const validKey = new RegExp("^" + UUID_COMPONENT + "(?:/" + UUID_COMPONENT + "){3}$", "i");
function sha(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}
function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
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
  const now = config.now ?? (() => new Date());
  async function execute(method: "PUT" | "DELETE", key: string, file?: VerifiedPrivateUpload) {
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
      ...(file ? { body: Buffer.from(file.bytes) as unknown as BodyInit } : {}),
    });
    if (!response.ok) throw new Error("private_storage_write_failed");
  }
  return {
    put(key, file) { return execute("PUT", key, file); },
    delete(key) { return execute("DELETE", key); },
  };
}
