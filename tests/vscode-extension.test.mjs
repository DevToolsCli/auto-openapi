import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  uninstallVsCodeExtension,
} from '../dist/index.js';

const require = createRequire(import.meta.url);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..');

const discovery = require(join(REPO_ROOT, 'vscode-extension', 'dist', 'discovery.js'));
const importEdits = require(join(REPO_ROOT, 'vscode-extension', 'dist', 'importEdits.js'));

test('VSIX bundle exists in dist/ and docs/ with valid ZIP magic header', () => {
  const vsixPath = getBundledVsixPath();
  assert.ok(vsixPath && existsSync(vsixPath), 'Expected dist/auto-openapi-vscode.vsix');
  const buf = readFileSync(vsixPath);
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'Expected valid ZIP header in .vsix');
  assert.ok(buf.length > 2000, 'Expected non-trivial VSIX payload');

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
