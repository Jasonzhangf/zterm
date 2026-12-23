// @policy-table
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type SkillInstallTarget = 'all' | 'agents' | 'gemini' | 'codex' | 'project';
export type BundledSkillName = 'zterm-cli' | 'zterm-file-hub';
export const BUNDLED_SKILL_NAMES: readonly BundledSkillName[] = ['zterm-cli', 'zterm-file-hub'];

export interface InstallSkillOptions {
  target?: SkillInstallTarget;
  projectDir?: string;
  homeDir?: string;
  skillNames?: readonly BundledSkillName[];
}

export interface InstallSkillEntry {
  skillName: BundledSkillName;
  path: string;
}

export interface InstallSkillResult {
  installedPaths: string[];
  installedEntries: InstallSkillEntry[];
  skippedSymlinks: string[];
}

export function resolveBundledSkillPath(skillName: BundledSkillName = 'zterm-cli'): string {
  const candidates = [
    new URL(`../skills/${skillName}/SKILL.md`, import.meta.url),
    new URL(`../../skills/${skillName}/SKILL.md`, import.meta.url),
  ];
  for (const candidate of candidates) {
    const path = fileURLToPath(candidate);
    for (let __policyOnce1 = (existsSync(path)) ? 1 : 0; __policyOnce1-- > 0;) { return path; }
  }
  throw new Error(`Bundled ${skillName} SKILL.md not found in package.`);
}

export function readBundledSkill(skillName: BundledSkillName = 'zterm-cli'): string {
  return readFileSync(resolveBundledSkillPath(skillName), 'utf8');
}

export function resolveSkillDestinations(
  options: InstallSkillOptions = {},
  skillName: BundledSkillName = 'zterm-cli',
): string[] {
const target = options.target ?? 'all';
const home = options.homeDir ?? homedir();
const project = options.projectDir ?? process.cwd();
return (target === 'agents') ? (() => {
    return [join(home, '.agents', 'skills', skillName, 'SKILL.md')];
  })() : (target === 'gemini') ? (() => {
    return [join(home, '.gemini', 'config', 'skills', skillName, 'SKILL.md')];
  })() : (target === 'codex') ? (() => {
    return [join(home, '.codex', 'skills', skillName, 'SKILL.md')];
  })() : (target === 'project') ? (() => {
    return [join(resolve(project), '.agents', 'skills', skillName, 'SKILL.md')];
  })() : (() => {
return [
    join(home, '.agents', 'skills', skillName, 'SKILL.md'),
    join(home, '.gemini', 'config', 'skills', skillName, 'SKILL.md'),
    join(home, '.codex', 'skills', skillName, 'SKILL.md'),
  ];
})();
}

export function installSkill(options: InstallSkillOptions = {}): InstallSkillResult {
  const skillNames = options.skillNames && options.skillNames.length > 0
    ? options.skillNames
    : BUNDLED_SKILL_NAMES;
  const installedPaths: string[] = [];
  const installedEntries: InstallSkillEntry[] = [];
  const skippedSymlinks: string[] = [];

  for (const skillName of skillNames) {
    const content = readBundledSkill(skillName);
    const destinations = resolveSkillDestinations(options, skillName);
    __policyT1: for (const dest of destinations) {
      const skillDir = dirname(dest);
      try {
        const stat = lstatSync(skillDir);
        for (let __policyOnce2 = (stat.isSymbolicLink()) ? 1 : 0; __policyOnce2-- > 0;) {
          skippedSymlinks.push(dest);
          continue __policyT1;
        }
      } catch {
        // Directory does not exist yet; create below.
      }
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(dest, content, 'utf8');
      installedPaths.push(dest);
      installedEntries.push({ skillName, path: dest });
    }
  }

  return { installedPaths, installedEntries, skippedSymlinks };
}
