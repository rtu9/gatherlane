import { discardProviderResponse, readBoundedResponse } from "./bounded-response.ts";
import type { BetterAuthServerSessionPort } from "./better-auth-session.ts";

export interface BetterAuthRemoteConfig {
  /** Trusted private Better Auth server endpoint, never derived from the caller. */
  origin: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Calls Better Auth's official GET /api/auth/get-session endpoint.
 * Better Auth verifies its own signed session cookie and active organization;
 * this client never parses or trusts the cookie or an X-Tenant header.
 */
export function createRemoteBetterAuthPort(
  config: BetterAuthRemoteConfig,
): BetterAuthServerSessionPort {
  const origin = new URL(config.origin);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname);
  if (
    (origin.protocol !== "https:" && !(loopback && origin.protocol === "http:")) ||
    origin.username || origin.password || origin.search || origin.hash ||
    (origin.pathname !== "/" && origin.pathname !== "")
  ) throw new Error("invalid_better_auth_origin");
  const endpoint = new URL("/api/auth/get-session", origin).href;
  const timeoutMs = config.timeoutMs ?? 4000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000)
    throw new Error("invalid_better_auth_timeout");
  const fetchImpl = config.fetchImpl ?? fetch;
  return {
    api: {
      async getSession({ headers }) {
        const cookie = headers.get("cookie");
        if (!cookie) return null;
        if (cookie.length > 8192 || /[\r\n]/.test(cookie))
          throw new Error("invalid_session_cookie");
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let response: Response | undefined;
        try {
          response = await fetchImpl(endpoint, {
            method: "GET",
            redirect: "error",
            cache: "no-store",
            signal: controller.signal,
            headers: {
              cookie,
              accept: "application/json",
            },
          });
          if (response.status === 401 || response.status === 403)
            return null;
          if (!response.ok) throw new Error("better_auth_service_unavailable");
          const contentType = response.headers.get("content-type") ?? "";
          if (!contentType.startsWith("application/json"))
            throw new Error("better_auth_invalid_response");
          const raw = await readBoundedResponse(response, 8192);
          const session = JSON.parse(raw) as {
            user?: { id?: unknown };
            session?: { id?: unknown; expiresAt?: unknown; activeOrganizationId?: unknown };
          } | null;
          if (!session || typeof session !== "object") return null;
          return session;
        } catch (error) {
          if (error instanceof Error && error.message === "provider_response_too_large")
            throw new Error("better_auth_invalid_response");
          if (error instanceof Error && (
            error.message === "invalid_session_cookie" ||
            error.message === "better_auth_invalid_response" ||
            error.message === "better_auth_service_unavailable"
          )) throw error;
          throw new Error("better_auth_service_unavailable");
        } finally {
          if (response) discardProviderResponse(response);
          clearTimeout(timer);
        }
      },
    },
  };
}
