import { dirname, resolve } from 'node:path';
import {
  getCachePackageDir,
  hasValidGeneratedPackageSync,
  replaceDirFromStageSync,
  restorePackageFromCacheAtBaseSync,
} from './codegen/cache.js';
import { emitGeneratedPackage } from './codegen/emit-package.js';
import { runOrvalForServices } from './codegen/orval-runner.js';
import { resolveTargetPackageDirs } from './codegen/resolve-target.js';
import {
  DEFAULT_ALIAS,
  DEFAULT_CONFIG_TEMPLATE,
  initConfigFile,
  loadConfig,
  normalizeAlias,
  normalizePrefix,
  parseJsonc,
  stripJsonc,
} from './config/load-config.js';
import { mergeOpenApiSpecs } from './openapi/merge.js';
import { applyPathPrefix, normalizeServiceSpec } from './openapi/normalize.js';
import { fetchFromGithub, type ExecGhFn } from './sources/fetch-github.js';
import { fetchFromUrls } from './sources/fetch-urls.js';
import { discoverViteProjects, type DiscoveredViteProject } from './vite/discover-projects.js';
import {
  injectAutoOpenApiIntoViteConfigFile,
  injectAutoOpenApiIntoViteConfigSource,
  type InjectResult,
} from './vite/inject-config.js';
import {
  VSCODE_EXTENSION_ID,
  VSCODE_VSIX_FILENAME,
  detectAvailableEditors,
  ensureVsCodeExtensionInstalled,
  getBundledVersion,
  getBundledVsixPath,
  getEditorStoragePath,
  getVsCodeExtensionStatus,
  getVsCodeStatePath,
  installVsCodeExtension,
  listEditorProfiles,
  readVsCodeState,
  selectAndInstallVsCodeExtension,
  uninstallVsCodeExtension,
  type EditorCommandResult,
  type EnsureVsCodeResult,
  type RunEditorFn,
  type SelectProfileInstallResult,
  type VsCodeAutoState,
  type VsCodeExtensionStatus,
  type VsCodeProfileInfo,
} from './vscode/install-vscode.js';
import type {
  AutoOpenApiConfig,
  FetchedSpec,
  Logger,
  NormalizedServiceSpec,
  OpenApiDocument,
  OpenApiMeta,
  OpenApiMetaApi,
  ResolvedConfig,
  UrlSourceEntry,
  UrlSourceObject,
} from './types.js';

export type {
  AutoOpenApiConfig,
  DiscoveredViteProject,
  EditorCommandResult,
  EnsureVsCodeResult,
  ExecGhFn,
  FetchedSpec,
  InjectResult,
  Logger,
  NormalizedServiceSpec,
  OpenApiDocument,
  OpenApiMeta,
  OpenApiMetaApi,
  ResolvedConfig,
  RunEditorFn,
  SelectProfileInstallResult,
  UrlSourceEntry,
  UrlSourceObject,
  VsCodeAutoState,
  VsCodeExtensionStatus,
  VsCodeProfileInfo,
};

export {
  DEFAULT_ALIAS,
  DEFAULT_CONFIG_TEMPLATE,
  VSCODE_EXTENSION_ID,
  VSCODE_VSIX_FILENAME,
  applyPathPrefix,
  detectAvailableEditors,
  discoverViteProjects,
  ensureVsCodeExtensionInstalled,
  fetchFromGithub,
  fetchFromUrls,
  getBundledVersion,
  getBundledVsixPath,
  getCachePackageDir,
  getEditorStoragePath,
  getVsCodeExtensionStatus,
  getVsCodeStatePath,
  hasValidGeneratedPackageSync,
  initConfigFile,
  injectAutoOpenApiIntoViteConfigFile,
  injectAutoOpenApiIntoViteConfigSource,
  installVsCodeExtension,
  listEditorProfiles,
  loadConfig,
  mergeOpenApiSpecs,
  normalizeAlias,
  normalizePrefix,
  normalizeServiceSpec,
  parseJsonc,
  readVsCodeState,
  resolveTargetPackageDirs,
  restorePackageFromCacheAtBaseSync,
  selectAndInstallVsCodeExtension,
  stripJsonc,
  uninstallVsCodeExtension,
};

