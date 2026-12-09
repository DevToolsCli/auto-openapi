import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  discoverViteProjects,
  injectAutoOpenApiIntoViteConfigSource,
} from '../dist/index.js';

test('discoverViteProjects expands wildcards and ignores node_modules', () => {
  const root = mkdtempSync(join(tmpdir(), 'auto-openapi-discover-'));
  try {
    mkdirSync(join(root, 'apps', 'web'), { recursive: true });
    mkdirSync(join(root, 'apps', 'admin'), { recursive: true });
    mkdirSync(join(root, 'apps', 'no-vite'), { recursive: true });
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });

    writeFileSync(join(root, 'apps', 'web', 'vite.config.ts'), 'export default {};');
    writeFileSync(join(root, 'apps', 'admin', 'vite.config.mjs'), 'export default {};');
    writeFileSync(join(root, 'node_modules', 'pkg', 'vite.config.ts'), 'export default {};');

    const discovered = discoverViteProjects(root, ['apps/*', '*']);
    assert.deepEqual(
      discovered.map((p) => p.viteConfigPath),
      [
        join(root, 'apps', 'admin', 'vite.config.mjs'),
        join(root, 'apps', 'web', 'vite.config.ts'),
      ]
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AST injector handles defineConfig object literal and is idempotent', () => {
  const input = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// User comment preserved
export default defineConfig({
  plugins: [
    react(),
  ],
  server: { port: 5173 },
});
`;

  const first = injectAutoOpenApiIntoViteConfigSource(input, { alias: '@api' });
  assert.equal(first.changed, true);
  assert.equal(first.reason, 'updated');
  assert.match(first.code, /import \{ autoOpenApi \} from '@dev_tools_cli\/auto-openapi\/vite';/);
  assert.match(first.code, /autoOpenApi\(\{ alias: '@api' \}\)/);
  assert.match(first.code, /\/\/ User comment preserved/);

  const second = injectAutoOpenApiIntoViteConfigSource(first.code, { alias: '@api' });
  assert.equal(second.changed, false);
  assert.equal(second.reason, 'already-configured');
  assert.equal(second.code, first.code);
});

test('AST injector handles defineConfig(({ mode }) => ({ ... })) without plugins property', () => {
  const input = `import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  base: mode === "production" ? "/app/" : "/",
}));
`;

  const res = injectAutoOpenApiIntoViteConfigSource(input, { alias: '@api' });
  assert.equal(res.changed, true);
  assert.match(res.code, /import \{ autoOpenApi \} from "@dev_tools_cli\/auto-openapi\/vite";/);
  assert.match(res.code, /plugins: \[autoOpenApi\(\{ alias: "@api" \}\)\],/);
  assert.match(res.code, /base: mode === "production"/);

  const again = injectAutoOpenApiIntoViteConfigSource(res.code, { alias: '@api' });
  assert.equal(again.changed, false);
});

test('AST injector handles arrow function with block body and return statement', () => {
  const input = `import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const port = mode === 'dev' ? 3000 : 4173;
  return {
    plugins: [],
    server: { port },
  };
});
`;

  const res = injectAutoOpenApiIntoViteConfigSource(input, { alias: '@custom/api' });
  assert.equal(res.changed, true);
  assert.match(res.code, /plugins: \[autoOpenApi\(\{ alias: '@custom\/api' \}\)\],/);

  // Updating alias later replaces call without duplicating
  const updated = injectAutoOpenApiIntoViteConfigSource(res.code, { alias: '@v2' });
  assert.equal(updated.changed, true);
  assert.match(updated.code, /autoOpenApi\(\{ alias: '@v2' \}\)/);
  assert.doesNotMatch(updated.code, /@custom\/api/);
});

test('AST injector recognizes manual autoOpenApi() as matching default @api', () => {
  const input = `import { defineConfig } from 'vite';
import { autoOpenApi } from '@dev_tools_cli/auto-openapi/vite';

export default defineConfig({
  plugins: [autoOpenApi()],
});
`;

  const res = injectAutoOpenApiIntoViteConfigSource(input, { alias: '@api' });
  assert.equal(res.changed, false);
  assert.equal(res.reason, 'already-configured');
});

test('AST injector handles variable indirection export default config', () => {
  const input = `import { defineConfig } from 'vite';

const config = defineConfig({});

export default config;
`;

  const res = injectAutoOpenApiIntoViteConfigSource(input, { alias: '@api' });
  assert.equal(res.changed, true);
  assert.match(res.code, /defineConfig\(\{ plugins: \[autoOpenApi\(\{ alias: '@api' \}\)\] \}\)/);
});
