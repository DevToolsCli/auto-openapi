import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger } from '../types.js';

export const VSCODE_EXTENSION_ID = 'devtoolscli.auto-openapi-vscode';
export const VSCODE_VSIX_FILENAME = 'auto-openapi-vscode.vsix';
export const CANDIDATE_EDITORS = ['code', 'cursor', 'windsurf', 'agy', 'codium'] as const;

export interface VsCodeExtensionStatus {
  editor: string;
  editorAvailable: boolean;
  extensionId: string;
  bundledVersion: string;
  vsixPath: string | null;
  installed: boolean;
  installedVersion: string | null;
  updateAvailable: boolean;
}

export interface VsCodeAutoState {
  editor: string;
  extensionId: string;
  installedVersion?: string;
  optedOut?: boolean;
  updatedAt: string;
}

export interface EnsureVsCodeResult {
  action: 'installed' | 'updated' | 'already-installed' | 'skipped' | 'failed';
  editor?: string;
  version?: string;
  message?: string;
}

export interface EditorCommandResult {
  ok: boolean;
  enoent: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type RunEditorFn = (editor: string, args: string[]) => EditorCommandResult;

export function getBundledVersion(): string {
  try {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const pkgPath = join(currentDir, '..', '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function getBundledVsixPath(): string | null {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(currentDir, '..', VSCODE_VSIX_FILENAME), // dist/auto-openapi-vscode.vsix
    join(currentDir, '..', '..', 'dist', VSCODE_VSIX_FILENAME), // fallback from src/
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function getVsCodeStatePath(): string {
  if (process.env.AUTO_OPENAPI_VSCODE_STATE_PATH) {
    return process.env.AUTO_OPENAPI_VSCODE_STATE_PATH;
  }
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local');
    return join(base, 'auto-openapi', 'cache', 'vscode-extension-state.json');
  }
  const base = process.env.XDG_CACHE_HOME || join(os.homedir(), '.cache');
  return join(base, 'auto-openapi', 'vscode-extension-state.json');
}

export function readVsCodeState(): VsCodeAutoState | null {
  try {
    const file = getVsCodeStatePath();
    if (!existsSync(file)) return null;
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as VsCodeAutoState;
    if (parsed && typeof parsed === 'object') return parsed;
    return null;
  } catch {
    return null;
  }
}

export function writeVsCodeState(state: VsCodeAutoState): void {
  try {
    const file = getVsCodeStatePath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch {
    // non-fatal
  }
}

export function defaultRunEditor(editor: string, args: string[]): EditorCommandResult {
  const isWin = process.platform === 'win32';
  const bin =
    isWin && !editor.endsWith('.cmd') && !editor.endsWith('.exe') ? `${editor}.cmd` : editor;
  const res = spawnSync(bin, args, {
    encoding: 'utf8',
    shell: isWin,
  });
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
  return {
    ok: res.status === 0,
    enoent: errCode === 'ENOENT',
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
    exitCode: res.status ?? 1,
  };
}

export function detectAvailableEditors(runEditor: RunEditorFn = defaultRunEditor): string[] {
  const found: string[] = [];
  for (const cmd of CANDIDATE_EDITORS) {
    const res = runEditor(cmd, ['--version']);
    if (res.ok) found.push(cmd);
  }
  return found;
}

export function resolveEditorCommand(
  explicitEditor?: string,
  runEditor: RunEditorFn = defaultRunEditor
): string | null {
  if (explicitEditor?.trim()) return explicitEditor.trim();
  const available = detectAvailableEditors(runEditor);
  return available[0] ?? null;
}

export function getVsCodeExtensionStatus(options?: {
  editor?: string;
  runEditor?: RunEditorFn;
}): VsCodeExtensionStatus {
  const runEditor = options?.runEditor ?? defaultRunEditor;
  const bundledVersion = getBundledVersion();
  const vsixPath = getBundledVsixPath();
  const resolvedEditor = resolveEditorCommand(options?.editor, runEditor);

  if (!resolvedEditor) {
    return {
      editor: options?.editor ?? 'code',
      editorAvailable: false,
      extensionId: VSCODE_EXTENSION_ID,
      bundledVersion,
      vsixPath,
      installed: false,
      installedVersion: null,
      updateAvailable: false,
    };
  }

  const res = runEditor(resolvedEditor, ['--list-extensions', '--show-versions']);
  if (res.enoent || !res.ok) {
    return {
      editor: resolvedEditor,
      editorAvailable: false,
      extensionId: VSCODE_EXTENSION_ID,
      bundledVersion,
      vsixPath,
      installed: false,
      installedVersion: null,
      updateAvailable: false,
    };
  }

  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const prefix = `${VSCODE_EXTENSION_ID.toLowerCase()}@`;
  const match = lines.find((line) => line.toLowerCase().startsWith(prefix));
  const installedVersion = match ? match.slice(prefix.length) : null;
  const installed = Boolean(installedVersion);

  return {
    editor: resolvedEditor,
    editorAvailable: true,
    extensionId: VSCODE_EXTENSION_ID,
    bundledVersion,
    vsixPath,
    installed,
    installedVersion,
    updateAvailable: installed && installedVersion !== bundledVersion,
  };
}

export function installVsCodeExtension(options?: {
  editor?: string;
  vsixPath?: string;
  runEditor?: RunEditorFn;
}): EnsureVsCodeResult {
  const runEditor = options?.runEditor ?? defaultRunEditor;
  const bundledVersion = getBundledVersion();
  const vsixPath = options?.vsixPath ?? getBundledVsixPath();

  if (!vsixPath || !existsSync(vsixPath)) {
    return {
      action: 'failed',
      message: `No se encontró el archivo ${VSCODE_VSIX_FILENAME} empaquetado.`,
    };
  }

  const status = getVsCodeExtensionStatus({ editor: options?.editor, runEditor });
  if (!status.editorAvailable) {
    return {
      action: 'failed',
      editor: status.editor,
      message: `No se detectó ningún editor compatible (${CANDIDATE_EDITORS.join(', ')}).`,
    };
  }

  const res = runEditor(status.editor, ['--install-extension', vsixPath, '--force']);
  if (!res.ok) {
    return {
      action: 'failed',
      editor: status.editor,
      message: res.stderr || res.stdout || `Error instalando extensión (código ${res.exitCode}).`,
    };
  }

  writeVsCodeState({
    editor: status.editor,
    extensionId: VSCODE_EXTENSION_ID,
    installedVersion: bundledVersion,
    optedOut: false,
    updatedAt: new Date().toISOString(),
  });

  const action = status.installed ? 'updated' : 'installed';
  return {
    action,
    editor: status.editor,
    version: bundledVersion,
    message:
      action === 'updated'
        ? `Extensión ${VSCODE_EXTENSION_ID} actualizada a v${bundledVersion} en ${status.editor}.`
        : `Extensión ${VSCODE_EXTENSION_ID}@${bundledVersion} instalada en ${status.editor}.`,
  };
}

export function uninstallVsCodeExtension(options?: {
  editor?: string;
  runEditor?: RunEditorFn;
}): { ok: boolean; editor: string; message: string } {
  const runEditor = options?.runEditor ?? defaultRunEditor;
  const status = getVsCodeExtensionStatus({ editor: options?.editor, runEditor });

  if (!status.editorAvailable) {
    return {
      ok: false,
      editor: status.editor,
      message: `No se detectó ningún editor compatible (${CANDIDATE_EDITORS.join(', ')}).`,
    };
  }

  const res = runEditor(status.editor, ['--uninstall-extension', VSCODE_EXTENSION_ID]);
  writeVsCodeState({
    editor: status.editor,
    extensionId: VSCODE_EXTENSION_ID,
    optedOut: true,
    updatedAt: new Date().toISOString(),
  });

  if (!res.ok) {
    return {
      ok: false,
      editor: status.editor,
      message: res.stderr || res.stdout || 'La extensión no estaba instalada o no pudo desinstalarse.',
    };
  }

  return {
    ok: true,
    editor: status.editor,
    message: `Extensión ${VSCODE_EXTENSION_ID} desinstalada de ${status.editor} (auto-instalación desactivada).`,
  };
}

/**
 * Ensures the bundled VS Code extension is installed on first CLI run (non-fatal).
 * Uses a fast-path state file so subsequent runs add <1ms overhead.
 */
export function ensureVsCodeExtensionInstalled(options?: {
  disabled?: boolean;
  editor?: string;
  logger?: Logger;
  runEditor?: RunEditorFn;
  env?: NodeJS.ProcessEnv;
}): EnsureVsCodeResult {
  const env = options?.env ?? process.env;
  if (
    options?.disabled ||
    env.AUTO_OPENAPI_NO_AUTO_VSCODE === '1' ||
    env.AUTO_OPENAPI_NO_AUTO_VSCODE === 'true' ||
    Boolean(env.CI)
  ) {
    return { action: 'skipped', message: 'Auto-instalación desactivada por flag o entorno.' };
  }

  const bundledVersion = getBundledVersion();
  const cached = readVsCodeState();
  if (cached?.optedOut) {
    return { action: 'skipped', editor: cached.editor, message: 'Usuario desinstaló la extensión.' };
  }
  if (
    cached?.installedVersion === bundledVersion &&
    (!options?.editor || cached.editor === options.editor)
  ) {
    return { action: 'already-installed', editor: cached.editor, version: bundledVersion };
  }

  const vsixPath = getBundledVsixPath();
  if (!vsixPath) {
    return { action: 'skipped', message: 'Archivo .vsix no disponible.' };
  }

  const runEditor = options?.runEditor ?? defaultRunEditor;
  const status = getVsCodeExtensionStatus({ editor: options?.editor, runEditor });
  if (!status.editorAvailable) {
    return { action: 'skipped', message: 'Sin editor compatible detectado.' };
  }

  if (status.installed && !status.updateAvailable) {
    writeVsCodeState({
      editor: status.editor,
      extensionId: VSCODE_EXTENSION_ID,
      installedVersion: bundledVersion,
      optedOut: false,
      updatedAt: new Date().toISOString(),
    });
    return { action: 'already-installed', editor: status.editor, version: bundledVersion };
  }

  const installRes = installVsCodeExtension({
    editor: status.editor,
    vsixPath,
    runEditor,
  });

  if (installRes.action === 'installed' || installRes.action === 'updated') {
    options?.logger?.info(
      installRes.message ?? `Extensión VS Code ${VSCODE_EXTENSION_ID} instalada en ${status.editor}.`
    );
  } else {
    options?.logger?.debug(`Auto-instalación VS Code omitida: ${installRes.message ?? 'error'}`);
  }

  return installRes;
}
