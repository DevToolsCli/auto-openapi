import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { AutoOpenApiConfig, ResolvedConfig, UrlSourceEntry } from '../types.js';

export const DEFAULT_ALIAS = '@api';
export const CONFIG_FILENAMES = ['auto-openapi.jsonc', 'auto-openapi.json'] as const;

export const DEFAULT_CONFIG_TEMPLATE = `{
  // ============================================================================
  // Configuración de @dev_tools_cli/auto-openapi (soporta comentarios // y /* */)
  // ============================================================================

  // ----------------------------------------------------------------------------
  // 1. Fuentes OpenAPI (elige UNO de los dos modos)
  // ----------------------------------------------------------------------------

  // MODO A — Lista directa de URLs (JSON o YAML).
  // Si "urls" tiene al menos un elemento, se usa este modo y se ignora GitHub.
  // Cada entrada puede ser un string o un objeto { "name"?, "url", "prefix"? }.
  // "urls": [
  //   "https://api.ejemplo.com/auth/openapi.json",
  //   { "name": "usuarios", "url": "https://api.ejemplo.com/spec.yaml", "prefix": "/users" }
  // ],

  // MODO B — Organización de GitHub vía CLI \`gh\` (usado cuando no hay "urls").
  // Descubre repositorios en \`org\` cuyo nombre comience por \`repoPrefix\`
  // y descarga el archivo ubicado en \`remotePath\`.
  "org": "mi-organizacion",
  "repoPrefix": "api-",
  "remotePath": "openapi.json",

  // ----------------------------------------------------------------------------
  // 2. Nombre del paquete/alias generado en node_modules/<alias>
  // ----------------------------------------------------------------------------
  // Permite importar el cliente tipado así:
  //   import api, { auth, usuarios } from "@api";
  // También se puede sobrescribir desde la CLI con: --alias @mi-api
  "alias": "@api",

  // ----------------------------------------------------------------------------
  // 3. Prefijo de proxy intermedio (opcional, vacío por defecto)
  // ----------------------------------------------------------------------------
  // Se antepone a todas las rutas de cada API sin duplicar el prefijo propio
  // del servicio. Ejemplo: "/proxy" -> "/proxy/auth/login".
  "proxyPrefix": "",

  // ----------------------------------------------------------------------------
  // 4. Proyectos Vite donde inyectar automáticamente el plugin y el alias
  // ----------------------------------------------------------------------------
  // Rutas relativas a este archivo. Soporta comodín "*" para detectar cualquier
  // subproyecto que contenga un archivo vite.config.* (ts, mts, js, mjs).
  // Ejemplos: ["."], ["apps/*", "packages/web"]
  "projects": ["."]
}
`;

/**
 * Strips JSONC comments (`//` and `/* ... *\/`) and trailing commas outside string literals.
 */
export function stripJsonc(input: string): string {
  let out = '';
  let i = 0;
  const len = input.length;

  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < len) {
    const ch = input[i];
    const next = i + 1 < len ? input[i + 1] : '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      } else if (ch === '\r') {
        out += ch;
      }
      i++;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
      } else {
        if (ch === '\n' || ch === '\r') {
          out += ch;
        }
        i++;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    // Outside string and comments
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  if (inBlockComment) {
    throw new Error('Comentario de bloque /* sin cerrar en el archivo de configuración.');
  }

  return stripTrailingCommas(out);
}

