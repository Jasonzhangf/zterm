import { describe, expect, it } from 'vitest';
import { MAC_BRIDGE_ENVELOPE_CHIP } from './bridge-envelope-chips';
import { MAC_ONTOLOGY_OBJECTS, MAC_ONTOLOGY_RELATIONS } from '../config/ontology';

describe('zterm-mac CompositeChip & Ontology', () => {
  it('validates bridge frames via CompositeChip and binds Mac @table:* ontology objects', () => {
    const out = MAC_BRIDGE_ENVELOPE_CHIP.run(null, { type: 'buffer-sync', payload: { seq: 1 } });
    expect(out).toEqual({ type: 'buffer-sync', payload: { seq: 1 } });
    expect(() => MAC_BRIDGE_ENVELOPE_CHIP.run(null, { type: '  ' })).toThrow('MAC_BRIDGE_EMPTY_FRAME_TYPE');
    expect(MAC_ONTOLOGY_OBJECTS.length).toBe(24);
    expect(MAC_ONTOLOGY_RELATIONS.length).toBe(23);
  });
});
