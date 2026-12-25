// @policy-pep
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function resolveBundledApiDocPath(): string {
  const candidates = [
    new URL('../docs/zterm-interconnect-v1.md', import.meta.url),
    new URL('../../docs/zterm-interconnect-v1.md', import.meta.url),
    new URL('../../../../docs/api/zterm-interconnect-v1.md', import.meta.url),
  ];
  for (const candidate of candidates) {
    const path = fileURLToPath(candidate);
        if ((existsSync(path))) {
      return path; 
    }
  }
  throw new Error('Bundled zterm-interconnect-v1.md API documentation not found in package.');
}

export function readBundledApiDoc(): string {
  return readFileSync(resolveBundledApiDocPath(), 'utf8');
}
