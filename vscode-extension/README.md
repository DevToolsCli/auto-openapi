# Auto OpenAPI — VS Code Extension

Extensión oficial de [`@dev_tools_cli/auto-openapi`](https://github.com/DevToolsCli/auto-openapi) para mejorar la experiencia de desarrollo con clientes generados en `node_modules/@api` **sin generar archivos extra fuera de `node_modules/`**.

## Funciones

- **Auto-import instantáneo:** escribe `api` o el nombre de cualquier servicio (`auth`, `usuarios`, `vehiculos`, …) sin escribir `import` antes y acéptalo para insertar o fusionar automáticamente `import api from "@api"` / `import { auth } from "@api"`.
- **Autocompletado de specifiers:** sugiere el alias configurado (`@api` o personalizado) al escribir `import ... from "@`.
- **Hover HTTP enriquecido:** pasa el cursor sobre `api.auth.postAuthLogin` o `auth.getHealth` para ver método HTTP, ruta real (`/proxy/auth/login`), resumen y códigos de respuesta desde `openapi.json`.
- **QuickFix (`Ctrl+.`):** importa rápidamente `api` o servicios no importados.
- **Explorador de endpoints:** busca por ruta, método o servicio (`Auto OpenAPI: Explorar e insertar endpoint`) e inserta la llamada tipada con auto-import incluido.
- **Barra de estado + regeneración en 1 clic:** muestra el estado de `@api`, regenera con `auto-openapi` y refresca el servidor TypeScript automáticamente.
