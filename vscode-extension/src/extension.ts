import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import {
  AutoOpenApiContextCache,
  type AutoOpenApiProjectContext,
  type EndpointInfo,
  type ServiceIndex,
} from './discovery';
import {
  computeAutoImportEdit,
  detectBareIdentifierContext,
  detectHoverTarget,
  detectImportSpecifierContext,
  isSymbolAlreadyImportedFromAlias,
  type TextEditDescriptor,
} from './importEdits';

const SUPPORTED_LANGUAGES: vscode.DocumentSelector = [
  { language: 'typescript', scheme: 'file' },
  { language: 'typescriptreact', scheme: 'file' },
  { language: 'javascript', scheme: 'file' },
  { language: 'javascriptreact', scheme: 'file' },
];

class ProjectContextCache {
  private readonly inner: AutoOpenApiContextCache;

  constructor(
    onContextChange?: () => void,
    onAutoRestored?: (ctx: AutoOpenApiProjectContext) => void
  ) {
    this.inner = new AutoOpenApiContextCache({
      revalidateIntervalMs: 300,
      onContextChange,
      onAutoRestored,
    });
  }

  getForPath(filePath: string): AutoOpenApiProjectContext | null {
    return this.inner.getForPath(filePath);
  }

  getActive(): AutoOpenApiProjectContext | null {
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    if (activeUri?.scheme === 'file') {
      const ctx = this.getForPath(activeUri.fsPath);
      if (ctx) return ctx;
    }
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const ctx = this.getForPath(folder.uri.fsPath);
      if (ctx) return ctx;
    }
    return null;
  }

  markStale(): void {
    this.inner.markStale();
  }

  clear(): void {
    this.inner.clear();
  }
}

function toVsCodeTextEdit(edit: TextEditDescriptor): vscode.TextEdit {
  if (edit.type === 'insert') {
    return vscode.TextEdit.insert(new vscode.Position(edit.startLine, edit.startCol), edit.newText);
  }
  return vscode.TextEdit.replace(
    new vscode.Range(edit.startLine, edit.startCol, edit.endLine, edit.endCol),
    edit.newText
  );
}

function formatEndpointHover(endpoint: EndpointInfo, alias: string): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**\`${endpoint.httpMethod}\`** \`${endpoint.path}\`\n\n`);
  if (endpoint.summary) {
    md.appendMarkdown(`${endpoint.summary}\n\n`);
  }
  if (endpoint.description && endpoint.description !== endpoint.summary) {
    md.appendMarkdown(`${endpoint.description}\n\n`);
  }
  const details: string[] = [`Servicio: \`${endpoint.service}\` (\`${alias}\`)`];
  if (endpoint.operationId) {
    details.push(`operationId: \`${endpoint.operationId}\``);
  }
  if (endpoint.responseStatuses.length > 0) {
    details.push(`Respuestas: ${endpoint.responseStatuses.map((s) => `\`${s}\``).join(', ')}`);
  }
  md.appendMarkdown(details.join(' · '));
  return md;
}

function formatServiceHover(svc: ServiceIndex, alias: string): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**\`${svc.name}\`** · cliente generado en \`${alias}\`\n\n`);
  md.appendMarkdown(`- **Prefijo:** \`${svc.prefix || '/'}\`\n`);
  md.appendMarkdown(`- **Origen:** \`${svc.repo}\`\n`);
  md.appendMarkdown(`- **Endpoints:** ${svc.endpoints.length}\n`);
  if (svc.endpoints.length > 0) {
    const preview = svc.endpoints.slice(0, 6);
    md.appendMarkdown('\n');
    for (const ep of preview) {
      md.appendMarkdown(`- \`${ep.httpMethod} ${ep.path}\` → \`${ep.fnName}\`\n`);
    }
    if (svc.endpoints.length > preview.length) {
      md.appendMarkdown(`- *… y ${svc.endpoints.length - preview.length} más*\n`);
    }
  }
  return md;
}

