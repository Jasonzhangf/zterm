#!/usr/bin/env node
// Build-time compiler for declarative `@table:*` data literals.
//
// The single source of truth for pure-literal TS tables lives under
// `tables/declared/*.json`. This script compiles each schema back into a compact
// `*.tables.generated.ts` module and extracts legacy inline table literals once.
//
// Usage:
//   node scripts/generate-declared-tables.mjs            # compile JSON -> generated TS
//   node scripts/generate-declared-tables.mjs --check    # verify generated TS is current
//   node scripts/generate-declared-tables.mjs --extract  # migrate inline literals once
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const requireFromAndroid = createRequire(path.join(ROOT, 'android/package.json'));
let ts;

const SCHEMA_DIR = path.join(ROOT, 'tables/declared');
const RUST_SCHEMA_DIR = path.join(ROOT, 'tables/declared-rust');
const SOURCE_ROOTS = ['android/src', 'mac/src', 'packages/shared/src', 'win/src'];
const TS_FILE_RE = /\.(ts|tsx)$/;
const TEST_FILE_RE = /\.(test|spec)\./;
const GENERATED_SUFFIX = '.tables.generated.ts';

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walk(full, out);
    } else if (TS_FILE_RE.test(entry.name) && !TEST_FILE_RE.test(entry.name) && !entry.name.endsWith(GENERATED_SUFFIX)) {
      out.push(full);
    }
  }
  return out;
}

function isPure(node) {
  if (!node) return false;
  switch (node.kind) {
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
      return true;
    case ts.SyntaxKind.PrefixUnaryExpression:
      return node.operator === ts.SyntaxKind.MinusToken && node.operand.kind === ts.SyntaxKind.NumericLiteral;
    case ts.SyntaxKind.Identifier:
      return node.text === 'undefined' || node.text === 'NaN' || node.text === 'Infinity';
    case ts.SyntaxKind.ArrayLiteralExpression:
      return node.elements.every((element) => isPure(element));
    case ts.SyntaxKind.ObjectLiteralExpression:
      return node.properties.every((prop) => (
        (prop.kind === ts.SyntaxKind.PropertyAssignment && isPure(prop.initializer))
        || (prop.kind === ts.SyntaxKind.ShorthandPropertyAssignment && prop.name?.text === 'undefined')
      ));
    case ts.SyntaxKind.AsExpression:
    case ts.SyntaxKind.SatisfiesExpression:
    case ts.SyntaxKind.ParenthesizedExpression:
      return isPure(node.expression);
    case ts.SyntaxKind.CallExpression: {
      const callee = node.expression;
      return callee.kind === ts.SyntaxKind.PropertyAccessExpression
        && callee.expression.kind === ts.SyntaxKind.Identifier
        && callee.expression.text === 'Object'
        && callee.name.text === 'freeze'
        && node.arguments.length === 1
        && isPure(node.arguments[0]);
    }
    default:
      return false;
  }
}

function toExpr(node) {
  switch (node.kind) {
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      return { t: 'raw', v: node.getText() };
    case ts.SyntaxKind.TrueKeyword:
      return { t: 'raw', v: 'true' };
    case ts.SyntaxKind.FalseKeyword:
      return { t: 'raw', v: 'false' };
    case ts.SyntaxKind.NullKeyword:
      return { t: 'raw', v: 'null' };
    case ts.SyntaxKind.Identifier:
      return { t: 'raw', v: node.text };
    case ts.SyntaxKind.PrefixUnaryExpression:
      return { t: 'raw', v: `-${node.operand.getText()}` };
    case ts.SyntaxKind.ParenthesizedExpression:
    case ts.SyntaxKind.AsExpression:
    case ts.SyntaxKind.SatisfiesExpression:
      return toExpr(node.expression);
    case ts.SyntaxKind.ArrayLiteralExpression:
      return { t: 'array', v: node.elements.map(toExpr) };
    case ts.SyntaxKind.ObjectLiteralExpression:
      return {
        t: 'object',
        v: node.properties.map((prop) => (
          prop.kind === ts.SyntaxKind.ShorthandPropertyAssignment
            ? [prop.name.getText(), { t: 'raw', v: 'undefined' }]
            : [prop.name.getText(), toExpr(prop.initializer)]
        )),
      };
    case ts.SyntaxKind.CallExpression:
      return { t: 'freeze', v: toExpr(node.arguments[0]) };
    default:
      throw new Error(`unsupported table expression: ${ts.SyntaxKind[node.kind]}`);
  }
}

