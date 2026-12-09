import type { NormalizedServiceSpec, OpenApiDocument } from '../types.js';

const COMPONENT_SECTIONS = [
  'schemas',
  'responses',
  'parameters',
  'examples',
  'requestBodies',
  'headers',
  'securitySchemes',
  'links',
  'callbacks',
  'pathItems',
] as const;

const HTTP_METHODS = new Set([
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
]);

function toNamespacePrefix(name: string): string {
  const pascal = name
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return pascal || 'Service';
}

function rewriteLocalRefs(value: unknown, refMap: Map<string, string>): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => rewriteLocalRefs(item, refMap));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '$ref' && typeof v === 'string') {
      out[k] = refMap.get(v) ?? v;
    } else {
      out[k] = rewriteLocalRefs(v, refMap);
    }
  }
  return out;
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Merges multiple normalized OpenAPI documents into a single consolidated `openapi.json`.
 * Components are namespaced per service and all internal `$ref` pointers are rewritten
 * to prevent cross-service schema/component collisions.
 */
export function mergeOpenApiSpecs(
  services: NormalizedServiceSpec[],
  options?: { title?: string; version?: string }
): OpenApiDocument {
  let highestOpenApiVersion = '3.0.3';
  const mergedPaths: Record<string, Record<string, unknown>> = {};
  const mergedComponents: Record<string, Record<string, unknown>> = {};
  const mergedTags: Array<{ name: string; description?: string; [key: string]: unknown }> = [];
  const seenTags = new Set<string>();
  const usedOperationIds = new Set<string>();

  for (const service of services) {
    const doc = service.document;
    if (compareSemver(doc.openapi, highestOpenApiVersion) > 0) {
      highestOpenApiVersion = doc.openapi;
    }

    const nsPrefix = toNamespacePrefix(service.name);
    const refMap = new Map<string, string>();

    // First pass: map all component names to namespaced names
    if (doc.components && typeof doc.components === 'object') {
      for (const section of COMPONENT_SECTIONS) {
        const entries = doc.components[section];
        if (!entries || typeof entries !== 'object') continue;
        for (const compName of Object.keys(entries)) {
          const newName = `${nsPrefix}_${compName}`;
          refMap.set(`#/components/${section}/${compName}`, `#/components/${section}/${newName}`);
        }
      }

      // Second pass: copy rewritten components into merged document
      for (const section of COMPONENT_SECTIONS) {
        const sectionEntries: Record<string, unknown> | undefined = doc.components[section];
        if (!sectionEntries || typeof sectionEntries !== 'object') continue;
        if (!mergedComponents[section]) {
          mergedComponents[section] = {};
        }
        for (const [compName, compVal] of Object.entries(sectionEntries)) {
          const newName = `${nsPrefix}_${compName}`;
          mergedComponents[section][newName] = rewriteLocalRefs(structuredClone(compVal), refMap);
        }
      }
    }

    // Rewrite and merge paths
    for (const [pathKey, rawPathItem] of Object.entries(doc.paths)) {
      const rewrittenItem = rewriteLocalRefs(
        structuredClone(rawPathItem),
        refMap
      ) as Record<string, unknown>;

      // Ensure unique operationIds across merged OpenAPI
      for (const [method, operation] of Object.entries(rewrittenItem)) {
        if (!HTTP_METHODS.has(method.toLowerCase())) continue;
        if (!operation || typeof operation !== 'object' || Array.isArray(operation)) continue;
        const opObj = operation as Record<string, unknown>;
        if (typeof opObj.operationId === 'string' && opObj.operationId.length > 0) {
          let opId = opObj.operationId;
          if (usedOperationIds.has(opId)) {
            opId = `${service.name}_${opId}`;
            let counter = 2;
            while (usedOperationIds.has(opId)) {
              opId = `${service.name}_${opObj.operationId}_${counter}`;
              counter++;
            }
            opObj.operationId = opId;
          }
          usedOperationIds.add(opId);
        }
      }

      if (!mergedPaths[pathKey]) {
        mergedPaths[pathKey] = rewrittenItem;
      } else {
        for (const [k, v] of Object.entries(rewrittenItem)) {
          if (HTTP_METHODS.has(k.toLowerCase()) && mergedPaths[pathKey][k]) {
            throw new Error(
              `Conflicto de ruta al fusionar OpenAPI: "${k.toUpperCase()} ${pathKey}" ya fue definido por otro servicio (colisión en "${service.name}").`
            );
          }
          mergedPaths[pathKey][k] = v;
        }
      }
    }

    // Merge tags without duplicating names
    if (Array.isArray(doc.tags)) {
      for (const tag of doc.tags) {
        if (tag && typeof tag.name === 'string' && !seenTags.has(tag.name)) {
          seenTags.add(tag.name);
          mergedTags.push(structuredClone(tag));
        }
      }
    }
  }

  const merged: OpenApiDocument = {
    openapi: highestOpenApiVersion,
    info: {
      title: options?.title ?? 'Consolidated OpenAPI',
      version: options?.version ?? '1.0.0',
    },
    paths: mergedPaths,
  };

  if (Object.keys(mergedComponents).length > 0) {
    merged.components = mergedComponents;
  }

  if (mergedTags.length > 0) {
    merged.tags = mergedTags;
  }

  return merged;
}
