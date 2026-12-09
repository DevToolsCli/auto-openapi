import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePrefix } from '../config/load-config.js';
import type { FetchedSpec, Logger, UrlSourceEntry } from '../types.js';
import { deriveNameFromUrl, ensureUniqueName, toServiceIdentifier, toServiceSlug } from './naming.js';

export interface FetchUrlsOptions {
  rootDir: string;
  logger?: Logger;
  fetchImpl?: typeof fetch;
}

async function readSpecFromSource(source: string, rootDir: string, fetchImpl: typeof fetch): Promise<string> {
  if (/^https?:\/\//i.test(source)) {
    const response = await fetchImpl(source, {
      headers: {
        Accept: 'application/json, application/yaml, text/yaml, */*',
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText} al descargar ${source}`);
    }
    return await response.text();
  }

  if (/^file:\/\//i.test(source)) {
    const filePath = fileURLToPath(source);
    return await readFile(filePath, 'utf8');
  }

  // Also allow relative/absolute local file paths for convenience and offline setups
  const localPath = isAbsolute(source) ? source : resolve(rootDir, source);
  return await readFile(localPath, 'utf8');
}

export async function fetchFromUrls(
  entries: UrlSourceEntry[],
  options: FetchUrlsOptions
): Promise<FetchedSpec[]> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const usedNames = new Set<string>();
  const specs: FetchedSpec[] = [];

  for (const entry of entries) {
    const url = typeof entry === 'string' ? entry : entry.url;
    const explicitName = typeof entry === 'string' ? undefined : entry.name;
    const explicitPrefix = typeof entry === 'string' ? undefined : entry.prefix;

    options.logger?.info(`Descargando OpenAPI desde ${url}...`);
    const rawContent = await readSpecFromSource(url, options.rootDir, fetchImpl);

    const rawName = explicitName && explicitName.length > 0 ? explicitName : deriveNameFromUrl(url);
    const baseIdentifier = toServiceIdentifier(rawName);
    const name = ensureUniqueName(baseIdentifier, usedNames);
    const slug = toServiceSlug(explicitName && explicitName.length > 0 ? explicitName : rawName);

    // If prefix is explicitly provided (including ""), respect it; otherwise default to /<slug>
    const servicePrefix =
      explicitPrefix !== undefined ? normalizePrefix(explicitPrefix) : normalizePrefix(`/${slug}`);

    specs.push({
      name,
      slug,
      repo: explicitName && explicitName.length > 0 ? explicitName : url,
      servicePrefix,
      source: url,
      rawContent,
    });
  }

  return specs;
}
