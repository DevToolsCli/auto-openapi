# Instalador de la extensión VS Code de auto-openapi (Windows, sin npm ni `| iex`)
# Uso en PowerShell (detecta perfiles y pregunta en cuál instalarla):
#   curl.exe -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.ps1 -o "$env:TEMP\install-vscode.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1"
# Uso en CMD:
#   curl.exe -fsSL https://devtoolscli.github.io/auto-openapi/install-vscode.ps1 -o "%TEMP%\install-vscode.ps1" && powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\install-vscode.ps1"
# Elegir editor o perfil específico sin menú interactivo:
#   powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1" -Editor cursor -Profile "mi-perfil"
# Instalar en todos los perfiles detectados:
#   powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1" -AllProfiles
# Desinstalar:
#   powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-vscode.ps1" -Uninstall

param(
  [string]$Editor = $env:AUTO_OPENAPI_EDITOR,
  [Alias('Profile')][string]$EditorProfile = $env:AUTO_OPENAPI_PROFILE,
  [switch]$AllProfiles,
  [switch]$DefaultProfile,
  [switch]$NonInteractive,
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
$PagesVsixUrl = 'https://devtoolscli.github.io/auto-openapi/auto-openapi-vscode.vsix'
$ReleaseVsixUrl = 'https://github.com/DevToolsCli/auto-openapi/releases/latest/download/auto-openapi-vscode.vsix'

function Resolve-EditorInfo {
  if ($Editor) {
    $cmd = Get-Command $Editor -ErrorAction SilentlyContinue
    if ($cmd) {
      return @{ Name = $Editor; Source = $cmd.Source }
    }
    throw "No se encontró el editor '$Editor' en el PATH."
  }

  foreach ($candidate in @('code', 'code-insiders', 'cursor', 'windsurf', 'agy', 'codium')) {
    $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($cmd) {
      return @{ Name = $candidate; Source = $cmd.Source }
    }
  }

  throw "No se detectó ningún editor compatible (code, code-insiders, cursor, windsurf, agy, codium) en el PATH. Descarga manual: $PagesVsixUrl"
}

function Get-EditorStoragePath {
  param([string]$EditorName)

  if ($env:AUTO_OPENAPI_STORAGE_PATH) {
    return $env:AUTO_OPENAPI_STORAGE_PATH
  }

  $clean = ([System.IO.Path]::GetFileNameWithoutExtension($EditorName)).ToLowerInvariant()
  $folderMap = @{
    'code'          = 'Code'
    'code-insiders' = 'Code - Insiders'
    'cursor'        = 'Cursor'
    'windsurf'      = 'Windsurf'
    'agy'           = 'Antigravity'
    'codium'        = 'VSCodium'
  }

  $folder = $folderMap[$clean]
  if (-not $folder) { return $null }

  $base = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $HOME 'AppData\Roaming' }
  return Join-Path $base "$folder\User\globalStorage\storage.json"
}

