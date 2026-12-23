import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join, normalize } from 'path';
import { describe, expect, it } from 'vitest';
import { ALL_CORNER_SLOTS, validateShellModuleConfig } from './shell-skeleton';
import { createMonitorShellModuleConfig } from '../modules/monitor';

const root = process.cwd();

const DOMAIN_MODULE_IDS = [
  'client.domain_monitor',
] as const;

const DOMAIN_DIRS: Record<(typeof DOMAIN_MODULE_IDS)[number], string> = {
  'client.domain_monitor': 'src/modules/monitor',
};

const IMPORT_PATTERN =
  /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;

function listTsFiles(relativeDir: string): string[] {
  const results: string[] = [];
  const fullRoot = join(root, relativeDir);
  if (!existsSync(fullRoot)) {
    return results;
  }
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir))) {
      const rel = `${dir}/${entry}`;
      const st = statSync(join(root, rel));
      if (st.isDirectory()) {
        walk(rel);
      } else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith('.d.ts')) {
        results.push(rel);
      }
    }
  };
  walk(relativeDir);
  return results.sort();
}

function resolveRelativeSpec(fromFile: string, spec: string): string | null {
  if (spec.startsWith('.')) {
    return normalize(join(dirname(fromFile), spec)).replace(/\\/g, '/');
  }
  if (spec.startsWith('@/')) {
    return `src/${spec.slice(2)}`;
  }
  return null;
}

describe('v1 modular refactor — domain zero-coupling & three-layer skeleton truth gate', () => {
  const moduleRegistry = JSON.parse(
    readFileSync(join(root, 'docs/module-registry.json'), 'utf8'),
  ) as {
    modules: Array<{
      module_id: string;
      status?: string;
      owned_paths?: string[];
      forbidden_resources?: string[];
    }>;
  };

  const edgeRegistry = JSON.parse(
    readFileSync(join(root, 'docs/edge-registry.json'), 'utf8'),
  ) as {
    import_edges: Array<{
      from_module: string;
      to_module: string;
      status: string;
    }>;
  };

  it('registers shell_skeleton, monitor_probe, and client.domain_monitor as active', () => {
    const byId = new Map(moduleRegistry.modules.map((m) => [m.module_id, m]));
    for (const requiredId of [
      'client.shell_skeleton',
      'client.monitor_probe',
      ...DOMAIN_MODULE_IDS,
    ]) {
      const mod = byId.get(requiredId);
      expect(mod, `missing module ${requiredId}`).toBeDefined();
      expect(mod?.status).toBe('active');
    }
    expect(byId.has('client.domain_tui')).toBe(false);
    expect(byId.has('client.domain_stream')).toBe(false);
  });

  it('forbids retired duplicate domain modules from import_edges', () => {
    const retiredSet = new Set(['client.domain_tui', 'client.domain_stream']);
    const retiredEdges = edgeRegistry.import_edges.filter(
      (edge) => retiredSet.has(edge.from_module) || retiredSet.has(edge.to_module),
    );
    expect(retiredEdges).toEqual([]);
  });

  it('enforces zero physical imports from daemon server paths in src/modules/monitor', () => {
    const violations: string[] = [];

    for (const [moduleId, dir] of Object.entries(DOMAIN_DIRS)) {
      const files = listTsFiles(dir);
      expect(files.length, `${moduleId} must contain module manifest sources`).toBeGreaterThan(0);

      for (const file of files) {
        const content = readFileSync(join(root, file), 'utf8');
        for (const match of content.matchAll(IMPORT_PATTERN)) {
          const spec = match[1] ?? match[2] ?? match[3];
          if (!spec) continue;
          const resolved = resolveRelativeSpec(file, spec);
          if (!resolved) continue;

          for (const [otherId, otherDir] of Object.entries(DOMAIN_DIRS)) {
            if (otherId === moduleId) continue;
            if (resolved === otherDir || resolved.startsWith(`${otherDir}/`)) {
              violations.push(`${file} (${moduleId}) illegally imports ${spec} -> ${otherDir}`);
            }
          }
          if (resolved.startsWith('src/server/')) {
            violations.push(`${file} (${moduleId}) illegally imports daemon server path ${spec}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('keeps Layer 1 monitor-probe and Layer 2 shell-skeleton free of domain-module, page, or daemon imports', () => {
    const violations: string[] = [];
    const foundationFiles = [
      ...listTsFiles('src/lib/shell-skeleton').filter((f) => !/\.test\.tsx?$/.test(f)),
      ...listTsFiles('src/lib/monitor-probe').filter((f) => !/\.test\.tsx?$/.test(f)),
    ];

    expect(foundationFiles.length).toBeGreaterThan(0);

    for (const file of foundationFiles) {
      const content = readFileSync(join(root, file), 'utf8');
      for (const match of content.matchAll(IMPORT_PATTERN)) {
        const spec = match[1] ?? match[2] ?? match[3];
        if (!spec) continue;
        const resolved = resolveRelativeSpec(file, spec);
        if (!resolved) continue;

        if (
          resolved.startsWith('src/modules/') ||
          resolved.startsWith('src/pages/') ||
          resolved.startsWith('src/server/') ||
          resolved.startsWith('src/contexts/')
        ) {
          violations.push(`${file} illegally depends on upper/sibling runtime ${spec} (${resolved})`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('validates declarative 4-corner ShellModuleConfig contract for monitor', () => {
    const configs = [createMonitorShellModuleConfig()];

    expect(configs.map((c) => c.moduleId)).toEqual(['monitor']);

    for (const cfg of configs) {
      const check = validateShellModuleConfig(cfg);
      expect(check, `${cfg.moduleId} validation failed`).toEqual({
        valid: true,
        errors: [],
      });
      for (const slot of ALL_CORNER_SLOTS) {
        expect(cfg.corners[slot].slot).toBe(slot);
      }
    }
  });
});
