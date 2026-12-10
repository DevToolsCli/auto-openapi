#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConsoleLogger, initConfigFile, runAutoOpenApi } from './index.js';

interface ParsedArgs {
  configPath?: string;
  alias?: string;
  inject: boolean;
  ambientTypes: boolean;
  init: boolean;
  verbose: boolean;
  help: boolean;
  version: boolean;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = {
    inject: true,
    ambientTypes: true,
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
    } else if (arg === '--no-inject') {
      result.inject = false;
    } else if (arg === '--no-types') {
      result.ambientTypes = false;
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
  -c, --config <ruta>   Ruta al archivo de configuración JSON/JSONC
                        (por defecto busca auto-openapi.jsonc o auto-openapi.json)
  -a, --alias <alias>   Sobrescribe el alias del paquete generado (default: @api)
      --no-inject       No modifica los archivos vite.config.* detectados
      --no-types        No genera auto-openapi.d.ts para auto-import en los proyectos
      --init            Crea un archivo auto-openapi.jsonc con comentarios guía
      --verbose         Muestra logs detallados
  -v, --version         Muestra la versión
  -h, --help            Muestra esta ayuda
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
    ambientTypes: args.ambientTypes,
    verbose: args.verbose,
    logger,
  });
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[auto-openapi] ✖ ${message}`);
  process.exitCode = 1;
});
