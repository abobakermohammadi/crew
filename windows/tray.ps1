# Crew's icon by the clock: how many chats need you, and a note when one does or finishes, also with the
# window closed. Lines from the helper on stdin: {"count":2} or {"title":"...","text":"..."}. Nothing it
# reads is ever run.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$icon = New-Object System.Windows.Forms.NotifyIcon
$file = Join-Path $PSScriptRoot 'Crew.ico'
$icon.Icon = if (Test-Path $file) { New-Object System.Drawing.Icon $file } else { [System.Drawing.SystemIcons]::Application }
$icon.Text = 'Crew'
$icon.Visible = $true
$open = { [Console]::Out.WriteLine('open') ; [Console]::Out.Flush() }
$icon.add_MouseClick({ if ($_.Button -eq 'Left') { & $open } })
$icon.add_BalloonTipClicked($open)
$menu = New-Object System.Windows.Forms.ContextMenuStrip
[void]$menu.Items.Add('Open Crew', $null, $open)
$icon.ContextMenuStrip = $menu
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
$next = $in.ReadLineAsync()
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 500
$timer.add_Tick({
  while ($script:next.IsCompleted) {
    $line = $script:next.Result
    if ($null -eq $line) { [System.Windows.Forms.Application]::Exit(); return }
    try {
      $m = $line | ConvertFrom-Json
      if ($null -ne $m.count) { $icon.Text = if ($m.count -gt 0) { "Crew: $($m.count) need you" } else { 'Crew' } }
      if ($m.title) { $icon.ShowBalloonTip(8000, [string]$m.title, [string]$m.text, 'Info') }
    } catch {}
    $script:next = $in.ReadLineAsync()
  }
})
$timer.Start()
[System.Windows.Forms.Application]::Run()
$icon.Visible = $false
