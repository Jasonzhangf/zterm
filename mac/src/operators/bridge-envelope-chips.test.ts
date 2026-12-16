import { describe, expect, it } from 'vitest';
import {
  MAC_BRIDGE_ENVELOPE_CHIP,
  MAC_BRIDGE_ENVELOPE_POLICY,
} from './bridge-envelope-chips';
import { MAC_ONTOLOGY_OBJECTS, MAC_ONTOLOGY_RELATIONS } from '../config/ontology';

describe('zterm-mac CompositeChip & Ontology', () => {
  it('validates bridge frames via Cold-Slot policy and binds Mac @table:* ontology objects', () => {
    const out = MAC_BRIDGE_ENVELOPE_CHIP.run(MAC_BRIDGE_ENVELOPE_POLICY, {
      type: 'buffer-sync',
      payload: { seq: 1 },
    });
    expect(out).toEqual({ type: 'buffer-sync', payload: { seq: 1 } });
    expect(() =>
      MAC_BRIDGE_ENVELOPE_CHIP.run(MAC_BRIDGE_ENVELOPE_POLICY, { type: '  ' }),
    ).toThrow('MAC_BRIDGE_EMPTY_FRAME_TYPE');
    expect(() =>
      MAC_BRIDGE_ENVELOPE_CHIP.run(
        { ...MAC_BRIDGE_ENVELOPE_POLICY, allowEmptyObjectFallback: false },
        { type: 'ping' },
      ),
    ).toThrow('MAC_BRIDGE_PAYLOAD_OBJECT_REQUIRED');
    expect(MAC_ONTOLOGY_OBJECTS.length).toBeGreaterThanOrEqual(20);
    expect(MAC_ONTOLOGY_RELATIONS.length).toBeGreaterThanOrEqual(19);
  });
});
