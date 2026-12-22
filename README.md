# `@dev_tools_cli/auto-openapi`

> Parte de [**DevToolsCli**](https://github.com/DevToolsCli) · [Documentación](https://devtoolscli.github.io/auto-openapi/) · [Catálogo de herramientas](https://devtoolscli.github.io/.github/)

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
| `--restore` | Restaura `node_modules/<alias>` desde `node_modules/.cache/auto-openapi/<alias>` sin red (ideal para `postinstall`) |
| `-c, --config <ruta>` | Usa un archivo de configuración específico |
| `-a, --alias <alias>` | Cambia el alias generado (default: `@api`) |
| `--no-inject` | Genera el cliente sin modificar `vite.config.*` |
| `--no-auto-vscode` | Omite la auto-instalación de la extensión VS Code en esta ejecución |
| `--install-vscode` | Instala o actualiza manualmente la extensión VS Code empaquetada (`.vsix`) |
| `--select-profile` | Detecta tus perfiles de VS Code y te permite elegir en cuál(es) instalar la extensión |
| `--uninstall-vscode` | Desinstala la extensión VS Code y desactiva la auto-instalación |
| `--vscode-status` | Muestra el estado de la extensión VS Code detectada |
| `--editor <cmd>` | Editor objetivo (`code`, `cursor`, `windsurf`, `agy`, `codium`) |
| `--profile <nombre>` | Perfil de VS Code objetivo (ej. `--profile "navi-flotip"`) |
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

La CLI inyecta automáticamente el plugin `autoOpenApi({ alias })` de `@dev_tools_cli/auto-openapi/vite` en cada `vite.config.*` detectado sin duplicarlo, **sin generar archivos fuera de `node_modules/@api/`**.

---

## Extensión de VS Code (`devtoolscli.auto-openapi-vscode`)

`@dev_tools_cli/auto-openapi` incluye una extensión de VS Code empaquetada (`.vsix`) que se **auto-instala en la primera ejecución** cuando detecta `code`, `cursor`, `windsurf`, `agy` o `codium` (y se omite automáticamente en CI o con `--no-auto-vscode` / `AUTO_OPENAPI_NO_AUTO_VSCODE=1`):

- **Auto-import instantáneo:** escribe `api` o cualquier servicio (`auth`, `usuarios`, …) sin `import` previo y acéptalo para insertar o fusionar `import api from "@api"` / `import { auth } from "@api"`.
- **Autocompletado de specifiers:** sugiere `@api` (o tu alias personalizado) dentro de `import ... from "@`.
- **Hover HTTP enriquecido:** al pasar el cursor sobre `api.auth.postAuthLogin` o `auth.getHealth` muestra método HTTP, ruta real, resumen y códigos de respuesta desde `openapi.json`.
- **QuickFix (`Ctrl+.`):** importa rápidamente `api` o servicios faltantes.
- **Explorador de endpoints + barra de estado:** busca endpoints por ruta/método e inserta la llamada tipada con auto-import, o regenera `@api` en 1 clic reiniciando `tsserver`.

### Instalar solo la extensión vía consola (sin npm)

Si prefieres instalar únicamente la extensión sin depender de `npm`/`npx`, los scripts de instalación detectan automáticamente tu editor (`code`, `cursor`, `windsurf`, `agy`, `codium`) y tus perfiles de VS Code, y te **preguntan en qué perfil instalarla** (`Default`, un perfil específico, todos o uno manual):

- **Linux / macOS:**

```bash
curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash
```

  También puedes elegir editor (`--editor cursor|windsurf|agy|codium`), indicar un perfil sin menú (`--profile "mi-perfil"`, `--all-profiles`, `--default-profile`) o desinstalarla (`--uninstall`):

```bash
curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash -s -- --editor cursor
```

- **Windows (PowerShell — sin npm ni `| iex`):**

```powershell
curl.exe -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.ps1 -o "$env:TEMP\install-vscode.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1"
```

- **Windows (CMD):**

```cmd
curl.exe -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.ps1 -o "%TEMP%\install-vscode.ps1" && powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\install-vscode.ps1"
```

### ¿Prefieres indicar el perfil directamente sin menú interactivo?

```powershell
# Windows (PowerShell)
curl.exe -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.ps1 -o "$env:TEMP\install-vscode.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1" -Profile "mi-perfil"

# Linux / macOS
curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash -s -- --profile "mi-perfil"

# Vía CLI (npm) — selector interactivo de perfiles detectados
npx auto-openapi --select-profile

# Vía CLI (npm) — perfil directo
npx auto-openapi --install-vscode --profile "mi-perfil"
```

## Licencia

MIT © DevToolsCli
