import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generate } from 'orval';
import type { Logger, NormalizedServiceSpec } from '../types.js';

export interface GeneratedServiceTsFile {
  service: NormalizedServiceSpec;
  tsFilePath: string;
}

export interface OrvalRunResult {
  workDir: string;
  servicesDir: string;
  files: GeneratedServiceTsFile[];
  cleanup: () => Promise<void>;
}

/**
 * Runs Orval programmatically (with native `fetch` client) for each normalized OpenAPI service
 * inside an isolated temporary directory so the user's repository stays completely clean.
 */
export async function runOrvalForServices(
  services: NormalizedServiceSpec[],
  logger?: Logger
): Promise<OrvalRunResult> {
  const workDir = await mkdtemp(join(tmpdir(), 'auto-openapi-'));
  const specsDir = join(workDir, 'specs');
  const servicesDir = join(workDir, 'services');
  await mkdir(specsDir, { recursive: true });
  await mkdir(servicesDir, { recursive: true });

  const files: GeneratedServiceTsFile[] = [];

  try {
    for (const service of services) {
      const specPath = join(specsDir, `${service.name}.json`);
      const tsFilePath = join(servicesDir, `${service.name}.ts`);
      await writeFile(specPath, JSON.stringify(service.document, null, 2), 'utf8');

      logger?.info(`Generando cliente fetch con Orval para "${service.name}"...`);

      await generate(
        {
          input: {
            target: specPath,
          },
          output: {
            target: tsFilePath,
            client: 'fetch',
            mode: 'single',
          },
        },
        workDir
      );

      files.push({
        service,
        tsFilePath,
      });
    }
  } catch (err) {
    await rm(workDir, { recursive: true, force: true });
    throw err;
  }

  return {
    workDir,
    servicesDir,
    files,
    cleanup: async () => {
      await rm(workDir, { recursive: true, force: true });
    },
  };
}
