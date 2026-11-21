import { createConnection } from "node:net";
import type { MalwareScanner } from "./private-upload.ts";

/**
 * Scans over a local Unix-domain clamd socket. A network TCP port is
 * deliberately unsupported: clamd's protocol is not authenticated or TLS.
 * Socket access must be restricted to the application/ClamAV service group.
 */
export function createClamAvScanner(socketPath: string, timeoutMs = 12000): MalwareScanner {
  if (!socketPath.startsWith("/") || socketPath.includes("..") ||
      socketPath.length > 200 || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 30000)
    throw new Error("invalid_clamav_configuration");
  return {
    scan(bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > 1_000_000)
        return Promise.reject(new Error("invalid_private_file_size"));
      return new Promise<{ verdict: "clean" | "infected" | "unknown"; engine: string }>(
        (resolve, reject) => {
          const socket = createConnection({ path: socketPath });
          const received: Buffer[] = [];
          let completed = false;
          const finish = (error?: Error, response?: string) => {
            if (completed) return;
            completed = true;
            socket.destroy();
            if (error) return reject(new Error("private_upload_malware_scan_failed"));
            const value = (response ?? "").replace(/\0.*/s, "").trim();
            if (/^stream: OK$/i.test(value)) return resolve({ verdict: "clean", engine: "clamav" });
            if (/^stream: .{1,200} FOUND$/i.test(value))
              return resolve({ verdict: "infected", engine: "clamav" });
            resolve({ verdict: "unknown", engine: "clamav" });
          };
          socket.setTimeout(timeoutMs, () => finish(new Error("scan_timeout")));
          socket.on("error", () => finish(new Error("scan_failed")));
          socket.on("data", chunk => {
            received.push(Buffer.from(chunk));
            if (received.reduce((sum, current) => sum + current.length, 0) > 2048) {
              finish(new Error("invalid_clamav_reply"));
              return;
            }
            const response = Buffer.concat(received).toString("utf8");
            if (response.includes("\0")) finish(undefined, response);
          });
          socket.on("connect", () => {
            const content = Buffer.from(bytes);
            const size = Buffer.allocUnsafe(4);
            size.writeUInt32BE(content.byteLength, 0);
            socket.write(Buffer.from("zINSTREAM\0"));
            socket.write(size);
            socket.write(content);
            socket.end(Buffer.alloc(4));
          });
          socket.on("end", () => {
            if (!completed) finish(new Error("incomplete_clamav_reply"));
          });
        },
      );
    },
  };
}
