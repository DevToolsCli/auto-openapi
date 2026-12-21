# Instalador de la extensión VS Code de auto-openapi (Windows, sin npm ni `| iex`)
# Uso en PowerShell:
#   curl.exe -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.ps1 -o "$env:TEMP\install-vscode.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1"
# Uso en CMD:
#   curl.exe -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.ps1 -o "%TEMP%\install-vscode.ps1" && powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\install-vscode.ps1"
# Elegir editor específico:
#   powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1" -Editor cursor
# Desinstalar:
#   powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1" -Uninstall

param(
  [string]$Editor = $env:AUTO_OPENAPI_EDITOR,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
  # Ignorar en runtimes donde SecurityProtocol es administrado por el SO
}

$ExtensionId = 'devtoolscli.auto-openapi-vscode'
$ReleaseVsixUrl = 'https://github.com/DevToolsCli/auto-openapi/releases/latest/download/auto-openapi-vscode.vsix'
$PagesVsixUrl = 'https://devtoolscli.github.io/auto-openapi/auto-openapi-vscode.vsix'

function Resolve-EditorCommand {
  if ($Editor) {
    $cmd = Get-Command $Editor -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    throw "No se encontró el editor '$Editor' en el PATH."
  }

  foreach ($candidate in @('code', 'code-insiders', 'cursor', 'windsurf', 'agy', 'codium')) {
    $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
  }

  throw "No se detectó ningún editor compatible (code, code-insiders, cursor, windsurf, agy, codium) en el PATH. Descarga manual: $PagesVsixUrl"
}

function Download-File {
  param(
    [Parameter(Mandatory = $true)][string]$Uri,
    [Parameter(Mandatory = $true)][string]$OutFile
  )

  if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
    & curl.exe -fsSL -H "Cache-Control: no-cache" $Uri -o $OutFile
    if ($LASTEXITCODE -eq 0) { return }
    throw "curl.exe falló al descargar $Uri (código $LASTEXITCODE)."
  }

  Invoke-WebRequest -Uri $Uri -OutFile $OutFile -UseBasicParsing -Headers @{ 'Cache-Control' = 'no-cache' }
}

$editorBin = Resolve-EditorCommand
$shouldUninstall = $Uninstall.IsPresent -or ($env:AUTO_OPENAPI_UNINSTALL -eq '1') -or ($env:AUTO_OPENAPI_UNINSTALL -eq 'true')

if ($shouldUninstall) {
  Write-Host "-> Desinstalando $ExtensionId..." -ForegroundColor Cyan
  & $editorBin --uninstall-extension $ExtensionId
  if ($LASTEXITCODE -ne 0) {
    throw "Falló la desinstalación con código de salida $LASTEXITCODE."
  }
  Write-Host "OK: Extensión $ExtensionId desinstalada correctamente." -ForegroundColor Green
  return
}

$tmpVsix = Join-Path $env:TEMP ("auto-openapi-vscode-" + [guid]::NewGuid().ToString('N') + ".vsix")

try {
  Write-Host "-> Descargando última versión de auto-openapi-vscode.vsix (GitHub Releases latest)..." -ForegroundColor Cyan
  try {
    Download-File -Uri $ReleaseVsixUrl -OutFile $tmpVsix
  } catch {
    Write-Host "-> Reintentando desde GitHub Pages..." -ForegroundColor Yellow
    $ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Download-File -Uri "$PagesVsixUrl?t=$ts" -OutFile $tmpVsix
  }

  # Validar firma ZIP/VSIX (PK = 0x50 0x4B)
  $bytes = [System.IO.File]::ReadAllBytes($tmpVsix)
  if ($bytes.Length -lt 1024 -or $bytes[0] -ne 0x50 -or $bytes[1] -ne 0x4B) {
    throw "El archivo descargado no parece un .vsix válido."
  }

  Write-Host "-> Instalando $ExtensionId..." -ForegroundColor Cyan
  & $editorBin --install-extension $tmpVsix --force
  if ($LASTEXITCODE -ne 0) {
    throw "Falló la instalación con código de salida $LASTEXITCODE."
  }

  Write-Host "OK: Extensión $ExtensionId instalada correctamente." -ForegroundColor Green
  Write-Host "    Si tienes el editor abierto, ejecuta: Developer: Reload Window"
} finally {
  if (Test-Path $tmpVsix) {
    Remove-Item $tmpVsix -Force -ErrorAction SilentlyContinue
  }
}
