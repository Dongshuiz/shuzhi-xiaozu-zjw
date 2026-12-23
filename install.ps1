# 八分钟 · 下载并启动
# 用法：双击 install.bat，或右键本文件 -> 使用 PowerShell 运行
param(
  [string]$Dest = ""
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repo = 'Dongshuiz/shuzhi-xiaozu-zjw'
$ua = 'bafen-installer'

if (Get-Process -Name '八分钟' -ErrorAction SilentlyContinue) {
  Write-Host '检测到「八分钟」正在运行，请先关掉它，再重新运行本脚本。' -ForegroundColor Yellow
  exit 1
}

Write-Host '正在检查最新版本…' -ForegroundColor Cyan
$rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers @{ 'User-Agent' = $ua }
$asset = $rel.assets | Where-Object { $_.name -like '*.zip' } | Select-Object -First 1
if (-not $asset) {
  Write-Host '没有找到可下载的压缩包。' -ForegroundColor Red
  exit 1
}

Write-Host ("最新版本：" + $rel.tag_name + "  " + $asset.name + "  " + [math]::Round($asset.size / 1MB, 1) + " MB")

$tmp = Join-Path $env:TEMP $asset.name
$url = $asset.browser_download_url
Write-Host ('正在下载到 ' + $tmp) -ForegroundColor Cyan
$curl = Get-Command curl.exe -ErrorAction SilentlyContinue
if ($curl) {
  # 断点续传 + 多次重试：GitHub 下载在国内网络下容易中途断开
  & $curl.Source -L --fail --retry 5 --retry-all-errors --retry-delay 3 -C - -o $tmp $url
  if ($LASTEXITCODE -ne 0) { throw ('下载失败，退出码 ' + $LASTEXITCODE) }
} else {
  $ProgressPreference = 'Continue'
  Invoke-WebRequest -Uri $url -Headers @{ 'User-Agent' = $ua } -OutFile $tmp
}

if (-not $Dest) { $Dest = [Environment]::GetFolderPath('Desktop') }
Write-Host ('正在解压到 ' + $Dest) -ForegroundColor Cyan
Expand-Archive -LiteralPath $tmp -DestinationPath $Dest -Force

$exe = Join-Path $Dest '八分钟\八分钟.exe'
if (Test-Path $exe) {
  Write-Host '启动「八分钟」…' -ForegroundColor Green
  Start-Process -FilePath $exe
} else {
  Write-Host ('解压完成，请到 ' + (Join-Path $Dest '八分钟') + ' 里双击 八分钟.exe') -ForegroundColor Green
}
