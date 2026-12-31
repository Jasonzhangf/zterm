import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CANONICAL_ONTOLOGY_OBJECTS,
  CANONICAL_ONTOLOGY_RELATIONS,
} from './canonical-ontology';

const REPO_ROOT = resolve(__dirname, '../../../..');

function parseRustObjects(source: string): string[] {
  const section = source.split('pub const OBJECTS:')[1]?.split('pub const RELATIONS:')[0] ?? '';
  return [...section.matchAll(/ObjectRule::new\("([^"]+)"/g)].map((m) => m[1]!);
}

function parseRustRelations(source: string): Array<[string, string, string]> {
  const section = source.split('pub const RELATIONS:')[1]?.split('pub const GLOBAL_EVENTS:')[0] ?? '';
  return [...section.matchAll(/RelationRule\s*\{\s*from:\s*"([^"]+)",\s*relation:\s*"([^"]+)",\s*to:\s*"([^"]+)"/g)]
    .map((m) => [m[1]!, m[2]!, m[3]!]);
}

function extractTsObjectNames(filePath: string): string[] {
  const src = readFileSync(resolve(REPO_ROOT, filePath), 'utf8');
  return [...src.matchAll(/object:\s*'([^']+)'/g)].map((m) => m[1]!);
}

describe('canonical 18-root Ontology SSOT parity', () => {
  it('matches rust/crates/zterm-protocol/src/ontology_objects.rs 1:1', () => {
    const rustSource = readFileSync(
      resolve(REPO_ROOT, 'rust/crates/zterm-protocol/src/ontology_objects.rs'),
      'utf8',
    );
    expect(CANONICAL_ONTOLOGY_OBJECTS.map((entry) => entry.object)).toEqual(
      parseRustObjects(rustSource),
    );
    expect(
      CANONICAL_ONTOLOGY_RELATIONS.map((edge) => [edge.from, edge.relation, edge.to]),
    ).toEqual(parseRustRelations(rustSource));
  });

  it('keeps all TS ontology registries strictly within the 18 canonical roots', () => {
    const canonicalSet = new Set<string>(CANONICAL_ONTOLOGY_OBJECTS.map((entry) => entry.object));
    const tsOntologyFiles = [
      'packages/shared/src/config/ontology.tables.generated.ts',
      'packages/shared/src/remote-window/receiver-engine-chips.tables.generated.ts',
      'mac/src/config/ontology.tables.generated.ts',
      'win/src/config/ontology.tables.generated.ts',
      'packages/cli/src/config/ontology.ts',
      'harmony/src/config/ontology.ts',
      'ios/src/config/ontology.ts',
      'packages/desktop-gateway/src/config/ontology.ts',
      'packages/runtime-contracts/src/config/ontology.ts',
      'packages/ios-host/src/config/ontology.ts',
    ];
    const violations: string[] = [];
    for (const file of tsOntologyFiles) {
      for (const name of extractTsObjectNames(file)) {
        if (!canonicalSet.has(name)) {
          violations.push(`${file}: ${name}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
