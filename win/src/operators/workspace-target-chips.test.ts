import { describe, expect, it } from 'vitest';
import { WINDOWS_TARGET_ADMISSION_CHIP } from './workspace-target-chips';
import { WIN_ONTOLOGY_OBJECTS, WIN_ONTOLOGY_RELATIONS } from '../config/ontology';

describe('zterm-win CompositeChip & Ontology', () => {
  it('admits Windows remote targets via CompositeChip and binds Windows ontology', () => {
    expect(
      WINDOWS_TARGET_ADMISSION_CHIP.run(null, { host: ' 10.0.0.8 ', port: 7681 }),
    ).toEqual({ endpoint: '10.0.0.8:7681', sessionName: 'main' });
    expect(() =>
      WINDOWS_TARGET_ADMISSION_CHIP.run(null, { host: '', port: 7681 }),
    ).toThrow('WINDOWS_TARGET_HOST_REQUIRED');
    expect(WIN_ONTOLOGY_OBJECTS.length).toBe(4);
    expect(WIN_ONTOLOGY_RELATIONS.length).toBe(3);
  });
});
