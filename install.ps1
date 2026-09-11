$ErrorActionPreference = "Stop"
$downloadBase = if ($env:PINCODE_DOWNLOAD_BASE) { $env:PINCODE_DOWNLOAD_BASE } else { "https://ai.pinstudio.ch/api/pincode/download" }
$installDirectory = if ($env:PINCODE_INSTALL_DIR) { $env:PINCODE_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "PinCode" }
$asset = "pincode-windows-x64.zip"
$temporary = Join-Path ([IO.Path]::GetTempPath()) ("pincode-" + [guid]::NewGuid().ToString("N"))
$resolvedInstall = [IO.Path]::GetFullPath($installDirectory).TrimEnd("\")
$unsafeDirectories = @(
  [IO.Path]::GetPathRoot($resolvedInstall).TrimEnd("\"),
  [IO.Path]::GetFullPath($HOME).TrimEnd("\"),
  [IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd("\")
)
if (-not $resolvedInstall -or $unsafeDirectories -contains $resolvedInstall) {
  throw "Dossier d'installation non sûr."
}

try {
  New-Item -ItemType Directory -Path $temporary | Out-Null
  $archive = Join-Path $temporary $asset
  $sums = Join-Path $temporary "SHA256SUMS"
  Write-Host "Téléchargement de PinCode…"
  Invoke-WebRequest "$downloadBase/$asset" -OutFile $archive
  Invoke-WebRequest "$downloadBase/SHA256SUMS" -OutFile $sums
  $line = Get-Content $sums | Where-Object { $_ -match "\s+$([regex]::Escape($asset))$" } | Select-Object -First 1
  if (-not $line) { throw "Empreinte de sécurité absente pour $asset." }
  $expected = ($line -split "\s+")[0].ToLowerInvariant()
  $actual = (Get-FileHash -Algorithm SHA256 $archive).Hash.ToLowerInvariant()
  if ($actual -ne $expected) { throw "Le téléchargement est corrompu ou non authentique." }

  $next = "$installDirectory.new"
  $previous = "$installDirectory.old"
  Remove-Item -LiteralPath $next -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $previous -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive -LiteralPath $archive -DestinationPath $next
  if (Test-Path $installDirectory) { Move-Item -LiteralPath $installDirectory -Destination $previous }
  try {
    Move-Item -LiteralPath $next -Destination $installDirectory
    Remove-Item -LiteralPath $previous -Recurse -Force -ErrorAction SilentlyContinue
  } catch {
    if (Test-Path $previous) { Move-Item -LiteralPath $previous -Destination $installDirectory }
    throw
  }

  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $parts = @($userPath -split ";" | Where-Object { $_ })
  $normalizedParts = @($parts | ForEach-Object { $_.TrimEnd("\") })
  if ($normalizedParts -notcontains $installDirectory.TrimEnd("\")) {
    [Environment]::SetEnvironmentVariable("Path", (($parts + $installDirectory) -join ";"), "User")
  }
  Write-Host "PinCode est installé. Ouvrez un nouveau terminal puis lancez : pincode login"
} finally {
  Remove-Item -LiteralPath $temporary -Recurse -Force -ErrorAction SilentlyContinue
}
