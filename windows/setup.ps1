# Installs the Crew helper for the current user. No admin rights, no downloads.
#   1. Check Node 20+ is installed.
#   2. Ask for the pairing link from the Mac (first time only).
#   3. Copy the helper to %LOCALAPPDATA%\Crew, optionally add a hidden Startup entry, start it.
# Pair again:  .\setup.ps1 --pair
$node = Join-Path $PSScriptRoot 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
}
if (-not $node) { Write-Host 'Node 20 or newer is needed: https://nodejs.org'; exit 1 }
& $node (Join-Path $PSScriptRoot 'install.mjs') @args
