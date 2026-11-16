// Deliberate fail-closed AV identity framework integration boundary.
// A concrete AV SDK/issuer is not identified in the public reference. Never invent it.
export class IdentityConfigurationError extends Error{constructor(){super('AV identity provider not configured; refusing unverified principal');this.code='AV_NOT_CONFIGURED'}}
export async function requireAVPrincipal(){throw new IdentityConfigurationError()}
export function assertTenantScope(principal,tenantId){if(!principal || principal.tenantId!==tenantId || !principal.subject)throw new Error('Tenant scope forbidden')}
