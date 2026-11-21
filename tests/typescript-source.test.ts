import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findJavaScriptSource } from "../scripts/check-typescript-only.ts";

test("TypeScript-only guard catches source JavaScript but ignores generated dependencies", () => {
  const project = mkdtempSync(join(tmpdir(), "gatherlane-ts-check-"));
  try {
    mkdirSync(join(project, "app", "api"), { recursive: true });
    mkdirSync(join(project, "agent", "node_modules"), { recursive: true });
    mkdirSync(join(project, "src", ".output"), { recursive: true });
    writeFileSync(join(project, "app", "api", "route.ts"), "export {};\n");
    writeFileSync(join(project, "agent", "node_modules", "vendor.js"), "// dependency\n");
    writeFileSync(join(project, "src", ".output", "generated.js"), "// generated\n");
    assert.deepEqual(findJavaScriptSource(project), []);

    writeFileSync(join(project, "app", "api", "route.jsx"), "// forbidden\n");
    writeFileSync(join(project, "src", "worker.mjs"), "// forbidden\n");
    assert.deepEqual(findJavaScriptSource(project), ["app/api/route.jsx", "src/worker.mjs"]);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
