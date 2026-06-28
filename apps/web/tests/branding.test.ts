import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOTS = ["app", "components"];
const EXTS = [".tsx", ".ts", ".mdx"];
const SKIP_DIRS = [join("app", "api")];

const FORBIDDEN = [/frontier/i, /hackathon/i, /umbra/i];
const ALLOW = [
  /umbra-mixer-v1/i,
  /@umbra-privacy/i,
  /lib\/umbra/i,
  /UMBRA-DEPS/i,
  /UMBRA_[A-Z_]+/,
  /umbraStatus/i,
  /etaAddress/i,
];

function walk(dir: string, files: string[]) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (SKIP_DIRS.some((s) => full === s || full.startsWith(s + "/"))) continue;
    if (entry.isDirectory()) {
      walk(full, files);
    } else if (EXTS.some((ext) => entry.name.endsWith(ext))) {
      files.push(full);
    }
  }
}

describe("branding scrub", () => {
  it("has no user-facing Frontier/hackathon/Umbra mentions outside the allowlist", () => {
    const files: string[] = [];
    for (const root of ROOTS) walk(root, files);

    const violations: string[] = [];
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!FORBIDDEN.some((re) => re.test(line))) return;
        if (ALLOW.some((re) => re.test(line))) return;
        violations.push(`${relative(".", file)}:${i + 1}: ${line.trim()}`);
      });
    }

    expect(violations).toEqual([]);
  });
});