function Get-DetectedProfiles {
  param([string]$StoragePath)

  $profiles = New-Object System.Collections.Generic.List[string]
  if (-not $StoragePath -or -not (Test-Path -LiteralPath $StoragePath)) {
    return ,$profiles.ToArray()
  }

  try {
    $raw = Get-Content -LiteralPath $StoragePath -Raw -Encoding UTF8
    $json = $raw | ConvertFrom-Json
    if ($json -and $json.userDataProfiles) {
      $seen = @{}
      foreach ($item in $json.userDataProfiles) {
        if ($item -and $item.name -is [string]) {
          $trimmed = $item.name.Trim()
          if ($trimmed) {
            $key = $trimmed.ToLowerInvariant()
            if (-not $seen.ContainsKey($key)) {
              $seen[$key] = $true
              $profiles.Add($trimmed)
            }
          }
        }
      }
    }
  } catch {
    # Ignorar errores leyendo storage.json
  }

  return ,$profiles.ToArray()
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

$editorInfo = Resolve-EditorInfo
$editorName = $editorInfo.Name
$editorBin = $editorInfo.Source
$shouldUninstall = $Uninstall.IsPresent -or ($env:AUTO_OPENAPI_UNINSTALL -eq '1') -or ($env:AUTO_OPENAPI_UNINSTALL -eq 'true')

$storagePath = Get-EditorStoragePath -EditorName $editorName
$detectedProfiles = Get-DetectedProfiles -StoragePath $storagePath

$targetProfiles = @()

if ($EditorProfile -and $EditorProfile.Trim()) {
  $targetProfiles = @($EditorProfile.Trim())
} elseif ($AllProfiles.IsPresent) {
  $targetProfiles = @('__DEFAULT__') + $detectedProfiles
} elseif ($DefaultProfile.IsPresent -or $NonInteractive.IsPresent -or $env:CI -or -not [Environment]::UserInteractive) {
  $targetProfiles = @('__DEFAULT__')
} else {
  $actionVerb = if ($shouldUninstall) { 'desinstalar' } else { 'instalar' }

  Write-Host ''
  Write-Host "Editor detectado: $editorName" -ForegroundColor Cyan

  $menuItems = New-Object System.Collections.Generic.List[hashtable]
  $menuItems.Add(@{ Label = 'Default (perfil predeterminado)'; Kind = 'default'; Value = '__DEFAULT__' })

  if ($detectedProfiles.Count -gt 0) {
    Write-Host 'Perfiles detectados:'
    foreach ($p in $detectedProfiles) {
      $menuItems.Add(@{ Label = $p; Kind = 'profile'; Value = $p })
    }
    $suffix = if ($detectedProfiles.Count -eq 1) { '' } else { 's' }
    $menuItems.Add(@{
      Label = "Todos los perfiles (Default + $($detectedProfiles.Count) personalizado$suffix)"
      Kind  = 'all'
      Value = '__ALL__'
    })
  } else {
    Write-Host 'No se detectaron perfiles personalizados (puedes elegir Default o escribir uno manualmente):'
  }

  $menuItems.Add(@{ Label = 'Escribir otro nombre de perfil manualmente...'; Kind = 'custom'; Value = '__CUSTOM__' })

  for ($i = 0; $i -lt $menuItems.Count; $i++) {
    Write-Host ("  {0}. {1}" -f ($i + 1), $menuItems[$i].Label)
  }

  Write-Host ''
  $rawChoice = $null
  try {
    $rawChoice = Read-Host "¿En qué perfil deseas $actionVerb la extensión? [1-$($menuItems.Count)] (Enter = 1, `"q`" para cancelar)"
  } catch {
    $rawChoice = ''
  }

  $choice = if ($null -eq $rawChoice) { '' } else { $rawChoice.Trim() }
  $lowerChoice = $choice.ToLowerInvariant()

  if ($lowerChoice -in @('q', 'quit', 'cancel', 'salir')) {
    Write-Host 'Operación cancelada por el usuario.' -ForegroundColor Yellow
    return
  } elseif ([string]::IsNullOrWhiteSpace($choice) -or $lowerChoice -eq 'default') {
    $targetProfiles = @('__DEFAULT__')
  } elseif ($choice -match '^\d+$') {
    $idx = [int]$choice - 1
    if ($idx -lt 0 -or $idx -ge $menuItems.Count) {
      throw "Opción inválida '$choice'. Debe estar entre 1 y $($menuItems.Count)."
    }
    $chosen = $menuItems[$idx]
    if ($chosen.Kind -eq 'default') {
      $targetProfiles = @('__DEFAULT__')
    } elseif ($chosen.Kind -eq 'profile') {
      $targetProfiles = @($chosen.Value)
    } elseif ($chosen.Kind -eq 'all') {
      $targetProfiles = @('__DEFAULT__') + $detectedProfiles
    } else {
      $manual = Read-Host 'Escribe el nombre exacto del perfil de VS Code'
      $manualTrimmed = if ($null -eq $manual) { '' } else { $manual.Trim() }
      if (-not $manualTrimmed) {
        Write-Host 'No se ingresó ningún nombre de perfil. Operación cancelada.' -ForegroundColor Yellow
        return
      }
      $targetProfiles = @($manualTrimmed)
    }
  } else {
    $matched = $detectedProfiles | Where-Object { $_.ToLowerInvariant() -eq $lowerChoice } | Select-Object -First 1
    if ($matched) {
      $targetProfiles = @($matched)
    } else {
      $targetProfiles = @($choice)
    }
  }
}

if ($shouldUninstall) {
  foreach ($target in $targetProfiles) {
    if ($target -eq '__DEFAULT__') {
      Write-Host "-> Desinstalando $ExtensionId (perfil Default)..." -ForegroundColor Cyan
      & $editorBin --uninstall-extension $ExtensionId
      if ($LASTEXITCODE -ne 0) {
        throw "Falló la desinstalación en perfil Default con código de salida $LASTEXITCODE."
      }
      Write-Host "OK: Extensión $ExtensionId desinstalada correctamente (perfil Default)." -ForegroundColor Green
    } else {
      Write-Host "-> Desinstalando $ExtensionId (perfil '$target')..." -ForegroundColor Cyan
      & $editorBin --profile $target --uninstall-extension $ExtensionId
      if ($LASTEXITCODE -ne 0) {
        throw "Falló la desinstalación en perfil '$target' con código de salida $LASTEXITCODE."
      }
      Write-Host "OK: Extensión $ExtensionId desinstalada correctamente (perfil '$target')." -ForegroundColor Green
    }
  }
  return
}

$tmpVsix = Join-Path $env:TEMP ("auto-openapi-vscode-" + [guid]::NewGuid().ToString('N') + ".vsix")

try {
  if ($env:AUTO_OPENAPI_VSIX_PATH -and (Test-Path -LiteralPath $env:AUTO_OPENAPI_VSIX_PATH)) {
    Copy-Item -LiteralPath $env:AUTO_OPENAPI_VSIX_PATH -Destination $tmpVsix -Force
  } else {
    Write-Host '-> Descargando última versión de auto-openapi-vscode.vsix...' -ForegroundColor Cyan
    try {
      $ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
      Download-File -Uri "$PagesVsixUrl?t=$ts" -OutFile $tmpVsix
    } catch {
      Write-Host '-> Reintentando desde GitHub Releases...' -ForegroundColor Yellow
      Download-File -Uri $ReleaseVsixUrl -OutFile $tmpVsix
    }
  }

  # Validar firma ZIP/VSIX (PK = 0x50 0x4B)
  $bytes = [System.IO.File]::ReadAllBytes($tmpVsix)
  if ($bytes.Length -lt 1024 -or $bytes[0] -ne 0x50 -or $bytes[1] -ne 0x4B) {
    throw 'El archivo descargado no parece un .vsix válido.'
  }

  foreach ($target in $targetProfiles) {
    if ($target -eq '__DEFAULT__') {
      Write-Host "-> Instalando $ExtensionId (perfil Default)..." -ForegroundColor Cyan
      & $editorBin --install-extension $tmpVsix --force
      if ($LASTEXITCODE -ne 0) {
        throw "Falló la instalación en perfil Default con código de salida $LASTEXITCODE."
      }
      Write-Host "OK: Extensión $ExtensionId instalada correctamente (perfil Default)." -ForegroundColor Green
    } else {
      Write-Host "-> Instalando $ExtensionId (perfil '$target')..." -ForegroundColor Cyan
      & $editorBin --profile $target --install-extension $tmpVsix --force
      if ($LASTEXITCODE -ne 0) {
        throw "Falló la instalación en perfil '$target' con código de salida $LASTEXITCODE."
      }
      Write-Host "OK: Extensión $ExtensionId instalada correctamente (perfil '$target')." -ForegroundColor Green
    }
  }

  Write-Host '    Si tienes el editor abierto, ejecuta: Developer: Reload Window'
} finally {
  if (Test-Path -LiteralPath $tmpVsix) {
    Remove-Item -LiteralPath $tmpVsix -Force -ErrorAction SilentlyContinue
  }
}
