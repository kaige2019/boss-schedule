# 老板日程 · 本地后台运行（Windows）
# 全程无窗口：只起一个隐藏的 node 进程，日志写进 logs\
param(
  [ValidateSet('start', 'stop', 'restart', 'status', 'backup', 'autostart-on', 'autostart-off')]
  [string]$Action = 'start'
)

$ErrorActionPreference = 'Stop'
$Root       = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir     = Join-Path $Root 'app'
$LogDir     = Join-Path $Root 'logs'
$PidFile    = Join-Path $LogDir 'server.pid'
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

function Get-NodePath {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { $cmd = Get-Command node -ErrorAction SilentlyContinue }
  if (-not $cmd) { throw '没找到 node，请先安装 Node.js 22+ 并确保在 PATH 里' }
  return $cmd.Source
}

function Get-RunningPid {
  if (-not (Test-Path $PidFile)) { return 0 }
  $raw = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  $procId = 0
  if (-not [int]::TryParse("$raw", [ref]$procId)) { return 0 }
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { return $procId }
  return 0
}

function Test-Health {
  for ($i = 0; $i -lt 45; $i++) {
    try {
      $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2 -UseBasicParsing
      if ($r.StatusCode -eq 200) { return $true }
    } catch { }
    Start-Sleep -Milliseconds 700
  }
  return $false
}

function Ensure-Deps {
  if (Test-Path (Join-Path $AppDir 'node_modules\express')) { return }
  Write-Log '首次运行：安装依赖（约 1 分钟）'
  $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue)
  if (-not $npm) { $npm = Get-Command npm -ErrorAction SilentlyContinue }
  if (-not $npm) { throw '没找到 npm，请先安装 Node.js' }
  $p = Start-Process -FilePath $npm.Source `
    -ArgumentList 'install', '--omit=dev', '--silent', '--no-audit', '--no-fund' `
    -WorkingDirectory $AppDir -WindowStyle Hidden -Wait -PassThru `
    -RedirectStandardOutput (Join-Path $LogDir 'npm.log') `
    -RedirectStandardError (Join-Path $LogDir 'npm.err.log')
  if ($p.ExitCode -ne 0) { throw '安装依赖失败，看 logs\npm.err.log' }
}

function Ensure-Db {
  # SQLite：库文件不存在时由程序自动创建，这里只做一次预生成，出错不阻塞启动
  $node = Get-NodePath
  $env:DB_FILE = $DbPath
  $script = Join-Path $Root 'tools\ensure-db.js'
  if (-not (Test-Path $script)) { return }
  $p = Start-Process -FilePath $node -ArgumentList "`"$script`"" `
    -WorkingDirectory $Root -WindowStyle Hidden -Wait -PassThru `
    -RedirectStandardOutput (Join-Path $LogDir 'db.log') `
    -RedirectStandardError (Join-Path $LogDir 'db.err.log')
  if ($p.ExitCode -ne 0) { Write-Log "预生成数据库失败（不影响启动，程序会自己建）：看 logs\db.err.log" }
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
  $running = Get-RunningPid
  if ($running -gt 0) {
    Write-Log "已在运行，PID=$running"
    if (-not (Test-TodayBackedUp)) { Invoke-Backup }
    return
  }

  $node = Get-NodePath
  Ensure-Deps
  Ensure-Db

  $env:APP_PORT = "$Port"
  $env:DB_FILE = $DbPath
  $env:TZ = 'Asia/Shanghai'
  $env:LOCAL_OPEN = '1'          # 本地单机：跳过 DooTask 令牌校验
  $env:NODE_ENV = 'production'
  $verFile = Join-Path $Root '版本.txt'
  if (Test-Path $verFile) { $env:APP_VERSION = (Get-Content $verFile -Raw).Trim() }

  $p = Start-Process -FilePath $node -ArgumentList 'src/index.js' `
    -WorkingDirectory $AppDir -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog

  Set-Content -Path $PidFile -Value "$($p.Id)" -Encoding ASCII

  if (Test-Health) {
    Write-Log "启动成功，PID=$($p.Id)，http://127.0.0.1:$Port/"
    if (-not (Test-TodayBackedUp)) { Invoke-Backup }
  } else {
    Write-Log '启动后健康检查没通过，看 logs\server.err.log'
    Stop-App
    throw '服务没起来，看 logs\server.err.log'
  }
}

function Stop-App {
  $procId = Get-RunningPid
  if ($procId -eq 0) { Write-Log '当前没有在跑'; Remove-Item $PidFile -ErrorAction SilentlyContinue; return }
  Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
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
    'restart'      { Stop-App; Start-Sleep -Milliseconds 500; Start-App }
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
  Write-Log "错误：$($_.Exception.Message)"
  exit 1
}
