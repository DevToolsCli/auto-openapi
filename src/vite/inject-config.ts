import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { DEFAULT_ALIAS, normalizeAlias } from '../config/load-config.js';

export const VITE_PLUGIN_IMPORT_SPECIFIER = '@dev_tools_cli/auto-openapi/vite';
export const VITE_PLUGIN_EXPORT_NAME = 'autoOpenApi';

interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

export interface InjectResult {
  changed: boolean;
  code: string;
  reason: 'updated' | 'already-configured' | 'unsupported';
  message?: string;
}

function applyEdits(source: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let result = source;
  for (const edit of sorted) {
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  }
  return result;
}

function detectQuote(sourceFile: ts.SourceFile, sourceText: string): "'" | '"' {
  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const raw = sourceText.slice(stmt.moduleSpecifier.getStart(sourceFile), stmt.moduleSpecifier.getEnd());
      if (raw.startsWith('"')) return '"';
      if (raw.startsWith("'")) return "'";
    }
  }
  return "'";
}

function detectIndentAt(sourceText: string, pos: number): string {
  const lineStart = sourceText.lastIndexOf('\n', pos - 1) + 1;
  const linePrefix = sourceText.slice(lineStart, pos);
  const match = linePrefix.match(/^([ \t]*)/);
  return match ? match[1] : '';
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (true) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
    } else if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
      current = current.expression;
    } else {
      return current;
    }
  }
}

function resolveIdentifierInitializer(
  sourceFile: ts.SourceFile,
  identName: string
): ts.Expression | null {
  for (const stmt of sourceFile.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === identName && decl.initializer) {
          return decl.initializer;
        }
      }
    }
  }
  return null;
}

function findConfigObjectFromExpression(
  sourceFile: ts.SourceFile,
  rawExpr: ts.Expression,
  depth = 0
): ts.ObjectLiteralExpression | null {
  if (depth > 5) return null;
  const expr = unwrapExpression(rawExpr);

  if (ts.isObjectLiteralExpression(expr)) {
    return expr;
  }

  if (ts.isIdentifier(expr)) {
    const init = resolveIdentifierInitializer(sourceFile, expr.text);
    if (init) {
      return findConfigObjectFromExpression(sourceFile, init, depth + 1);
    }
    return null;
  }

  // defineConfig(...)
  if (ts.isCallExpression(expr) && expr.arguments.length > 0) {
    return findConfigObjectFromExpression(sourceFile, expr.arguments[0], depth + 1);
  }

  // ({ mode }) => ({ ... })  OR  ({ mode }) => { return { ... }; }
  if (ts.isArrowFunction(expr)) {
    if (ts.isBlock(expr.body)) {
      return findReturnedObjectInBlock(sourceFile, expr.body, depth + 1);
    }
    return findConfigObjectFromExpression(sourceFile, expr.body, depth + 1);
  }

  // function ({ mode }) { return { ... }; }
  if (ts.isFunctionExpression(expr)) {
    return findReturnedObjectInBlock(sourceFile, expr.body, depth + 1);
  }

  return null;
}

function findReturnedObjectInBlock(
  sourceFile: ts.SourceFile,
  block: ts.Block,
  depth: number
): ts.ObjectLiteralExpression | null {
  for (const stmt of block.statements) {
    if (ts.isReturnStatement(stmt) && stmt.expression) {
      const obj = findConfigObjectFromExpression(sourceFile, stmt.expression, depth);
      if (obj) return obj;
    }
  }
  return null;
}

function findDefaultExportConfigObject(sourceFile: ts.SourceFile): ts.ObjectLiteralExpression | null {
  for (const stmt of sourceFile.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      return findConfigObjectFromExpression(sourceFile, stmt.expression);
    }
  }
  return null;
}

interface ExistingPluginImport {
  localName: string;
  declaration: ts.ImportDeclaration;
}

function findExistingPluginImport(sourceFile: ts.SourceFile): ExistingPluginImport | null {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (stmt.moduleSpecifier.text !== VITE_PLUGIN_IMPORT_SPECIFIER) continue;

    const clause = stmt.importClause;
    if (!clause) continue;

    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const spec of clause.namedBindings.elements) {
        const importedName = spec.propertyName ? spec.propertyName.text : spec.name.text;
        if (importedName === VITE_PLUGIN_EXPORT_NAME) {
          return { localName: spec.name.text, declaration: stmt };
        }
      }
    }

    if (clause.name) {
      return { localName: clause.name.text, declaration: stmt };
    }
  }
  return null;
}

