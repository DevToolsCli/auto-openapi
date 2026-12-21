import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build as viteBuild } from 'vite';
import { runAutoOpenApi } from '../dist/index.js';
import { autoOpenApi } from '../dist/vite-plugin.js';

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..');
const TSC_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'tsc');
const CLI_BIN = join(REPO_ROOT, 'dist', 'cli.js');

const AUTH_SPEC_JSON = {
  openapi: '3.0.3',
  info: { title: 'Auth API', version: '1.0.0' },
  paths: {
    '/auth/login': {
      post: {
        operationId: 'login',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/LoginRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Authenticated',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/LoginResponse' },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string' },
          password: { type: 'string' },
        },
      },
      LoginResponse: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
        },
      },
      SharedError: {
        type: 'object',
        properties: { reason: { type: 'string' } },
      },
    },
  },
};

const USERS_SPEC_YAML = `
openapi: 3.0.3
info:
  title: Usuarios API
  version: 1.0.0
paths:
  /list:
    get:
      operationId: listUsers
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: '#/components/schemas/UserItem'
components:
  schemas:
    UserItem:
      type: object
      required:
        - id
        - name
      properties:
        id:
          type: string
        name:
          type: string
    SharedError:
      type: object
      properties:
        code:
          type: integer
`;

async function startSpecServer() {
  const server = createServer((req, res) => {
    if (req.url === '/auth/openapi.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(AUTH_SPEC_JSON));
      return;
    }
    if (req.url === '/spec/usuarios.yaml') {
      res.writeHead(200, { 'Content-Type': 'application/yaml' });
      res.end(USERS_SPEC_YAML);
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    close: () => new Promise((resolvePromise) => server.close(resolvePromise)),
  };
}

test('E2E monorepo: generates node_modules/@api, passes tsc (bundler & nodenext), injects vite configs, and bundles via vite build', async () => {
  const server = await startSpecServer();
  const workspace = mkdtempSync(join(tmpdir(), 'auto-openapi-e2e-'));

  try {
    mkdirSync(join(workspace, 'node_modules'), { recursive: true });
    mkdirSync(join(workspace, 'apps', 'web', 'src'), { recursive: true });
    mkdirSync(join(workspace, 'apps', 'admin'), { recursive: true });

    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'monorepo-fixture', private: true, type: 'module' }, null, 2)
    );

    writeFileSync(
      join(workspace, 'auto-openapi.jsonc'),
      `{
        // Comentario de prueba
        "urls": [
          "${server.baseUrl}/auth/openapi.json",
          { "name": "usuarios", "url": "${server.baseUrl}/spec/usuarios.yaml", "prefix": "/users" }
        ],
        "alias": "@api",
        "proxyPrefix": "/proxy",
        "projects": ["apps/*"]
      }`
    );

    writeFileSync(
      join(workspace, 'apps', 'web', 'vite.config.ts'),
      `import { defineConfig } from 'vite';\n\nexport default defineConfig({\n  plugins: [],\n});\n`
    );

    writeFileSync(
      join(workspace, 'apps', 'admin', 'vite.config.ts'),
      `import { defineConfig } from 'vite';\n\nexport default defineConfig(({ mode }) => ({\n  base: mode === 'production' ? '/admin/' : '/',\n}));\n`
    );

    const silentLogger = {
      info() {},
      warn() {},
      error() {},
      debug() {},
    };

    // 1. Run generator
    const firstRun = await runAutoOpenApi({ cwd: workspace, logger: silentLogger });
    assert.equal(firstRun.primaryDir, join(workspace, 'node_modules', '@api'));
    assert.equal(firstRun.viteConfigsUpdated.length, 2);
    assert.equal(firstRun.viteConfigsUnchanged.length, 0);

    // 2. Verify generated contract files
    for (const file of ['package.json', 'api.js', 'api.d.ts', 'openapi.json', 'meta.json']) {
      assert.ok(existsSync(join(firstRun.primaryDir, file)), `Missing generated file: ${file}`);
    }

    const meta = JSON.parse(readFileSync(join(firstRun.primaryDir, 'meta.json'), 'utf8'));
    assert.equal(meta.schemaVersion, 1);
    assert.equal(meta.alias, '@api');
    assert.equal(meta.proxyPrefix, '/proxy');
    assert.equal(meta.apis.length, 2);
    assert.equal(meta.apis[0].name, 'auth');
    assert.equal(meta.apis[0].prefix, '/proxy/auth');
    assert.equal(meta.apis[1].name, 'usuarios');
    assert.equal(meta.apis[1].prefix, '/proxy/users');

    const openapi = JSON.parse(readFileSync(join(firstRun.primaryDir, 'openapi.json'), 'utf8'));
    assert.ok(openapi.paths['/proxy/auth/login'], 'Expected non-duplicated /proxy/auth/login');
    assert.ok(openapi.paths['/proxy/users/list'], 'Expected /proxy/users/list');
    assert.ok(openapi.components.schemas.Auth_SharedError);
    assert.ok(openapi.components.schemas.Usuarios_SharedError);

    // 3. Second run must be idempotent on vite.config.ts files
    const secondRun = await runAutoOpenApi({ cwd: workspace, logger: silentLogger });
    assert.equal(secondRun.viteConfigsUpdated.length, 0);
    assert.equal(secondRun.viteConfigsUnchanged.length, 2);

    // 4. Write consumer app source importing `api, { auth, usuarios } from '@api'`
    writeFileSync(
      join(workspace, 'apps', 'web', 'src', 'main.ts'),
      `import api, { auth, usuarios } from '@api';

export async function runDemo(): Promise<string> {
  const loginUrl: string = auth.getLoginUrl();
  const listUrl: string = api.usuarios.getListUsersUrl();
  const payload: auth.LoginRequest = { email: 'a@b.com', password: 'secret' };
  void auth.login(payload);
  void usuarios.listUsers();
  return loginUrl + '|' + listUrl;
}

console.log(runDemo());
`
    );

    // 5. Verify TypeScript with moduleResolution: "bundler"
    writeFileSync(
      join(workspace, 'apps', 'web', 'tsconfig.bundler.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'bundler',
            lib: ['ES2022', 'DOM'],
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ['src/**/*.ts'],
        },
        null,
        2
      )
    );
    await execFileAsync(TSC_BIN, ['-p', join(workspace, 'apps', 'web', 'tsconfig.bundler.json')]);

    // 6. Verify TypeScript with moduleResolution: "nodenext"
    writeFileSync(
      join(workspace, 'apps', 'web', 'tsconfig.nodenext.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            lib: ['ES2022', 'DOM'],
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ['src/**/*.ts'],
        },
        null,
        2
      )
    );
    await execFileAsync(TSC_BIN, ['-p', join(workspace, 'apps', 'web', 'tsconfig.nodenext.json')]);

    // 7. Verify Vite build bundles `@api` cleanly into `dist/`
    writeFileSync(
      join(workspace, 'apps', 'web', 'index.html'),
      `<!doctype html><html><body><script type="module" src="/src/main.ts"></script></body></html>`
    );

    await viteBuild({
      root: join(workspace, 'apps', 'web'),
      configFile: false,
      logLevel: 'silent',
      plugins: [autoOpenApi({ alias: '@api' })],
      build: {
        minify: false,
        outDir: join(workspace, 'apps', 'web', 'dist'),
      },
    });

    const assetsDir = join(workspace, 'apps', 'web', 'dist', 'assets');
    assert.ok(existsSync(assetsDir), 'Expected Vite build assets directory');
    const jsAssets = readFileSync(
      join(assetsDir, (await import('node:fs')).readdirSync(assetsDir).find((f) => f.endsWith('.js'))),
      'utf8'
    );
    assert.match(jsAssets, /\/proxy\/auth\/login/);
    assert.match(jsAssets, /\/proxy\/users\/list/);

    // 8. Verify generated runtime ESM `api.js` executes native `fetch` against prefixed paths
    const { pathToFileURL } = await import('node:url');
    const generatedMod = await import(pathToFileURL(join(firstRun.primaryDir, 'api.js')).href);
    assert.equal(generatedMod.auth.getLoginUrl(), '/proxy/auth/login');
    assert.equal(generatedMod.default.usuarios.getListUsersUrl(), '/proxy/users/list');

    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, method: init?.method, body: init?.body });
      return new Response(JSON.stringify({ token: 'tok_123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    try {
      const loginRes = await generatedMod.auth.login({ email: 'a@b.com', password: 'secret' });
      assert.equal(loginRes.status, 200);
      assert.deepEqual(loginRes.data, { token: 'tok_123' });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, '/proxy/auth/login');
      assert.equal(calls[0].method, 'POST');
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await server.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('CLI binary supports --init and --alias override in standalone project', async () => {
  const server = await startSpecServer();
  const dir = mkdtempSync(join(tmpdir(), 'auto-openapi-cli-'));

  try {
    // Test --init
    await execFileAsync(process.execPath, [CLI_BIN, '--init'], { cwd: dir });
    assert.ok(existsSync(join(dir, 'auto-openapi.jsonc')));

    // Overwrite with urls mode pointing to test server
    writeFileSync(
      join(dir, 'auto-openapi.jsonc'),
      `{
        "urls": ["${server.baseUrl}/auth/openapi.json"],
        "projects": ["."]
      }`
    );
    writeFileSync(
      join(dir, 'vite.config.ts'),
      `import { defineConfig } from 'vite';\nexport default defineConfig({});\n`
    );

    await execFileAsync(process.execPath, [CLI_BIN, '--alias', '@custom-api'], {
      cwd: dir,
      env: { ...process.env, AUTO_OPENAPI_NO_AUTO_VSCODE: '1' },
    });

    assert.ok(existsSync(join(dir, 'node_modules', '@custom-api', 'api.js')));
    assert.ok(existsSync(join(dir, 'node_modules', '@custom-api', 'api.d.ts')));
    const meta = JSON.parse(
      readFileSync(join(dir, 'node_modules', '@custom-api', 'meta.json'), 'utf8')
    );
    assert.equal(meta.alias, '@custom-api');

    const viteCfg = readFileSync(join(dir, 'vite.config.ts'), 'utf8');
    assert.match(viteCfg, /autoOpenApi\(\{ alias: '@custom-api' \}\)/);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Vite plugin reports clear error when generated package is missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-openapi-missing-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'index.html'),
      `<!doctype html><html><body><script type="module" src="/src/main.ts"></script></body></html>`
    );
    writeFileSync(join(dir, 'src', 'main.ts'), `import api from '@missing-api'; console.log(api);`);

    await assert.rejects(
      () =>
        viteBuild({
          root: dir,
          configFile: false,
          logLevel: 'silent',
          plugins: [autoOpenApi({ alias: '@missing-api' })],
        }),
      /No se encontró el cliente generado en "node_modules\/@missing-api"/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Cache backup survives real npm install, and Vite plugin + CLI --restore self-heal node_modules/@api offline', async () => {
  const server = await startSpecServer();
  const workspace = mkdtempSync(join(tmpdir(), 'auto-openapi-npm-prune-'));

  try {
    mkdirSync(join(workspace, 'packages', 'app-a', 'src'), { recursive: true });
    mkdirSync(join(workspace, 'packages', 'pkg-b'), { recursive: true });

    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify(
        {
          name: 'monorepo-prune-fixture',
          private: true,
          type: 'module',
          workspaces: ['packages/*'],
        },
        null,
        2
      )
    );
    writeFileSync(
      join(workspace, 'packages', 'app-a', 'package.json'),
      JSON.stringify({ name: '@org/app-a', version: '0.0.0', private: true }, null, 2)
    );
    writeFileSync(
      join(workspace, 'packages', 'pkg-b', 'package.json'),
      JSON.stringify({ name: '@org/pkg-b', version: '0.0.0', private: true }, null, 2)
    );

    // Initial workspace npm install
    await execFileAsync(process.platform === 'win32' ? 'npm.cmd' : 'npm', [
      'install',
      '--no-audit',
      '--no-fund',
    ], { cwd: workspace });

    writeFileSync(
      join(workspace, 'auto-openapi.jsonc'),
      JSON.stringify(
        {
          urls: [`${server.baseUrl}/auth/openapi.json`],
          alias: '@api',
          proxyPrefix: '/proxy',
          projects: ['packages/*'],
        },
        null,
        2
      )
    );

    const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };
    const genRes = await runAutoOpenApi({ cwd: workspace, logger: silentLogger, inject: false });

    assert.ok(existsSync(join(genRes.primaryDir, 'api.js')));
    assert.ok(existsSync(join(genRes.cacheDir, 'api.js')));
    assert.equal(genRes.cacheDir, join(workspace, 'node_modules', '.cache', 'auto-openapi', '@api'));

    // Simulate adding a cross-package dependency and running `npm install` (which prunes node_modules/@api)
    writeFileSync(
      join(workspace, 'packages', 'app-a', 'package.json'),
      JSON.stringify(
        {
          name: '@org/app-a',
          version: '0.0.0',
          private: true,
          dependencies: { '@org/pkg-b': '*' },
        },
        null,
        2
      )
    );
    await execFileAsync(process.platform === 'win32' ? 'npm.cmd' : 'npm', [
      'install',
      '--no-audit',
      '--no-fund',
    ], { cwd: workspace });

    // npm pruned node_modules/@api, but .cache/auto-openapi/@api survived!
    assert.equal(existsSync(join(workspace, 'node_modules', '@api', 'api.js')), false);
    assert.equal(existsSync(join(genRes.cacheDir, 'api.js')), true);

    // 1. CLI --restore restores offline without needing the HTTP server
    await server.close();
    await execFileAsync(process.execPath, [CLI_BIN, '--restore'], {
      cwd: workspace,
      env: { ...process.env, AUTO_OPENAPI_NO_AUTO_VSCODE: '1' },
    });
    assert.equal(existsSync(join(workspace, 'node_modules', '@api', 'api.js')), true);
    assert.equal(existsSync(join(workspace, 'node_modules', '@api', 'meta.json')), true);

    // 2. Wipe node_modules/@api again and verify Vite plugin self-heals automatically during viteBuild
    rmSync(join(workspace, 'node_modules', '@api'), { recursive: true, force: true });
    assert.equal(existsSync(join(workspace, 'node_modules', '@api', 'api.js')), false);

    writeFileSync(
      join(workspace, 'packages', 'app-a', 'index.html'),
      `<!doctype html><html><body><script type="module" src="/src/main.ts"></script></body></html>`
    );
    writeFileSync(
      join(workspace, 'packages', 'app-a', 'src', 'main.ts'),
      `import { auth } from '@api'; console.log(auth.getLoginUrl());`
    );

    await viteBuild({
      root: join(workspace, 'packages', 'app-a'),
      configFile: false,
      logLevel: 'silent',
      plugins: [autoOpenApi({ alias: '@api' })],
      build: { outDir: join(workspace, 'packages', 'app-a', 'dist') },
    });

    assert.equal(existsSync(join(workspace, 'node_modules', '@api', 'api.js')), true);

    // 3. CLI --restore on a fresh folder without cache exits cleanly (code 0) for safe postinstall
    const emptyDir = mkdtempSync(join(tmpdir(), 'auto-openapi-empty-restore-'));
    try {
      await execFileAsync(process.execPath, [CLI_BIN, '--restore'], {
        cwd: emptyDir,
        env: { ...process.env, AUTO_OPENAPI_NO_AUTO_VSCODE: '1' },
      });
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  } finally {
    await server.close().catch(() => {});
    rmSync(workspace, { recursive: true, force: true });
  }
});
