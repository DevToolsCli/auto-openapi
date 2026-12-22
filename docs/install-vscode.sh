#!/usr/bin/env bash
set -euo pipefail

EXTENSION_ID="devtoolscli.auto-openapi-vscode"
PAGES_VSIX_URL="https://devtoolscli.github.io/auto-openapi/auto-openapi-vscode.vsix"
RELEASE_VSIX_URL="https://github.com/DevToolsCli/auto-openapi/releases/latest/download/auto-openapi-vscode.vsix"
EDITOR_CMD="${AUTO_OPENAPI_EDITOR:-}"
PROFILE_NAME="${AUTO_OPENAPI_PROFILE:-}"
ALL_PROFILES=0
NON_INTERACTIVE=0
UNINSTALL=0

usage() {
  cat <<'EOF'
Instalador de la extensión VS Code de auto-openapi (sin npm)

Uso:
  curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash
  curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash -s -- --profile "mi-perfil"
  curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash -s -- --all-profiles
  curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash -s -- --editor cursor
  curl -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.sh | bash -s -- --uninstall

Opciones:
  --editor <cmd>      Editor objetivo (code, code-insiders, cursor, windsurf, agy, codium)
  --profile <nombre>  Perfil de VS Code donde instalar o desinstalar (omite el menú interactivo)
  --all-profiles      Instala o desinstala en Default y en todos los perfiles detectados
  --default-profile   Usa directamente el perfil Default sin preguntar
  -y, --yes           Equivalente a --default-profile (modo no interactivo)
  --uninstall         Desinstala la extensión devtoolscli.auto-openapi-vscode
  -h, --help          Muestra esta ayuda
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
    --editor=*)
      EDITOR_CMD="${1#--editor=}"
      shift
      ;;
    --profile)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --profile requiere el nombre del perfil de VS Code (ej. navi-flotip)." >&2
        exit 1
      fi
      PROFILE_NAME="$2"
      shift 2
      ;;
    --profile=*)
      PROFILE_NAME="${1#--profile=}"
      shift
      ;;
    --all-profiles)
      ALL_PROFILES=1
      shift
      ;;
    --default-profile|-y|--yes|--non-interactive)
      NON_INTERACTIVE=1
      shift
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

editor_config_folder() {
  local base
  base="$(basename "$1" | tr '[:upper:]' '[:lower:]')"
  base="${base%.cmd}"
  base="${base%.exe}"
  case "$base" in
    code) echo "Code" ;;
    code-insiders) echo "Code - Insiders" ;;
    cursor) echo "Cursor" ;;
    windsurf) echo "Windsurf" ;;
    agy) echo "Antigravity" ;;
    codium) echo "VSCodium" ;;
    *) echo "" ;;
  esac
}

resolve_storage_path() {
  if [[ -n "${AUTO_OPENAPI_STORAGE_PATH:-}" ]]; then
    echo "$AUTO_OPENAPI_STORAGE_PATH"
    return 0
  fi

  local folder
  folder="$(editor_config_folder "$1")"
  if [[ -z "$folder" ]]; then
    return 0
  fi

  case "$(uname -s)" in
    Darwin)
      echo "${HOME}/Library/Application Support/${folder}/User/globalStorage/storage.json"
      ;;
    *)
      echo "${XDG_CONFIG_HOME:-${HOME}/.config}/${folder}/User/globalStorage/storage.json"
      ;;
  esac
}

read_profiles_from_storage() {
  local storage_path="$1"
  if [[ -z "$storage_path" || ! -f "$storage_path" ]]; then
    return 0
  fi

  if command -v python3 >/dev/null 2>&1; then
    python3 - "$storage_path" <<'PY' 2>/dev/null || true
import json, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as fh:
        data = json.load(fh)
    profiles = data.get("userDataProfiles") or []
    seen = set()
    for item in profiles:
        if isinstance(item, dict):
            name = item.get("name")
            if isinstance(name, str):
                trimmed = name.strip()
                if trimmed and trimmed.lower() not in seen:
                    seen.add(trimmed.lower())
                    print(trimmed)
except Exception:
    pass
PY
    return 0
  fi

  if command -v node >/dev/null 2>&1; then
    node - "$storage_path" <<'JS' 2>/dev/null || true
const fs = require('node:fs');
try {
  const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const profiles = Array.isArray(data.userDataProfiles) ? data.userDataProfiles : [];
  const seen = new Set();
  for (const item of profiles) {
    if (item && typeof item === 'object' && typeof item.name === 'string') {
      const trimmed = item.name.trim();
      if (trimmed && !seen.has(trimmed.toLowerCase())) {
        seen.add(trimmed.toLowerCase());
        console.log(trimmed);
      }
    }
  }
} catch {}
JS
    return 0
  fi

  if command -v jq >/dev/null 2>&1; then
    jq -r '.userDataProfiles[]?.name // empty' "$storage_path" 2>/dev/null | awk '
      {
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0);
        if (length($0) > 0) {
          k = tolower($0);
          if (!(k in seen)) { seen[k] = 1; print $0; }
        }
      }
    ' || true
  fi
}

