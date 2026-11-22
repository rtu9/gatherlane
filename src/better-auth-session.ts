import type { BetterAuthIdentity } from "./better-auth-tenant.ts";

/**
 * Pass an instantiated official Better Auth server auth object to this adapter.
 * The official getSession validates cookie signatures/expiry against the
 * configured persistent store. Do not implement getSession by decoding
 * browser cookies, request JSON, headers or unverified JWT claims.
 */
export interface BetterAuthServerSessionPort {
  api: {
    getSession(input: { headers: Headers }): Promise<{
      user?: { id?: unknown };
      session?: {
        id?: unknown;
        expiresAt?: unknown;
        activeOrganizationId?: unknown;
      };
    } | null>;
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * A tenant comes only from an active organization selected in the official
 * Better Auth session; PostgreSQL separately rechecks membership/role in
 * withBetterAuthTenantTransaction at every request.
 */
export function createBetterAuthSessionVerifier(
  auth: BetterAuthServerSessionPort,
  resolveTenant?: (organizationId: string) => Promise<string | null>,
) {
  return async function verify(request: Request): Promise<BetterAuthIdentity | null> {
    const result = await auth.api.getSession({ headers: request.headers });
    if (!result || !result.session || !result.user) return null;

    const userId = result.user.id;
    const organization = result.session.activeOrganizationId;
    const expiresRaw = result.session.expiresAt;
    const expiresAt = expiresRaw instanceof Date ? expiresRaw.getTime()
      : typeof expiresRaw === "string" ? Date.parse(expiresRaw) : NaN;
    if (
      typeof userId !== "string" || userId.length < 1 || userId.length > 512 ||
      typeof result.session.id !== "string" || result.session.id.length < 1 ||
      typeof organization !== "string" ||
      organization.length < 1 || organization.length > 512 ||
      !Number.isFinite(expiresAt) || expiresAt <= Date.now()
    ) return null;

    // Production resolves the signed Better Auth organization ID through
    // an operator-provisioned mapping; an opaque/nanoid ID is never treated
    // as a PostgreSQL tenant identifier.
    const tenantId = resolveTenant
      ? await resolveTenant(organization)
      : (UUID.test(organization) ? organization : null);
    if (!tenantId || !UUID.test(tenantId)) return null;

    return {
      authenticated: true,
      source: "better-auth",
      authUserId: userId,
      tenantId,
    };
  };
}
