import { describe, expect, it } from 'vitest';
import {
  CLI_ARGV_NORMALIZE_CHIP,
  CLI_ARGV_NORMALIZE_POLICY,
} from './cli-command-chips.js';
import { CLI_ONTOLOGY_OBJECTS, CLI_ONTOLOGY_RELATIONS } from '../config/ontology.js';

describe('zterm-cli CompositeChip & Ontology', () => {
  it('normalizes CLI argv through Cold-Slot policy and exposes ontology tables', () => {
    const parsed = CLI_ARGV_NORMALIZE_CHIP.run(CLI_ARGV_NORMALIZE_POLICY, [
      'connect',
      '--host',
      '127.0.0.1',
    ]);
    expect(parsed).toEqual({ subcommand: 'connect', rest: ['--host', '127.0.0.1'] });
    expect(
      CLI_ARGV_NORMALIZE_CHIP.run(
        { ...CLI_ARGV_NORMALIZE_POLICY, fallbackSubcommand: 'status' },
        [],
      ).subcommand,
    ).toBe('status');
    expect(CLI_ARGV_NORMALIZE_CHIP.inspect().graph.nodes).toEqual([
      'strip_empty_tokens',
      'extract_subcommand',
    ]);
    expect(CLI_ONTOLOGY_OBJECTS.length).toBe(46);
    expect(CLI_ONTOLOGY_RELATIONS.length).toBe(45);
  });
});