export interface RestoreAutoOpenApiOptions {
  cwd?: string;
  configPath?: string;
  alias?: string;
  logger?: Logger;
}

export interface RestoreAutoOpenApiResult {
  status: 'restored' | 'already-present' | 'missing-cache';
  alias: string;
  primaryDir: string;
  cacheDir: string;
}

/**
 * Restores `node_modules/<alias>` offline from `node_modules/.cache/auto-openapi/<alias>`
 * if `npm install` pruned it. Ideal for `postinstall` hooks because it is instant,
 * requires no network/Orval, and never fails on fresh clones without a cache yet.
 */
export function restoreAutoOpenApiFromCache(
  options: RestoreAutoOpenApiOptions = {}
): RestoreAutoOpenApiResult {
  const cwd = resolve(options.cwd ?? process.cwd());
  let rootDir = cwd;
  let alias = normalizeAlias(options.alias ?? DEFAULT_ALIAS);

  try {
    const config = loadConfig({
      cwd,
      configPath: options.configPath,
      aliasOverride: options.alias,
    });
    rootDir = config.rootDir;
    alias = config.alias;
  } catch {
    // Allow restore even without an auto-openapi.jsonc in cwd by walking upward
  }

  const targets = resolveTargetPackageDirs({ rootDir, alias });
  const primaryDir = targets.primaryDir;
  const cacheDir = getCachePackageDir(primaryDir, alias);

  if (hasValidGeneratedPackageSync(primaryDir)) {
    return { status: 'already-present', alias, primaryDir, cacheDir };
  }

  if (hasValidGeneratedPackageSync(cacheDir)) {
    replaceDirFromStageSync(cacheDir, primaryDir);
    if (hasValidGeneratedPackageSync(primaryDir)) {
      options.logger?.info(`Cliente "${alias}" restaurado desde caché en ${primaryDir}.`);
      return { status: 'restored', alias, primaryDir, cacheDir };
    }
  }

  // Fallback: walk upward from cwd in case invoked from a nested workspace package
  let current = cwd;
  for (;;) {
    const attempt = restorePackageFromCacheAtBaseSync(current, alias);
    if (attempt.restored) {
      options.logger?.info(`Cliente "${alias}" restaurado desde caché en ${attempt.pkgDir}.`);
      return {
        status: 'restored',
        alias,
        primaryDir: attempt.pkgDir,
        cacheDir: attempt.cacheDir,
      };
    }
    if (hasValidGeneratedPackageSync(attempt.pkgDir)) {
      return {
        status: 'already-present',
        alias,
        primaryDir: attempt.pkgDir,
        cacheDir: attempt.cacheDir,
      };
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return { status: 'missing-cache', alias, primaryDir, cacheDir };
}

export interface RunAutoOpenApiOptions {
  cwd?: string;
  configPath?: string;
  alias?: string;
  /** Si es false, omite la inyección automática en los archivos `vite.config.*`. Default: true. */
  inject?: boolean;
  verbose?: boolean;
  logger?: Logger;
  /** Inyección para testing (reemplaza `globalThis.fetch` en modo `urls`). */
  fetchImpl?: typeof fetch;
  /** Inyección para testing (reemplaza llamadas al binario `gh` en modo GitHub). */
  execGh?: ExecGhFn;
}

export interface RunAutoOpenApiResult {
  config: ResolvedConfig;
  primaryDir: string;
  cacheDir: string;
  extraDirs: string[];
  meta: OpenApiMeta;
  discoveredProjects: DiscoveredViteProject[];
  viteConfigsUpdated: string[];
  viteConfigsUnchanged: string[];
  viteConfigsSkipped: Array<{ path: string; reason: string }>;
}

export function createConsoleLogger(verbose = false): Logger {
  return {
    info(message: string) {
      console.log(`[auto-openapi] ${message}`);
    },
    warn(message: string) {
      console.warn(`[auto-openapi] ⚠ ${message}`);
    },
    error(message: string) {
      console.error(`[auto-openapi] ✖ ${message}`);
    },
    debug(message: string) {
      if (verbose) {
        console.log(`[auto-openapi:debug] ${message}`);
      }
    },
  };
}

export async function runAutoOpenApi(
  options: RunAutoOpenApiOptions = {}
): Promise<RunAutoOpenApiResult> {
  const logger = options.logger ?? createConsoleLogger(options.verbose);

  // 1. Load configuration (JSONC)
  const config = loadConfig({
    cwd: options.cwd,
    configPath: options.configPath,
    aliasOverride: options.alias,
  });

  logger.debug(`Configuración cargada desde ${config.configPath} (modo: ${config.mode})`);

  // 2. Discover Vite projects
  const discoveredProjects = discoverViteProjects(config.rootDir, config.projects);
  logger.debug(`Proyectos Vite detectados: ${discoveredProjects.length}`);

  // 3. Fetch OpenAPI specifications
  const fetchedSpecs =
    config.mode === 'urls'
      ? await fetchFromUrls(config.urls, {
          rootDir: config.rootDir,
          logger,
          fetchImpl: options.fetchImpl,
        })
      : await fetchFromGithub({
          org: config.org,
          repoPrefix: config.repoPrefix,
          remotePath: config.remotePath,
          logger,
          execGh: options.execGh,
        });

  // 4. Normalize specs (proxyPrefix + servicePrefix without duplication) and merge
  const normalizedServices = fetchedSpecs.map((spec) =>
    normalizeServiceSpec(spec, config.proxyPrefix)
  );
  const mergedOpenApi = mergeOpenApiSpecs(normalizedServices);

  // 5. Resolve target node_modules/<alias> directories
  const targets = resolveTargetPackageDirs({
    rootDir: config.rootDir,
    alias: config.alias,
    projectDirs: discoveredProjects.map((p) => p.projectDir),
  });

  // 6. Generate fetch client with Orval and emit package into node_modules/<alias>
  const orvalRun = await runOrvalForServices(normalizedServices, logger);
  let emitResult;
  try {
    emitResult = await emitGeneratedPackage({
      alias: config.alias,
      proxyPrefix: config.proxyPrefix,
      primaryDir: targets.primaryDir,
      extraDirs: targets.extraDirs,
      workDir: orvalRun.workDir,
      serviceFiles: orvalRun.files,
      mergedOpenApi,
      logger,
    });
  } finally {
    await orvalRun.cleanup();
  }

  // 7. Inject Vite plugin & alias into discovered vite.config.* files
  const viteConfigsUpdated: string[] = [];
  const viteConfigsUnchanged: string[] = [];
  const viteConfigsSkipped: Array<{ path: string; reason: string }> = [];

  if (options.inject !== false) {
    for (const proj of discoveredProjects) {
      const res = injectAutoOpenApiIntoViteConfigFile(proj.viteConfigPath, {
        alias: config.alias,
      });

      if (res.reason === 'updated') {
        viteConfigsUpdated.push(proj.viteConfigPath);
        logger.info(`Plugin inyectado en ${proj.viteConfigPath}`);
      } else if (res.reason === 'already-configured') {
        viteConfigsUnchanged.push(proj.viteConfigPath);
        logger.debug(`Ya configurado: ${proj.viteConfigPath}`);
      } else {
        const msg = res.message ?? 'Formato de vite.config no soportado.';
        viteConfigsSkipped.push({ path: proj.viteConfigPath, reason: msg });
        logger.warn(`No se pudo modificar automáticamente ${proj.viteConfigPath}: ${msg}`);
      }
    }
  }

  logger.info(
    `Listo: ${emitResult.meta.apis.length} API(s) generadas en ${emitResult.primaryDir} (alias "${config.alias}").`
  );

  return {
    config,
    primaryDir: emitResult.primaryDir,
    cacheDir: emitResult.cacheDir,
    extraDirs: emitResult.extraDirs,
    meta: emitResult.meta,
    discoveredProjects,
    viteConfigsUpdated,
    viteConfigsUnchanged,
    viteConfigsSkipped,
  };
}
