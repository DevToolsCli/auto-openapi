#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createConsoleLogger,
  ensureVsCodeExtensionInstalled,
  getVsCodeExtensionStatus,
  initConfigFile,
  installVsCodeExtension,
  restoreAutoOpenApiFromCache,
  runAutoOpenApi,
  selectAndInstallVsCodeExtension,
  uninstallVsCodeExtension,
} from './index.js';

interface ParsedArgs {
  configPath?: string;
  alias?: string;
  editor?: string;
  profile?: string;
  inject: boolean;
  autoVscode: boolean;
  installVscode: boolean;
  selectProfile: boolean;
  uninstallVscode: boolean;
  vscodeStatus: boolean;
  restore: boolean;
  init: boolean;
  verbose: boolean;
  help: boolean;
  version: boolean;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = {
    inject: true,
    autoVscode: true,
    installVscode: false,
    selectProfile: false,
    uninstallVscode: false,
    vscodeStatus: false,
    restore: false,
    init: false,
    verbose: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      result.help = true;
    } else if (arg === '--version' || arg === '-v') {
      result.version = true;
    } else if (arg === '--init') {
      result.init = true;
    } else if (arg === '--restore') {
      result.restore = true;
    } else if (arg === '--no-inject') {
      result.inject = false;
    } else if (arg === '--no-auto-vscode') {
      result.autoVscode = false;
    } else if (arg === '--install-vscode') {
      result.installVscode = true;
    } else if (arg === '--select-profile' || arg === 'select-profile') {
      result.selectProfile = true;
    } else if (arg === '--uninstall-vscode') {
      result.uninstallVscode = true;
    } else if (arg === '--vscode-status') {
      result.vscodeStatus = true;
    } else if (arg === '--editor') {
      const value = argv[++i];
      if (!value) throw new Error('La opción --editor requiere un comando (ej. code, cursor, windsurf).');
      result.editor = value;
    } else if (arg.startsWith('--editor=')) {
      result.editor = arg.slice('--editor='.length);
    } else if (arg === '--profile') {
      const value = argv[++i];
      if (!value) throw new Error('La opción --profile requiere el nombre de un perfil de VS Code (ej. navi-flotip).');
      result.profile = value;
    } else if (arg.startsWith('--profile=')) {
      result.profile = arg.slice('--profile='.length);
    } else if (arg === '--verbose') {
      result.verbose = true;
    } else if (arg === '--config' || arg === '-c') {
      const value = argv[++i];
      if (!value) throw new Error(`La opción ${arg} requiere una ruta de archivo.`);
      result.configPath = value;
    } else if (arg.startsWith('--config=')) {
      result.configPath = arg.slice('--config='.length);
    } else if (arg === '--alias' || arg === '-a') {
      const value = argv[++i];
      if (!value) throw new Error(`La opción ${arg} requiere un nombre de alias (ej. @api).`);
      result.alias = value;
    } else if (arg.startsWith('--alias=')) {
      result.alias = arg.slice('--alias='.length);
    } else {
      throw new Error(`Opción desconocida: "${arg}". Usa --help para ver las opciones disponibles.`);
    }
  }

  return result;
}

function getPackageVersion(): string {
  try {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(join(currentDir, '..', 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function printHelp(): void {
  console.log(`@dev_tools_cli/auto-openapi v${getPackageVersion()}

Uso:
  auto-openapi [opciones]

Opciones:
  -c, --config <ruta>     Ruta al archivo de configuración JSON/JSONC
                          (por defecto busca auto-openapi.jsonc o auto-openapi.json)
  -a, --alias <alias>     Sobrescribe el alias del paquete generado (default: @api)
      --no-inject         No modifica los archivos vite.config.* detectados
      --no-auto-vscode    Omite la auto-instalación de la extensión VS Code en esta ejecución
      --install-vscode    Instala o actualiza la extensión VS Code empaquetada (.vsix)
      --select-profile    Permite elegir interactivamente el perfil de VS Code donde instalar la extensión
      --uninstall-vscode  Desinstala la extensión VS Code y desactiva la auto-instalación
      --vscode-status     Muestra el estado de la extensión VS Code empaquetada
      --editor <cmd>      Editor objetivo para los comandos VS Code (code, cursor, windsurf, agy, codium)
      --profile <nombre>  Perfil de VS Code objetivo (ej. --profile "navi-flotip")
      --restore           Restaura node_modules/<alias> desde la caché local (sin red; ideal para postinstall)
      --init              Crea un archivo auto-openapi.jsonc con comentarios guía
      --verbose           Muestra logs detallados
  -v, --version           Muestra la versión
  -h, --help              Muestra esta ayuda
`);
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    return;
  }

  if (args.version) {
    console.log(getPackageVersion());
    return;
  }

  const logger = createConsoleLogger(args.verbose);

  const profile = args.profile ?? process.env.AUTO_OPENAPI_PROFILE;

  if (args.vscodeStatus) {
    const status = getVsCodeExtensionStatus({ editor: args.editor, profile });
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  if (args.selectProfile) {
    const res = await selectAndInstallVsCodeExtension({ editor: args.editor });
    if (res.cancelled) {
      logger.warn(res.message);
      return;
    }
    if (!res.ok) {
      logger.error(res.message);
      process.exitCode = 1;
      return;
    }
    for (const item of res.results) {
      if (item.message) logger.info(item.message);
    }
    return;
  }

  if (args.installVscode) {
    const res = installVsCodeExtension({ editor: args.editor, profile });
    if (res.action === 'failed') {
      logger.error(res.message ?? 'No se pudo instalar la extensión VS Code.');
      process.exitCode = 1;
      return;
    }
    logger.info(res.message ?? 'Extensión VS Code instalada.');
    return;
  }

  if (args.uninstallVscode) {
    const res = uninstallVsCodeExtension({ editor: args.editor, profile });
    if (!res.ok) {
      logger.warn(res.message);
      return;
    }
    logger.info(res.message);
    return;
  }

  if (args.restore) {
    const res = restoreAutoOpenApiFromCache({
      cwd: process.cwd(),
      configPath: args.configPath,
      alias: args.alias,
      logger,
    });
    if (res.status === 'already-present') {
      logger.debug(`Cliente "${res.alias}" ya presente en ${res.primaryDir}.`);
    } else if (res.status === 'missing-cache') {
      logger.debug(
        `Sin caché previa para "${res.alias}" en ${res.cacheDir}. Ejecuta "auto-openapi" para generarlo.`
      );
    }
    return;
  }

  if (args.init) {
    const created = initConfigFile(process.cwd());
    logger.info(`Archivo de configuración creado en ${created}`);
    return;
  }

  await runAutoOpenApi({
    cwd: process.cwd(),
    configPath: args.configPath,
    alias: args.alias,
    inject: args.inject,
    verbose: args.verbose,
    logger,
  });

  ensureVsCodeExtensionInstalled({
    disabled: !args.autoVscode,
    editor: args.editor,
    profile,
    logger,
  });
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[auto-openapi] ✖ ${message}`);
  process.exitCode = 1;
});
