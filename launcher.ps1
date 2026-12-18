# 老板日程 · 本地后台运行（Windows / Go 引擎）
# 全程无窗口：只起一个隐藏的 boss-schedule.exe，日志写进 logs\
# 退出码：0 正常（或已在运行）  1 启动失败  2 端口被别的程序占用
param(
  [ValidateSet('start', 'stop', 'restart', 'status', 'backup', 'autostart-on', 'autostart-off')]
  [string]$Action = 'start'
)

$ErrorActionPreference = 'Stop'
$Root       = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir     = Join-Path $Root 'app'
$ExePath    = Join-Path $AppDir 'boss-schedule.exe'
$LogDir     = Join-Path $Root 'logs'
$PidFile    = Join-Path $LogDir 'server.pid'
$BusyFile   = Join-Path $LogDir 'port_busy.txt'
$OutLog     = Join-Path $LogDir 'server.log'
$ErrLog     = Join-Path $LogDir 'server.err.log'
$LauncherLog = Join-Path $LogDir 'launcher.log'

# ── 连接配置：面板会读写这几行，格式别乱改 ────────────────
$Port     = 18888
$DbFile   = 'boss-schedule.db'
$BackupAt = '02:30'
# ──────────────────────────────────────────────────────

$BackupDir = Join-Path $Root '备份'
$DbPath    = Join-Path $Root $DbFile

if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory $LogDir | Out-Null }
if (-not (Test-Path $BackupDir)) { New-Item -ItemType Directory $BackupDir | Out-Null }

function Write-Log([string]$msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $LauncherLog -Value $line -Encoding UTF8
}

function Get-RunningPid {
  if (-not (Test-Path $PidFile)) { return 0 }
  $raw = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  $procId = 0
  if (-not [int]::TryParse("$raw", [ref]$procId)) { return 0 }
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'boss-schedule') { return $procId }
  return 0
}

