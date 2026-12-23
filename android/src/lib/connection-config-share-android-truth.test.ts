import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const androidRoot = process.cwd();

function read(relativePath: string) {
  return readFileSync(join(androidRoot, relativePath), 'utf8');
}

describe('connection config share Android entry truth', () => {
  it('keeps the native zterm import intent filter registered for modular deep-link import', () => {
    const manifest = read('native/android/app/src/main/AndroidManifest.xml');

    expect(manifest).toContain('android.intent.action.VIEW');
    expect(manifest).toContain('android:scheme="zterm"');
    expect(manifest).toContain('android:host="connection"');
    expect(manifest).toContain('android:path="/import"');
  });
});