function renderExpr(expr) {
  switch (expr.t) {
    case 'raw':
      return expr.v;
    case 'array':
      return `[${expr.v.map(renderExpr).join(', ')}]`;
    case 'object':
      return `{ ${expr.v.map(([key, value]) => `${key}: ${renderExpr(value)}`).join(', ')} }`;
    case 'freeze':
      return `Object.freeze(${renderExpr(expr.v)})`;
    default:
      throw new Error(`bad expr node ${expr.t}`);
  }
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

function schemaPathFor(sourceRel) {
  return path.join(SCHEMA_DIR, `${sourceRel.replace(/[\\/]/g, '__').replace(/\.(ts|tsx)$/, '')}.json`);
}

function generatedPathFor(sourceFile) {
  return sourceFile.replace(/\.(ts|tsx)$/, GENERATED_SUFFIX);
}

function normalizeTag(raw) {
  return raw.split('\n').map((line) => line.replace(/^\s+|\s+$/g, '')).filter(Boolean).join('\n');
}

function collectFileTypeContext(sf, text) {
  const typeDecls = new Map();
  const imports = new Map();
  for (const stmt of sf.statements) {
    if (ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) || ts.isEnumDeclaration(stmt) || ts.isClassDeclaration(stmt)) {
      if (stmt.name) typeDecls.set(stmt.name.text, { node: stmt, exported: stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false });
    }
    if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      const from = stmt.moduleSpecifier.getText(sf);
      const clause = stmt.importClause;
      if (clause.name) imports.set(clause.name.text, from);
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          imports.set(element.name.text, from);
        }
      }
    }
  }
  return { typeDecls, imports };
}

function typeIdentifiers(typeText) {
  return Array.from(new Set(typeText.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || []));
}

