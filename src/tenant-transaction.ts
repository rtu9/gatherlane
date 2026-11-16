export type AVPrincipal = { authenticated: true; source: "AV"; subject: string; tenantId: string };
export interface SqlClient {
  query(statement: string, values?: unknown[]): Promise<unknown>;
  release(): void;
}
export interface SqlPool {
  connect(): Promise<SqlClient>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function assertAVPrincipal(value: unknown): asserts value is AVPrincipal {
  const p = value as Partial<AVPrincipal> | null;
  if (
    !p ||
    p.authenticated !== true ||
    p.source !== "AV" ||
    typeof p.subject !== "string" ||
    !p.subject ||
    typeof p.tenantId !== "string" ||
    !UUID.test(p.tenantId)
  )
    throw Error("Verified AV tenant principal required");
}
export async function withTenantTransaction<T>(
  pool: SqlPool,
  principal: unknown,
  operation: (client: SqlClient) => Promise<T>,
): Promise<T> {
  assertAVPrincipal(principal);
  const client = await pool.connect();
  let active = false;
  try {
    await client.query("BEGIN");
    active = true;
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [principal.tenantId]);
    const value = await operation(client);
    await client.query("COMMIT");
    active = false;
    return value;
  } catch (e) {
    if (active)
      try {
        await client.query("ROLLBACK");
      } catch {}
    throw e;
  } finally {
    client.release();
  }
}
