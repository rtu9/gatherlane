// Auth integration boundary: AV framework is required, but the exact issuer/SDK is
// not specified. Until configured, every production auth request fails closed.
export interface AVPrincipal {
  source: "AV";
  subject: string;
  tenantId: string;
  authenticated: true;
  role: "owner" | "admin" | "reviewer" | "viewer";
}
export class AVNotConfigured extends Error {
  constructor() {
    super("AV identity provider not configured");
    this.name = "AVNotConfigured";
  }
}
export async function requireAVPrincipal(_request: Request): Promise<AVPrincipal> {
  throw new AVNotConfigured();
}
export function requireTenant(principal: AVPrincipal, tenantId: string): void {
  if (!principal.authenticated || principal.source !== "AV" || principal.tenantId !== tenantId)
    throw Error("Tenant authorization denied");
}
