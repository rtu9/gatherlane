export interface TransactionalEmail {
  send(input: {
    to: string;
    subject: string;
    text: string;
    idempotencyKey: string;
  }): Promise<{ providerId: string }>;
}

/**
 * Sends a single optional tenant notification through the verified sender
 * domain. No email sends occur until this adapter is explicitly configured
 * and an authenticated tenant administrator requests dispatch.
 */
export function createResendMailAdapter(config: {
  apiKey: string; from: string; fetchImpl?: typeof fetch; timeoutMs?: number;
}): TransactionalEmail {
  if (!config.apiKey.startsWith("re_") || config.apiKey.length < 12 ||
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(config.from))
    throw new Error("invalid_notification_sender");
  const fetchImpl = config.fetchImpl ?? fetch;
  return {
    async send(input) {
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(input.to) ||
          input.to.length > 254 || input.subject.length > 180 ||
          input.text.length > 1500 ||
          !/^[a-zA-Z0-9._:\/-]{8,200}$/.test(input.idempotencyKey))
        throw new Error("invalid_notification_payload");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 8000);
      try {
        const response = await fetchImpl("https://api.resend.com/emails", {
          method: "POST", redirect: "error", signal: controller.signal,
          headers: {
            authorization: "Bearer " + config.apiKey,
            "content-type": "application/json",
            "idempotency-key": input.idempotencyKey,
          },
          body: JSON.stringify({
            from: config.from, to: [input.to],
            subject: input.subject, text: input.text,
          }),
        });
        if (!response.ok) throw new Error("notification_send_uncertain");
        const payload = await response.json() as { id?: unknown };
        if (typeof payload.id !== "string" || !payload.id.trim() ||
            payload.id.length > 128) throw new Error("notification_send_uncertain");
        return { providerId: payload.id };
      } catch {
        // A network error might happen AFTER provider acceptance. This event
        // remains leased; never automatically resend an ambiguous notice.
        throw new Error("notification_send_uncertain");
      } finally { clearTimeout(timer); }
    },
  };
}
