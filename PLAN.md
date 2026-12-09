# Plan y Decisiones de Arquitectura — `auto-openapi`

> Documento vivo de Fase 1 (planeación / contemplación). Herramienta independiente, agnóstica a Nx, bajo la organización npm `@dev_tools_cli/*`.

## Objetivo general
Resolver de forma limpia y automática la descarga/fusión de especificaciones OpenAPI y la generación del cliente tipado (Orval) sin ensuciar el repositorio con `openapi/`, `orval.config.ts` ni `src/api/`, y conectarlo automáticamente en uno o varios proyectos Vite.

> **Límite explícito:** `auto-openapi` **NO** maneja mocks (Prism), **NO** maneja `demo` y **NO** maneja `apihub` (`spec`). Esos flujos pertenecen a otro bloque separado.

---

## Decisiones registradas

### Decisión 1 — Herramienta independiente y agnóstica a Nx
- **Decisión:** Vive como paquete/herramienta aparte en `/home/tsure/Proyectos/Laboratorio/devtools/auto-openapi`, sin depender de Nx ni de `lit-nx-devlayer`.
- **Porqué:** Debe servir tanto para monorepos (Nx u otros) como para proyectos Vite individuales.

### Decisión 2 — CLI simple (sin TUI)
- **Decisión:** CLI directa de una sola tarea (sin TUI), apta para ejecución manual, `postinstall` y CI.
- **Porqué:** Su trabajo es determinista y repetible; no necesita interfaz interactiva.

### Decisión 3 — Archivo de configuración JSON con comentarios (JSONC)
- **Decisión:** La configuración vive en su propio archivo en la raíz (ej. `auto-openapi.json` / `.jsonc`) con soporte para **comentarios** (`//`, `/* */`).
- **Qué configura:**
  1. **Fuentes OpenAPI (dos modos simples):**
     - Si se define una **lista de URLs** (ej. `"urls": [...]`), descarga los specs directamente desde esas URLs.
     - Si **no hay lista de URLs**, asume modo **organización de GitHub** vía `gh`, usando los campos:
       - `org`: organización de GitHub.
       - `repoPrefix`: prefijo usado en conjunto con `org` para descubrir los repositorios (ej. `"api-"`).
       - `remotePath` (ruta y nombre del archivo dentro de cada repo, ej. `"openapi.json"` o `"docs/spec.json"`): especifica dónde buscar el archivo OpenAPI en los repositorios descubiertos.
  2. **Alias / nombre del paquete generado:** por defecto `"@api"`, editable también mediante una **flag** en la CLI (ej. `--alias`).
  3. **Prefijo de proxy intermedio** (ej. `"proxyPrefix": "/proxy"` o `"/org"`, opcional/vacío por defecto): permite anteponer un segmento intermedio a las rutas de cada API generada (ej. `/proxy/api_A/...`, `/org/api_A/...` o directo `/api_A/...`), sin hardcodearlo en el cliente.
  4. **Rutas relativas de los (sub)proyectos involucrados** (`projects` / `targets`), soportando el comodín **`*`** para detectar automáticamente todos los proyectos con archivo de configuración de Vite (`vite.config.*`) dentro de esa carpeta.
- **Porqué:** Permite describir de forma legible y documentada qué APIs se leen y qué proyectos las consumen, sin acoplarse a la estructura de workspaces de Nx ni complicar el esquema de configuración.

### Decisión 4 — Generación en `node_modules/@api` con entrada unificada `api.js` (Variante B, estilo Prisma)
- **Decisión:** Los specs consolidados y el cliente tipado generado por Orval se escriben en `node_modules/<alias>` (por defecto `node_modules/@api`), generando además un **archivo de entrada unificado (`api.js` + tipos `.d.ts`)** que agrupa todos los OpenAPI encontrados (exportando el objeto `api` unificado y cada servicio por nombre).
- **Porqué:**
  - Permite importar de forma limpia y uniforme desde `@api` (`import api, { auth, usuarios } from '@api'`) sin importar cuántos servicios existan.
  - 100% fuera de Git (cero ruido en `git status`, sin carpetas `openapi/` ni `src/api/` por módulo).
  - Portable entre Windows, Linux y macOS sin rutas absolutas dependientes del usuario.
  - TypeScript (`tsc`), VS Code y Vite resuelven los imports y tipos de forma nativa.

### Decisión 5 — Plugin de Vite + inyección automática en `vite.config.*`
- **Decisión:**
  - `auto-openapi` incluye un **plugin de Vite** encargado de conectar el alias configurado (`@api` por defecto) con los archivos generados, avisar si faltan en `node_modules/` y garantizar que en `vite build` el código usado se empaquete correctamente dentro de `dist/` con sus rutas bien resueltas.
  - Al ejecutarse sobre las rutas configuradas (incluyendo `*`), la CLI localiza cada `vite.config.*` y **agrega automáticamente el plugin y el alias** de forma idempotente (sin duplicar si ya está configurado).
- **Nota técnica para implementación:** La modificación de `vite.config.*` debe hacerse con cuidado (idealmente vía AST o parser seguro) para soportar tanto `defineConfig({ ... })` como `defineConfig(({ mode }) => ({ ... }))` sin dañar formato ni duplicar entradas.

---

## Contrato compartido con `vite-mock-api`
Para que `vite-mock-api` (u otras herramientas) puedan consumir el resultado sin configuración duplicada, `auto-openapi` genera la siguiente estructura estándar dentro de `node_modules/<alias>` (por defecto `node_modules/@api`):

```text
node_modules/<alias>/
├── package.json     # exports: ".", "./openapi.json", "./meta.json"
├── api.js           # entrada unificada (export default api + named exports por servicio)
├── api.d.ts         # tipos TypeScript de la entrada unificada
├── openapi.json     # OpenAPI consolidado (rutas ya incluyendo proxyPrefix + prefijo de cada API)
└── meta.json        # metadatos de las APIs generadas
```

Formato de `meta.json`:
```json
{
  "schemaVersion": 1,
  "alias": "@api",
  "proxyPrefix": "/proxy",
  "generatedAt": "2026-12-09T00:00:00.000Z",
  "apis": [
    { "name": "auth", "repo": "api-auth", "prefix": "/proxy/auth" }
  ]
}
```

- **Regla clave:** las rutas en `openapi.json` ya incluyen el `proxyPrefix` (si fue configurado) más el prefijo propio de cada servicio, de modo que cualquier consumidor (como `vite-mock-api`) pueda hacer matching directo contra las peticiones entrantes sin recalcular prefijos.

---

## Notas técnicas para la fase de implementación
- Resolver correctamente dónde escribir/enlazar `node_modules/<alias>` cuando el proyecto es un monorepo con `node_modules` hoisted en la raíz vs un proyecto independiente con su propio `node_modules`.
- Inyección idempotente y segura en `vite.config.*` (soportando tanto objeto literal como función `({ mode }) => ({ ... })`).
