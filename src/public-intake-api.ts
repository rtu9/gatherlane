import { body, HttpError, json, requireOrigin } from "./shared.ts";
import { randomUUID } from "node:crypto";
import type { MalwareScanner } from "./private-upload.ts";
import { verifyPrivateUpload } from "./private-upload.ts";
import type { PrivateObjectStorage } from "./s3-private-storage.ts";
import {
  readPublicIntake,
  submitPublicIntakeText,
  submitPublicIntakeFile,
  withPublicIntakeTransaction,
} from "./public-intake-postgres.ts";
import type { SqlPool } from "./tenant-transaction.ts";

/**
 * Production-capable public capability API boundary.
 *
 * It deliberately accepts only an injected SQL pool. A future server runtime
 * must provide an unprivileged PostgreSQL role under FORCE RLS and enforce
 * distributed abuse limits at its ingress. This is NOT wired to demo routes;
 * the existing production 503 remains until that deployment is verified.
 */
export function createPublicIntakeHandler(
  pool: SqlPool,
  storage?: PrivateObjectStorage,
  scanner?: MalwareScanner,
): (request: Request) => Promise<Response> {
  return async function publicIntakeHandler(request: Request): Promise<Response> {
    try {
      requireOrigin(request);
      const path = new URL(request.url).pathname;
      const read = /^\/api\/public\/([^/]+)$/.exec(path);
      const submit =
        /^\/api\/public\/([^/]+)\/items\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/submit$/i.exec(
          path,
        );
      if (read && request.method === "GET") {
        const data = await withPublicIntakeTransaction(pool, read[1]!, readPublicIntake);
        return json(data);
      }
      if (submit && request.method === "POST") {
        // JSON-only bounded uploads. Never accept browser-supplied object
        // keys, tenant IDs, scan verdicts, file metadata or media types.
        const payload = await body(request, storage && scanner ? 1_400_000 : 4096);
        const fileName = payload.name;
        const encoded = payload.base64;
        if (fileName !== undefined || encoded !== undefined) {
          if (!storage || !scanner) throw new Error("private_file_storage_not_configured");
          if (typeof fileName !== "string" || typeof encoded !== "string" ||
              encoded.length < 4 || encoded.length > 1_333_336 ||
              !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
            throw new Error("invalid_private_file_encoding");
          const bytes = Buffer.from(encoded, "base64");
          if (bytes.toString("base64") !== encoded)
            throw new Error("invalid_private_file_encoding");
          // Verify token expiry/revocation before touching the scanner or S3.
          const result = await withPublicIntakeTransaction(
            pool, submit[1]!, async (client, scope) => {
              const verified = await verifyPrivateUpload(fileName, bytes, scanner);
              const key = [scope.tenantId, scope.requestId, submit[2]!, randomUUID()].join("/");
              await storage.put(key, verified);
              try {
                return await submitPublicIntakeFile(client, scope, submit[2]!, {
                  objectKey: key, sha256: verified.sha256, byteLength: verified.byteLength,
                });
              } catch (error) {
                try { await storage.delete(key); }
                catch { throw new Error("private_file_cleanup_failed"); }
                throw error;
              }
            },
          );
          return json(result);
        }
        const result = await withPublicIntakeTransaction(
          pool, submit[1]!,
          (client, scope) => submitPublicIntakeText(client, scope, submit[2]!, payload.answer),
        );
        return json(result);
      }
      if (read || submit)
        return json({ error: "method_not_allowed" }, 405, { Allow: read ? "GET" : "POST" });
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      if (error instanceof Error) {
        const status: Record<string, number> = {
          public_link_unavailable: 404,
          public_link_revoked: 410,
          public_link_expired: 410,
          invalid_intake_answer: 422,
          invalid_intake_url: 422,
          intake_item_not_found: 404,
          intake_item_not_editable: 409,
          intake_concurrent_submission: 409,
          private_file_storage_not_configured: 503,
          private_file_cleanup_failed: 503,
          private_storage_write_failed: 503,
          private_storage_operation_failed: 503,
          public_intake_commit_uncertain: 503,
          private_upload_malware_scan_failed: 422,
          private_upload_type_not_supported: 422,
          invalid_private_file_encoding: 422,
          invalid_private_file_name: 422,
          invalid_private_file_size: 413,
          invalid_private_file_metadata: 422,
          intake_item_type_mismatch: 422,
        };
        const code = error.message;
        if (Object.hasOwn(status, code)) return json({ error: code }, status[code]!);
      }
      return json({ error: "internal_error" }, 500);
    }
  };
}
