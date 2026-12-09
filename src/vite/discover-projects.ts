import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const VITE_CONFIG_FILENAMES = [
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cts',
  'vite.config.cjs',
] as const;

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.next', '.nuxt', 'coverage']);

export interface DiscoveredViteProject {
  projectDir: string;
  viteConfigPath: string;
}

function wildcardToRegExp(segment: string): RegExp {
  const escaped = segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function expandSegments(currentDir: string, segments: string[], index: number, out: Set<string>): void {
  if (index >= segments.length) {
    out.add(resolve(currentDir));
    return;
  }

  const segment = segments[index];

  if (segment === '' || segment === '.') {
    expandSegments(currentDir, segments, index + 1, out);
    return;
  }

  if (segment === '**') {
    // Match 0 directories
    expandSegments(currentDir, segments, index + 1, out);
    // Match 1+ subdirectories recursively
    if (!existsSync(currentDir)) return;
    let entries;
    try {
      entries = readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name)) continue;
      const nextDir = join(currentDir, entry.name);
      expandSegments(nextDir, segments, index, out);
    }
    return;
  }

  if (segment.includes('*')) {
    if (!existsSync(currentDir)) return;
    let entries;
    try {
      entries = readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    const regex = wildcardToRegExp(segment);
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (!regex.test(entry.name)) continue;
      const candidate = join(currentDir, entry.name);
      if (index === segments.length - 1) {
        out.add(resolve(candidate));
      } else if (entry.isDirectory()) {
        expandSegments(candidate, segments, index + 1, out);
      }
    }
    return;
  }

  const nextPath = join(currentDir, segment);
  if (existsSync(nextPath)) {
    expandSegments(nextPath, segments, index + 1, out);
  }
}

function findViteConfigInDir(dir: string): string | null {
  for (const filename of VITE_CONFIG_FILENAMES) {
    const candidate = join(dir, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolves relative project paths (supporting `*` and `**` wildcards) and detects all
 * directories containing a `vite.config.*` file.
 */
export function discoverViteProjects(rootDir: string, patterns: string[]): DiscoveredViteProject[] {
  const absRoot = resolve(rootDir);
  const matchedPaths = new Set<string>();

  for (const rawPattern of patterns) {
    const normalized = rawPattern.trim().replace(/\\/g, '/');
    if (!normalized) continue;

    if (!normalized.includes('*')) {
      const target = isAbsolute(normalized) ? resolve(normalized) : resolve(absRoot, normalized);
      if (existsSync(target)) {
        matchedPaths.add(target);
      }
      continue;
    }

    const baseDir = isAbsolute(normalized) ? '/' : absRoot;
    const segments = normalized.split('/').filter((s, idx) => !(idx === 0 && s === ''));
    expandSegments(baseDir, segments, 0, matchedPaths);
  }

  const byConfigPath = new Map<string, DiscoveredViteProject>();

  for (const candidate of matchedPaths) {
    let stat;
    try {
      stat = statSync(candidate);
    } catch {
      continue;
    }

    if (stat.isFile()) {
      const baseName = candidate.split(/[\\/]/).pop() ?? '';
      if ((VITE_CONFIG_FILENAMES as readonly string[]).includes(baseName)) {
        const absConfig = resolve(candidate);
        byConfigPath.set(absConfig, {
          projectDir: dirname(absConfig),
          viteConfigPath: absConfig,
        });
      }
    } else if (stat.isDirectory()) {
      const configFile = findViteConfigInDir(candidate);
      if (configFile) {
        const absConfig = resolve(configFile);
        byConfigPath.set(absConfig, {
          projectDir: resolve(candidate),
          viteConfigPath: absConfig,
        });
      }
    }
  }

  return Array.from(byConfigPath.values()).sort((a, b) =>
    a.viteConfigPath.localeCompare(b.viteConfigPath)
  );
}