# 端口上是不是我们自己（health 能用就算）
function Test-OurHealth {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2 -UseBasicParsing
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

# 谁在监听这个端口
function Get-PortOwner {
  $conn = $null
  try {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
      Select-Object -First 1
  } catch { }
  if (-not $conn) { return $null }
  $p = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
  return [pscustomobject]@{
    Pid  = [int]$conn.OwningProcess
    Name = if ($p) { $p.ProcessName } else { '' }
    Path = if ($p -and $p.Path) { $p.Path } else { '' }
  }
}

function Write-PortBusy($owner) {
  $data = [ordered]@{
    ok      = $false
    self    = $false
    port    = $Port
    pid     = if ($owner) { $owner.Pid } else { 0 }
    name    = if ($owner) { $owner.Name } else { '' }
    path    = if ($owner) { $owner.Path } else { '' }
    message = "端口 $Port 已被 $(if ($owner -and $owner.Name) { $owner.Name } else { '其他程序' }) 占用"
    time    = (Get-Date).ToString('o')
  }
  ($data | ConvertTo-Json -Depth 4) | Set-Content -Path $BusyFile -Encoding UTF8
}

function Invoke-Backup {
  if (-not (Test-Path $DbPath)) { Write-Log '还没有数据库文件，跳过备份'; return }
  $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
  $dst = Join-Path $BackupDir "boss-schedule_$stamp.db"
  Copy-Item $DbPath $dst -Force
  $size = [math]::Round((Get-Item $dst).Length / 1KB, 1)
  Write-Log "已备份数据库 $dst ($size KB)"
}

function Test-TodayBackedUp {
  $today = Get-Date -Format 'yyyyMMdd'
  $hit = Get-ChildItem $BackupDir -Filter "boss-schedule_$today*.db" -ErrorAction SilentlyContinue
  return [bool]$hit
}

function Start-App {
  # 1) 已经在跑：不重复启动
  $running = Get-RunningPid
  if ($running -gt 0) {
    Write-Log "已在运行，PID=$running（不重复启动）"
    if (-not (Test-TodayBackedUp)) { Invoke-Backup }
    return
  }

  # 2) pid 文件丢了但服务活着
  $owner = Get-PortOwner
  if ($owner -and (Test-OurHealth)) {
    Set-Content -Path $PidFile -Value "$($owner.Pid)" -Encoding ASCII
    Write-Log "端口 $Port 上已有本程序在跑，PID=$($owner.Pid)（不重复启动）"
    return
  }

  # 3) 端口被别的程序占用：写提示文件 + 退出码 2，面板会弹窗处理
  if ($owner) {
    Write-PortBusy $owner
    Write-Log "端口 $Port 被占用：$($owner.Name) (PID $($owner.Pid)) $($owner.Path)"
    throw "PORT_BUSY"
  }

  if (-not (Test-Path $ExePath)) { throw "找不到 $ExePath，安装包不完整" }
  Remove-Item $BusyFile -ErrorAction SilentlyContinue

  $env:APP_PORT = "$Port"
  $env:DB_FILE = $DbPath
  $env:TZ = 'Asia/Shanghai'
  $verFile = Join-Path $Root '版本.txt'
  if (Test-Path $verFile) { $env:APP_VERSION = (Get-Content $verFile -Raw).Trim() }

  $p = Start-Process -FilePath $ExePath -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog

  Set-Content -Path $PidFile -Value "$($p.Id)" -Encoding ASCII

  # 等它起来
  $up = $false
  for ($i = 0; $i -lt 40; $i++) {
    if ($p.HasExited) { break }
    if (Test-OurHealth) { $up = $true; break }
    Start-Sleep -Milliseconds 400
  }

  if ($up) {
    Write-Log "启动成功，PID=$($p.Id)，http://127.0.0.1:$Port/"
    Remove-Item $BusyFile -ErrorAction SilentlyContinue
    if (-not (Test-TodayBackedUp)) { Invoke-Backup }
    return
  }

  if (Test-Path $BusyFile) {
    Write-Log '启动失败：端口被占用（见 logs\port_busy.txt）'
    throw "PORT_BUSY"
  }
  $code = if ($p.HasExited) { $p.ExitCode } else { 'still-running' }
  Write-Log "启动失败，exit=$code，看 logs\server.err.log"
  if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item $PidFile -ErrorAction SilentlyContinue
  throw "服务没起来（exit=$code），看 logs\server.err.log"
}

function Stop-App {
  $procId = Get-RunningPid
  if ($procId -eq 0) { Write-Log '当前没有在跑'; Remove-Item $PidFile -ErrorAction SilentlyContinue; return }
  Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Process -Id $procId -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 200
  }
  Remove-Item $PidFile -ErrorAction SilentlyContinue
  Write-Log "已停止，PID=$procId"
}

function Set-Autostart([bool]$on) {
  $startup = [Environment]::GetFolderPath('Startup')
  $lnk = Join-Path $startup '老板日程.lnk'
  if ($on) {
    $sh = New-Object -ComObject WScript.Shell
    $sc = $sh.CreateShortcut($lnk)
    $sc.TargetPath = Join-Path $Root '启动.vbs'
    $sc.WorkingDirectory = $Root
    $sc.WindowStyle = 7
    $sc.Description = '老板日程（后台运行）'
    $sc.Save()
    Write-Log '已设为开机自启'
  } else {
    if (Test-Path $lnk) { Remove-Item $lnk -Force }
    Write-Log '已取消开机自启'
  }
}

try {
  switch ($Action) {
    'start'        { Start-App }
    'stop'         { Stop-App }
    'restart'      { Stop-App; Start-Sleep -Milliseconds 600; Start-App }
    'backup'       { Invoke-Backup }
    'status'       {
      $procId = Get-RunningPid
      if ($procId -gt 0) { Write-Host "运行中 PID=$procId  http://127.0.0.1:$Port/" }
      else { Write-Host '没有在运行' }
    }
    'autostart-on' { Set-Autostart $true }
    'autostart-off' { Set-Autostart $false }
  }
} catch {
  if ($_.Exception.Message -like '*PORT_BUSY*') { exit 2 }
  Write-Log "错误：$($_.Exception.Message)"
  exit 1
}
