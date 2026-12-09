import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_CONFIG_TEMPLATE,
  applyPathPrefix,
  fetchFromGithub,
  initConfigFile,
  loadConfig,
  mergeOpenApiSpecs,
  normalizeServiceSpec,
  parseJsonc,
} from '../dist/index.js';

test('parseJsonc strips //, /* */ comments and trailing commas without corrupting URLs', () => {
  const raw = `{
    // Comentario de línea
    "urls": [
      "https://api.example.com/auth/openapi.json", /* comentario inline */
      { "name": "users", "url": "http://localhost:8080/spec.yaml", },
    ],
    /* Comentario
       multilínea */
    "alias": "@api",
    "proxyPrefix": "/proxy",
  }`;

  const parsed = parseJsonc(raw);
  assert.deepEqual(parsed, {
    urls: [
      'https://api.example.com/auth/openapi.json',
      { name: 'users', url: 'http://localhost:8080/spec.yaml' },
    ],
    alias: '@api',
    proxyPrefix: '/proxy',
  });
});

test('DEFAULT_CONFIG_TEMPLATE parses cleanly as JSONC and initConfigFile creates it', () => {
  const parsed = parseJsonc(DEFAULT_CONFIG_TEMPLATE);
  assert.equal(parsed.alias, '@api');
  assert.equal(parsed.org, 'mi-organizacion');
  assert.equal(parsed.repoPrefix, 'api-');
  assert.equal(parsed.remotePath, 'openapi.json');

  const dir = mkdtempSync(join(tmpdir(), 'auto-openapi-init-'));
  try {
    const createdPath = initConfigFile(dir);
    assert.equal(createdPath, join(dir, 'auto-openapi.jsonc'));
    const contents = readFileSync(createdPath, 'utf8');
    assert.match(contents, /MODO A/);
    assert.match(contents, /MODO B/);
    assert.throws(() => initConfigFile(dir), /ya existe/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadConfig supports urls mode, github mode, and --alias override', () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-openapi-cfg-'));
  try {
    writeFileSync(
      join(dir, 'auto-openapi.jsonc'),
      `{
        // GitHub mode
        "org": "DevToolsCli",
        "repoPrefix": "api-",
        "remotePath": "/docs/openapi.json",
        "proxyPrefix": "proxy/",
        "projects": ["apps/*"]
      }`
    );

    const cfg = loadConfig({ cwd: dir, aliasOverride: '@custom' });
    assert.equal(cfg.mode, 'github');
    assert.equal(cfg.org, 'DevToolsCli');
    assert.equal(cfg.repoPrefix, 'api-');
    assert.equal(cfg.remotePath, 'docs/openapi.json');
    assert.equal(cfg.alias, '@custom');
    assert.equal(cfg.proxyPrefix, '/proxy');
    assert.deepEqual(cfg.projects, ['apps/*']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyPathPrefix adds proxyPrefix + servicePrefix without duplicating either', () => {
  assert.equal(applyPathPrefix('/login', '/proxy', '/auth'), '/proxy/auth/login');
  assert.equal(applyPathPrefix('/auth/login', '/proxy', '/auth'), '/proxy/auth/login');
  assert.equal(applyPathPrefix('/proxy/auth/login', '/proxy', '/auth'), '/proxy/auth/login');
  assert.equal(applyPathPrefix('/login', '', '/auth'), '/auth/login');
  assert.equal(applyPathPrefix('/auth/login', '', '/auth'), '/auth/login');
  assert.equal(applyPathPrefix('/', '/proxy', '/auth'), '/proxy/auth');
  // Segment boundary check: /authorize should NOT be treated as already starting with /auth
  assert.equal(applyPathPrefix('/authorize', '/proxy', '/auth'), '/proxy/auth/authorize');
});

test('normalizeServiceSpec parses YAML and mergeOpenApiSpecs namespaces colliding components', () => {
  const authSpec = normalizeServiceSpec(
    {
      name: 'auth',
      slug: 'auth',
      repo: 'api-auth',
      servicePrefix: '/auth',
      source: 'github:org/api-auth/openapi.yaml',
      rawContent: `
openapi: 3.0.3
info:
  title: Auth API
  version: 1.0.0
servers:
  - url: https://internal.example.com
paths:
  /auth/login:
    post:
      operationId: execute
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Error'
components:
  schemas:
    Error:
      type: object
      properties:
        authCode:
          type: string
`,
    },
    '/proxy'
  );

  const usersSpec = normalizeServiceSpec(
    {
      name: 'usuarios',
      slug: 'usuarios',
      repo: 'api-usuarios',
      servicePrefix: '/usuarios',
      source: 'https://example.com/usuarios/openapi.json',
      rawContent: JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'Users API', version: '1.0.0' },
        paths: {
          '/list': {
            get: {
              operationId: 'execute',
              responses: {
                '200': {
                  description: 'OK',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/Error' },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            Error: {
              type: 'object',
              properties: { userCode: { type: 'number' } },
            },
          },
        },
      }),
    },
    '/proxy'
  );

  assert.equal(authSpec.document.servers, undefined);
  assert.ok(authSpec.document.paths['/proxy/auth/login']);
  assert.ok(usersSpec.document.paths['/proxy/usuarios/list']);

  const merged = mergeOpenApiSpecs([authSpec, usersSpec]);
  assert.equal(merged.openapi, '3.1.0');
  assert.ok(merged.components.schemas.Auth_Error);
  assert.ok(merged.components.schemas.Usuarios_Error);

  assert.equal(
    merged.paths['/proxy/auth/login'].post.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/Auth_Error'
  );
  assert.equal(
    merged.paths['/proxy/usuarios/list'].get.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/Usuarios_Error'
  );
  assert.equal(merged.paths['/proxy/auth/login'].post.operationId, 'execute');
  assert.equal(merged.paths['/proxy/usuarios/list'].get.operationId, 'usuarios_execute');
});

test('fetchFromGithub filters by repoPrefix, skips archived and 404 repos', async () => {
  const specs = await fetchFromGithub({
    org: 'AcmeOrg',
    repoPrefix: 'api-',
    remotePath: 'docs/openapi.json',
    execGh: async (args) => {
      if (args[0] === 'repo' && args[1] === 'list') {
        return {
          stdout: JSON.stringify([
            { name: 'api-auth', isArchived: false },
            { name: 'api-old', isArchived: true },
            { name: 'api-empty', isArchived: false },
            { name: 'web-portal', isArchived: false },
            { name: 'api-user-profile', isArchived: false },
          ]),
          stderr: '',
        };
      }
      const endpoint = args[args.length - 1];
      if (endpoint.includes('api-empty')) {
        throw new Error('gh: Not Found (HTTP 404)');
      }
      return {
        stdout: JSON.stringify({
          openapi: '3.0.3',
          info: { title: endpoint, version: '1.0.0' },
          paths: {},
        }),
        stderr: '',
      };
    },
  });

  assert.equal(specs.length, 2);
  assert.equal(specs[0].name, 'auth');
  assert.equal(specs[0].repo, 'api-auth');
  assert.equal(specs[0].servicePrefix, '/auth');
  assert.equal(specs[1].name, 'userProfile');
  assert.equal(specs[1].repo, 'api-user-profile');
  assert.equal(specs[1].servicePrefix, '/user-profile');
});
