import { parse as parseYaml } from 'yaml';
import { normalizePrefix } from '../config/load-config.js';
import type { FetchedSpec, NormalizedServiceSpec, OpenApiDocument } from '../types.js';

export function joinPrefixes(proxyPrefix: string, servicePrefix: string): string {
  const p = normalizePrefix(proxyPrefix);
  const s = normalizePrefix(servicePrefix);
  if (!p) return s;
  if (!s) return p;
  // Avoid duplicating if servicePrefix already begins with proxyPrefix on a segment boundary
  if (hasSegmentPrefix(s, p)) {
    return s;
  }
  return `${p}${s}`;
}

export function hasSegmentPrefix(path: string, prefix: string): boolean {
  if (!prefix) return false;
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Applies `proxyPrefix` and `servicePrefix` to an OpenAPI path without duplicating either prefix.
 */
export function applyPathPrefix(rawPath: string, proxyPrefix: string, servicePrefix: string): string {
  const p = normalizePrefix(proxyPrefix);
  const s = normalizePrefix(servicePrefix);
  const full = joinPrefixes(p, s);

  const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

  if (!full) {
    return normalizedPath;
  }

  // Already has the full combined prefix (e.g. /proxy/auth/login)
  if (hasSegmentPrefix(normalizedPath, full)) {
    return normalizedPath;
  }

  // Already has the service prefix (e.g. /auth/login) -> only prepend proxyPrefix
  if (s && hasSegmentPrefix(normalizedPath, s)) {
    return p ? `${p}${normalizedPath}` : normalizedPath;
  }

  // Root path "/" -> collapse to the full prefix itself (e.g. /proxy/auth)
  if (normalizedPath === '/') {
    return full;
  }

  return `${full}${normalizedPath}`;
}

export function parseOpenApiContent(rawContent: string, source: string): OpenApiDocument {
  let parsed: unknown;
  try {
    parsed = parseYaml(rawContent);
  } catch (err) {
    throw new Error(
      `No se pudo parsear el OpenAPI de "${source}" como JSON/YAML: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`El documento OpenAPI de "${source}" no es un objeto válido.`);
  }

  const doc = parsed as Record<string, unknown>;
  if (typeof doc.swagger === 'string') {
    throw new Error(
      `El documento "${source}" usa Swagger ${doc.swagger}. auto-openapi requiere OpenAPI 3.x.`
    );
  }

  if (typeof doc.openapi !== 'string' || !doc.openapi.startsWith('3.')) {
    throw new Error(
      `El documento "${source}" no parece ser OpenAPI 3.x válido (campo "openapi" encontrado: ${JSON.stringify(doc.openapi)}).`
    );
  }

  const infoObj =
    doc.info && typeof doc.info === 'object' && !Array.isArray(doc.info)
      ? (doc.info as OpenApiDocument['info'])
      : { title: source, version: '0.0.0' };

  const pathsObj =
    doc.paths && typeof doc.paths === 'object' && !Array.isArray(doc.paths)
      ? (doc.paths as Record<string, Record<string, unknown>>)
      : {};

  return {
    ...doc,
    openapi: doc.openapi,
    info: {
      ...infoObj,
      title: typeof infoObj.title === 'string' && infoObj.title ? infoObj.title : source,
      version: typeof infoObj.version === 'string' && infoObj.version ? infoObj.version : '0.0.0',
    },
    paths: pathsObj,
  };
}

export function normalizeServiceSpec(
  spec: FetchedSpec,
  proxyPrefix: string
): NormalizedServiceSpec {
  const parsed = parseOpenApiContent(spec.rawContent, spec.source);
  const normalizedProxy = normalizePrefix(proxyPrefix);
  const normalizedService = normalizePrefix(spec.servicePrefix);
  const fullPrefix = joinPrefixes(normalizedProxy, normalizedService);

  const prefixedPaths: Record<string, Record<string, unknown>> = {};
  for (const [rawPath, pathItem] of Object.entries(parsed.paths)) {
    const finalPath = applyPathPrefix(rawPath, normalizedProxy, normalizedService);
    if (prefixedPaths[finalPath]) {
      prefixedPaths[finalPath] = {
        ...prefixedPaths[finalPath],
        ...pathItem,
      };
    } else {
      prefixedPaths[finalPath] = structuredClone(pathItem);
    }
  }

  // Remove external `servers` so generated fetch URLs stay relative to Vite/app origin
  const document: OpenApiDocument = structuredClone(parsed);
  delete document.servers;
  document.paths = prefixedPaths;

  return {
    name: spec.name,
    slug: spec.slug,
    repo: spec.repo,
    fullPrefix,
    source: spec.source,
    document,
  };
}
