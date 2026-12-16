import { describe, expect, it } from 'vitest';
import {
  WINDOWS_TARGET_ADMISSION_CHIP,
  WINDOWS_TARGET_ADMISSION_POLICY,
} from './workspace-target-chips';
import { WIN_ONTOLOGY_OBJECTS, WIN_ONTOLOGY_RELATIONS } from '../config/ontology';

describe('zterm-win CompositeChip & Ontology', () => {
  it('admits Windows remote targets via Cold-Slot policy and binds Windows ontology', () => {
    expect(
      WINDOWS_TARGET_ADMISSION_CHIP.run(WINDOWS_TARGET_ADMISSION_POLICY, {
        host: ' 10.0.0.8 ',
        port: 7681,
      }),
    ).toEqual({ endpoint: '10.0.0.8:7681', sessionName: 'main' });
    expect(
      WINDOWS_TARGET_ADMISSION_CHIP.run(
        { ...WINDOWS_TARGET_ADMISSION_POLICY, defaultSessionName: 'ops' },
        { host: '10.0.0.8', port: 7681 },
      ).sessionName,
    ).toBe('ops');
    expect(() =>
      WINDOWS_TARGET_ADMISSION_CHIP.run(WINDOWS_TARGET_ADMISSION_POLICY, {
        host: '',
        port: 7681,
      }),
    ).toThrow('WINDOWS_TARGET_HOST_REQUIRED');
    expect(WIN_ONTOLOGY_OBJECTS.length).toBe(4);
    expect(WIN_ONTOLOGY_RELATIONS.length).toBe(3);
  });
});
