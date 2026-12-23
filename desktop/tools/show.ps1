param(
  [Parameter(Mandatory=$true)][string]$Path,
  [string]$ProgId = 'PowerPoint.Application'
)

$ErrorActionPreference = 'SilentlyContinue'
$logFile = Join-Path $env:TEMP 'bm_show.log'
function Log($m) { try { Add-Content -LiteralPath $logFile -Value ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $m) -Encoding UTF8 } catch {} }

$isPPT = ($ProgId -like 'PowerPoint*')
$procName = if ($isPPT) { 'POWERPNT' } else { 'wpp' }
Log ("START " + $ProgId + " path=" + $Path)

$app = $null
$pres = $null

if ($isPPT) {
  # ---------- PowerPoint：先建受控实例，再用 /S 放映 ----------
  $exe = $null
  foreach ($root in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
                      'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths')) {
    $k = Join-Path $root 'POWERPNT.EXE'
    if (Test-Path $k) {
      $v = (Get-ItemProperty $k).'(default)'
      if ($v -and (Test-Path $v)) { $exe = $v; break }
    }
  }
  if (-not $exe) { Write-Output "ERR:NOTFOUND:PowerPoint 没安装"; exit 2 }
  Log ("exe=" + $exe)

  try { $app = New-Object -ComObject 'PowerPoint.Application' } catch { Write-Output ("ERR:COM:" + $_.Exception.Message); exit 3 }
  try { $app.Visible = -1 } catch {}
  Start-Sleep -Milliseconds 700
  try { Start-Process -FilePath $exe -ArgumentList ('/S "' + $Path + '"') } catch { Write-Output ("ERR:RUN:" + $_.Exception.Message); exit 4 }

  $ok = $false
  for ($i = 0; $i -lt 60; $i++) {
    $n = 0
    try { $n = [int]$app.SlideShowWindows.Count } catch { $n = 0 }
    if ($n -ge 1) { $ok = $true; break }
    if (-not (Get-Process -Name $procName -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ok) {
    Write-Output "ERR:NOSHOW:幻灯片放映没有启动"
    try { $app.Quit() } catch {}
    exit 5
  }
} else {
  # ---------- WPS 演示：直接 COM 打开并放映 ----------
  $ok = $false
  for ($try = 0; $try -lt 3 -and -not $ok; $try++) {
    try {
      $app = New-Object -ComObject $ProgId
      try { $app.Visible = -1 } catch {}
      Start-Sleep -Milliseconds 600
      $pres = $app.Presentations.Open($Path, -1, 0, -1)
      Start-Sleep -Milliseconds 500
      try { $pres.SlideShowSettings.ShowType = 1 } catch {}
      $ran = $false
      for ($i = 0; $i -lt 12 -and -not $ran; $i++) {
        try { $pres.SlideShowSettings.Run(); $ran = $true } catch { Start-Sleep -Milliseconds 400 }
      }
      if ($ran) { $ok = $true }
    } catch { Log ("wps try " + $try + " err: " + $_.Exception.Message) }
    if (-not $ok) { Start-Sleep -Milliseconds 500 }
  }
  if (-not $ok) {
    Write-Output "ERR:NOSHOW:WPS 没能进入放映"
    try { if ($pres) { $pres.Close() } } catch {}
    try { if ($app) { $app.Quit() } } catch {}
    exit 5
  }
}
Log "show started"

# 报告放映窗口落在哪块屏
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Runtime.InteropServices;
public class ShowRect {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int L,T,R,B; }
  public static string Find(string part) {
    string res = "";
    EnumWindows((h,l)=>{ var t=new StringBuilder(256); GetWindowText(h,t,256); var s=t.ToString();
      if (s.Contains(part) && s.Contains("放映")) { RECT r; GetWindowRect(h, out r);
        res = r.L + "," + r.T + "," + (r.R-r.L) + "," + (r.B-r.T); return false; }
      return true; }, IntPtr.Zero);
    return res;
  }
}
"@ | Out-Null
$rect = [ShowRect]::Find($(if ($isPPT) { 'PowerPoint' } else { 'WPS' }))
if ($rect) { Write-Output ("RECT:" + $rect); Log ("rect=" + $rect) }

Write-Output "POS:1"

$last = 1
$fails = 0
$closed = 0
$sawShow = $false
$startedAt = Get-Date
while ($true) {
  if (-not (Get-Process -Name $procName -ErrorAction SilentlyContinue)) { Log "proc gone"; break }
  # 放映窗口被关掉（用户按 Esc）时，进程还在，但放映窗口数变成 0。
  # 必须「先确认开过放映」再连续 15 次读到 0（约 1.7 秒）才算结束，
  # 否则刚启动时的瞬时 0 会误判。
  $nw = -1
  try { $nw = [int]$app.SlideShowWindows.Count } catch { $nw = -1 }
  if ($nw -gt 0) {
    $sawShow = $true
    $closed = 0
  } elseif ($nw -eq 0 -and $sawShow) {
    $closed++
    if ($closed -ge 15) { Log "show closed by user"; break }
  } else {
    $closed = 0
  }
  $pos = -1
  try { $pos = [int]$app.SlideShowWindows.Item(1).View.CurrentShowPosition } catch { $pos = -1 }
  if ($pos -gt 0) {
    $fails = 0
    if ($pos -ne $last) { Write-Output ("POS:" + $pos); $last = $pos }
  } else {
    $fails++
    if ($fails -eq 8) {
      try { $app = [Runtime.InteropServices.Marshal]::GetActiveObject($ProgId); Log "reattach" } catch {}
    }
  }
  Start-Sleep -Milliseconds 110
}

Log "END"
Write-Output "END"
try { if ($app.SlideShowWindows.Count -ge 1) { $app.SlideShowWindows.Item(1).View.Exit() } } catch {}
Start-Sleep -Milliseconds 400
try { if ($pres) { $pres.Close() } } catch {}
try { if ($app.Presentations.Count -ge 1) { $app.Presentations.Item(1).Close() } } catch {}
try { $app.Quit() } catch {}