function stripTrailingCommas(jsonWithoutComments: string): string {
  let out = '';
  let i = 0;
  const len = jsonWithoutComments.length;
  let inString = false;

  while (i < len) {
    const ch = jsonWithoutComments[i];

    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += jsonWithoutComments[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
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

    if (ch === ',') {
      // Look ahead past whitespace for `}` or `]`
      let j = i + 1;
      while (j < len && /\s/.test(jsonWithoutComments[j])) {
        j++;
      }
      if (j < len && (jsonWithoutComments[j] === '}' || jsonWithoutComments[j] === ']')) {
        i++;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

export function parseJsonc<T = unknown>(content: string, sourceLabel = 'config'): T {
  const cleaned = stripJsonc(content);
  try {
    return JSON.parse(cleaned) as T;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Error al parsear ${sourceLabel} (JSONC): ${message}`);
  }
}

export function normalizeAlias(alias?: string): string {
  const raw = (alias ?? DEFAULT_ALIAS).trim();
  if (!raw) {
    return DEFAULT_ALIAS;
  }
  if (raw.includes('..') || raw.startsWith('/') || raw.endsWith('/') || /\s/.test(raw)) {
    throw new Error(
      `Alias inválido "${raw}". Usa un nombre estilo "@api", "@acme/api" o "my-api" sin espacios ni rutas relativas.`
    );
  }
  const segments = raw.split('/');
  if (segments.length > 2 || segments.some((seg) => !seg || !/^[@a-zA-Z0-9._-]+$/.test(seg))) {
    throw new Error(
      `Alias inválido "${raw}". Solo se permiten nombres de paquete simples (ej. "@api", "@org/api", "api").`
    );
  }
  return raw;
}

export function normalizePrefix(prefix?: string): string {
  if (!prefix) {
    return '';
  }
  const trimmed = prefix.trim();
  if (!trimmed || trimmed === '/') {
    return '';
  }
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/, '');
}

export function findConfigFile(cwd: string, explicitPath?: string): string {
  if (explicitPath) {
    const resolved = isAbsolute(explicitPath) ? explicitPath : resolve(cwd, explicitPath);
    if (!existsSync(resolved)) {
      throw new Error(`No se encontró el archivo de configuración especificado: ${resolved}`);
    }
    return resolved;
  }

  for (const filename of CONFIG_FILENAMES) {
    const candidate = resolve(cwd, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `No se encontró ${CONFIG_FILENAMES.join(' ni ')} en ${cwd}. Ejecuta "auto-openapi --init" para crear una plantilla comentada.`
  );
}

export function validateUrlEntries(urls: unknown): UrlSourceEntry[] {
  if (!Array.isArray(urls)) {
    throw new Error('El campo "urls" debe ser un arreglo de strings u objetos { name?, url, prefix? }.');
  }
  const result: UrlSourceEntry[] = [];
  for (let idx = 0; idx < urls.length; idx++) {
    const entry = urls[idx];
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (!trimmed) {
        throw new Error(`La entrada urls[${idx}] es una cadena vacía.`);
      }
      result.push(trimmed);
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      if (typeof obj.url !== 'string' || !obj.url.trim()) {
        throw new Error(`La entrada urls[${idx}] debe incluir un campo "url" no vacío.`);
      }
      if (obj.name !== undefined && typeof obj.name !== 'string') {
        throw new Error(`El campo urls[${idx}].name debe ser un string.`);
      }
      if (obj.prefix !== undefined && typeof obj.prefix !== 'string') {
        throw new Error(`El campo urls[${idx}].prefix debe ser un string.`);
      }
      result.push({
        url: obj.url.trim(),
        ...(obj.name !== undefined ? { name: obj.name.trim() } : {}),
        ...(obj.prefix !== undefined ? { prefix: obj.prefix } : {}),
      });
    } else {
      throw new Error(`La entrada urls[${idx}] debe ser un string o un objeto { name?, url, prefix? }.`);
    }
  }
  return result;
}

export function loadConfig(options: {
  cwd?: string;
  configPath?: string;
  aliasOverride?: string;
}): ResolvedConfig {
  const cwd = options.cwd ?? process.cwd();
  const configPath = findConfigFile(cwd, options.configPath);
  const rootDir = dirname(configPath);
  const rawText = readFileSync(configPath, 'utf8');
  const parsed = parseJsonc<AutoOpenApiConfig>(rawText, configPath);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`El archivo de configuración ${configPath} debe exportar un objeto JSON.`);
  }

  const alias = normalizeAlias(options.aliasOverride ?? parsed.alias);
  const proxyPrefix = normalizePrefix(parsed.proxyPrefix);

  const projects =
    parsed.projects === undefined
      ? ['.']
      : Array.isArray(parsed.projects) && parsed.projects.every((p) => typeof p === 'string')
        ? parsed.projects
        : (() => {
            throw new Error('El campo "projects" debe ser un arreglo de rutas relativas (strings).');
          })();

  const hasUrls = Array.isArray(parsed.urls) && parsed.urls.length > 0;
  if (parsed.urls !== undefined && !Array.isArray(parsed.urls)) {
    throw new Error('El campo "urls" debe ser un arreglo.');
  }

  if (hasUrls) {
    const urls = validateUrlEntries(parsed.urls);
    return {
      mode: 'urls',
      configPath,
      rootDir,
      urls,
      org: '',
      repoPrefix: '',
      remotePath: '',
      alias,
      proxyPrefix,
      projects,
    };
  }

  const org = typeof parsed.org === 'string' ? parsed.org.trim() : '';
  const repoPrefix = typeof parsed.repoPrefix === 'string' ? parsed.repoPrefix.trim() : '';
  const remotePath = typeof parsed.remotePath === 'string' ? parsed.remotePath.trim().replace(/^\/+/, '') : '';

  if (!org) {
    throw new Error(
      `Configuración incompleta en ${configPath}: define "urls" o especifica "org" y "remotePath" para el modo GitHub.`
    );
  }
  if (!remotePath) {
    throw new Error(
      `Configuración incompleta en ${configPath}: en modo GitHub debes especificar "remotePath" (ej. "openapi.json").`
    );
  }

  return {
    mode: 'github',
    configPath,
    rootDir,
    urls: [],
    org,
    repoPrefix,
    remotePath,
    alias,
    proxyPrefix,
    projects,
  };
}

export function initConfigFile(cwd: string, filename = 'auto-openapi.jsonc'): string {
  const target = resolve(cwd, filename);
  if (existsSync(target)) {
    throw new Error(`El archivo ${target} ya existe.`);
  }
  writeFileSync(target, DEFAULT_CONFIG_TEMPLATE, 'utf8');
  return target;
}