can_prompt_interactively() {
  if [[ -n "${AUTO_OPENAPI_PROMPT_STDIN:-}" ]]; then
    return 0
  fi
  if [[ -n "${CI:-}" ]]; then
    return 1
  fi
  if [[ -t 0 ]]; then
    return 0
  fi
  if ( : </dev/tty ) 2>/dev/null; then
    return 0
  fi
  return 1
}

prompt_read() {
  local prompt_text="$1"
  local __var_name="$2"
  local value=""

  printf '%s' "$prompt_text"
  if [[ -n "${AUTO_OPENAPI_PROMPT_STDIN:-}" || -t 0 ]]; then
    IFS= read -r value || true
  else
    IFS= read -r value </dev/tty || true
  fi
  printf -v "$__var_name" '%s' "$value"
}

EDITOR_BIN="$(detect_editor)"
STORAGE_PATH="$(resolve_storage_path "$EDITOR_BIN")"
DETECTED_PROFILES=()
if [[ -n "$STORAGE_PATH" && -f "$STORAGE_PATH" ]]; then
  while IFS= read -r line; do
    if [[ -n "$line" ]]; then
      DETECTED_PROFILES+=("$line")
    fi
  done < <(read_profiles_from_storage "$STORAGE_PATH")
fi

TARGET_PROFILES=()

if [[ -n "$PROFILE_NAME" ]]; then
  TARGET_PROFILES=("$PROFILE_NAME")
elif [[ "$ALL_PROFILES" -eq 1 ]]; then
  TARGET_PROFILES=("__DEFAULT__")
  if [[ "${#DETECTED_PROFILES[@]}" -gt 0 ]]; then
    TARGET_PROFILES+=("${DETECTED_PROFILES[@]}")
  fi
elif [[ "$NON_INTERACTIVE" -eq 1 ]] || ! can_prompt_interactively; then
  TARGET_PROFILES=("__DEFAULT__")
else
  action_verb="instalar"
  if [[ "$UNINSTALL" -eq 1 ]]; then
    action_verb="desinstalar"
  fi

  echo ""
  echo "Editor detectado: ${EDITOR_BIN}"
  MENU_LABELS=("Default (perfil predeterminado)")
  MENU_KINDS=("default")
  MENU_VALUES=("__DEFAULT__")

  if [[ "${#DETECTED_PROFILES[@]}" -gt 0 ]]; then
    echo "Perfiles detectados:"
    for p in "${DETECTED_PROFILES[@]}"; do
      MENU_LABELS+=("$p")
      MENU_KINDS+=("profile")
      MENU_VALUES+=("$p")
    done
    suffix="s"
    if [[ "${#DETECTED_PROFILES[@]}" -eq 1 ]]; then
      suffix=""
    fi
    MENU_LABELS+=("Todos los perfiles (Default + ${#DETECTED_PROFILES[@]} personalizado${suffix})")
    MENU_KINDS+=("all")
    MENU_VALUES+=("__ALL__")
  else
    echo "No se detectaron perfiles personalizados (puedes elegir Default o escribir uno manualmente):"
  fi

  MENU_LABELS+=("Escribir otro nombre de perfil manualmente...")
  MENU_KINDS+=("custom")
  MENU_VALUES+=("__CUSTOM__")

  total_items="${#MENU_LABELS[@]}"
  for ((i = 0; i < total_items; i++)); do
    echo "  $((i + 1)). ${MENU_LABELS[$i]}"
  done

  echo ""
  RAW_CHOICE=""
  prompt_read "¿En qué perfil deseas ${action_verb} la extensión? [1-${total_items}] (Enter = 1, \"q\" para cancelar): " RAW_CHOICE
  TRIMMED_CHOICE="$(printf '%s' "$RAW_CHOICE" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  LOWER_CHOICE="$(printf '%s' "$TRIMMED_CHOICE" | tr '[:upper:]' '[:lower:]')"

  if [[ "$LOWER_CHOICE" == "q" || "$LOWER_CHOICE" == "quit" || "$LOWER_CHOICE" == "cancel" || "$LOWER_CHOICE" == "salir" ]]; then
    echo "Operación cancelada por el usuario."
    exit 0
  elif [[ -z "$TRIMMED_CHOICE" || "$LOWER_CHOICE" == "default" ]]; then
    TARGET_PROFILES=("__DEFAULT__")
  elif [[ "$TRIMMED_CHOICE" =~ ^[0-9]+$ ]]; then
    idx=$((TRIMMED_CHOICE - 1))
    if [[ "$idx" -lt 0 || "$idx" -ge "$total_items" ]]; then
      echo "Error: opción inválida '${TRIMMED_CHOICE}'. Debe estar entre 1 y ${total_items}." >&2
      exit 1
    fi
    chosen_kind="${MENU_KINDS[$idx]}"
    chosen_val="${MENU_VALUES[$idx]}"
    if [[ "$chosen_kind" == "default" ]]; then
      TARGET_PROFILES=("__DEFAULT__")
    elif [[ "$chosen_kind" == "profile" ]]; then
      TARGET_PROFILES=("$chosen_val")
    elif [[ "$chosen_kind" == "all" ]]; then
      TARGET_PROFILES=("__DEFAULT__" "${DETECTED_PROFILES[@]}")
    else
      MANUAL_NAME=""
      prompt_read "Escribe el nombre exacto del perfil de VS Code: " MANUAL_NAME
      MANUAL_NAME="$(printf '%s' "$MANUAL_NAME" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
      if [[ -z "$MANUAL_NAME" ]]; then
        echo "No se ingresó ningún nombre de perfil. Operación cancelada."
        exit 0
      fi
      TARGET_PROFILES=("$MANUAL_NAME")
    fi
  else
    matched=""
    for p in "${DETECTED_PROFILES[@]}"; do
      p_lower="$(printf '%s' "$p" | tr '[:upper:]' '[:lower:]')"
      if [[ "$p_lower" == "$LOWER_CHOICE" ]]; then
        matched="$p"
        break
      fi
    done
    if [[ -n "$matched" ]]; then
      TARGET_PROFILES=("$matched")
    else
      TARGET_PROFILES=("$TRIMMED_CHOICE")
    fi
  fi