function formatAliasHover(ctx: AutoOpenApiProjectContext): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**\`${ctx.alias}\`** · cliente OpenAPI generado por \`@dev_tools_cli/auto-openapi\`\n\n`);
  if (ctx.meta?.proxyPrefix) {
    md.appendMarkdown(`- **proxyPrefix:** \`${ctx.meta.proxyPrefix}\`\n`);
  }
  if (ctx.meta?.generatedAt) {
    md.appendMarkdown(`- **Generado:** \`${ctx.meta.generatedAt}\`\n`);
  }
  md.appendMarkdown(`- **Servicios (${ctx.services.length}):** `);
  md.appendMarkdown(
    ctx.services.map((s) => `\`${s.name}\` (${s.endpoints.length})`).join(', ') || '*(ninguno)*'
  );
  return md;
}

class AutoOpenApiCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly cache: ProjectContextCache) {}

  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const enabled = vscode.workspace
      .getConfiguration('autoOpenApi')
      .get<boolean>('enableAutoImport', true);
    if (!enabled) return undefined;

    const ctx = this.cache.getForPath(document.uri.fsPath);
    if (!ctx || !ctx.generated || !ctx.meta) return undefined;

    const linePrefix = document.lineAt(position.line).text.slice(0, position.character);

    // 1. Inside `import ... from "@|"`
    const importMatch = detectImportSpecifierContext(linePrefix);
    if (importMatch) {
      const replaceRange = new vscode.Range(
        position.line,
        importMatch.startCol,
        position.line,
        position.character
      );
      const item = new vscode.CompletionItem(ctx.alias, vscode.CompletionItemKind.Module);
      item.range = replaceRange;
      item.insertText = ctx.alias;
      item.sortText = `0_${ctx.alias}`;
      item.detail = `auto-openapi · ${ctx.services.length} API(s): ${ctx.services.map((s) => s.name).join(', ')}`;
      item.documentation = formatAliasHover(ctx);
      return [item];
    }

    // 2. Bare identifier auto-import (`api`, `auth`, `usuarios`, ...)
    const bareMatch = detectBareIdentifierContext(linePrefix);
    if (!bareMatch) return undefined;

    const docText = document.getText();
    const wordLower = bareMatch.word.toLowerCase();
    const replaceRange = new vscode.Range(
      position.line,
      bareMatch.startCol,
      position.line,
      position.character
    );

    const items: vscode.CompletionItem[] = [];

    // Default `api` object
    if (
      'api'.includes(wordLower) &&
      !isSymbolAlreadyImportedFromAlias(docText, ctx.alias, 'api', true)
    ) {
      const edit = computeAutoImportEdit(docText, ctx.alias, 'api', true);
      if (edit) {
        const item = new vscode.CompletionItem(
          { label: 'api', description: ctx.alias },
          vscode.CompletionItemKind.Variable
        );
        item.range = replaceRange;
        item.insertText = 'api';
        item.filterText = 'api';
        item.sortText = '0_auto_openapi_api';
        item.detail = `Auto-importar desde "${ctx.alias}"`;
        item.documentation = formatAliasHover(ctx);
        item.additionalTextEdits = [toVsCodeTextEdit(edit)];
        items.push(item);
      }
    }

    // Individual services (`auth`, `usuarios`, `vehiculos`, ...)
    for (const svc of ctx.services) {
      if (!svc.name.toLowerCase().includes(wordLower)) continue;
      if (isSymbolAlreadyImportedFromAlias(docText, ctx.alias, svc.name, false)) continue;

      const edit = computeAutoImportEdit(docText, ctx.alias, svc.name, false);
      if (!edit) continue;

      const item = new vscode.CompletionItem(
        { label: svc.name, description: ctx.alias },
        vscode.CompletionItemKind.Module
      );
      item.range = replaceRange;
      item.insertText = svc.name;
      item.filterText = svc.name;
      item.sortText = `1_auto_openapi_${svc.name}`;
      item.detail = `Auto-importar { ${svc.name} } desde "${ctx.alias}"`;
      item.documentation = formatServiceHover(svc, ctx.alias);
      item.additionalTextEdits = [toVsCodeTextEdit(edit)];
      items.push(item);
    }

    return items.length > 0 ? items : undefined;
  }
}

class AutoOpenApiHoverProvider implements vscode.HoverProvider {
  constructor(private readonly cache: ProjectContextCache) {}

  provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Hover | undefined {
    const enabled = vscode.workspace
      .getConfiguration('autoOpenApi')
      .get<boolean>('enableHover', true);
    if (!enabled) return undefined;

    const ctx = this.cache.getForPath(document.uri.fsPath);
    if (!ctx || !ctx.generated) return undefined;

    const lineText = document.lineAt(position.line).text;
    const target = detectHoverTarget(
      lineText,
      position.character,
      ctx.alias,
      new Set(ctx.servicesByName.keys())
    );
    if (!target) return undefined;

    if (target.kind === 'alias') {
      return new vscode.Hover(formatAliasHover(ctx));
    }

    if (target.kind === 'service' && target.service) {
      const svc = ctx.servicesByName.get(target.service);
      if (svc) return new vscode.Hover(formatServiceHover(svc, ctx.alias));
    }

    if (target.kind === 'endpoint' && target.service && target.method) {
      const svc = ctx.servicesByName.get(target.service);
      const endpoint = svc?.methodsByName.get(target.method);
      if (endpoint) return new vscode.Hover(formatEndpointHover(endpoint, ctx.alias));
    }

    return undefined;
  }
}

class AutoOpenApiCodeActionProvider implements vscode.CodeActionProvider {
  public static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  constructor(private readonly cache: ProjectContextCache) {}

  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection
  ): vscode.CodeAction[] | undefined {
    const ctx = this.cache.getForPath(document.uri.fsPath);
    if (!ctx || !ctx.generated) return undefined;

    const wordRange = document.getWordRangeAtPosition(range.start, /[A-Za-z_$][A-Za-z0-9_$]*/);
    if (!wordRange) return undefined;

    const word = document.getText(wordRange);
    const docText = document.getText();
    const actions: vscode.CodeAction[] = [];

    if (word === 'api' && !isSymbolAlreadyImportedFromAlias(docText, ctx.alias, 'api', true)) {
      const editDesc = computeAutoImportEdit(docText, ctx.alias, 'api', true);
      if (editDesc) {
        const action = new vscode.CodeAction(
          `auto-openapi: Importar "api" desde "${ctx.alias}"`,
          vscode.CodeActionKind.QuickFix
        );
        action.isPreferred = true;
        const wsEdit = new vscode.WorkspaceEdit();
        wsEdit.set(document.uri, [toVsCodeTextEdit(editDesc)]);
        action.edit = wsEdit;
        actions.push(action);
      }
    } else if (
      ctx.servicesByName.has(word) &&
      !isSymbolAlreadyImportedFromAlias(docText, ctx.alias, word, false)
    ) {
      const editDesc = computeAutoImportEdit(docText, ctx.alias, word, false);
      if (editDesc) {
        const action = new vscode.CodeAction(
          `auto-openapi: Importar { ${word} } desde "${ctx.alias}"`,
          vscode.CodeActionKind.QuickFix
        );
        action.isPreferred = true;
        const wsEdit = new vscode.WorkspaceEdit();
        wsEdit.set(document.uri, [toVsCodeTextEdit(editDesc)]);
        action.edit = wsEdit;
        actions.push(action);
      }
    }

    return actions.length > 0 ? actions : undefined;
  }
}

function runAutoOpenApiRegenerate(rootDir: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolvePromise) => {
    const isWin = process.platform === 'win32';
    const localBin = path.join(
      rootDir,
      'node_modules',
      '.bin',
      isWin ? 'auto-openapi.cmd' : 'auto-openapi'
    );
    const cmd = fs.existsSync(localBin) ? localBin : isWin ? 'npx.cmd' : 'npx';
    const args = fs.existsSync(localBin)
      ? ['--no-auto-vscode']
      : ['--no-install', 'auto-openapi', '--no-auto-vscode'];

    const child = spawn(cmd, args, {
      cwd: rootDir,
      shell: isWin,
      env: { ...process.env, AUTO_OPENAPI_NO_AUTO_VSCODE: '1' },
    });

    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.on('error', (err) => {
      resolvePromise({ ok: false, output: err.message });
    });
    child.on('close', (code) => {
      resolvePromise({ ok: code === 0, output: output.trim() });
    });
  });
}

