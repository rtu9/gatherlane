import { createHash } from "node:crypto";

export const MAX_PRIVATE_FILE_BYTES = 1_000_000;
export type AllowedFileType = "application/pdf" | "image/png" | "image/jpeg" | "text/plain";
export interface MalwareScanner {
  scan(bytes: Uint8Array): Promise<{ verdict: "clean" | "infected" | "unknown"; engine: string }>;
}
export interface VerifiedPrivateUpload {
  fileName: string;
  mediaType: AllowedFileType;
  byteLength: number;
  sha256: Buffer;
  bytes: Uint8Array;
  scannerEngine: string;
}
function starts(bytes: Uint8Array, header: readonly number[]): boolean {
  return bytes.length >= header.length && header.every((value, index) => bytes[index] === value);
}
function identifyType(fileName: string, bytes: Uint8Array): AllowedFileType {
  const ext = fileName.split(".").pop()?.toLowerCase();
  if (ext === "pdf" && starts(bytes, [37, 80, 68, 70, 45])) return "application/pdf";
  if (ext === "png" && starts(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if ((ext === "jpg" || ext === "jpeg") && starts(bytes, [255, 216, 255])) return "image/jpeg";
  if (ext === "txt") {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return "text/plain";
    } catch {
      // Reject malformed text instead of silently normalizing binary bytes.
    }
  }
  throw new Error("private_upload_type_not_supported");
}
/**
 * Validate and scan bytes before any write to an encrypted private object
 * store. Never trust browser MIME types or file extension alone.
 *
 * An approved production server must supply a real malware scanner and
 * encrypted storage. A fake scanner is only permitted in isolated tests.
 * No browser URL or public read access is created by this function.
 */
export async function verifyPrivateUpload(
  fileName: unknown, input: Uint8Array,
  scanner: MalwareScanner,
): Promise<VerifiedPrivateUpload> {
  if (typeof fileName !== "string" ||
      fileName.length < 1 || fileName.length > 160 ||
      !/^[A-Za-z0-9][A-Za-z0-9._ ()-]*$/.test(fileName) ||
      fileName.includes("..")) {
    throw new Error("invalid_private_file_name");
  }
  if (!(input instanceof Uint8Array) || input.byteLength < 1 ||
      input.byteLength > MAX_PRIVATE_FILE_BYTES) {
    throw new Error("invalid_private_file_size");
  }
  const bytes = Uint8Array.from(input);
  const mediaType = identifyType(fileName, bytes);
  const inspection = await scanner.scan(bytes);
  if (inspection.verdict !== "clean" || !inspection.engine ||
      inspection.engine.length > 120) {
    throw new Error("private_upload_malware_scan_failed");
  }
  return {
    fileName,
    mediaType,
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest(),
    bytes,
    scannerEngine: inspection.engine,
  };
}
