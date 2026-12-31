# Stops the Crew helper and removes what setup.ps1 put on this PC (files, pairing, Startup entry).
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host 'Node is needed to run the uninstaller.'; exit 1 }
& $node (Join-Path $PSScriptRoot 'install.mjs') --uninstall
