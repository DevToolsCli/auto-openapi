import fs from 'node:fs';
import path from 'node:path';

export interface OpenApiMetaApi {
  name: string;
  repo: string;
  prefix: string;
}

export interface OpenApiMeta {
  schemaVersion: 1;
  alias: string;
  proxyPrefix: string;
  generatedAt: string;
  apis: OpenApiMetaApi[];
}

export interface EndpointInfo {
  service: string;
  fnName: string;
  urlFnName?: string;
  httpMethod: string;
  path: string;
  operationId?: string;
  summary?: string;
  description?: string;
  responseStatuses: string[];
}

export interface ServiceIndex {
  name: string;
  repo: string;
  prefix: string;
  endpoints: EndpointInfo[];
  methodsByName: Map<string, EndpointInfo>;
}

export interface AutoOpenApiProjectContext {
  rootDir: string;
  configPath: string | null;
  alias: string;
  packageDir: string | null;
  generated: boolean;
  restoredFromCache?: boolean;
  meta: OpenApiMeta | null;
  services: ServiceIndex[];
  servicesByName: Map<string, ServiceIndex>;
  endpoints: EndpointInfo[];
}

const CONFIG_FILENAMES = ['auto-openapi.jsonc', 'auto-openapi.json'] as const;
const HTTP_METHODS = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'head',
  'trace',
]);

export function stripJsonc(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

function parseJsoncSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(stripJsonc(raw));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeAlias(raw: unknown): string {
  if (typeof raw !== 'string') return '@api';
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, '');
  return cleaned || '@api';
}

function toCamelCase(input: string): string {
  const cleaned = input.replace(/[^a-zA-Z0-9]+/g, ' ').trim();
  if (!cleaned) return '';
  const parts = cleaned.split(/\s+/);
  return parts
    .map((part, idx) =>
      idx === 0
        ? part.charAt(0).toLowerCase() + part.slice(1)
        : part.charAt(0).toUpperCase() + part.slice(1)
    )
    .join('');
}

function extractServiceDtsFunctions(dtsPath: string): string[] {
  if (!fs.existsSync(dtsPath)) return [];
  try {
    const content = fs.readFileSync(dtsPath, 'utf8');
    const regex = /export\s+declare\s+const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*:/g;
    const names: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      names.push(match[1]);
    }
    return names;
  } catch {
    return [];
  }
}

function readMetaJson(packageDir: string): OpenApiMeta | null {
  const metaPath = path.join(packageDir, 'meta.json');
  const parsed = parseJsoncSafe(metaPath);
  if (!parsed) return null;
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.apis)) return null;

  const apis: OpenApiMetaApi[] = [];
  for (const item of parsed.apis) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as Record<string, unknown>).name === 'string'
    ) {
      const rec = item as Record<string, unknown>;
      apis.push({
        name: String(rec.name),
        repo: typeof rec.repo === 'string' ? rec.repo : String(rec.name),
        prefix: typeof rec.prefix === 'string' ? rec.prefix : '',
      });
    }
  }

  return {
    schemaVersion: 1,
    alias: normalizeAlias(parsed.alias),
    proxyPrefix: typeof parsed.proxyPrefix === 'string' ? parsed.proxyPrefix : '',
    generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : '',
    apis,
  };
}

function matchServiceForPath(
  routePath: string,
  apis: OpenApiMetaApi[]
): OpenApiMetaApi | null {
  let best: OpenApiMetaApi | null = null;
  let bestLen = -1;

  for (const api of apis) {
    const prefix = api.prefix.replace(/\/+$/, '');
    if (!prefix) {
      if (bestLen < 0) {
        best = api;
        bestLen = 0;
      }
      continue;
    }
    if (
      (routePath === prefix || routePath.startsWith(`${prefix}/`)) &&
      prefix.length > bestLen
    ) {
      best = api;
      bestLen = prefix.length;
    }
  }

  return best;
}