function extractInlineTables() {
  ts = requireFromAndroid('typescript');
  fs.mkdirSync(SCHEMA_DIR, { recursive: true });
  const files = SOURCE_ROOTS.flatMap((root) => walk(path.join(ROOT, root)));
  let migratedFiles = 0;
  let migratedTables = 0;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('@table:')) continue;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const edits = [];
    const tables = [];
    const { typeDecls, imports } = collectFileTypeContext(sf, text);
    const typeExportEdits = new Map();
    function visit(node) {
      if (
        node.kind === ts.SyntaxKind.VariableStatement
        && node.parent?.kind === ts.SyntaxKind.SourceFile
        && node.declarationList.declarations.length === 1
      ) {
        const decl = node.declarationList.declarations[0];
        const tags = (ts.getLeadingCommentRanges(text, node.getFullStart()) || [])
          .filter((range) => /@table:/.test(text.slice(range.pos, range.end)));
        if (tags.length && decl.initializer && isPure(decl.initializer)) {
          const tag = tags[tags.length - 1];
          const stmtStart = node.getStart(sf);
          const commentPrefix = normalizeTag(text.slice(tag.pos, stmtStart));
          const typeText = decl.type ? decl.type.getText(sf) : null;
          const localTypes = [];
          const externalTypes = [];
          if (typeText) {
            for (const id of typeIdentifiers(typeText)) {
              if (typeDecls.has(id)) {
                localTypes.push(id);
                const info = typeDecls.get(id);
                if (!info.exported && !typeExportEdits.has(id)) {
                  typeExportEdits.set(id, { start: info.node.getStart(sf), end: info.node.getStart(sf), replacement: 'export ' });
                }
              } else if (imports.has(id)) {
                externalTypes.push({ name: id, from: imports.get(id) });
              }
            }
          }
          tables.push({
            name: decl.name.getText(sf),
            tag: commentPrefix,
            expr: toExpr(decl.initializer),
            ...(typeText ? { typeText, localTypes, externalTypes } : {}),
          });
          edits.push({ start: tag.pos, end: node.getEnd(), replacement: '' });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
    if (!tables.length) continue;

    const sourceRel = rel(file);
    const generated = generatedPathFor(file);
    const generatedRel = rel(generated);
    const generatedImport = `./${path.basename(generated).replace(/\.ts$/, '')}`;
    const sourceStem = `./${path.basename(file).replace(/\.(ts|tsx)$/, '')}`;
    const schemaFile = schemaPathFor(sourceRel);
    fs.writeFileSync(schemaFile, JSON.stringify({ source: sourceRel, generated: generatedRel, tables }) + '\n');

    let next = text;
    const allEdits = [...edits, ...[...typeExportEdits.values()].map((edit) => ({ ...edit }))];
    for (const edit of allEdits.sort((a, b) => b.start - a.start)) {
      if (edit.replacement) {
        next = next.slice(0, edit.start) + edit.replacement + next.slice(edit.end);
      } else {
        const lineStart = next.lastIndexOf('\n', edit.start - 1) + 1;
        let lineEnd = edit.end;
        if (next[lineEnd] === '\n') lineEnd += 1;
        next = next.slice(0, lineStart) + next.slice(lineEnd);
      }
    }
    const names = tables.map((table) => table.name).join(', ');
    const importLine = `import { ${names} } from '${generatedImport}.js';\n`;
    const exportLine = `\nexport { ${names} };\n`;
    if (next.startsWith('#!')) {
      const nl = next.indexOf('\n') + 1;
      next = next.slice(0, nl) + importLine + next.slice(nl);
    } else {
      next = importLine + next;
    }
    next += exportLine;
    fs.writeFileSync(file, next);
    fs.writeFileSync(generated, compileSchema({ source: sourceRel, generated: generatedRel, tables, sourceStem }));
    migratedFiles++;
    migratedTables += tables.length;
  }
  console.log(`[tables] extracted ${migratedTables} tables from ${migratedFiles} source files`);
}
function readSchemasFrom(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort().map((name) => (
    JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
  ));
}

function compileSchema(schema) {
  const lines = ['// @generated by scripts/generate-declared-tables.mjs — edit tables/declared JSON instead.', ''];
  const stem = `./${path.basename(schema.source).replace(/\.(ts|tsx)$/, '')}`;
  const localTypeImports = new Set();
  const externalTypeImports = new Map();
  for (const table of schema.tables) {
    for (const name of table.localTypes || []) localTypeImports.add(name);
    for (const item of table.externalTypes || []) {
      if (!externalTypeImports.has(item.from)) externalTypeImports.set(item.from, new Set());
      externalTypeImports.get(item.from).add(item.name);
    }
  }
  if (localTypeImports.size) lines.push(`import type { ${[...localTypeImports].join(', ')} } from '${stem}';`);
  for (const [from, names] of externalTypeImports) lines.push(`import type { ${[...names].join(', ')} } from ${from};`);
  if (localTypeImports.size || externalTypeImports.size) lines.push('');
  for (const table of schema.tables) {
    lines.push(table.tag);
    if (table.typeText) {
      lines.push(`export const ${table.name}: ${table.typeText} = ${renderExpr(table.expr)};`);
    } else {
      const value = table.expr.t === 'freeze'
        ? `Object.freeze(${renderExpr(table.expr.v)} as const)`
        : `${renderExpr(table.expr)} as const`;
      lines.push(`export const ${table.name} = ${value};`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function compileRustSchema(schema) {
  const lines = ['// @generated by scripts/generate-declared-tables.mjs (Rust table compiler) — edit tables/declared-rust JSON instead.', ''];
  for (const table of schema.tables) {
    lines.push(table.tag);
    lines.push(table.stmt);
    lines.push('');
  }
  return lines.join('\n');
}

function compileAll(check) {
  const schemas = [...readSchemasFrom(SCHEMA_DIR), ...readSchemasFrom(RUST_SCHEMA_DIR)];
  let changed = 0;
  for (const schema of schemas) {
    const target = path.join(ROOT, schema.generated);
    const output = schema.tables.some((table) => 'stmt' in table) ? compileRustSchema(schema) : compileSchema(schema);
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    if (check) {
      if (current !== output) {
        console.error(`[tables] stale generated file: ${schema.generated}`);
        changed++;
      }
    } else if (current !== output) {
      fs.writeFileSync(target, output);
      changed++;
    }
  }
  if (check && changed) process.exitCode = 1;
  console.log(`[tables] ${check ? 'checked' : 'compiled'} ${schemas.length} schemas, ${changed} ${check ? 'stale' : 'written'}`);
}

const mode = process.argv.includes('--extract') ? 'extract' : process.argv.includes('--check') ? 'check' : 'compile';
if (mode === 'extract') extractInlineTables();
else compileAll(mode === 'check');
