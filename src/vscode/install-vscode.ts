import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import type { Logger } from '../types.js';

export const VSCODE_EXTENSION_ID = 'devtoolscli.auto-openapi-vscode';
export const VSCODE_VSIX_FILENAME = 'auto-openapi-vscode.vsix';
export const CANDIDATE_EDITORS = ['code', 'cursor', 'windsurf', 'agy', 'codium'] as const;

const EDITOR_CONFIG_FOLDER_MAP: Record<string, string> = {
  code: 'Code',
  'code-insiders': 'Code - Insiders',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  agy: 'Antigravity',
  codium: 'VSCodium',
};

export interface VsCodeProfileInfo {
  name: string;
  location?: string;
}

export interface SelectProfileInstallResult {
  ok: boolean;
  cancelled?: boolean;
  editor?: string;
  results: EnsureVsCodeResult[];
  message: string;
}

export interface VsCodeExtensionStatus {
  editor: string;
  profile?: string;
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
  profile?: string;
  extensionId: string;
  installedVersion?: string;
  optedOut?: boolean;
  updatedAt: string;
}

export interface EnsureVsCodeResult {
  action: 'installed' | 'updated' | 'already-installed' | 'skipped' | 'failed';
  editor?: string;
  profile?: string;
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

function normalizeProfile(profile?: string): string | undefined {
  const trimmed = profile?.trim();
  return trimmed ? trimmed : undefined;
}

function buildProfileArgs(profile?: string): string[] {
  const normalized = normalizeProfile(profile);
  return normalized ? ['--profile', normalized] : [];
}

export function getVsCodeExtensionStatus(options?: {
  editor?: string;
  profile?: string;
  runEditor?: RunEditorFn;
}): VsCodeExtensionStatus {
  const runEditor = options?.runEditor ?? defaultRunEditor;
  const bundledVersion = getBundledVersion();
  const vsixPath = getBundledVsixPath();
  const resolvedEditor = resolveEditorCommand(options?.editor, runEditor);
  const profile = normalizeProfile(options?.profile);

  if (!resolvedEditor) {
    return {
      editor: options?.editor ?? 'code',
      ...(profile ? { profile } : {}),
      editorAvailable: false,
      extensionId: VSCODE_EXTENSION_ID,
      bundledVersion,
      vsixPath,
      installed: false,
      installedVersion: null,
      updateAvailable: false,
    };
  }

  const res = runEditor(resolvedEditor, [
    ...buildProfileArgs(profile),
    '--list-extensions',
    '--show-versions',
  ]);
  if (res.enoent || !res.ok) {
    return {
      editor: resolvedEditor,
      ...(profile ? { profile } : {}),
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
    ...(profile ? { profile } : {}),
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
  profile?: string;
  vsixPath?: string;
  runEditor?: RunEditorFn;
}): EnsureVsCodeResult {
  const runEditor = options?.runEditor ?? defaultRunEditor;
  const bundledVersion = getBundledVersion();
  const vsixPath = options?.vsixPath ?? getBundledVsixPath();
  const profile = normalizeProfile(options?.profile);

  if (!vsixPath || !existsSync(vsixPath)) {
    return {
      action: 'failed',
      message: `No se encontró el archivo ${VSCODE_VSIX_FILENAME} empaquetado.`,
    };
  }

  const status = getVsCodeExtensionStatus({ editor: options?.editor, profile, runEditor });
  if (!status.editorAvailable) {
    return {
      action: 'failed',
      editor: status.editor,
      ...(profile ? { profile } : {}),
      message: `No se detectó ningún editor compatible (${CANDIDATE_EDITORS.join(', ')}).`,
    };
  }

  const res = runEditor(status.editor, [
    ...buildProfileArgs(profile),
    '--install-extension',
    vsixPath,
    '--force',
  ]);
  if (!res.ok) {
    return {
      action: 'failed',
      editor: status.editor,
      ...(profile ? { profile } : {}),
      message: res.stderr || res.stdout || `Error instalando extensión (código ${res.exitCode}).`,
    };
  }

  writeVsCodeState({
    editor: status.editor,
    ...(profile ? { profile } : {}),
    extensionId: VSCODE_EXTENSION_ID,
    installedVersion: bundledVersion,
    optedOut: false,
    updatedAt: new Date().toISOString(),
  });

  const action = status.installed ? 'updated' : 'installed';
  const profileSuffix = profile ? ` (perfil "${profile}")` : '';
  return {
    action,
    editor: status.editor,
    ...(profile ? { profile } : {}),
    version: bundledVersion,
    message:
      action === 'updated'
        ? `Extensión ${VSCODE_EXTENSION_ID} actualizada a v${bundledVersion} en ${status.editor}${profileSuffix}.`
        : `Extensión ${VSCODE_EXTENSION_ID}@${bundledVersion} instalada en ${status.editor}${profileSuffix}.`,
  };
}

export function uninstallVsCodeExtension(options?: {
  editor?: string;
  profile?: string;
  runEditor?: RunEditorFn;
}): { ok: boolean; editor: string; profile?: string; message: string } {
  const runEditor = options?.runEditor ?? defaultRunEditor;
  const profile = normalizeProfile(options?.profile);
  const status = getVsCodeExtensionStatus({ editor: options?.editor, profile, runEditor });

  if (!status.editorAvailable) {
    return {
      ok: false,
      editor: status.editor,
      ...(profile ? { profile } : {}),
      message: `No se detectó ningún editor compatible (${CANDIDATE_EDITORS.join(', ')}).`,
    };
  }

  const res = runEditor(status.editor, [
    ...buildProfileArgs(profile),
    '--uninstall-extension',
    VSCODE_EXTENSION_ID,
  ]);
  writeVsCodeState({
    editor: status.editor,
    ...(profile ? { profile } : {}),
    extensionId: VSCODE_EXTENSION_ID,
    optedOut: true,
    updatedAt: new Date().toISOString(),
  });

  if (!res.ok) {
    return {
      ok: false,
      editor: status.editor,
      ...(profile ? { profile } : {}),
      message: res.stderr || res.stdout || 'La extensión no estaba instalada o no pudo desinstalarse.',
    };
  }

  const profileSuffix = profile ? ` (perfil "${profile}")` : '';
  return {
    ok: true,
    editor: status.editor,
    ...(profile ? { profile } : {}),
    message: `Extensión ${VSCODE_EXTENSION_ID} desinstalada de ${status.editor}${profileSuffix} (auto-instalación desactivada).`,
  };
}

/**
 * Ensures the bundled VS Code extension is installed on first CLI run (non-fatal).
 * Uses a fast-path state file so subsequent runs add <1ms overhead.
 */
export function ensureVsCodeExtensionInstalled(options?: {
  disabled?: boolean;
  editor?: string;
  profile?: string;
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

  const profile = normalizeProfile(options?.profile ?? env.AUTO_OPENAPI_PROFILE);
  const bundledVersion = getBundledVersion();
  const cached = readVsCodeState();
  if (cached?.optedOut && (cached.profile ?? '') === (profile ?? '')) {
    return {
      action: 'skipped',
      editor: cached.editor,
      ...(profile ? { profile } : {}),
      message: 'Usuario desinstaló la extensión.',
    };
  }
  if (
    cached?.installedVersion === bundledVersion &&
    (!options?.editor || cached.editor === options.editor) &&
    (cached.profile ?? '') === (profile ?? '')
  ) {
    return {
      action: 'already-installed',
      editor: cached.editor,
      ...(profile ? { profile } : {}),
      version: bundledVersion,
    };
  }

  const vsixPath = getBundledVsixPath();
  if (!vsixPath) {
    return { action: 'skipped', message: 'Archivo .vsix no disponible.' };
  }

  const runEditor = options?.runEditor ?? defaultRunEditor;
  const status = getVsCodeExtensionStatus({ editor: options?.editor, profile, runEditor });
  if (!status.editorAvailable) {
    return { action: 'skipped', message: 'Sin editor compatible detectado.' };
  }

  if (status.installed && !status.updateAvailable) {
    writeVsCodeState({
      editor: status.editor,
      ...(profile ? { profile } : {}),
      extensionId: VSCODE_EXTENSION_ID,
      installedVersion: bundledVersion,
      optedOut: false,
      updatedAt: new Date().toISOString(),
    });
    return {
      action: 'already-installed',
      editor: status.editor,
      ...(profile ? { profile } : {}),
      version: bundledVersion,
    };
  }

  const installRes = installVsCodeExtension({
    editor: status.editor,
    profile,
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

export function getEditorStoragePath(
  editor: string,
  options?: {
    platform?: NodeJS.Platform;
    homedir?: string;
    env?: NodeJS.ProcessEnv;
  }
): string | null {
  const normalized = editor
    .trim()
    .toLowerCase()
    .replace(/\.(cmd|exe)$/i, '');
  const folderName = EDITOR_CONFIG_FOLDER_MAP[normalized];
  if (!folderName) return null;

  const platform = options?.platform ?? process.platform;
  const home = options?.homedir ?? os.homedir();
  const env = options?.env ?? process.env;

  if (platform === 'win32') {
    const base = env.APPDATA || join(home, 'AppData', 'Roaming');
    return join(base, folderName, 'User', 'globalStorage', 'storage.json');
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', folderName, 'User', 'globalStorage', 'storage.json');
  }
  const base = env.XDG_CONFIG_HOME || join(home, '.config');
  return join(base, folderName, 'User', 'globalStorage', 'storage.json');
}

export function listEditorProfiles(options?: {
  editor?: string;
  storagePath?: string;
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: NodeJS.ProcessEnv;
  runEditor?: RunEditorFn;
}): VsCodeProfileInfo[] {
  let storagePath = options?.storagePath;
  if (!storagePath) {
    const editor =
      options?.editor?.trim() ||
      resolveEditorCommand(undefined, options?.runEditor ?? defaultRunEditor) ||
      'code';
    storagePath =
      getEditorStoragePath(editor, {
        platform: options?.platform,
        homedir: options?.homedir,
        env: options?.env,
      }) ?? undefined;
  }
  if (!storagePath || !existsSync(storagePath)) return [];

  try {
    const parsed = JSON.parse(readFileSync(storagePath, 'utf8')) as {
      userDataProfiles?: Array<{ name?: unknown; location?: unknown }>;
    };
    if (!Array.isArray(parsed.userDataProfiles)) return [];

    const seen = new Set<string>();
    const profiles: VsCodeProfileInfo[] = [];
    for (const item of parsed.userDataProfiles) {
      if (!item || typeof item !== 'object' || typeof item.name !== 'string') continue;
      const name = item.name.trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      profiles.push({
        name,
        ...(typeof item.location === 'string' && item.location.trim()
          ? { location: item.location.trim() }
          : {}),
      });
    }
    return profiles;
  } catch {
    return [];
  }
}

export async function selectAndInstallVsCodeExtension(options?: {
  editor?: string;
  vsixPath?: string;
  storagePath?: string;
  runEditor?: RunEditorFn;
  prompt?: (question: string) => Promise<string>;
  output?: (line: string) => void;
  isTTY?: boolean;
}): Promise<SelectProfileInstallResult> {
  const runEditor = options?.runEditor ?? defaultRunEditor;
  const output = options?.output ?? ((line: string) => console.log(line));
  const isTTY = options?.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);

  if (!options?.prompt && !isTTY) {
    return {
      ok: false,
      results: [],
      message:
        'La selección interactiva requiere una terminal TTY. Usa --install-vscode --profile "<nombre>" en entornos no interactivos.',
    };
  }

  let selectedEditor = options?.editor?.trim() || null;
  let availableEditors: string[] = [];

  if (!selectedEditor) {
    availableEditors = detectAvailableEditors(runEditor);
    if (availableEditors.length === 0) {
      return {
        ok: false,
        results: [],
        message: `No se detectó ningún editor compatible (${CANDIDATE_EDITORS.join(', ')}).`,
      };
    }
    if (availableEditors.length === 1) {
      selectedEditor = availableEditors[0];
    }
  }

  const rl = options?.prompt
    ? null
    : readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = options?.prompt ?? ((question: string) => rl!.question(question));

  try {
    if (!selectedEditor && availableEditors.length > 1) {
      output('\nEditores detectados:');
      availableEditors.forEach((ed, idx) => {
        output(`  ${idx + 1}. ${ed}`);
      });
      const edAnswer = (
        await ask(`\nSelecciona el editor [1-${availableEditors.length}] (Enter = ${availableEditors[0]}): `)
      ).trim();

      if (!edAnswer) {
        selectedEditor = availableEditors[0];
      } else if (/^\d+$/.test(edAnswer)) {
        const idx = Number(edAnswer) - 1;
        if (idx < 0 || idx >= availableEditors.length) {
          return { ok: false, results: [], message: `Opción de editor inválida: "${edAnswer}".` };
        }
        selectedEditor = availableEditors[idx];
      } else {
        selectedEditor = edAnswer;
      }
    }

    const editor = selectedEditor!;
    const profiles = listEditorProfiles({
      editor,
      storagePath: options?.storagePath,
      runEditor,
    });

    output(`\nEditor: ${editor}`);
    if (profiles.length > 0) {
      output('Perfiles detectados:');
    } else {
      output('No se detectaron perfiles personalizados (puedes instalar en Default o escribir el nombre manualmente):');
    }

    const menuItems: Array<{ label: string; kind: 'default' | 'profile' | 'all' | 'custom'; profileName?: string }> = [
      { label: 'Default (perfil predeterminado)', kind: 'default' },
      ...profiles.map((p) => ({ label: p.name, kind: 'profile' as const, profileName: p.name })),
    ];

    if (profiles.length > 0) {
      menuItems.push({
        label: `Todos los perfiles (Default + ${profiles.length} personalizado${profiles.length === 1 ? '' : 's'})`,
        kind: 'all',
      });
    }
    menuItems.push({
      label: 'Escribir otro nombre de perfil manualmente...',
      kind: 'custom',
    });

    menuItems.forEach((item, idx) => {
      output(`  ${idx + 1}. ${item.label}`);
    });

    const rawAnswer = (
      await ask(`\nSelecciona el perfil [1-${menuItems.length}] (Enter = 1, "q" para cancelar): `)
    ).trim();

    if (/^(q|quit|cancel|salir)$/i.test(rawAnswer)) {
      return {
        ok: false,
        cancelled: true,
        editor,
        results: [],
        message: 'Instalación cancelada por el usuario.',
      };
    }

    let targets: Array<string | undefined> = [];

    if (!rawAnswer) {
      targets = [undefined];
    } else if (/^\d+$/.test(rawAnswer)) {
      const idx = Number(rawAnswer) - 1;
      const chosen = menuItems[idx];
      if (!chosen) {
        return {
          ok: false,
          editor,
          results: [],
          message: `Opción inválida: "${rawAnswer}". Debe estar entre 1 y ${menuItems.length}.`,
        };
      }
      if (chosen.kind === 'default') {
        targets = [undefined];
      } else if (chosen.kind === 'profile') {
        targets = [chosen.profileName];
      } else if (chosen.kind === 'all') {
        targets = [undefined, ...profiles.map((p) => p.name)];
      } else {
        const manualName = (await ask('Escribe el nombre exacto del perfil de VS Code: ')).trim();
        if (!manualName) {
          return {
            ok: false,
            cancelled: true,
            editor,
            results: [],
            message: 'No se ingresó ningún nombre de perfil. Operación cancelada.',
          };
        }
        targets = [manualName];
      }
    } else if (/^default$/i.test(rawAnswer)) {
      targets = [undefined];
    } else {
      const matched = profiles.find((p) => p.name.toLowerCase() === rawAnswer.toLowerCase());
      targets = [matched ? matched.name : rawAnswer];
    }

    const results: EnsureVsCodeResult[] = [];
    for (const targetProfile of targets) {
      const res = installVsCodeExtension({
        editor,
        profile: targetProfile,
        vsixPath: options?.vsixPath,
        runEditor,
      });
      results.push(res);
    }

    const failures = results.filter((r) => r.action === 'failed');
    if (failures.length > 0) {
      return {
        ok: false,
        editor,
        results,
        message: failures.map((f) => f.message ?? 'Error al instalar la extensión.').join(' | '),
      };
    }

    return {
      ok: true,
      editor,
      results,
      message:
        results.length === 1
          ? (results[0].message ?? `Extensión instalada en ${editor}.`)
          : `Extensión instalada en ${results.length} perfiles de ${editor}.`,
    };
  } finally {
    rl?.close();
  }
}
