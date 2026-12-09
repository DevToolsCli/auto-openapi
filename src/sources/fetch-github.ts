import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizePrefix } from '../config/load-config.js';
import type { FetchedSpec, Logger } from '../types.js';
import { ensureUniqueName, toServiceIdentifier, toServiceSlug } from './naming.js';

const execFileAsync = promisify(execFile);

export interface GhRepoItem {
  name: string;
  isArchived?: boolean;
}

export type ExecGhFn = (args: string[]) => Promise<{ stdout: string; stderr: string }>;

export interface FetchGithubOptions {
  org: string;
  repoPrefix: string;
  remotePath: string;
  logger?: Logger;
  execGh?: ExecGhFn;
}

async function defaultExecGh(args: string[]): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync('gh', args, {
      maxBuffer: 20 * 1024 * 1024,
      encoding: 'utf8',
    });
  } catch (err) {
    const error = err as NodeJS.ErrnoException & { stderr?: string };
    if (error.code === 'ENOENT') {
      throw new Error(
        'No se encontró la CLI de GitHub ("gh") en el PATH. Instálala y autentícate con "gh auth login", o usa el modo "urls" en tu configuración.'
      );
    }
    const detail = error.stderr?.trim() || error.message;
    throw new Error(`Error al ejecutar "gh ${args.join(' ')}": ${detail}`);
  }
}

export async function fetchFromGithub(options: FetchGithubOptions): Promise<FetchedSpec[]> {
  const execGh = options.execGh ?? defaultExecGh;
  const { org, repoPrefix, remotePath, logger } = options;

  logger?.info(`Buscando repositorios en GitHub org "${org}" con prefijo "${repoPrefix}"...`);

  const listResult = await execGh([
    'repo',
    'list',
    org,
    '--limit',
    '1000',
    '--json',
    'name,isArchived',
  ]);

  let repos: GhRepoItem[];
  try {
    repos = JSON.parse(listResult.stdout) as GhRepoItem[];
  } catch (err) {
    throw new Error(
      `Respuesta inesperada de "gh repo list": ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const matched = repos
    .filter((repo) => !repo.isArchived && repo.name.startsWith(repoPrefix))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (matched.length === 0) {
    throw new Error(
      `No se encontraron repositorios activos en "${org}" que empiecen con "${repoPrefix}".`
    );
  }

  logger?.info(`Repositorios encontrados (${matched.length}): ${matched.map((r) => r.name).join(', ')}`);

  const encodedPath = remotePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  const usedNames = new Set<string>();
  const specs: FetchedSpec[] = [];

  for (const repo of matched) {
    const endpoint = `repos/${encodeURIComponent(org)}/${encodeURIComponent(repo.name)}/contents/${encodedPath}`;
    try {
      logger?.info(`Descargando ${org}/${repo.name}/${remotePath}...`);
      const fileResult = await execGh([
        'api',
        '-H',
        'Accept: application/vnd.github.raw+json',
        endpoint,
      ]);

      const stripped = repoPrefix && repo.name.startsWith(repoPrefix)
        ? repo.name.slice(repoPrefix.length)
        : repo.name;
      const baseRaw = stripped || repo.name;
      const name = ensureUniqueName(toServiceIdentifier(baseRaw), usedNames);
      const slug = toServiceSlug(baseRaw);
      const servicePrefix = normalizePrefix(`/${slug}`);

      specs.push({
        name,
        slug,
        repo: repo.name,
        servicePrefix,
        source: `github:${org}/${repo.name}/${remotePath}`,
        rawContent: fileResult.stdout,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('404') || msg.includes('Not Found')) {
        logger?.warn(`Omitiendo ${org}/${repo.name}: no contiene "${remotePath}".`);
        continue;
      }
      throw err;
    }
  }

  if (specs.length === 0) {
    throw new Error(
      `Ninguno de los repositorios coincidentes en "${org}" contiene el archivo "${remotePath}".`
    );
  }

  return specs;
}
