import type { SqlClient, SqlPool } from "./tenant-transaction.ts";
import {
  requireTenantRole, withBetterAuthTenantTransaction,
  type BetterAuthIdentity, type TenantScope,
} from "./better-auth-tenant.ts";
import type { PrivateObjectStorage } from "./s3-private-storage.ts";

type Rows<T> = { rows: T[] };
type RetentionJob = {
  id: string; submission_id: string; object_key: string; attempts: number;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Explicit owner-only queueing; nothing deletes until a second action. */
export async function queueExpiredPrivateFiles(
  client: SqlClient, scope: TenantScope, retentionDays: number,
): Promise<number> {
  requireTenantRole(scope, ["owner"]);
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 30 || retentionDays > 3650)
    throw new Error("invalid_retention_policy");
  const result = await client.query(
    `INSERT INTO private_retention_jobs(tenant_id,submission_id,object_key)
     SELECT s.tenant_id,s.id,s.object_key FROM intake_submissions AS s
     WHERE s.tenant_id=current_setting('app.tenant_id')::uuid
       AND s.object_key IS NOT NULL AND s.purged_at IS NULL
       AND s.submitted_at < now() - ($1::integer * interval '1 day')
     ORDER BY s.submitted_at LIMIT 100
     ON CONFLICT (tenant_id,submission_id) DO NOTHING
     RETURNING id`,
    [retentionDays],
  ) as Rows<{ id: string }>;
  return result.rows.length;
}

/** Owner-only, bounded, atomic claims. Expired leases never auto-replay. */
export async function claimPrivateFilePurges(
  client: SqlClient, scope: TenantScope, limit: number,
): Promise<RetentionJob[]> {
  requireTenantRole(scope, ["owner"]);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10)
    throw new Error("invalid_retention_batch");
  const result = await client.query(
    `WITH chosen AS (
       SELECT tenant_id,id FROM private_retention_jobs
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND state='pending'
       ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT $1
     )
     UPDATE private_retention_jobs AS j
     SET state='leased',attempts=j.attempts+1
     FROM chosen WHERE j.tenant_id=chosen.tenant_id AND j.id=chosen.id
     RETURNING j.id,j.submission_id,j.object_key,j.attempts`,
    [limit],
  ) as Rows<RetentionJob>;
  return result.rows;
}

/**
 * Acknowledge a confirmed remote object deletion in the SAME transaction as
 * metadata and audit changes. File content cannot be downloaded afterwards.
 */
export async function acknowledgePrivatePurge(
  client: SqlClient, scope: TenantScope, job: RetentionJob,
): Promise<void> {
  requireTenantRole(scope, ["owner"]);
  if (!UUID.test(job.id) || !UUID.test(job.submission_id) ||
      !Number.isSafeInteger(job.attempts) || job.attempts < 1 ||
      typeof job.object_key !== "string" || job.object_key.length > 300)
    throw new Error("invalid_retention_receipt");
  const updated = await client.query(
    `UPDATE private_retention_jobs SET state='purged',completed_at=now()
     WHERE tenant_id=current_setting('app.tenant_id')::uuid
       AND id=$1 AND submission_id=$2 AND object_key=$3
       AND attempts=$4 AND state='leased'
     RETURNING id`,
    [job.id, job.submission_id, job.object_key, job.attempts],
  ) as Rows<{ id: string }>;
  if (updated.rows.length !== 1) throw new Error("retention_state_conflict");
  const submission = await client.query(
    `UPDATE intake_submissions SET purged_at=now()
     WHERE tenant_id=current_setting('app.tenant_id')::uuid AND id=$1
       AND object_key=$2 AND purged_at IS NULL
     RETURNING id`,
    [job.submission_id, job.object_key],
  ) as Rows<{ id: string }>;
  if (submission.rows.length !== 1) throw new Error("retention_state_conflict");
  await client.query(
    `INSERT INTO audit_events
      (tenant_id,event_type,entity_type,entity_id,actor_auth_user_id,metadata)
     VALUES(current_setting('app.tenant_id')::uuid,
       'file.retention_purged','intake_submission',$1,$2,'{}'::jsonb)`,
    [job.submission_id, scope.authUserId],
  );
}

/**
 * Claims committed BEFORE any remote object deletion. A failed/uncertain
 * delete never becomes "purged"; expired leases require operator inspection.
 */
export async function executeTenantFileRetention(
  pool: SqlPool, identity: BetterAuthIdentity,
  storage: PrivateObjectStorage, limit = 5,
): Promise<{ purged: number; uncertain: number }> {
  const jobs = await withBetterAuthTenantTransaction(
    pool, identity, (client,scope) => claimPrivateFilePurges(client,scope,limit),
  );
  let purged = 0, uncertain = 0;
  for (const job of jobs) {
    try {
      if (!job.object_key.startsWith(identity.tenantId + "/"))
        throw new Error("invalid_retention_receipt");
      await storage.delete(job.object_key);
      await withBetterAuthTenantTransaction(
        pool,identity,(client,scope) => acknowledgePrivatePurge(client,scope,job),
      );
      purged++;
    } catch {
      // No automatic retry of a destructive operation. Object may already be
      // deleted; only an authorized reconciliation can resolve this lease.
      uncertain++;
    }
  }
  return { purged, uncertain };
}


/**
 * An owner separately checked the private object store and confirmed that
 * the exact leased deletion had succeeded. This function never contacts S3
 * or retries DELETE. It uses the job's server-held object key and performs
 * all database acknowledgement and audit work in one tenant transaction.
 */
export async function confirmUncertainPrivatePurge(
  client:SqlClient,scope:TenantScope,
  jobId:string,attempt:number,evidence:string,
):Promise<void>{
  requireTenantRole(scope,["owner"]);
  if(!UUID.test(jobId) ||
     !Number.isSafeInteger(attempt)||attempt<1 ||
     typeof evidence!=="string"||evidence.trim()!==evidence||
     evidence.length<12||evidence.length>256 ||
     /[\r\n\x00-\x1f]/.test(evidence))
    throw new Error("invalid_retention_confirmation");
  const r=await client.query(
    `SELECT id,submission_id,object_key,attempts
     FROM private_retention_jobs
     WHERE tenant_id=current_setting('app.tenant_id')::uuid
       AND id=$1 AND attempts=$2 AND state='leased'
     FOR UPDATE`,
    [jobId,attempt],
  ) as Rows<RetentionJob>;
  const job=r.rows[0];
  if(!job)throw new Error("retention_state_conflict");
  await acknowledgePrivatePurge(client,scope,job);
  await client.query(
    `INSERT INTO audit_events
       (tenant_id,event_type,entity_type,entity_id,
        actor_auth_user_id,metadata)
     VALUES(current_setting('app.tenant_id')::uuid,
       'file.retention_manual_confirmation','private_retention_job',
       $1,$2,jsonb_build_object('evidence',$3,'attempt',$4))`,
    [jobId,scope.authUserId,evidence,attempt],
  );
}
/** Safe administrative visibility; no private object keys are returned. */
export async function listTenantRetentionJobs(client: SqlClient,scope:TenantScope) {
  requireTenantRole(scope, ["owner"]);
  const result = await client.query(
    `SELECT id,state,attempts,created_at,completed_at
     FROM private_retention_jobs
     WHERE tenant_id=current_setting('app.tenant_id')::uuid
     ORDER BY created_at DESC,id DESC LIMIT 100`,
  ) as Rows<{
    id: string;state: string;attempts: number;created_at: string;completed_at: string|null;
  }>;
  return result.rows;
}
