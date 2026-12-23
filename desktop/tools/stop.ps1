param([string]$Path = '', [int]$KillOrphans = 1)
$ErrorActionPreference = 'SilentlyContinue'
$a = $null
try { $a = New-Object -ComObject PowerPoint.Application } catch { exit 0 }

# 1) 退出放映
try { if ($a.SlideShowWindows.Count -ge 1) { $a.SlideShowWindows.Item(1).View.Exit() } } catch {}
Start-Sleep -Milliseconds 400

# 2) 只关我们自己打开的那份
try {
  for ($i = $a.Presentations.Count; $i -ge 1; $i--) {
    $p = $a.Presentations.Item($i)
    if (-not $Path -or $p.FullName -eq $Path) { $p.Close() }
  }
} catch {}

# 3) 没有打开的文稿了才退出 PowerPoint（不影响用户自己的文档）
Start-Sleep -Milliseconds 300
try { if ($a.Presentations.Count -eq 0) { $a.Quit() } } catch {}

# 4) 只有「真正结束放映」时才清残留；启动新放映前的预清理必须跳过，
#    否则会把刚要起来的放映进程杀掉
if ($KillOrphans -eq 1) {
  Start-Sleep -Milliseconds 1200
  try {
    $left = Get-Process -Name 'POWERPNT' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -eq 0 }
    foreach ($p in $left) { try { $p.Kill() } catch {} }
  } catch {}
}

Write-Output "STOPPED"
