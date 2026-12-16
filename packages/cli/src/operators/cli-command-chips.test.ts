import { describe, expect, it } from 'vitest';
import { CLI_ARGV_NORMALIZE_CHIP } from './cli-command-chips';
import { CLI_ONTOLOGY_OBJECTS, CLI_ONTOLOGY_RELATIONS } from '../config/ontology';

describe('zterm-cli CompositeChip & Ontology', () => {
  it('normalizes CLI argv through compiled CompositeChip and exposes ontology tables', () => {
    const parsed = CLI_ARGV_NORMALIZE_CHIP.run(null, ['connect', '--host', '127.0.0.1']);
    expect(parsed).toEqual({ subcommand: 'connect', rest: ['--host', '127.0.0.1'] });
    expect(CLI_ARGV_NORMALIZE_CHIP.inspect().graph.nodes).toEqual([
      'strip_empty_tokens',
      'extract_subcommand',
    ]);
    expect(CLI_ONTOLOGY_OBJECTS.length).toBe(28);
    expect(CLI_ONTOLOGY_RELATIONS.length).toBe(27);
  });
});