function resolveFunctionNameForOperation(
  operationId: string | undefined,
  httpMethod: string,
  routePath: string,
  serviceName: string,
  dtsFnNames: string[]
): { fnName: string; urlFnName?: string } {
  const nonUrlFns = dtsFnNames.filter((n) => !(n.startsWith('get') && n.endsWith('Url')));
  const urlFns = new Set(dtsFnNames.filter((n) => n.startsWith('get') && n.endsWith('Url')));

  const candidates: string[] = [];
  if (operationId) {
    candidates.push(operationId);
    candidates.push(toCamelCase(operationId));
    // auto-openapi disambiguates colliding operationIds as `<service>_<operationId>`
    const stripped = operationId.startsWith(`${serviceName}_`)
      ? operationId.slice(serviceName.length + 1)
      : operationId;
    if (stripped !== operationId) {
      candidates.push(stripped);
      candidates.push(toCamelCase(stripped));
    }
  }
  candidates.push(toCamelCase(`${httpMethod} ${routePath}`));

  let matched = nonUrlFns.find((fn) => candidates.includes(fn));
  if (!matched) {
    const lowerCandidates = new Set(candidates.map((c) => c.toLowerCase()));
    matched = nonUrlFns.find((fn) => lowerCandidates.has(fn.toLowerCase()));
  }

  const fnName = matched ?? toCamelCase(operationId || `${httpMethod} ${routePath}`);
  const pascal = fnName ? fnName.charAt(0).toUpperCase() + fnName.slice(1) : '';
  const expectedUrlFn = pascal ? `get${pascal}Url` : undefined;
  const urlFnName = expectedUrlFn && urlFns.has(expectedUrlFn) ? expectedUrlFn : undefined;

  return { fnName, urlFnName };
}

function buildServicesIndex(packageDir: string, meta: OpenApiMeta): {
  services: ServiceIndex[];
  servicesByName: Map<string, ServiceIndex>;
  endpoints: EndpointInfo[];
} {
  const services: ServiceIndex[] = [];
  const servicesByName = new Map<string, ServiceIndex>();
  const dtsFunctionsByService = new Map<string, string[]>();

  for (const api of meta.apis) {
    const svcIndex: ServiceIndex = {
      name: api.name,
      repo: api.repo,
      prefix: api.prefix,
      endpoints: [],
      methodsByName: new Map(),
    };
    services.push(svcIndex);
    servicesByName.set(api.name, svcIndex);

    const dtsPath = path.join(packageDir, 'services', `${api.name}.d.ts`);
    dtsFunctionsByService.set(api.name, extractServiceDtsFunctions(dtsPath));
  }

  const openapiDoc = parseJsoncSafe(path.join(packageDir, 'openapi.json'));
  const pathsObj =
    openapiDoc && typeof openapiDoc.paths === 'object' && openapiDoc.paths !== null
      ? (openapiDoc.paths as Record<string, unknown>)
      : {};

  const endpoints: EndpointInfo[] = [];

  for (const [routePath, pathItem] of Object.entries(pathsObj)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    const matchedApi = matchServiceForPath(routePath, meta.apis);
    if (!matchedApi) continue;

    const svcIndex = servicesByName.get(matchedApi.name);
    if (!svcIndex) continue;

    const dtsFns = dtsFunctionsByService.get(matchedApi.name) ?? [];

    for (const [methodKey, rawOp] of Object.entries(pathItem as Record<string, unknown>)) {
      const lowerMethod = methodKey.toLowerCase();
      if (!HTTP_METHODS.has(lowerMethod) || !rawOp || typeof rawOp !== 'object') continue;

      const op = rawOp as Record<string, unknown>;
      const operationId = typeof op.operationId === 'string' ? op.operationId : undefined;
      const summary = typeof op.summary === 'string' ? op.summary.trim() : undefined;
      const description = typeof op.description === 'string' ? op.description.trim() : undefined;
      const responsesObj =
        op.responses && typeof op.responses === 'object'
          ? (op.responses as Record<string, unknown>)
          : {};
      const responseStatuses = Object.keys(responsesObj).sort();

      const { fnName, urlFnName } = resolveFunctionNameForOperation(
        operationId,
        lowerMethod,
        routePath,
        matchedApi.name,
        dtsFns
      );

      const endpoint: EndpointInfo = {
        service: matchedApi.name,
        fnName,
        urlFnName,
        httpMethod: lowerMethod.toUpperCase(),
        path: routePath,
        operationId,
        summary,
        description,
        responseStatuses,
      };

      svcIndex.endpoints.push(endpoint);
      if (fnName) svcIndex.methodsByName.set(fnName, endpoint);
      if (urlFnName) svcIndex.methodsByName.set(urlFnName, endpoint);
      endpoints.push(endpoint);
    }
  }

  endpoints.sort((a, b) =>
    a.service !== b.service
      ? a.service.localeCompare(b.service)
      : a.path !== b.path
        ? a.path.localeCompare(b.path)
        : a.httpMethod.localeCompare(b.httpMethod)
  );

  return { services, servicesByName, endpoints };
}

