export interface UrlSourceObject {
  /** Nombre opcional del servicio (se usa como export en `@api`). */
  name?: string;
  /** URL directa de la especificación OpenAPI (JSON o YAML). */
  url: string;
  /** Prefijo de ruta opcional del servicio (sin incluir `proxyPrefix`, ej. `"/users"`). */
  prefix?: string;
}

export type UrlSourceEntry = string | UrlSourceObject;

export interface AutoOpenApiConfig {
  /**
   * Modo A: Lista de URLs directas (strings u objetos `{ name?, url, prefix? }`).
   * Si se define y tiene al menos un elemento, tiene prioridad sobre el modo GitHub.
   */
  urls?: UrlSourceEntry[];
  /** Modo B: Organización de GitHub usada con `gh` cuando no hay `urls`. */
  org?: string;
  /** Prefijo de repositorios dentro de `org` (ej. `"api-"`). */
  repoPrefix?: string;
  /** Ruta del archivo OpenAPI dentro de cada repositorio (ej. `"openapi.json"` o `"docs/spec.json"`). */
  remotePath?: string;
  /** Alias / nombre del paquete generado dentro de `node_modules/` (default: `"@api"`). */
  alias?: string;
  /** Prefijo de proxy intermedio antepuesto a todas las rutas (ej. `"/proxy"`, default: `""`). */
  proxyPrefix?: string;
  /** Rutas relativas a proyectos Vite (soporta `*`, ej. `["apps/*", "."]`). */
  projects?: string[];
}

export interface ResolvedConfig {
  mode: 'urls' | 'github';
  configPath: string;
  rootDir: string;
  urls: UrlSourceEntry[];
  org: string;
  repoPrefix: string;
  remotePath: string;
  alias: string;
  proxyPrefix: string;
  projects: string[];
}

export interface FetchedSpec {
  /** Identificador JS/TS seguro para exportar desde `@api` (ej. `"auth"`, `"userProfile"`). */
  name: string;
  /** Slug base derivado del repo o URL (ej. `"auth"`, `"user-profile"`). */
  slug: string;
  /** Nombre del repositorio origen o identificador de fuente. */
  repo: string;
  /** Prefijo propio del servicio SIN `proxyPrefix` (ej. `"/auth"` o `""`). */
  servicePrefix: string;
  /** Referencia/URL original para diagnóstico. */
  source: string;
  /** Contenido crudo descargado (JSON o YAML). */
  rawContent: string;
}

export interface OpenApiDocument {
  openapi: string;
  info: {
    title: string;
    version: string;
    description?: string;
    [key: string]: unknown;
  };
  servers?: Array<{ url: string; description?: string; [key: string]: unknown }>;
  paths: Record<string, Record<string, unknown>>;
  components?: Record<string, Record<string, unknown>>;
  tags?: Array<{ name: string; description?: string; [key: string]: unknown }>;
  security?: Array<Record<string, string[]>>;
  [key: string]: unknown;
}

export interface NormalizedServiceSpec {
  name: string;
  slug: string;
  repo: string;
  /** Prefijo final incluyendo `proxyPrefix` + `servicePrefix` (ej. `"/proxy/auth"`). */
  fullPrefix: string;
  source: string;
  document: OpenApiDocument;
}

export interface OpenApiMetaApi {
  name: string;
  repo: string;
  prefix: string;
}

export interface OpenApiMeta {
  schemaVersion: 1;
  alias: string;
  proxyPrefix: string;
  generatedAt: string;
  apis: OpenApiMetaApi[];
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug(message: string): void;
}