fi

if [[ "$UNINSTALL" -eq 1 ]]; then
  for target in "${TARGET_PROFILES[@]}"; do
    if [[ "$target" == "__DEFAULT__" ]]; then
      echo "→ Desinstalando ${EXTENSION_ID} de '${EDITOR_BIN}' (perfil Default)..."
      "$EDITOR_BIN" --uninstall-extension "$EXTENSION_ID"
      echo "✓ Extensión ${EXTENSION_ID} desinstalada de '${EDITOR_BIN}' (perfil Default)."
    else
      echo "→ Desinstalando ${EXTENSION_ID} de '${EDITOR_BIN}' (perfil '${target}')..."
      "$EDITOR_BIN" --profile "$target" --uninstall-extension "$EXTENSION_ID"
      echo "✓ Extensión ${EXTENSION_ID} desinstalada de '${EDITOR_BIN}' (perfil '${target}')."
    fi
  done
  exit 0
fi

TMP_DIR="$(mktemp -d)"
TMP_VSIX="${TMP_DIR}/auto-openapi-vscode.vsix"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

if [[ -n "${AUTO_OPENAPI_VSIX_PATH:-}" && -f "${AUTO_OPENAPI_VSIX_PATH}" ]]; then
  cp "${AUTO_OPENAPI_VSIX_PATH}" "$TMP_VSIX"
else
  if ! command -v curl >/dev/null 2>&1; then
    echo "Error: se requiere 'curl' para descargar la extensión." >&2
    exit 1
  fi

  echo "→ Descargando última versión de auto-openapi-vscode.vsix..."
  if ! curl -fsSL -H "Cache-Control: no-cache" "${PAGES_VSIX_URL}?t=$(date +%s)" -o "$TMP_VSIX" 2>/dev/null; then
    echo "→ Reintentando desde GitHub Releases..."
    curl -fsSL -H "Cache-Control: no-cache" "$RELEASE_VSIX_URL" -o "$TMP_VSIX"
  fi
fi

# Validar firma ZIP/VSIX ("PK") y tamaño mínimo
FILE_SIZE="$(wc -c < "$TMP_VSIX" | tr -d '[:space:]')"
MAGIC="$(head -c 2 "$TMP_VSIX" || true)"
if [[ "${FILE_SIZE:-0}" -lt 1024 || "$MAGIC" != "PK" ]]; then
  echo "Error: el archivo descargado no parece un .vsix válido." >&2
  exit 1
fi

for target in "${TARGET_PROFILES[@]}"; do
  if [[ "$target" == "__DEFAULT__" ]]; then
    echo "→ Instalando ${EXTENSION_ID} en '${EDITOR_BIN}' (perfil Default)..."
    "$EDITOR_BIN" --install-extension "$TMP_VSIX" --force
    echo "✓ Extensión ${EXTENSION_ID} instalada correctamente en '${EDITOR_BIN}' (perfil Default)."
  else
    echo "→ Instalando ${EXTENSION_ID} en '${EDITOR_BIN}' (perfil '${target}')..."
    "$EDITOR_BIN" --profile "$target" --install-extension "$TMP_VSIX" --force
    echo "✓ Extensión ${EXTENSION_ID} instalada correctamente en '${EDITOR_BIN}' (perfil '${target}')."
  fi
done
echo "  Si tienes el editor abierto, ejecuta: Developer: Reload Window"
