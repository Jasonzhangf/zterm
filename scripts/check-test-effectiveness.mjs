#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".gradle",
  ".next",
  ".turbo",
  ".cache",
  "node_modules",
  "target",
  "dist",
  "build",
  "coverage",
  "Pods",
  "DerivedData",
  "vendor",
]);

const DIRECT_SKIP_PATTERNS = [
  ["direct skipped test", /\b(?:it|test|describe)\.skip\s*\(/u],
  ["focused-only test", /\b(?:it|test|describe)\.only\s*\(/u],
  ["todo placeholder test", /\b(?:it|test|describe)\.todo\s*\(/u],
  ["legacy focused test", /(?<![\w.])(?:fit|fdescribe)\s*\(/u],
  ["legacy skipped test", /(?<![\w.])(?:xit|xtest|xdescribe)\s*\(/u],
];

const TAUTOLOGY_PATTERNS = [
  ["tautological boolean assertion", /expect\(\s*(?:true|false)\s*\)\.(?:toBe|toEqual)\(\s*(?:true|false)\s*\)/u],
  ["tautological numeric assertion", /expect\(\s*(-?\d+)\s*\)\.(?:toBe|toEqual)\(\s*\1\s*\)/u],
  ["tautological assert.ok(true)", /assert\.ok\(\s*true\s*\)/u],
  ["tautological assert.equal literal", /assert\.(?:equal|strictEqual)\(\s*(true|false|-?\d+)\s*,\s*\1\s*\)/u],
];

const PURE_TEST_FRAMEWORK_IMPORT = /^(?:vitest|jsdom|@testing-library\/|node:(?:test|assert))(?:\/|$)/u;
const RUST_SOURCE_PATTERN = /\.rs$/u;
const RUST_IGNORE_ATTRIBUTE = /#\[ignore\b/u;
const RUST_IGNORE_WITH_REASON = /#\[ignore\s*=\s*"((?:[^"\\]|\\.)*)"\s*\]/u;

function walkFiles(root, relativeDir, output, matcher) {
  const absoluteDir = join(root, relativeDir);
  if (!existsSync(absoluteDir)) return;
  for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
    const child = relativeDir ? join(relativeDir, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) walkFiles(root, child, output, matcher);
      continue;
    }
    if (!entry.isFile()) continue;
    if (matcher.test(entry.name)) output.push(child);
  }
}

function walkTestFiles(root, relativeDir, output) {
  walkFiles(root, relativeDir, output, TEST_FILE_PATTERN);
}

function walkRustFiles(root, relativeDir, output) {
  walkFiles(root, relativeDir, output, RUST_SOURCE_PATTERN);
}

function importSpecifiers(content) {
  const specifiers = [];
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/gu,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
    /\bimport\s*['"]([^'"]+)['"]/gu,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
    /\bvi\.mock\s*\(\s*['"]([^'"]+)['"]/gu,
  ];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) specifiers.push(match[1]);
  }
  return specifiers;
}

export function checkTestEffectiveness(root) {
  const errors = [];
  const files = [];
  walkTestFiles(root, "", files);
  files.sort();
  const rustFiles = [];
  walkRustFiles(root, "", rustFiles);
  rustFiles.sort();
  let rustIgnoredTests = 0;

  for (const relativePath of files) {
    const content = readFileSync(join(root, relativePath), "utf8");
    const lines = content.split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      for (const [label, pattern] of [...DIRECT_SKIP_PATTERNS, ...TAUTOLOGY_PATTERNS]) {
        if (pattern.test(line)) {
          errors.push(`${relativePath}:${index + 1} ${label}: ${line.trim().slice(0, 120)}`);
        }
      }
    }

    const hasTestDeclaration = /\b(?:it|test)\s*\(/u.test(content);
    if (!hasTestDeclaration) continue;
    const specifiers = importSpecifiers(content);
    if (specifiers.length > 0 && specifiers.every((specifier) => PURE_TEST_FRAMEWORK_IMPORT.test(specifier))) {
      errors.push(`${relativePath}: test file only imports test framework modules (${specifiers.join(", ")}); it never exercises production code or a fixture`);
    }
  }

  for (const relativePath of rustFiles) {
    const content = readFileSync(join(root, relativePath), "utf8");
    const lines = content.split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!RUST_IGNORE_ATTRIBUTE.test(line)) continue;
      const reason = RUST_IGNORE_WITH_REASON.exec(line);
      if (!reason || reason[1].trim().length === 0) {
        errors.push(`${relativePath}:${index + 1} Rust ignored test without reason: ${line.trim().slice(0, 120)}`);
      } else {
        rustIgnoredTests += 1;
      }
    }
  }

  return { errors, filesScanned: files.length, rustIgnoredTests };
}

function main() {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const { errors, filesScanned } = checkTestEffectiveness(root);
  if (errors.length > 0) {
    console.error("Test effectiveness gate failed:");
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }
  console.log(`Test effectiveness gate passed (${filesScanned} test files scanned).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}