function hasValidGeneratedDir(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, 'api.js')) &&
    fs.existsSync(path.join(dir, 'meta.json')) &&
    fs.existsSync(path.join(dir, 'package.json'))
  );
}

function tryRestoreFromCacheAtBase(baseDir: string, aliasSegments: string[]): boolean {
  const cacheDir = path.join(baseDir, 'node_modules', '.cache', 'auto-openapi', ...aliasSegments);
  if (!hasValidGeneratedDir(cacheDir)) return false;

  const targetDir = path.join(baseDir, 'node_modules', ...aliasSegments);
  const parentDir = path.dirname(targetDir);
  const tempDir = path.join(
    parentDir,
    `.tmp-auto-openapi-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  );

  try {
    fs.mkdirSync(parentDir, { recursive: true });
    fs.cpSync(cacheDir, tempDir, { recursive: true, force: true });
    fs.rmSync(targetDir, { recursive: true, force: true });
    try {
      fs.renameSync(tempDir, targetDir);
    } catch {
      fs.mkdirSync(targetDir, { recursive: true });
      fs.cpSync(tempDir, targetDir, { recursive: true, force: true });
    }
    return hasValidGeneratedDir(targetDir);
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup */
    }
  }
}

/**
 * Walks upward from `startPath` (file or directory) to locate `auto-openapi.jsonc`/`.json`
 * and `node_modules/<alias>/meta.json` (`schemaVersion: 1`).
 * If `node_modules/<alias>` was pruned (e.g. by `npm install`), automatically restores it
 * from `node_modules/.cache/auto-openapi/<alias>` when available.
 */
export function findAutoOpenApiContext(startPath: string): AutoOpenApiProjectContext | null {
  let startDir = path.resolve(startPath);
  try {
    if (fs.existsSync(startDir) && fs.statSync(startDir).isFile()) {
      startDir = path.dirname(startDir);
    }
  } catch {
    startDir = path.dirname(startDir);
  }

  let configPath: string | null = null;
  let configRootDir: string | null = null;
  let alias = '@api';

  // Pass 1: find nearest auto-openapi.jsonc / auto-openapi.json
  let current = startDir;
  for (;;) {
    for (const filename of CONFIG_FILENAMES) {
      const candidate = path.join(current, filename);
      if (fs.existsSync(candidate)) {
        configPath = candidate;
        configRootDir = current;
        const parsed = parseJsoncSafe(candidate);
        if (parsed?.alias) {
          alias = normalizeAlias(parsed.alias);
        }
        break;
      }
    }
    if (configPath) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  // Pass 2: walk upward from startDir (and configRootDir) to find node_modules/<alias>/meta.json
  // If pruned by `npm install`, automatically self-heal from `node_modules/.cache/auto-openapi/<alias>`.
  const aliasSegments = alias.split('/').filter(Boolean);
  let packageDir: string | null = null;
  let meta: OpenApiMeta | null = null;
  let packageBaseDir: string | null = null;
  let restoredFromCache = false;

  current = startDir;
  for (;;) {
    const candidateDir = path.join(current, 'node_modules', ...aliasSegments);
    let candidateMeta = readMetaJson(candidateDir);
    if (!candidateMeta && tryRestoreFromCacheAtBase(current, aliasSegments)) {
      candidateMeta = readMetaJson(candidateDir);
      if (candidateMeta) {
        restoredFromCache = true;
      }
    }
    if (candidateMeta) {
      packageDir = candidateDir;
      meta = candidateMeta;
      packageBaseDir = current;
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  if (!configPath && !meta) {
    return null;
  }

  const rootDir = configRootDir ?? packageBaseDir ?? startDir;
  if (meta && packageDir) {
    const { services, servicesByName, endpoints } = buildServicesIndex(packageDir, meta);
    return {
      rootDir,
      configPath,
      alias: meta.alias || alias,
      packageDir,
      generated: true,
      restoredFromCache,
      meta,
      services,
      servicesByName,
      endpoints,
    };
  }

  return {
    rootDir,
    configPath,
    alias,
    packageDir: null,
    generated: false,
    meta: null,
    services: [],
    servicesByName: new Map(),
    endpoints: [],
  };
}

function statMtimeMsSafe(filePath: string | null): number | null {
  if (!filePath) return null;
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

interface CacheEntry {
  ctx: AutoOpenApiProjectContext | null;
  checkedAt: number;
  metaPath: string | null;
  metaMtimeMs: number | null;
  configPath: string | null;
  configMtimeMs: number | null;
}

function buildCacheEntry(ctx: AutoOpenApiProjectContext | null, now: number): CacheEntry {
  const metaPath = ctx?.packageDir ? path.join(ctx.packageDir, 'meta.json') : null;
  const configPath = ctx?.configPath ?? null;
  return {
    ctx,
    checkedAt: now,
    metaPath,
    metaMtimeMs: statMtimeMsSafe(metaPath),
    configPath,
    configMtimeMs: statMtimeMsSafe(configPath),
  };
}

function hasContextChanged(
  prev: AutoOpenApiProjectContext | null,
  next: AutoOpenApiProjectContext | null
): boolean {
  if (!prev && !next) return false;
  if (!prev || !next) return true;
  return (
    prev.generated !== next.generated ||
    prev.alias !== next.alias ||
    prev.services.length !== next.services.length ||
    prev.endpoints.length !== next.endpoints.length ||
    prev.meta?.generatedAt !== next.meta?.generatedAt
  );
}

/**
 * Self-validating cache for `findAutoOpenApiContext`:
 * - Works even when `node_modules/@api/meta.json` lives outside the opened VS Code
 *   workspace folder (e.g. monorepo root while editing `packages/page-login`).
 * - Never relies on VS Code's FileSystemWatcher (which excludes `node_modules` by default).
 * - Detects creation, regeneration, or deletion (e.g. `npm install`) of `meta.json` via fast `statSync`.
 */
export class AutoOpenApiContextCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(
    private readonly options: {
      revalidateIntervalMs?: number;
      onContextChange?: () => void;
      onAutoRestored?: (ctx: AutoOpenApiProjectContext) => void;
      now?: () => number;
    } = {}
  ) {}

  private get revalidateIntervalMs(): number {
    return this.options.revalidateIntervalMs ?? 300;
  }

  private getNow(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  getForPath(filePath: string): AutoOpenApiProjectContext | null {
    const resolved = path.resolve(filePath);
    let dir = resolved;
    try {
      if (!fs.existsSync(resolved) || fs.statSync(resolved).isFile()) {
        dir = path.dirname(resolved);
      }
    } catch {
      dir = path.dirname(resolved);
    }

    const now = this.getNow();
    const existing = this.entries.get(dir);

    if (existing) {
      if (now - existing.checkedAt < this.revalidateIntervalMs) {
        return existing.ctx;
      }

      if (existing.ctx?.generated && existing.metaPath) {
        const currentMetaMtime = statMtimeMsSafe(existing.metaPath);
        const currentConfigMtime = statMtimeMsSafe(existing.configPath);
        if (
          currentMetaMtime !== null &&
          currentMetaMtime === existing.metaMtimeMs &&
          currentConfigMtime === existing.configMtimeMs
        ) {
          existing.checkedAt = now;
          return existing.ctx;
        }
      }

      const fresh = findAutoOpenApiContext(filePath);
      const changed = hasContextChanged(existing.ctx, fresh);
      this.entries.set(dir, buildCacheEntry(fresh, now));
      if (fresh?.restoredFromCache) {
        this.options.onAutoRestored?.(fresh);
      }
      if (changed) {
        this.options.onContextChange?.();
      }
      return fresh;
    }

    const fresh = findAutoOpenApiContext(filePath);
    this.entries.set(dir, buildCacheEntry(fresh, now));
    if (fresh?.restoredFromCache) {
      this.options.onAutoRestored?.(fresh);
    }
    return fresh;
  }

  markStale(): void {
    for (const entry of this.entries.values()) {
      entry.checkedAt = 0;
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
