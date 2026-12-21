import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Plugin, ResolvedConfig as ViteResolvedConfig } from 'vite';
import {
  getAliasSegments,
  restorePackageFromCacheAtBaseSync,
} from './codegen/cache.js';
import { DEFAULT_ALIAS, normalizeAlias } from './config/load-config.js';

export interface AutoOpenApiVitePluginOptions {
  /**
   * Alias del paquete generado en `node_modules/<alias>` (default: `"@api"`).
   */
  alias?: string;
  /**
   * Directorio raíz opcional desde donde buscar `node_modules/<alias>`.
   * Por defecto usa `config.root` de Vite.
   */
  root?: string;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findGeneratedPackageDir(startDir: string, alias: string): string | null {
  const aliasSegments = getAliasSegments(alias);
  const candidates = [resolve(startDir), resolve(process.cwd())];
  const visited = new Set<string>();

  for (const base of candidates) {
    let current = base;
    while (!visited.has(current)) {
      visited.add(current);
      const pkgDir = join(current, 'node_modules', ...aliasSegments);
      if (existsSync(join(pkgDir, 'api.js'))) {
        return pkgDir;
      }
      const restored = restorePackageFromCacheAtBaseSync(current, alias);
      if (restored.restored) {
        return restored.pkgDir;
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  return null;
}

/**
 * Vite plugin that binds the configured OpenAPI alias (default `"@api"`) to the
 * generated client in `node_modules/<alias>`, warns when missing, and guarantees
 * proper bundling during `vite build`.
 */
export function autoOpenApi(options: AutoOpenApiVitePluginOptions = {}): Plugin {
  const alias = normalizeAlias(options.alias ?? DEFAULT_ALIAS);
  let resolvedPkgDir: string | null = null;
  let viteConfig: ViteResolvedConfig | null = null;
  let warnedMissing = false;

  const missingMessage = () =>
    `[auto-openapi] No se encontró el cliente generado en "node_modules/${alias}". Ejecuta "npx auto-openapi" para generarlo.`;

  const warnOnce = () => {
    if (warnedMissing) return;
    warnedMissing = true;
    if (viteConfig) {
      viteConfig.logger.warn(missingMessage());
    } else {
      console.warn(missingMessage());
    }
  };

  return {
    name: 'auto-openapi',
    enforce: 'pre',

    config(userConfig) {
      const searchRoot = options.root ?? userConfig.root ?? process.cwd();
      resolvedPkgDir = findGeneratedPackageDir(searchRoot, alias);

      if (!resolvedPkgDir) {
        return {
          optimizeDeps: {
            exclude: [alias],
          },
        };
      }

      const exactAlias = new RegExp(`^${escapeRegExp(alias)}$`);
      return {
        resolve: {
          alias: [
            {
              find: `${alias}/openapi.json`,
              replacement: join(resolvedPkgDir, 'openapi.json'),
            },
            {
              find: `${alias}/meta.json`,
              replacement: join(resolvedPkgDir, 'meta.json'),
            },
            {
              find: exactAlias,
              replacement: join(resolvedPkgDir, 'api.js'),
            },
          ],
        },
        optimizeDeps: {
          exclude: [alias],
        },
      };
    },

    configResolved(config) {
      viteConfig = config;
      const searchRoot = options.root ?? config.root ?? process.cwd();
      resolvedPkgDir = findGeneratedPackageDir(searchRoot, alias);
      if (!resolvedPkgDir) {
        warnOnce();
      }
    },

    buildStart() {
      if (!resolvedPkgDir && viteConfig) {
        const searchRoot = options.root ?? viteConfig.root ?? process.cwd();
        resolvedPkgDir = findGeneratedPackageDir(searchRoot, alias);
        if (!resolvedPkgDir) {
          warnOnce();
        }
      }
    },

    resolveId(source) {
      if (
        source === alias ||
        source === `${alias}/openapi.json` ||
        source === `${alias}/meta.json`
      ) {
        const searchRoot = options.root ?? viteConfig?.root ?? process.cwd();
        const pkgDir = resolvedPkgDir ?? findGeneratedPackageDir(searchRoot, alias);

        if (!pkgDir) {
          this.error(missingMessage());
        }

        resolvedPkgDir = pkgDir;
        if (source === `${alias}/openapi.json`) {
          return join(pkgDir, 'openapi.json');
        }
        if (source === `${alias}/meta.json`) {
          return join(pkgDir, 'meta.json');
        }
        return join(pkgDir, 'api.js');
      }
      return null;
    },
  };
}

export default autoOpenApi;