function getPropertyName(prop: ts.ObjectLiteralElementLike): string | null {
  if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
    return null;
  }
  const name = prop.name;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }
  return null;
}

function findPluginsProperty(obj: ts.ObjectLiteralExpression): ts.PropertyAssignment | null {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && getPropertyName(prop) === 'plugins') {
      return prop;
    }
  }
  return null;
}

function extractAliasFromCall(callExpr: ts.CallExpression): string | null {
  if (callExpr.arguments.length === 0) {
    return DEFAULT_ALIAS;
  }
  const firstArg = unwrapExpression(callExpr.arguments[0]);
  if (!ts.isObjectLiteralExpression(firstArg)) {
    return null;
  }
  for (const prop of firstArg.properties) {
    if (ts.isPropertyAssignment(prop) && getPropertyName(prop) === 'alias') {
      if (ts.isStringLiteral(prop.initializer) || ts.isNoSubstitutionTemplateLiteral(prop.initializer)) {
        return prop.initializer.text;
      }
      return null;
    }
  }
  return DEFAULT_ALIAS;
}

function findPluginCallInNode(node: ts.Node, localName: string): ts.CallExpression | null {
  let found: ts.CallExpression | null = null;
  function visit(current: ts.Node): void {
    if (found) return;
    if (ts.isCallExpression(current) && ts.isIdentifier(current.expression)) {
      if (current.expression.text === localName) {
        found = current;
        return;
      }
    }
    ts.forEachChild(current, visit);
  }
  visit(node);
  return found;
}

function formatPluginCall(localName: string, alias: string, quote: "'" | '"'): string {
  return `${localName}({ alias: ${quote}${alias}${quote} })`;
}

/**
 * Pure AST transformer that idempotently injects `autoOpenApi({ alias })` into a `vite.config.*`
 * source string without reformatting unrelated code or duplicating existing entries.
 */
