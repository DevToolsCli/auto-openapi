#!/usr/bin/env bash
set -euo pipefail

EXTENSION_ID="devtoolscli.auto-openapi-vscode"
RELEASE_VSIX_URL="https://github.com/DevToolsCli/auto-openapi/releases/latest/download/auto-openapi-vscode.vsix"
PAGES_VSIX_URL="https://devtoolscli.github.io/auto-openapi/auto-openapi-vscode.vsix"
EDITOR_CMD="${AUTO_OPENAPI_EDITOR:-}"
UNINSTALL=0

usage() {
  cat <<'EOF'
Instalador de la extensión VS Code de auto-openapi (sin npm)

Uso:
  curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash
  curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash -s -- --editor cursor
  curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash -s -- --uninstall

Opciones:
  --editor <cmd>   Editor objetivo (code, code-insiders, cursor, windsurf, agy, codium)
  --uninstall      Desinstala la extensión devtoolscli.auto-openapi-vscode
  -h, --help       Muestra esta ayuda
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --editor)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --editor requiere el nombre del comando (ej. code, cursor, windsurf, agy, codium)." >&2
        exit 1
      fi
      EDITOR_CMD="$2"
      shift 2
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      shift
      ;;
  esac
done

detect_editor() {
  if [[ -n "$EDITOR_CMD" ]]; then
    if command -v "$EDITOR_CMD" >/dev/null 2>&1; then
      echo "$EDITOR_CMD"
      return 0
    fi
    echo "Error: no se encontró el editor '$EDITOR_CMD' en tu PATH." >&2
    return 1
  fi

  for candidate in code code-insiders cursor windsurf agy codium; do
    if command -v "$candidate" >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done

  echo "Error: no se detectó ningún editor compatible (code, code-insiders, cursor, windsurf, agy, codium) en tu PATH." >&2
  echo "Puedes descargar el paquete manualmente desde: $PAGES_VSIX_URL" >&2
  return 1
}

EDITOR_BIN="$(detect_editor)"

if [[ "$UNINSTALL" -eq 1 ]]; then
  echo "→ Desinstalando ${EXTENSION_ID} de '${EDITOR_BIN}'..."
  "$EDITOR_BIN" --uninstall-extension "$EXTENSION_ID"
  echo "✓ Extensión ${EXTENSION_ID} desinstalada de '${EDITOR_BIN}'."
  exit 0
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "Error: se requiere 'curl' para descargar la extensión." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
TMP_VSIX="${TMP_DIR}/auto-openapi-vscode.vsix"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

echo "→ Descargando última versión de auto-openapi-vscode.vsix (GitHub Releases latest)..."
if ! curl -fsSL -H "Cache-Control: no-cache" "$RELEASE_VSIX_URL" -o "$TMP_VSIX" 2>/dev/null; then
  echo "→ Reintentando desde GitHub Pages..."
  curl -fsSL -H "Cache-Control: no-cache" "${PAGES_VSIX_URL}?t=$(date +%s)" -o "$TMP_VSIX"
fi

# Validar firma ZIP/VSIX ("PK") y tamaño mínimo
FILE_SIZE="$(wc -c < "$TMP_VSIX" | tr -d '[:space:]')"
MAGIC="$(head -c 2 "$TMP_VSIX" || true)"
if [[ "${FILE_SIZE:-0}" -lt 1024 || "$MAGIC" != "PK" ]]; then
  echo "Error: el archivo descargado no parece un .vsix válido." >&2
  exit 1
fi

echo "→ Instalando ${EXTENSION_ID} en '${EDITOR_BIN}'..."
"$EDITOR_BIN" --install-extension "$TMP_VSIX" --force

echo "✓ Extensión ${EXTENSION_ID} instalada correctamente en '${EDITOR_BIN}'."
echo "  Si tienes el editor abierto, ejecuta: Developer: Reload Window"
