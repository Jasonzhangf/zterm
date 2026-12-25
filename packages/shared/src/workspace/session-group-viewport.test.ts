import { describe, expect, it } from 'vitest';
import {
  resolveSessionGroupBoundaryProjection,
  resolveTerminalSessionGroupSlotReplacement,
  resolveTerminalSessionGroupViewportProjection,
  resolveTerminalSessionGroupViewportSlots,
} from './session-group-viewport';

describe('session-group viewport projection', () => {
  it.each([
    ['keeps fixed before and after slots visible when center is focused', () => resolveSessionGroupBoundaryProjection({ before: 'top', center: 'middle', after: 'bottom', }, 'center'), { slots: { before: 'top', center: 'middle', after: 'bottom', }, visible: { before: true, after: true, }, }],
    ['hides the before edge when the fixed before slot becomes focused', () => resolveSessionGroupBoundaryProjection({ before: 'top', center: 'middle', after: 'bottom', }, 'before'), { slots: { before: null, center: 'top', after: 'middle', }, visible: { before: false, after: true, }, }],
    ['hides the after edge when the fixed after slot becomes focused', () => resolveSessionGroupBoundaryProjection({ before: 'top', center: 'middle', after: 'bottom', }, 'after'), { slots: { before: 'middle', center: 'bottom', after: null, }, visible: { before: true, after: false, }, }],
    ['does not show unset boundary peeks when center is focused', () => resolveTerminalSessionGroupViewportProjection({ top: null, center: 'middle', bottom: null, }, 'center'), { slots: { top: null, center: 'middle', bottom: null, }, visible: { top: false, bottom: false, }, }],
    ['maps terminal top and bottom slots through the shared boundary projection', () => resolveTerminalSessionGroupViewportSlots({ top: 'top', center: 'middle', bottom: 'bottom', }, 'bottom'), { top: 'middle', center: 'bottom', bottom: null, }],
    ['replaces a fixed slot without duplicating the same session in another slot', () => resolveTerminalSessionGroupSlotReplacement({ top: 'a', center: 'b', bottom: 'c', }, 'a', 'bottom'), { top: null, center: 'b', bottom: 'a', }],
  ])('%s', (_label, actual, expected) => {
    expect(actual()).toEqual(expected);
  });











});