export function injectAutoOpenApiIntoViteConfigSource(
  sourceText: string,
  options: { alias?: string; fileName?: string } = {}
): InjectResult {
  const alias = normalizeAlias(options.alias ?? DEFAULT_ALIAS);
  const fileName = options.fileName ?? 'vite.config.ts';
  const scriptKind = fileName.endsWith('.js') || fileName.endsWith('.mjs') || fileName.endsWith('.cjs')
    ? ts.ScriptKind.JS
    : ts.ScriptKind.TS;

  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  const configObj = findDefaultExportConfigObject(sourceFile);

  if (!configObj) {
    return {
      changed: false,
      code: sourceText,
      reason: 'unsupported',
      message: `No se pudo localizar un objeto de configuración exportado por defecto en ${fileName}.`,
    };
  }

  const quote = detectQuote(sourceFile, sourceText);
  const existingImport = findExistingPluginImport(sourceFile);
  const localName = existingImport?.localName ?? VITE_PLUGIN_EXPORT_NAME;
  const desiredCall = formatPluginCall(localName, alias, quote);

  const edits: TextEdit[] = [];

  // 1. Ensure import exists
  if (!existingImport) {
    const importLine = `import { ${VITE_PLUGIN_EXPORT_NAME} } from ${quote}${VITE_PLUGIN_IMPORT_SPECIFIER}${quote};`;
    let lastImportEnd: number | null = null;
    for (const stmt of sourceFile.statements) {
      if (ts.isImportDeclaration(stmt)) {
        lastImportEnd = stmt.getEnd();
      }
    }

    if (lastImportEnd !== null) {
      edits.push({
        start: lastImportEnd,
        end: lastImportEnd,
        replacement: `\n${importLine}`,
      });
    } else {
      edits.push({
        start: 0,
        end: 0,
        replacement: `${importLine}\n`,
      });
    }
  }

  // 2. Ensure plugin call is present inside `plugins`
  const pluginsProp = findPluginsProperty(configObj);
  const existingCall = findPluginCallInNode(configObj, localName);

  if (existingCall) {
    const currentAlias = extractAliasFromCall(existingCall);
    if (currentAlias === alias && existingImport) {
      return {
        changed: false,
        code: sourceText,
        reason: 'already-configured',
      };
    }

    if (currentAlias !== alias) {
      edits.push({
        start: existingCall.getStart(sourceFile),
        end: existingCall.getEnd(),
        replacement: desiredCall,
      });
    }
  } else if (pluginsProp) {
    const initializer = unwrapExpression(pluginsProp.initializer);
    if (ts.isArrayLiteralExpression(initializer)) {
      const elements = initializer.elements;
      if (elements.length === 0) {
        edits.push({
          start: initializer.getStart(sourceFile),
          end: initializer.getEnd(),
          replacement: `[${desiredCall}]`,
        });
      } else {
        const lastEl = elements[elements.length - 1];
        const arrayText = sourceText.slice(initializer.getStart(sourceFile), initializer.getEnd());
        const isMultiline = arrayText.includes('\n');
        const hasTrailingComma = elements.hasTrailingComma;

        if (isMultiline) {
          const itemIndent = detectIndentAt(sourceText, lastEl.getStart(sourceFile));
          const insertPos = hasTrailingComma
            ? sourceText.indexOf(',', lastEl.getEnd()) + 1
            : lastEl.getEnd();
          const prefix = hasTrailingComma ? `\n${itemIndent}` : `,\n${itemIndent}`;
          const suffix = hasTrailingComma ? ',' : '';
          edits.push({
            start: insertPos,
            end: insertPos,
            replacement: `${prefix}${desiredCall}${suffix}`,
          });
        } else {
          const insertPos = hasTrailingComma
            ? sourceText.indexOf(',', lastEl.getEnd()) + 1
            : lastEl.getEnd();
          const prefix = hasTrailingComma ? ' ' : ', ';
          edits.push({
            start: insertPos,
            end: insertPos,
            replacement: `${prefix}${desiredCall}`,
          });
        }
      }
    } else {
      // Dynamic plugins expression, e.g. `plugins: getPlugins()` -> wrap `[...(expr), autoOpenApi(...)]`
      const exprText = sourceText.slice(initializer.getStart(sourceFile), initializer.getEnd());
      edits.push({
        start: initializer.getStart(sourceFile),
        end: initializer.getEnd(),
        replacement: `[...(${exprText}), ${desiredCall}]`,
      });
    }
  } else {
    // No `plugins` property in config object yet
    const objStart = configObj.getStart(sourceFile);
    const objEnd = configObj.getEnd();
    const objText = sourceText.slice(objStart, objEnd);
    const isMultiline = objText.includes('\n');

    if (configObj.properties.length === 0) {
      if (isMultiline) {
        const baseIndent = detectIndentAt(sourceText, objStart);
        const propIndent = `${baseIndent}  `;
        edits.push({
          start: objStart,
          end: objEnd,
          replacement: `{\n${propIndent}plugins: [${desiredCall}],\n${baseIndent}}`,
        });
      } else {
        edits.push({
          start: objStart,
          end: objEnd,
          replacement: `{ plugins: [${desiredCall}] }`,
        });
      }
    } else {
      const firstProp = configObj.properties[0];
      if (isMultiline) {
        const propIndent = detectIndentAt(sourceText, firstProp.getStart(sourceFile));
        const insertPos = firstProp.getStart(sourceFile);
        edits.push({
          start: insertPos,
          end: insertPos,
          replacement: `plugins: [${desiredCall}],\n${propIndent}`,
        });
      } else {
        const insertPos = firstProp.getStart(sourceFile);
        edits.push({
          start: insertPos,
          end: insertPos,
          replacement: `plugins: [${desiredCall}], `,
        });
      }
    }
  }

  if (edits.length === 0) {
    return {
      changed: false,
      code: sourceText,
      reason: 'already-configured',
    };
  }

  const nextCode = applyEdits(sourceText, edits);
  return {
    changed: nextCode !== sourceText,
    code: nextCode,
    reason: nextCode !== sourceText ? 'updated' : 'already-configured',
  };
}

export function injectAutoOpenApiIntoViteConfigFile(
  viteConfigPath: string,
  options: { alias?: string } = {}
): InjectResult {
  const original = readFileSync(viteConfigPath, 'utf8');
  const result = injectAutoOpenApiIntoViteConfigSource(original, {
    alias: options.alias,
    fileName: viteConfigPath,
  });

  if (result.changed) {
    writeFileSync(viteConfigPath, result.code, 'utf8');
  }

  return result;
}
