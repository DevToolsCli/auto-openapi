import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { cp, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export const CACHE_SUBDIR_SEGMENTS = ['.cache', 'auto-openapi'] as const;

export function getAliasSegments(alias: string): string[] {
  return alias
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);
}

/**
 * Derives `<node_modules>/.cache/auto-openapi/<alias>` from `<node_modules>/<alias>`.
 * Dot-directories inside `node_modules/` (like `.cache`) are ignored by npm's Arborist
 * pruning during `npm install`, while remaining outside Git.
 */
export function getCachePackageDir(primaryDir: string, alias: string): string {
  const segments = getAliasSegments(alias);
  let nodeModulesDir = resolve(primaryDir);
  for (let i = 0; i < segments.length; i++) {
    nodeModulesDir = dirname(nodeModulesDir);
  }
  return join(nodeModulesDir, ...CACHE_SUBDIR_SEGMENTS, ...segments);
}

export function getCachePackageDirFromBase(baseDir: string, alias: string): string {
  const segments = getAliasSegments(alias);
  return join(resolve(baseDir), 'node_modules', ...CACHE_SUBDIR_SEGMENTS, ...segments);
}

export function hasValidGeneratedPackageSync(dir: string): boolean {
  return (
    existsSync(join(dir, 'api.js')) &&
    existsSync(join(dir, 'meta.json')) &&
    existsSync(join(dir, 'package.json'))
  );
}

function makeTempSiblingDir(destDir: string): string {
  const parent = dirname(resolve(destDir));
  const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return join(parent, `.tmp-auto-openapi-${nonce}`);
}

/**
 * Atomically replaces `destDir` with a fresh copy of `srcDir`.
 * Copies into a sibling temp dir first so a failure or interruption never leaves
 * `destDir` half-written or empty.
 */
export async function replaceDirFromStage(srcDir: string, destDir: string): Promise<void> {
  const absDest = resolve(destDir);
  const parent = dirname(absDest);
  await mkdir(parent, { recursive: true });

  const tempDir = makeTempSiblingDir(absDest);
  try {
    await cp(srcDir, tempDir, { recursive: true, force: true });
    await rm(absDest, { recursive: true, force: true });
    try {
      await rename(tempDir, absDest);
    } catch {
      // Cross-device or transient Windows handle fallback
      await mkdir(absDest, { recursive: true });
      await cp(tempDir, absDest, { recursive: true, force: true });
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Synchronous variant of `replaceDirFromStage` for Vite plugin config hooks
 * and VS Code discovery auto-recovery.
 */
export function replaceDirFromStageSync(srcDir: string, destDir: string): void {
  const absDest = resolve(destDir);
  const parent = dirname(absDest);
  mkdirSync(parent, { recursive: true });

  const tempDir = makeTempSiblingDir(absDest);
  try {
    cpSync(srcDir, tempDir, { recursive: true, force: true });
    rmSync(absDest, { recursive: true, force: true });
    try {
      renameSync(tempDir, absDest);
    } catch {
      mkdirSync(absDest, { recursive: true });
      cpSync(tempDir, absDest, { recursive: true, force: true });
    }
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup errors */
    }
  }
}

export interface SyncRestoreResult {
  restored: boolean;
  pkgDir: string;
  cacheDir: string;
}

/**
 * If `node_modules/<alias>` is missing/incomplete at `baseDir` (e.g. wiped by `npm install`)
 * while `node_modules/.cache/auto-openapi/<alias>` has a valid backup, restores it immediately.
 */
export function restorePackageFromCacheAtBaseSync(
  baseDir: string,
  alias: string
): SyncRestoreResult {
  const segments = getAliasSegments(alias);
  const pkgDir = join(resolve(baseDir), 'node_modules', ...segments);
  const cacheDir = getCachePackageDirFromBase(baseDir, alias);

  if (hasValidGeneratedPackageSync(pkgDir)) {
    return { restored: false, pkgDir, cacheDir };
  }
  if (!hasValidGeneratedPackageSync(cacheDir)) {
    return { restored: false, pkgDir, cacheDir };
  }

  try {
    replaceDirFromStageSync(cacheDir, pkgDir);
    return { restored: hasValidGeneratedPackageSync(pkgDir), pkgDir, cacheDir };
  } catch {
    return { restored: false, pkgDir, cacheDir };
  }
}
