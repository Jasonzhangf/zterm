// @policy-pep
import { readFileSync } from 'node:fs';
import { resolveFirstExistingUrlPath } from './cli-path-utils.js';

export function resolveBundledApiDocPath(): string {
  return resolveFirstExistingUrlPath([
    new URL('../docs/zterm-interconnect-v1.md', import.meta.url),
    new URL('../../docs/zterm-interconnect-v1.md', import.meta.url),
    new URL('../../../../docs/api/zterm-interconnect-v1.md', import.meta.url),
  ], 'Bundled zterm-interconnect-v1.md API documentation not found in package.');
}

export function readBundledApiDoc(): string {
  return readFileSync(resolveBundledApiDocPath(), 'utf8');
}
