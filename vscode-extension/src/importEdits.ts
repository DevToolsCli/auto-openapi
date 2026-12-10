export interface ImportSpecifierContext {
  typed: string;
  startCol: number;
  quote: '"' | "'";
}

export interface BareIdentifierContext {
  word: string;
  startCol: number;
}

export interface TextEditDescriptor {
  type: 'insert' | 'replace';
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  newText: string;
}

export interface HoverTarget {
  kind: 'alias' | 'service' | 'endpoint';
  service?: string;
  method?: string;
}

const IMPORT_SPECIFIER_PATTERNS: RegExp[] = [
  /\b(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s*(["'])([^"']*)$/,
  /\bimport\s*(["'])([^"']*)$/,
  /\bimport\s*\(\s*(["'])([^"']*)$/,
];

export function detectImportSpecifierContext(linePrefix: string): ImportSpecifierContext | null {
  for (const regex of IMPORT_SPECIFIER_PATTERNS) {
    const match = regex.exec(linePrefix);
    if (match) {
      const quote = match[1] as '"' | "'";
      const typed = match[2] ?? '';
      const startCol = linePrefix.length - typed.length;
      return { typed, startCol, quote };
    }
  }
  return null;
}

function isInsideStringOrComment(linePrefix: string): boolean {
  let quote: '"' | "'" | '`' | null = null;
  let escaped = false;
  let templateExprDepth = 0;

  for (let i = 0; i < linePrefix.length; i++) {
    const ch = linePrefix[i];
    const next = linePrefix[i + 1];

    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (quote === '`' && ch === '$' && next === '{') {
        // Enter template expression `${ ... }` — code inside is valid JS/TS
        quote = null;
        templateExprDepth++;
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      return true;
    }
    if (ch === '}' && templateExprDepth > 0) {
      // Exit `${ ... }` back into the enclosing template string
      templateExprDepth--;
      quote = '`';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    }
  }
  return quote !== null;
}

/**
 * Detects a bare identifier being typed (e.g. `api`, `auth`) where an auto-import is valid.
 * Rejects strings, comments, `import`/`export` statements, property access (`foo.api`),
 * and declarations (`const api`, `function auth`, etc.).
 */
export function detectBareIdentifierContext(linePrefix: string): BareIdentifierContext | null {
  if (isInsideStringOrComment(linePrefix)) return null;
  if (/^\s*(?:import|export)\b/.test(linePrefix)) return null;

  const match = /([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(linePrefix);
  if (!match) return null;

  const word = match[1];
  const startCol = linePrefix.length - word.length;
  const before = linePrefix.slice(0, startCol);

  // Ignore member access (`obj.api`, `obj?.api`)
  if (/(?:\.|\?\.|\b(?:const|let|var|function|class|interface|type|enum|namespace)\s+)$/.test(before)) {
    return null;
  }

  return { word, startCol };
}

export function detectDocumentImportStyle(documentText: string): {
  quote: '"' | "'";
  semicolon: ';' | '';
} {
  const lines = documentText.split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*import\s+.*?\bfrom\s*(["'])[^"']+\1\s*(;?)/.exec(line);
    if (m) {
      return {
        quote: (m[1] as '"' | "'") || '"',
        semicolon: m[2] === ';' ? ';' : '',
      };
    }
  }
  return { quote: '"', semicolon: ';' };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ExistingAliasImport {
  lineIndex: number;
  lineText: string;
  defaultName: string | null;
  namedImports: string[];
  quote: '"' | "'";
  semicolon: ';' | '';
}

function findExistingAliasImport(lines: string[], alias: string): ExistingAliasImport | null {
  const escapedAlias = escapeRegExp(alias);
  const regex = new RegExp(
    `^\\s*import\\s+(?:(?!type\\b)([A-Za-z_$][A-Za-z0-9_$]*)\\s*(?:,\\s*\\{([^}]*)\\})?|\\{([^}]*)\\})\\s*from\\s*(["'])${escapedAlias}\\4\\s*(;?)\\s*$`
  );

  for (let i = 0; i < lines.length; i++) {
    const match = regex.exec(lines[i]);
    if (!match) continue;

    const defaultName = match[1] ?? null;
    const rawNamed = match[2] ?? match[3] ?? '';
    const namedImports = rawNamed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      lineIndex: i,
      lineText: lines[i],
      defaultName,
      namedImports,
      quote: match[4] as '"' | "'",
      semicolon: match[5] === ';' ? ';' : '',
    };
  }

  return null;
}

export function isSymbolAlreadyImportedFromAlias(
  documentText: string,
  alias: string,
  symbol: string,
  isDefault: boolean
): boolean {
  const lines = documentText.split(/\r?\n/);
  const existing = findExistingAliasImport(lines, alias);
  if (!existing) return false;

  if (isDefault) {
    return existing.defaultName === symbol || existing.namedImports.includes(symbol);
  }

  return existing.namedImports.some((entry) => {
    const parts = entry.split(/\s+as\s+/);
    const localName = (parts[1] ?? parts[0]).trim();
    return localName === symbol;
  });
}

function findInsertLineForNewImport(lines: string[]): number {
  let lastImportEndLine = -1;
  let inMultilineImport = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (inMultilineImport) {
      if (/\bfrom\s*["'][^"']+["']/.test(trimmed)) {
        lastImportEndLine = i;
        inMultilineImport = false;
      }
      continue;
    }

    if (/^import\b/.test(trimmed)) {
      if (/\bfrom\s*["'][^"']+["']/.test(trimmed) || /^import\s*["'][^"']+["']/.test(trimmed)) {
        lastImportEndLine = i;
      } else {
        inMultilineImport = true;
      }
      continue;
    }

    // Stop scanning once we hit actual code after imports (allow leading comments/directives)
    if (
      lastImportEndLine >= 0 &&
      trimmed &&
      !trimmed.startsWith('//') &&
      !trimmed.startsWith('/*') &&
      !trimmed.startsWith('*')
    ) {
      break;
    }
  }

  if (lastImportEndLine >= 0) {
    return lastImportEndLine + 1;
  }

  // Respect shebang or `'use ...'` directives on line 0
  if (lines[0] && (/^#!/.test(lines[0]) || /^\s*["']use\s+\w+["']/.test(lines[0]))) {
    return 1;
  }

  return 0;
}

/**
 * Computes the minimal text edit to import `symbol` from `alias`:
 * - Returns `null` if already imported from `alias`.
 * - Merges into an existing `import ... from "<alias>"` line when present.
 * - Otherwise inserts a new `import` statement right after the last top-level import.
 */
export function computeAutoImportEdit(
  documentText: string,
  alias: string,
  symbol: string,
  isDefault: boolean
): TextEditDescriptor | null {
  const lines = documentText.split(/\r?\n/);
  const existing = findExistingAliasImport(lines, alias);

  if (existing) {
    if (isSymbolAlreadyImportedFromAlias(documentText, alias, symbol, isDefault)) {
      return null;
    }

    const q = existing.quote;
    const semi = existing.semicolon;
    let nextLine: string;

    if (isDefault) {
      const namedPart =
        existing.namedImports.length > 0 ? `, { ${existing.namedImports.join(', ')} }` : '';
      nextLine = `import ${symbol}${namedPart} from ${q}${alias}${q}${semi}`;
    } else {
      const nextNamed = [...existing.namedImports, symbol];
      const defaultPart = existing.defaultName ? `${existing.defaultName}, ` : '';
      nextLine = `import ${defaultPart}{ ${nextNamed.join(', ')} } from ${q}${alias}${q}${semi}`;
    }

    return {
      type: 'replace',
      startLine: existing.lineIndex,
      startCol: 0,
      endLine: existing.lineIndex,
      endCol: existing.lineText.length,
      newText: nextLine,
    };
  }

  const { quote, semicolon } = detectDocumentImportStyle(documentText);
  const insertLine = findInsertLineForNewImport(lines);
  const importStatement = isDefault
    ? `import ${symbol} from ${quote}${alias}${quote}${semicolon}\n`
    : `import { ${symbol} } from ${quote}${alias}${quote}${semicolon}\n`;

  return {
    type: 'insert',
    startLine: insertLine,
    startCol: 0,
    endLine: insertLine,
    endCol: 0,
    newText: importStatement,
  };
}

/**
 * Detects whether a hover position in a line targets `"@api"`, a service (`api.auth`),
 * or a service method (`api.auth.postAuthLogin` / `auth.postAuthLogin`).
 */
export function detectHoverTarget(
  lineText: string,
  character: number,
  alias: string,
  serviceNames: Set<string>
): HoverTarget | null {
  // 1. Hover over `"@api"` in an import statement
  const escapedAlias = escapeRegExp(alias);
  const importAliasRegex = new RegExp(`(["'])(${escapedAlias})\\1`, 'g');
  let m: RegExpExecArray | null;
  while ((m = importAliasRegex.exec(lineText)) !== null) {
    const start = m.index;
    const end = m.index + m[0].length;
    if (character >= start && character <= end) {
      return { kind: 'alias' };
    }
  }

  // 2. Hover over `api.<service>.<method>` or `<service>.<method>`
  const chainRegex = /\b(?:api\.)?([A-Za-z_$][A-Za-z0-9_$]*)(?:\.([A-Za-z_$][A-Za-z0-9_$]*))?/g;
  while ((m = chainRegex.exec(lineText)) !== null) {
    const fullStart = m.index;
    const fullEnd = m.index + m[0].length;
    if (character < fullStart || character > fullEnd) continue;

    const service = m[1];
    const method = m[2];
    if (!serviceNames.has(service)) continue;

    if (method) {
      const methodStart = fullEnd - method.length;
      if (character >= methodStart) {
        return { kind: 'endpoint', service, method };
      }
    }

    return { kind: 'service', service };
  }

  return null;
}
