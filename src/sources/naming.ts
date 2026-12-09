const JS_RESERVED = new Set([
  'default',
  'class',
  'function',
  'return',
  'import',
  'export',
  'const',
  'let',
  'var',
  'delete',
  'new',
  'switch',
  'case',
  'break',
  'continue',
  'try',
  'catch',
  'finally',
  'throw',
  'typeof',
  'void',
  'in',
  'instanceof',
  'for',
  'while',
  'do',
  'if',
  'else',
  'enum',
  'implements',
  'interface',
  'package',
  'private',
  'protected',
  'public',
  'static',
  'yield',
  'await',
  'api',
]);

const GENERIC_PATH_SEGMENTS = new Set([
  'openapi',
  'swagger',
  'spec',
  'specs',
  'docs',
  'doc',
  'api-docs',
  'schema',
  'schemas',
  'v1',
  'v2',
  'v3',
  'public',
  'static',
  'raw',
  'main',
  'master',
]);

/**
 * Converts an arbitrary service name or repo suffix into a valid camelCase JS identifier.
 */
export function toServiceIdentifier(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.(json|ya?ml)$/i, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim();

  if (!cleaned) {
    return 'service';
  }

  const parts = cleaned.split(/\s+/);
  let ident = parts
    .map((part, idx) => {
      const lower = part.toLowerCase();
      if (idx === 0) {
        return lower;
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');

  if (/^[0-9]/.test(ident)) {
    ident = `api${ident.charAt(0).toUpperCase()}${ident.slice(1)}`;
  }

  if (JS_RESERVED.has(ident)) {
    ident = `${ident}Api`;
  }

  return ident;
}

/**
 * Converts a name to a clean URL path slug (lowercase kebab-case).
 */
export function toServiceSlug(raw: string): string {
  const slug = raw
    .trim()
    .replace(/\.(json|ya?ml)$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();

  return slug || 'service';
}

/**
 * Best-effort derivation of a service name from an OpenAPI spec URL.
 */
export function deriveNameFromUrl(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    const segments = parsed.pathname
      .split('/')
      .map((s) => decodeURIComponent(s).trim())
      .filter(Boolean);

    // Search from the end for a non-generic segment
    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = segments[i];
      const stem = seg.replace(/\.(json|ya?ml)$/i, '').toLowerCase();
      if (stem && !GENERIC_PATH_SEGMENTS.has(stem)) {
        return seg.replace(/\.(json|ya?ml)$/i, '');
      }
    }

    // Fallback to hostname subdomain (e.g. auth.example.com -> auth)
    if (parsed.hostname && parsed.hostname !== 'localhost' && !/^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname)) {
      const hostParts = parsed.hostname.split('.');
      const candidate = hostParts[0] === 'www' || hostParts[0] === 'api' ? hostParts[1] ?? hostParts[0] : hostParts[0];
      if (candidate) {
        return candidate;
      }
    }
  } catch {
    // Non-standard URL string: fall back to filename stem
    const parts = urlStr.split(/[\\/]/).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) {
      return last.replace(/\.(json|ya?ml)$/i, '');
    }
  }

  return 'service';
}

/**
 * Ensures unique service names across specs by appending a numeric suffix when needed.
 */
export function ensureUniqueName(baseName: string, used: Set<string>): string {
  let candidate = baseName;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${baseName}${counter}`;
    counter++;
  }
  used.add(candidate);
  return candidate;
}
