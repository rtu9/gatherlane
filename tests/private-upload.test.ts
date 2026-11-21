import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { verifyPrivateUpload } from "../src/private-upload.ts";

const clean = { scan: async () => ({ verdict: "clean" as const, engine: "antivirus-test-adapter" }) };
test("verified text upload is bounded, hashed and retains byte count", async () => {
  const bytes = new TextEncoder().encode("Client-approved draft");
  const file = await verifyPrivateUpload("brief.txt", bytes, clean);
  assert.equal(file.mediaType, "text/plain");
  assert.equal(file.byteLength, bytes.length);
  assert.deepEqual(file.sha256, createHash("sha256").update(bytes).digest());
  assert.equal(file.scannerEngine, "antivirus-test-adapter");
});
test("rejects path traversal and file-name ambiguity before scanning", async () => {
  let scans = 0;
  const scanner = { scan: async () => { scans++; return { verdict: "clean" as const, engine: "test" }; } };
  for (const name of ["../secret.pdf", "folder/secret.pdf", "folder\\secret.pdf",
    ".hidden", "a..jpg", "evil<script>.txt"]) {
    await assert.rejects(verifyPrivateUpload(name, new Uint8Array([1]), scanner),
      /invalid_private_file_name/);
  }
  assert.equal(scans, 0);
});
test("extension is insufficient; forged MIME and truncated images are rejected", async () => {
  await assert.rejects(
    verifyPrivateUpload("image.png", new TextEncoder().encode("definitely not PNG"), clean),
    /private_upload_type_not_supported/,
  );
  await assert.rejects(
    verifyPrivateUpload("file.pdf", new Uint8Array([37, 80, 68]), clean),
    /private_upload_type_not_supported/,
  );
});
test("rejects oversized and empty files without invoking scanner", async () => {
  let calls = 0;
  const scanner = { scan: async () => { calls++; return { verdict: "clean" as const, engine: "test" }; } };
  await assert.rejects(
    verifyPrivateUpload("brief.txt", new Uint8Array(), scanner),
    /invalid_private_file_size/,
  );
  await assert.rejects(
    verifyPrivateUpload("brief.txt", new Uint8Array(1_000_001), scanner),
    /invalid_private_file_size/,
  );
  assert.equal(calls, 0);
});
test("malware detection and indeterminate scanners both fail closed", async () => {
  const bytes = new TextEncoder().encode("document");
  for (const verdict of ["infected", "unknown"] as const) {
    await assert.rejects(
      verifyPrivateUpload("brief.txt", bytes,
        { scan: async () => ({ verdict, engine: "antivirus" }) }),
      /private_upload_malware_scan_failed/,
    );
  }
});
test("supports signed PDF, PNG and JPEG byte signatures only", async () => {
  const vectors = [
    ["contract.pdf", new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]), "application/pdf"],
    ["logo.png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]), "image/png"],
    ["photo.jpg", new Uint8Array([255, 216, 255, 224, 0, 16]), "image/jpeg"],
  ] as const;
  for (const [name, bytes, expected] of vectors) {
    const verified = await verifyPrivateUpload(name, bytes, clean);
    assert.equal(verified.mediaType, expected);
  }
});
