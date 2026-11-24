/** Read at most maxBytes of provider-controlled UTF-8, even without Content-Length. */
export async function readBoundedResponse(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) return "";
  const reader = body.getReader();
  let complete = false;
  try {
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))
      throw new Error("provider_response_too_large");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        return text + decoder.decode();
      }
      size += value.byteLength;
      if (size > maxBytes) throw new Error("provider_response_too_large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Dispose of a response whose body is intentionally not consumed. */
export function discardProviderResponse(response: Response): void {
  if (response.body && !response.body.locked)
    void response.body.cancel().catch(() => {});
}