export function activate(context: vscode.ExtensionContext): void {
  let updateStatusBar = () => {};
  let lastAutoRestoreRestartAt = 0;

  const handleAutoRestored = (ctx: AutoOpenApiProjectContext) => {
    vscode.window.setStatusBarMessage(
      `$(history) auto-openapi: ${ctx.alias} restaurado automáticamente desde caché`,
      4000
    );
    const now = Date.now();
    if (now - lastAutoRestoreRestartAt < 2500) return;
    lastAutoRestoreRestartAt = now;
    const restartTs = vscode.workspace
      .getConfiguration('autoOpenApi')
      .get<boolean>('restartTsServerOnRegenerate', true);
    if (restartTs) {
      void Promise.resolve(vscode.commands.executeCommand('typescript.restartTsServer')).catch(
        () => {}
      );
    }
  };

  const cache = new ProjectContextCache(() => updateStatusBar(), handleAutoRestored);

  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 45);
  statusBarItem.command = 'autoOpenApi.showMenu';

  let updatingStatusBar = false;
  updateStatusBar = () => {
    if (updatingStatusBar) return;
    updatingStatusBar = true;
    try {
      const ctx = cache.getActive();
      if (!ctx) {
        statusBarItem.hide();
        return;
      }

      if (ctx.generated) {
        statusBarItem.text = `$(cloud) ${ctx.alias} (${ctx.services.length})`;
        statusBarItem.tooltip = `Auto OpenAPI: ${ctx.services.length} API(s), ${ctx.endpoints.length} endpoints · clic para menú`;
      } else {
        statusBarItem.text = `$(warning) ${ctx.alias} (sin generar)`;
        statusBarItem.tooltip = `Auto OpenAPI: haz clic para ejecutar auto-openapi y generar ${ctx.alias}`;
      }
      statusBarItem.show();
    } finally {
      updatingStatusBar = false;
    }
  };

  updateStatusBar();
  context.subscriptions.push(statusBarItem);

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = () => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      cache.clear();
      updateStatusBar();
    }, 250);
  };

  const cfgWatcher = vscode.workspace.createFileSystemWatcher('**/auto-openapi.json*');
  const metaWatcher = vscode.workspace.createFileSystemWatcher('**/meta.json');
  cfgWatcher.onDidChange(scheduleRefresh);
  cfgWatcher.onDidCreate(scheduleRefresh);
  cfgWatcher.onDidDelete(scheduleRefresh);
  metaWatcher.onDidChange(scheduleRefresh);
  metaWatcher.onDidCreate(scheduleRefresh);
  metaWatcher.onDidDelete(scheduleRefresh);
  context.subscriptions.push(cfgWatcher, metaWatcher);

  // 1. Auto-import & specifier completion
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      SUPPORTED_LANGUAGES,
      new AutoOpenApiCompletionProvider(cache),
      '"',
      "'",
      '@'
    )
  );

  // 2. Rich HTTP route hover documentation
  context.subscriptions.push(
    vscode.languages.registerHoverProvider(
      SUPPORTED_LANGUAGES,
      new AutoOpenApiHoverProvider(cache)
    )
  );

  // 3. QuickFix for missing @api imports
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      SUPPORTED_LANGUAGES,
      new AutoOpenApiCodeActionProvider(cache),
      { providedCodeActionKinds: AutoOpenApiCodeActionProvider.providedCodeActionKinds }
    )
  );

  // 4. Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('autoOpenApi.refresh', () => {
      cache.clear();
      updateStatusBar();
      const ctx = cache.getActive();
      vscode.window.setStatusBarMessage(
        ctx?.generated
          ? `$(sync) auto-openapi: ${ctx.services.length} API(s) / ${ctx.endpoints.length} endpoints indexados`
          : 'auto-openapi: índice actualizado',
        3000
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoOpenApi.openConfig', async () => {
      const ctx = cache.getActive();
      if (!ctx?.configPath || !fs.existsSync(ctx.configPath)) {
        void vscode.window.showWarningMessage(
          'auto-openapi: No se encontró auto-openapi.jsonc o auto-openapi.json en este proyecto.'
        );
        return;
      }
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(ctx.configPath));
      await vscode.window.showTextDocument(doc);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoOpenApi.regenerate', async () => {
      const ctx = cache.getActive();
      if (!ctx) {
        void vscode.window.showWarningMessage(
          'auto-openapi: No se detectó un proyecto con auto-openapi.jsonc o node_modules/@api.'
        );
        return;
      }

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `auto-openapi: Regenerando ${ctx.alias}...`,
        },
        async () => {
          const res = await runAutoOpenApiRegenerate(ctx.rootDir);
          cache.clear();
          updateStatusBar();

          if (res.ok) {
            const restartTs = vscode.workspace
              .getConfiguration('autoOpenApi')
              .get<boolean>('restartTsServerOnRegenerate', true);
            if (restartTs) {
              try {
                await vscode.commands.executeCommand('typescript.restartTsServer');
              } catch {
                // ignore if TS extension is not active
              }
            }
            const nextCtx = cache.getActive();
            vscode.window.setStatusBarMessage(
              `$(check) auto-openapi: ${nextCtx?.services.length ?? 0} API(s) regeneradas`,
              4500
            );
          } else {
            void vscode.window.showErrorMessage(
              `auto-openapi falló al regenerar: ${res.output.split('\n').slice(-3).join(' | ') || 'ver terminal'}`
            );
          }
        }
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoOpenApi.exploreEndpoints', async () => {
      const ctx = cache.getActive();
      if (!ctx || !ctx.generated || ctx.endpoints.length === 0) {
        void vscode.window.showWarningMessage(
          'auto-openapi: No hay endpoints generados todavía. Ejecuta "Auto OpenAPI: Regenerar cliente (@api)".'
        );
        return;
      }

      const picked = await vscode.window.showQuickPick(
        ctx.endpoints.map((ep) => ({
          label: `$(symbol-method) ${ep.httpMethod} ${ep.path}`,
          description: `api.${ep.service}.${ep.fnName}()`,
          detail: ep.summary || ep.description || `Servicio: ${ep.service}`,
          endpoint: ep,
        })),
        {
          matchOnDescription: true,
          matchOnDetail: true,
          placeHolder: `Buscar endpoint en ${ctx.alias} (${ctx.endpoints.length} disponibles)...`,
        }
      );

      if (!picked) return;

      const callSnippet = `api.${picked.endpoint.service}.${picked.endpoint.fnName}()`;
      const editor = vscode.window.activeTextEditor;

      if (editor && editor.document.uri.scheme === 'file') {
        const importEdit = computeAutoImportEdit(editor.document.getText(), ctx.alias, 'api', true);
        await editor.edit((builder) => {
          if (importEdit) {
            if (importEdit.type === 'insert') {
              builder.insert(
                new vscode.Position(importEdit.startLine, importEdit.startCol),
                importEdit.newText
              );
            } else {
              builder.replace(
                new vscode.Range(
                  importEdit.startLine,
                  importEdit.startCol,
                  importEdit.endLine,
                  importEdit.endCol
                ),
                importEdit.newText
              );
            }
          }
          builder.replace(editor.selection, callSnippet);
        });
      } else {
        await vscode.env.clipboard.writeText(callSnippet);
        vscode.window.setStatusBarMessage(
          `$(clippy) auto-openapi: copiado "${callSnippet}" al portapapeles`,
          3500
        );
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoOpenApi.showMenu', async () => {
      const ctx = cache.getActive();
      const picks: Array<vscode.QuickPickItem & { cmd: string }> = [
        {
          label: '$(sync) Regenerar cliente (@api)',
          description: ctx ? ctx.rootDir : undefined,
          cmd: 'autoOpenApi.regenerate',
        },
        {
          label: '$(search) Explorar e insertar endpoint',
          description: ctx?.generated ? `${ctx.endpoints.length} endpoints` : 'requiere generar primero',
          cmd: 'autoOpenApi.exploreEndpoints',
        },
        {
          label: '$(gear) Abrir archivo de configuración',
          description: ctx?.configPath ? path.basename(ctx.configPath) : 'no detectado',
          cmd: 'autoOpenApi.openConfig',
        },
        {
          label: '$(refresh) Refrescar índice OpenAPI',
          cmd: 'autoOpenApi.refresh',
        },
      ];

      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: ctx
          ? `Auto OpenAPI (${ctx.alias} · ${ctx.services.length} APIs)`
          : 'Auto OpenAPI',
      });
      if (chosen) {
        await vscode.commands.executeCommand(chosen.cmd);
      }
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => {
      cache.markStale();
      updateStatusBar();
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        cache.markStale();
        updateStatusBar();
      }
    }),
    vscode.window.onDidCloseTerminal(() => {
      cache.markStale();
      updateStatusBar();
    })
  );
}

export function deactivate(): void {
  // Subscriptions cleaned up automatically
}
