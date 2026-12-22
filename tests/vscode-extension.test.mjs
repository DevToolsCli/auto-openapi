import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  VSCODE_EXTENSION_ID,
  ensureVsCodeExtensionInstalled,
  getBundledVersion,
  getBundledVsixPath,
  getEditorStoragePath,
  getVsCodeExtensionStatus,
  installVsCodeExtension,
  listEditorProfiles,
  selectAndInstallVsCodeExtension,
  uninstallVsCodeExtension,
} from '../dist/index.js';

const require = createRequire(import.meta.url);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..');

const discovery = require(join(REPO_ROOT, 'vscode-extension', 'dist', 'discovery.js'));
const importEdits = require(join(REPO_ROOT, 'vscode-extension', 'dist', 'importEdits.js'));

test('VSIX bundle exists in dist/ and docs/ with valid ZIP magic header and packaged PNG icon', () => {
  const vsixPath = getBundledVsixPath();
  assert.ok(vsixPath && existsSync(vsixPath), 'Expected dist/auto-openapi-vscode.vsix');
  const buf = readFileSync(vsixPath);
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'Expected valid ZIP header in .vsix');
  assert.ok(buf.length > 2000, 'Expected non-trivial VSIX payload');
  assert.ok(buf.includes(Buffer.from('extension/icon.png', 'utf8')), 'Expected extension/icon.png entry inside .vsix');

  const iconPath = join(REPO_ROOT, 'vscode-extension', 'icon.png');
  assert.ok(existsSync(iconPath), 'Expected vscode-extension/icon.png');
  const iconBuf = readFileSync(iconPath);
  assert.deepEqual(Array.from(iconBuf.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const docsVsix = join(REPO_ROOT, 'docs', 'auto-openapi-vscode.vsix');
  assert.ok(existsSync(docsVsix), 'Expected docs/auto-openapi-vscode.vsix');
});

test('VS Code discovery walks up from nested package to find config, meta.json, and OpenAPI endpoints', () => {
  const root = mkdtempSync(join(tmpdir(), 'auto-openapi-ext-'));
  try {
    mkdirSync(join(root, 'packages', 'page-login', 'src'), { recursive: true });
    mkdirSync(join(root, 'node_modules', '@api', 'services'), { recursive: true });

    writeFileSync(
      join(root, 'auto-openapi.jsonc'),
      `{
        // custom config
        "alias": "@api",
        "proxyPrefix": "/proxy"
      }`
    );

    writeFileSync(
      join(root, 'node_modules', '@api', 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        alias: '@api',
        proxyPrefix: '/proxy',
        generatedAt: '2026-12-10T00:00:00.000Z',
        apis: [
          { name: 'auth', repo: 'api-auth', prefix: '/proxy/auth' },
          { name: 'usuarios', repo: 'api-usuarios', prefix: '/proxy/usuarios' },
        ],
      })
    );

    writeFileSync(
      join(root, 'node_modules', '@api', 'openapi.json'),
      JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'Consolidated', version: '1.0.0' },
        paths: {
          '/proxy/auth/login': {
            post: {
              operationId: 'postAuthLogin',
              summary: 'Iniciar sesión',
              responses: { '200': {}, '401': {} },
            },
          },
          '/proxy/usuarios/list': {
            get: {
              operationId: 'listUsers',
              summary: 'Listar usuarios',
              responses: { '200': {} },
            },
          },
        },
      })
    );

    writeFileSync(
      join(root, 'node_modules', '@api', 'services', 'auth.d.ts'),
      `export declare const getPostAuthLoginUrl: () => string;\nexport declare const postAuthLogin: (body: unknown) => Promise<unknown>;\n`
    );
    writeFileSync(
      join(root, 'node_modules', '@api', 'services', 'usuarios.d.ts'),
      `export declare const getListUsersUrl: () => string;\nexport declare const listUsers: () => Promise<unknown>;\n`
    );

    const nestedFile = join(root, 'packages', 'page-login', 'src', 'main-app.ts');
    writeFileSync(nestedFile, 'export const x = 1;\n');

    const ctx = discovery.findAutoOpenApiContext(nestedFile);
    assert.ok(ctx, 'Expected context to be discovered from nested package');
    assert.equal(ctx.alias, '@api');
    assert.equal(ctx.generated, true);
    assert.equal(ctx.services.length, 2);
    assert.equal(ctx.endpoints.length, 2);

    const authSvc = ctx.servicesByName.get('auth');
    assert.ok(authSvc);
    const loginEp = authSvc.methodsByName.get('postAuthLogin');
    assert.ok(loginEp);
    assert.equal(loginEp.httpMethod, 'POST');
    assert.equal(loginEp.path, '/proxy/auth/login');
    assert.equal(loginEp.summary, 'Iniciar sesión');
    assert.deepEqual(loginEp.responseStatuses, ['200', '401']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AutoOpenApiContextCache automatically picks up newly generated, updated, and deleted node_modules/@api', () => {
  const root = mkdtempSync(join(tmpdir(), 'auto-openapi-cache-'));
  try {
    mkdirSync(join(root, 'packages', 'page-login', 'src', 'main-app'), { recursive: true });
    writeFileSync(join(root, 'auto-openapi.jsonc'), '{ "alias": "@api", "proxyPrefix": "/proxy" }');
    const targetFile = join(root, 'packages', 'page-login', 'src', 'main-app', 'main-app.ts');
    writeFileSync(targetFile, 'export class MainApp {}\n');

    let fakeNow = 1_000;
    let changeNotifications = 0;
    const cache = new discovery.AutoOpenApiContextCache({
      revalidateIntervalMs: 300,
      now: () => fakeNow,
      onContextChange: () => {
        changeNotifications++;
      },
    });

    // 1. Opened BEFORE auto-openapi ran (no node_modules/@api yet)
    const initial = cache.getForPath(targetFile);
    assert.ok(initial);
    assert.equal(initial.generated, false);
    assert.equal(initial.services.length, 0);

    // 2. User runs `npm run openapi` in a terminal -> creates ../../node_modules/@api/meta.json
    mkdirSync(join(root, 'node_modules', '@api', 'services'), { recursive: true });
    const metaPath = join(root, 'node_modules', '@api', 'meta.json');
    writeFileSync(
      metaPath,
      JSON.stringify({
        schemaVersion: 1,
        alias: '@api',
        proxyPrefix: '/proxy',
        generatedAt: '2026-12-10T05:36:51.538Z',
        apis: [{ name: 'auth', repo: 'api-auth', prefix: '/proxy/auth' }],
      })
    );

    // Still within throttle window -> returns cached value
    fakeNow += 100;
    assert.equal(cache.getForPath(targetFile)?.generated, false);

    // After revalidateIntervalMs -> automatically discovers generated @api!
    fakeNow += 300;
    const afterGen = cache.getForPath(targetFile);
    assert.ok(afterGen);
    assert.equal(afterGen.generated, true);
    assert.deepEqual(
      afterGen.services.map((s) => s.name),
      ['auth']
    );
    assert.equal(changeNotifications, 1);

    // 3. meta.json regenerated with a second service (bump mtime via rewrite + utimes-free wait via markStale + different content/mtime)
    fakeNow += 500;
    writeFileSync(
      metaPath,
      JSON.stringify({
        schemaVersion: 1,
        alias: '@api',
        proxyPrefix: '/proxy',
        generatedAt: '2026-12-10T05:40:00.000Z',
        apis: [
          { name: 'auth', repo: 'api-auth', prefix: '/proxy/auth' },
          { name: 'vehiculos', repo: 'api-vehiculos', prefix: '/proxy/vehiculos' },
        ],
      })
    );
    // Ensure mtime differs even on coarse filesystems
    const nextTime = new Date(Date.now() + 5_000);
    require('node:fs').utimesSync(metaPath, nextTime, nextTime);

    const afterUpdate = cache.getForPath(targetFile);
    assert.deepEqual(
      afterUpdate?.services.map((s) => s.name),
      ['auth', 'vehiculos']
    );
    assert.equal(changeNotifications, 2);

    // 4. `npm install` wipes node_modules/@api -> cache detects deletion
    rmSync(join(root, 'node_modules', '@api'), { recursive: true, force: true });
    fakeNow += 500;
    const afterWipe = cache.getForPath(targetFile);
    assert.equal(afterWipe?.generated, false);
    assert.equal(changeNotifications, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AutoOpenApiContextCache automatically self-heals node_modules/@api from .cache backup when pruned', () => {
  const root = mkdtempSync(join(tmpdir(), 'auto-openapi-selfheal-'));
  try {
    mkdirSync(join(root, 'packages', 'page-login', 'src'), { recursive: true });
    mkdirSync(join(root, 'node_modules', '.cache', 'auto-openapi', '@api', 'services'), {
      recursive: true,
    });
    writeFileSync(join(root, 'auto-openapi.jsonc'), '{ "alias": "@api", "proxyPrefix": "/proxy" }');
    const targetFile = join(root, 'packages', 'page-login', 'src', 'app.ts');
    writeFileSync(targetFile, 'export const ok = true;\n');

    const cacheDir = join(root, 'node_modules', '.cache', 'auto-openapi', '@api');
    writeFileSync(join(cacheDir, 'package.json'), JSON.stringify({ name: '@api', type: 'module' }));
    writeFileSync(join(cacheDir, 'api.js'), 'export default {};\n');
    writeFileSync(
      join(cacheDir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        alias: '@api',
        proxyPrefix: '/proxy',
        generatedAt: '2026-12-20T00:00:00.000Z',
        apis: [{ name: 'auth', repo: 'api-auth', prefix: '/proxy/auth' }],
      })
    );
    writeFileSync(
      join(cacheDir, 'openapi.json'),
      JSON.stringify({ openapi: '3.0.3', info: { title: 'Test', version: '1.0.0' }, paths: {} })
    );

    // Simulate node_modules/@api emptied by `npm install`
    mkdirSync(join(root, 'node_modules', '@api'), { recursive: true });
    assert.equal(existsSync(join(root, 'node_modules', '@api', 'api.js')), false);

    let restoredCalls = 0;
    const cache = new discovery.AutoOpenApiContextCache({
      onAutoRestored: () => {
        restoredCalls++;
      },
    });

    const ctx = cache.getForPath(targetFile);
    assert.ok(ctx);
    assert.equal(ctx.generated, true);
    assert.equal(ctx.restoredFromCache, true);
    assert.equal(restoredCalls, 1);
    assert.equal(existsSync(join(root, 'node_modules', '@api', 'api.js')), true);
    assert.equal(existsSync(join(root, 'node_modules', '@api', 'meta.json')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('VS Code import context detection & auto-import edits insert and merge cleanly', () => {
  // Import specifier detection
  const specCtx = importEdits.detectImportSpecifierContext('import api from "@');
  assert.deepEqual(specCtx, { typed: '@', startCol: 17, quote: '"' });

  // Bare identifier detection
  assert.deepEqual(importEdits.detectBareIdentifierContext('    api'), { word: 'api', startCol: 4 });
  assert.deepEqual(importEdits.detectBareIdentifierContext('  const x = auth'), {
    word: 'auth',
    startCol: 12,
  });
  assert.equal(importEdits.detectBareIdentifierContext('  foo.api'), null);
  assert.equal(importEdits.detectBareIdentifierContext('  const api'), null);
  assert.equal(importEdits.detectBareIdentifierContext('  // api'), null);
  assert.equal(importEdits.detectBareIdentifierContext('  "api'), null);
  assert.deepEqual(importEdits.detectBareIdentifierContext('  lit.html`<p>${api'), {
    word: 'api',
    startCol: 16,
  });
  assert.equal(importEdits.detectBareIdentifierContext('  lit.html`<p>${x} api'), null);

  // 1. Insert new default import matching file style (double quotes + semicolon)
  const doc1 = `import * as lit from "lit";\n\nconsole.log(api);\n`;
  const edit1 = importEdits.computeAutoImportEdit(doc1, '@api', 'api', true);
  assert.deepEqual(edit1, {
    type: 'insert',
    startLine: 1,
    startCol: 0,
    endLine: 1,
    endCol: 0,
    newText: 'import api from "@api";\n',
  });

  // 2. Merge named service into existing default import
  const doc2 = `import api from "@api";\n\nauth.login();\n`;
  const edit2 = importEdits.computeAutoImportEdit(doc2, '@api', 'auth', false);
  assert.equal(edit2.type, 'replace');
  assert.equal(edit2.startLine, 0);
  assert.equal(edit2.newText, 'import api, { auth } from "@api";');

  // 3. Merge another service into existing default + named import
  const doc3 = `import api, { auth } from '@api'\n\nusuarios.list();\n`;
  const edit3 = importEdits.computeAutoImportEdit(doc3, '@api', 'usuarios', false);
  assert.equal(edit3.type, 'replace');
  assert.equal(edit3.newText, "import api, { auth, usuarios } from '@api'");

  // 4. Merge default api into existing named-only import
  const doc4 = `import { auth } from "@api";\n\napi.auth.login();\n`;
  const edit4 = importEdits.computeAutoImportEdit(doc4, '@api', 'api', true);
  assert.equal(edit4.type, 'replace');
  assert.equal(edit4.newText, 'import api, { auth } from "@api";');

  // 5. Already imported returns null
  assert.equal(importEdits.computeAutoImportEdit(doc4, '@api', 'auth', false), null);
  assert.equal(importEdits.computeAutoImportEdit(doc2, '@api', 'api', true), null);

  // 6. Hover target detection
  const services = new Set(['auth', 'usuarios']);
  assert.deepEqual(
    importEdits.detectHoverTarget('import api from "@api";', 19, '@api', services),
    { kind: 'alias' }
  );
  assert.deepEqual(
    importEdits.detectHoverTarget('await api.auth.postAuthLogin(body);', 20, '@api', services),
    { kind: 'endpoint', service: 'auth', method: 'postAuthLogin' }
  );
  assert.deepEqual(
    importEdits.detectHoverTarget('await auth.getHealth();', 14, '@api', services),
    { kind: 'endpoint', service: 'auth', method: 'getHealth' }
  );
});

test('VS Code auto-installer respects first-run install, fast-path cache, CI/env opt-out, and uninstall opt-out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-openapi-vsix-state-'));
  const statePath = join(dir, 'state.json');
  const prevStateEnv = process.env.AUTO_OPENAPI_VSCODE_STATE_PATH;
  process.env.AUTO_OPENAPI_VSCODE_STATE_PATH = statePath;

  try {
    const calls = [];
    let installedVersion = null;
    const mockRunEditor = (editor, args) => {
      calls.push([editor, ...args]);
      if (editor !== 'code') {
        return { ok: false, enoent: true, stdout: '', stderr: '', exitCode: 127 };
      }
      if (args[0] === '--version') {
        return { ok: true, enoent: false, stdout: '1.99.0', stderr: '', exitCode: 0 };
      }
      if (args[0] === '--list-extensions') {
        return {
          ok: true,
          enoent: false,
          stdout: installedVersion ? `${VSCODE_EXTENSION_ID}@${installedVersion}\n` : '',
          stderr: '',
          exitCode: 0,
        };
      }
      if (args[0] === '--install-extension') {
        installedVersion = getBundledVersion();
        return { ok: true, enoent: false, stdout: 'installed', stderr: '', exitCode: 0 };
      }
      if (args[0] === '--uninstall-extension') {
        installedVersion = null;
        return { ok: true, enoent: false, stdout: 'uninstalled', stderr: '', exitCode: 0 };
      }
      return { ok: false, enoent: false, stdout: '', stderr: '', exitCode: 1 };
    };

    // Guardrail: CI / env opt-out skips completely
    const ciSkip = ensureVsCodeExtensionInstalled({
      runEditor: mockRunEditor,
      env: { CI: 'true' },
    });
    assert.equal(ciSkip.action, 'skipped');
    assert.equal(calls.length, 0);

    const envSkip = ensureVsCodeExtensionInstalled({
      runEditor: mockRunEditor,
      env: { AUTO_OPENAPI_NO_AUTO_VSCODE: '1' },
    });
    assert.equal(envSkip.action, 'skipped');
    assert.equal(calls.length, 0);

    // First run installs extension
    const first = ensureVsCodeExtensionInstalled({
      runEditor: mockRunEditor,
      env: {},
    });
    assert.equal(first.action, 'installed');
    assert.equal(first.editor, 'code');
    assert.ok(calls.some((c) => c[1] === '--install-extension'));

    // Second run hits fast-path cache without spawning editor
    const callsAfterFirst = calls.length;
    const second = ensureVsCodeExtensionInstalled({
      runEditor: mockRunEditor,
      env: {},
    });
    assert.equal(second.action, 'already-installed');
    assert.equal(calls.length, callsAfterFirst);

    // Uninstall sets optedOut so future runs skip auto-install
    const uninst = uninstallVsCodeExtension({ runEditor: mockRunEditor });
    assert.equal(uninst.ok, true);
    const afterUninst = ensureVsCodeExtensionInstalled({
      runEditor: mockRunEditor,
      env: {},
    });
    assert.equal(afterUninst.action, 'skipped');
  } finally {
    if (prevStateEnv === undefined) {
      delete process.env.AUTO_OPENAPI_VSCODE_STATE_PATH;
    } else {
      process.env.AUTO_OPENAPI_VSCODE_STATE_PATH = prevStateEnv;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('VS Code installer passes --profile to editor CLI for status, install, and uninstall', () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-openapi-vsix-profile-'));
  const statePath = join(dir, 'state.json');
  const prevStateEnv = process.env.AUTO_OPENAPI_VSCODE_STATE_PATH;
  process.env.AUTO_OPENAPI_VSCODE_STATE_PATH = statePath;

  try {
    const calls = [];
    const installedByProfile = new Map();
    const mockRunEditor = (editor, args) => {
      calls.push([editor, ...args]);
      if (editor !== 'code') {
        return { ok: false, enoent: true, stdout: '', stderr: '', exitCode: 127 };
      }
      if (args[0] === '--version') {
        return { ok: true, enoent: false, stdout: '1.99.0', stderr: '', exitCode: 0 };
      }
      const profileIdx = args.indexOf('--profile');
      const profileKey = profileIdx >= 0 ? args[profileIdx + 1] : '__default__';
      if (args.includes('--list-extensions')) {
        const ver = installedByProfile.get(profileKey);
        return {
          ok: true,
          enoent: false,
          stdout: ver ? `${VSCODE_EXTENSION_ID}@${ver}\n` : '',
          stderr: '',
          exitCode: 0,
        };
      }
      if (args.includes('--install-extension')) {
        installedByProfile.set(profileKey, getBundledVersion());
        return { ok: true, enoent: false, stdout: 'installed', stderr: '', exitCode: 0 };
      }
      if (args.includes('--uninstall-extension')) {
        installedByProfile.delete(profileKey);
        return { ok: true, enoent: false, stdout: 'uninstalled', stderr: '', exitCode: 0 };
      }
      return { ok: false, enoent: false, stdout: '', stderr: '', exitCode: 1 };
    };

    const installRes = installVsCodeExtension({
      editor: 'code',
      profile: 'navi-flotip',
      runEditor: mockRunEditor,
    });
    assert.equal(installRes.action, 'installed');
    assert.equal(installRes.profile, 'navi-flotip');
    assert.ok(
      calls.some(
        (c) =>
          c[0] === 'code' &&
          c[1] === '--profile' &&
          c[2] === 'navi-flotip' &&
          c[3] === '--install-extension'
      )
    );

    const statusInProfile = getVsCodeExtensionStatus({
      editor: 'code',
      profile: 'navi-flotip',
      runEditor: mockRunEditor,
    });
    assert.equal(statusInProfile.installed, true);
    assert.equal(statusInProfile.profile, 'navi-flotip');

    const statusDefault = getVsCodeExtensionStatus({
      editor: 'code',
      runEditor: mockRunEditor,
    });
    assert.equal(statusDefault.installed, false);

    const uninstallRes = uninstallVsCodeExtension({
      editor: 'code',
      profile: 'navi-flotip',
      runEditor: mockRunEditor,
    });
    assert.equal(uninstallRes.ok, true);
    assert.equal(uninstallRes.profile, 'navi-flotip');
    assert.ok(
      calls.some(
        (c) =>
          c[0] === 'code' &&
          c[1] === '--profile' &&
          c[2] === 'navi-flotip' &&
          c[3] === '--uninstall-extension'
      )
    );
  } finally {
    if (prevStateEnv === undefined) {
      delete process.env.AUTO_OPENAPI_VSCODE_STATE_PATH;
    } else {
      process.env.AUTO_OPENAPI_VSCODE_STATE_PATH = prevStateEnv;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('listEditorProfiles reads VS Code storage.json and selectAndInstallVsCodeExtension installs into chosen profile(s)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-openapi-profile-select-'));
  const statePath = join(dir, 'state.json');
  const storagePath = join(dir, 'storage.json');
  const prevStateEnv = process.env.AUTO_OPENAPI_VSCODE_STATE_PATH;
  process.env.AUTO_OPENAPI_VSCODE_STATE_PATH = statePath;

  try {
    writeFileSync(
      storagePath,
      JSON.stringify({
        userDataProfiles: [
          { location: '34a8406f', name: 'navi-flotip' },
          { location: '1488eb42', name: 'DevToolsCli' },
          { location: 'dup', name: 'navi-flotip' },
        ],
      })
    );

    const profiles = listEditorProfiles({ storagePath });
    assert.deepEqual(
      profiles.map((p) => p.name),
      ['navi-flotip', 'DevToolsCli']
    );

    // Cross-platform storage path resolution sanity check
    assert.ok(
      getEditorStoragePath('code', { platform: 'win32', homedir: 'C:\\Users\\dev', env: { APPDATA: 'C:\\Users\\dev\\AppData\\Roaming' } })?.includes('Code')
    );
    assert.ok(
      getEditorStoragePath('cursor', { platform: 'darwin', homedir: '/Users/dev', env: {} })?.includes('Library/Application Support/Cursor')
    );

    const installCalls = [];
    const mockRunEditor = (editor, args) => {
      if (editor !== 'code') {
        return { ok: false, enoent: true, stdout: '', stderr: '', exitCode: 127 };
      }
      if (args[0] === '--version') {
        return { ok: true, enoent: false, stdout: '1.99.0', stderr: '', exitCode: 0 };
      }
      if (args.includes('--list-extensions')) {
        return { ok: true, enoent: false, stdout: '', stderr: '', exitCode: 0 };
      }
      if (args.includes('--install-extension')) {
        installCalls.push([editor, ...args]);
        return { ok: true, enoent: false, stdout: 'installed', stderr: '', exitCode: 0 };
      }
      return { ok: false, enoent: false, stdout: '', stderr: '', exitCode: 1 };
    };

    // 1. Choose option "2" -> navi-flotip
    const single = await selectAndInstallVsCodeExtension({
      storagePath,
      runEditor: mockRunEditor,
      prompt: async () => '2',
      output: () => {},
    });
    assert.equal(single.ok, true);
    assert.equal(single.results.length, 1);
    assert.equal(single.results[0].profile, 'navi-flotip');
    assert.ok(installCalls.some((c) => c[1] === '--profile' && c[2] === 'navi-flotip'));

    // 2. Choose option "4" -> All profiles (Default + 2 custom = 3 installs)
    installCalls.length = 0;
    const all = await selectAndInstallVsCodeExtension({
      storagePath,
      runEditor: mockRunEditor,
      prompt: async () => '4',
      output: () => {},
    });
    assert.equal(all.ok, true);
    assert.equal(all.results.length, 3);
    assert.equal(installCalls.length, 3);
    assert.ok(installCalls.some((c) => c[1] === '--install-extension'));
    assert.ok(installCalls.some((c) => c[1] === '--profile' && c[2] === 'navi-flotip'));
    assert.ok(installCalls.some((c) => c[1] === '--profile' && c[2] === 'DevToolsCli'));

    // 3. Choose option "5" (manual entry) -> custom profile name
    installCalls.length = 0;
    const answers = ['5', 'perfil-manual'];
    const manual = await selectAndInstallVsCodeExtension({
      storagePath,
      runEditor: mockRunEditor,
      prompt: async () => answers.shift() ?? '',
      output: () => {},
    });
    assert.equal(manual.ok, true);
    assert.equal(manual.results[0].profile, 'perfil-manual');

    // 4. Cancel with "q"
    const cancelled = await selectAndInstallVsCodeExtension({
      storagePath,
      runEditor: mockRunEditor,
      prompt: async () => 'q',
      output: () => {},
    });
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.cancelled, true);
  } finally {
    if (prevStateEnv === undefined) {
      delete process.env.AUTO_OPENAPI_VSCODE_STATE_PATH;
    } else {
      process.env.AUTO_OPENAPI_VSCODE_STATE_PATH = prevStateEnv;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('install-vscode.sh detects profiles from storage.json and prompts user to choose profile(s)', {
  skip: process.platform === 'win32',
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-openapi-sh-installer-'));
  try {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const logFile = join(dir, 'editor-calls.log');
    const fakeCode = join(binDir, 'code');
    writeFileSync(
      fakeCode,
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${logFile}"\nexit 0\n`,
      'utf8'
    );
    chmodSync(fakeCode, 0o755);

    const storagePath = join(dir, 'storage.json');
    writeFileSync(
      storagePath,
      JSON.stringify({
        userDataProfiles: [
          { location: 'aaa', name: 'navi-flotip' },
          { location: 'bbb', name: 'DevToolsCli' },
        ],
      }),
      'utf8'
    );

    const scriptPath = join(REPO_ROOT, 'docs', 'install-vscode.sh');
    const vsixPath = join(REPO_ROOT, 'docs', 'auto-openapi-vscode.vsix');
    const baseEnv = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      AUTO_OPENAPI_EDITOR: 'code',
      AUTO_OPENAPI_STORAGE_PATH: storagePath,
      AUTO_OPENAPI_VSIX_PATH: vsixPath,
      AUTO_OPENAPI_PROMPT_STDIN: '1',
      CI: '',
    };

    // 1. Choose option 2 -> navi-flotip
    const pickOne = spawnSync('bash', [scriptPath], {
      input: '2\n',
      encoding: 'utf8',
      env: baseEnv,
    });
    assert.equal(pickOne.status, 0, pickOne.stderr);
    assert.match(pickOne.stdout, /Perfiles detectados:/);
    assert.match(pickOne.stdout, /2\. navi-flotip/);
    const calls1 = readFileSync(logFile, 'utf8').trim().split('\n');
    assert.equal(calls1.length, 1);
    assert.match(calls1[0], /^--profile navi-flotip --install-extension .+ --force$/);

    // 2. Choose option 4 -> All profiles (Default + 2 custom = 3 installs)
    writeFileSync(logFile, '', 'utf8');
    const pickAll = spawnSync('bash', [scriptPath], {
      input: '4\n',
      encoding: 'utf8',
      env: baseEnv,
    });
    assert.equal(pickAll.status, 0, pickAll.stderr);
    const calls2 = readFileSync(logFile, 'utf8').trim().split('\n');
    assert.equal(calls2.length, 3);
    assert.match(calls2[0], /^--install-extension .+ --force$/);
    assert.match(calls2[1], /^--profile navi-flotip --install-extension .+ --force$/);
    assert.match(calls2[2], /^--profile DevToolsCli --install-extension .+ --force$/);

    // 3. Choose option 5 -> manual profile entry
    writeFileSync(logFile, '', 'utf8');
    const pickManual = spawnSync('bash', [scriptPath], {
      input: '5\nmi-perfil-custom\n',
      encoding: 'utf8',
      env: baseEnv,
    });
    assert.equal(pickManual.status, 0, pickManual.stderr);
    const calls3 = readFileSync(logFile, 'utf8').trim().split('\n');
    assert.equal(calls3.length, 1);
    assert.match(calls3[0], /^--profile mi-perfil-custom --install-extension .+ --force$/);

    // 4. Cancel with "q"
    writeFileSync(logFile, '', 'utf8');
    const cancelled = spawnSync('bash', [scriptPath], {
      input: 'q\n',
      encoding: 'utf8',
      env: baseEnv,
    });
    assert.equal(cancelled.status, 0, cancelled.stderr);
    assert.match(cancelled.stdout, /cancelada/i);
    assert.equal(readFileSync(logFile, 'utf8').trim(), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
