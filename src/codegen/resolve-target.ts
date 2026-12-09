import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

export interface ResolvedTargetDirectories {
  /** Primary directory where the generated package is written (`<base>/node_modules/<alias>`). */
  primaryDir: string;
  /** Additional target directories for projects outside the primary `node_modules` tree. */
  extraDirs: string[];
}

function findNearestNodeModulesBase(startDir: string): string | null {
  let current = resolve(startDir);
  while (true) {
    if (existsSync(join(current, 'node_modules'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function isInsideOrSame(childDir: string, parentDir: string): boolean {
  const rel = relative(resolve(parentDir), resolve(childDir));
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/') && !/^[a-zA-Z]:/.test(rel));
}

/**
 * Resolves where `node_modules/<alias>` should be written for both monorepos (hoisted)
 * and standalone projects (local `node_modules`), plus any external project roots.
 */
export function resolveTargetPackageDirs(options: {
  rootDir: string;
  alias: string;
  projectDirs?: string[];
}): ResolvedTargetDirectories {
  const rootDir = resolve(options.rootDir);
  const aliasSegments = options.alias.split('/');

  // Prefer node_modules in rootDir if it exists or if package.json is in rootDir;
  // otherwise walk upward to find a hoisted monorepo node_modules.
  let primaryBase = rootDir;
  if (!existsSync(join(rootDir, 'node_modules'))) {
    const ancestorBase = findNearestNodeModulesBase(rootDir);
    if (ancestorBase && !existsSync(join(rootDir, 'package.json'))) {
      primaryBase = ancestorBase;
    }
  }

  const primaryDir = join(primaryBase, 'node_modules', ...aliasSegments);
  const extraDirsSet = new Set<string>();

  for (const projectDir of options.projectDirs ?? []) {
    const absProject = resolve(projectDir);
    // If the project is inside primaryBase, Node/TS/Vite upward resolution finds primaryDir automatically.
    // Only add an extra target if the project lives outside primaryBase.
    if (!isInsideOrSame(absProject, primaryBase)) {
      const projBase = findNearestNodeModulesBase(absProject) ?? absProject;
      const candidate = join(projBase, 'node_modules', ...aliasSegments);
      if (candidate !== primaryDir) {
        extraDirsSet.add(candidate);
      }
    }
  }

  return {
    primaryDir,
    extraDirs: Array.from(extraDirsSet),
  };
}
