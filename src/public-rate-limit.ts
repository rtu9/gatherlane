import { createHash } from "node:crypto";
import type { SqlPool } from "./tenant-transaction.ts";

interface RowSet { rows: Array<{ request_count: number }> }
export interface PublicLimitPolicy {
  getPerMinute: number;
  postPerMinute: number;
}

/** Transactional, multi-replica fixed-window limiter for public capabilities. */
export function createPostgresPublicLimiter(
  pool: SqlPool,
  policy: PublicLimitPolicy = { getPerMinute: 40, postPerMinute: 10 },
) {
  if (!Number.isSafeInteger(policy.getPerMinute) ||
      !Number.isSafeInteger(policy.postPerMinute) ||
      policy.getPerMinute < 1 || policy.postPerMinute < 1 ||
      policy.getPerMinute > 1000 || policy.postPerMinute > 1000)
    throw new Error("invalid_rate_limit_policy");
  return async function allowPublicRequest(input: {
    capabilityHash: string; method: string; request: Request;
  }): Promise<boolean> {
    if (!/^[0-9a-f]{64}$/.test(input.capabilityHash)) return false;
    if (input.method !== "GET" && input.method !== "POST") return false;
    const limit = input.method === "GET" ? policy.getPerMinute : policy.postPerMinute;
    const digest = createHash("sha256")
      .update(input.method).update(":").update(input.capabilityHash).digest();
    const now = Date.now();
    const windowStart = new Date(Math.floor(now / 60_000) * 60_000);
    const client = await pool.connect();
    try {
      const result = await client.query(
        `INSERT INTO public_rate_windows (key_hash, window_start, request_count)
         VALUES ($1, $2, 1)
         ON CONFLICT (key_hash, window_start) DO UPDATE
         SET request_count = public_rate_windows.request_count + 1
         WHERE public_rate_windows.request_count < $3
         RETURNING request_count`,
        [digest, windowStart, limit],
      ) as RowSet;
      return result.rows.length === 1;
    } finally {
      client.release();
    }
  };
}
