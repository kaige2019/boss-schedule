# 老板日程（boss-schedule）

老板一人用的日程/万年历工具。Windows 本地版跑在 `http://127.0.0.1:18888`，另有一套 DooTask 应用版本供团队部署。

## 这个仓库放什么

- `app/` —— 前端文件（index.html、app.css、app.js、农历库）
- `server/` —— 后端（Express + PostgreSQL）
- `launcher.ps1` —— 本地版启停脚本
- `老板日程面板.exe` —— 桌面管理面板（启动/停止/备份/设置/升级）
- `version.json` —— 当前版本号与更新说明，管理面板靠它判断有没有新版本
- `manifest.json` —— 升级时替换哪些文件、对应本地哪个位置

## 本地版目录结构

```
老板日程-本地版\
  老板日程面板.exe      ← 点这个管理
  启动.vbs / 停止.vbs
  设为开机自启.vbs / 取消开机自启.vbs
  打开日志.vbs
  launcher.ps1
  版本.txt
  使用说明.txt
  app\                  程序本体（node）
  tools\ensure-db.js    建库脚本
  logs\                 日志
  备份\                 数据库备份与升级前文件
```

## 依赖

- Node.js 20+
- PostgreSQL 14+（默认库 `boss_schedule_local`，账号 postgres/postgres）
- .NET Desktop Runtime 8/11（跑管理面板）

## 管理面板

双击 `老板日程面板.exe`：

- 服务：启动 / 停止 / 重启 / 打开网页 / 打开日志，实时显示运行状态与数据库状态
- 数据库备份：一键 `pg_dump` 到 `备份\boss_schedule_<时间>.sql`，可从列表恢复
- 设置：端口、数据库连接、开机自启（写回 launcher.ps1）
- 升级：检查本仓库最新版本，自动下载替换文件、备份旧文件并重启

## 发布新版本

1. 改完代码，更新 `version.json`（`version` 与 `notes`）
2. 更新 `manifest.json`（如果有新增/改名的文件）
3. 覆盖 `app/`、`server/` 里对应的文件并推送
4. 客户端点「检查更新」即可升级

管理面板也可以从 GitHub Release 读取版本：打了 Release（tag 形如 `v1.11.0`）就优先用 Release 的版本号和说明。
