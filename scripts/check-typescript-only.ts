import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Generated runtime bundles and dependencies are not first-party source.
const skippedDirectories = new Set([
  ".git",
  ".next",
  ".output",
  ".turbo",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "playwright-report",
  "test-results",
]);
const sourceRoots = [
  "app",
  "agent",
  "components",
  "identity",
  "scripts",
  "src",
  "tests",
  "packages",
];
const javascriptExtensions = new Set([".js", ".jsx", ".mjs", ".cjs"]);

/** Find first-party JavaScript source, ignoring dependency and build output directories. */
export function findJavaScriptSource(projectRoot: string): string[] {
  const violations: string[] = [];
  const visit = (directory: string, relativeDirectory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const relativePath = join(relativeDirectory, entry.name);
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!skippedDirectories.has(entry.name)) visit(absolutePath, relativePath);
      } else if (entry.isFile() && javascriptExtensions.has(extname(entry.name))) {
        violations.push(relativePath.replaceAll("\\", "/"));
      }
    }
  };
  for (const root of sourceRoots) {
    const directory = join(projectRoot, root);
    if (existsSync(directory) && statSync(directory).isDirectory()) visit(directory, root);
  }
  return violations.sort();
}

// Run only when invoked as the CLI, not when imported by tests.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = findJavaScriptSource(process.cwd());
  if (violations.length) {
    console.error("First-party JavaScript is forbidden; convert these files to TypeScript:");
    for (const path of violations) console.error(" - " + path);
    process.exitCode = 1;
  } else {
    console.log("TypeScript-only first-party source check passed.");
  }
}
