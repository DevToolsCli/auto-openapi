# `@dev_tools_cli/auto-openapi`

Mantener clientes tipados a partir de uno o varios OpenAPI suele llenar el repositorio de archivos generados (`openapi/`, `orval.config.ts`, `src/api/`), ruido en `git status` y configuración repetida en cada proyecto Vite.

`@dev_tools_cli/auto-openapi` descarga y fusiona tus especificaciones OpenAPI, genera automáticamente un cliente tipado con Orval (`fetch` nativo) dentro de `node_modules/@api` —fuera de Git— y conecta el alias y el plugin en tus archivos `vite.config.*`.

---

## Instalación

```bash
npm install -D @dev_tools_cli/auto-openapi
```

---

## Uso rápido

1. Crea el archivo de configuración con comentarios guía:

```bash
npx auto-openapi --init
```

2. Ejecuta la generación (manualmente, en `postinstall` o en CI):

```bash
npx auto-openapi
```

3. Importa tus servicios tipados directamente desde `@api`:

```ts
import api, { auth, usuarios } from '@api';

await auth.login({ email: 'dev@acme.com', password: 'secret' });
await api.usuarios.listUsers();
```

---

## Configuración (`auto-openapi.jsonc`)

Soporta comentarios (`//`, `/* */`) y dos modos para leer tus especificaciones:

```jsonc
{
  // Modo A: URLs directas (JSON o YAML). Si se define, se ignora GitHub.
  // Acepta strings u objetos { "name"?, "url", "prefix"? }.
  // "urls": [
  //   "https://api.ejemplo.com/auth/openapi.json",
  //   { "name": "usuarios", "url": "https://api.ejemplo.com/spec.yaml", "prefix": "/users" }
  // ],

  // Modo B: Organización de GitHub vía CLI `gh` (cuando no hay "urls").
  "org": "mi-organizacion",
  "repoPrefix": "api-",
  "remotePath": "openapi.json",

  // Alias del paquete generado en node_modules/<alias> (default: "@api")
  "alias": "@api",

  // Prefijo opcional antepuesto a todas las rutas sin duplicar prefijos (ej. "/proxy")
  "proxyPrefix": "",

  // Rutas relativas de proyectos Vite donde inyectar el plugin (soporta "*")
  "projects": ["apps/*", "."]
}
```

---

## Opciones de CLI

| Opción | Descripción |
| :--- | :--- |
| `--init` | Crea un `auto-openapi.jsonc` comentado |
| `-c, --config <ruta>` | Usa un archivo de configuración específico |
| `-a, --alias <alias>` | Cambia el alias generado (default: `@api`) |
| `--no-inject` | Genera el cliente sin modificar `vite.config.*` |
| `--no-types` | Omite la generación de `auto-openapi.d.ts` para auto-import en los proyectos |
| `--verbose` | Muestra logs detallados |

---

## Qué genera en `node_modules/@api`

```text
node_modules/@api/
├── api.js         # Entrada unificada (default + named exports por servicio)
├── api.d.ts       # Tipos TypeScript
├── openapi.json   # OpenAPI consolidado con rutas prefijadas
├── meta.json      # Metadatos compatibles con @dev_tools_cli/vite-mock-api
└── package.json
```

La CLI inyecta automáticamente el plugin `autoOpenApi({ alias })` de `@dev_tools_cli/auto-openapi/vite` en cada `vite.config.*` detectado sin duplicarlo, y genera `src/auto-openapi.d.ts` (ignorado automáticamente en `.gitignore`) para que VS Code / TypeScript ofrezcan auto-import al escribir `api` o cualquier servicio sin escribir el `import` antes.

## Licencia

MIT © DevToolsCli
