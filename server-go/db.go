package main

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

type App struct {
	DB        *sql.DB
	Port      int
	Version   string
	DBFile    string
	PublicDir string
	StartedAt time.Time
}

const schema = `
CREATE TABLE IF NOT EXISTS bosses (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  color      TEXT NOT NULL DEFAULT '#4a63e7',
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schedules (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  boss_id       INTEGER REFERENCES bosses(id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'meeting',
  status        TEXT NOT NULL DEFAULT 'confirmed',
  priority      TEXT NOT NULL DEFAULT 'normal',
  all_day       INTEGER NOT NULL DEFAULT 0,
  start_at      TEXT NOT NULL,
  end_at        TEXT,
  place         TEXT NOT NULL DEFAULT '',
  attendees     TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  created_by    TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS schedules_start_at_idx ON schedules (start_at);
CREATE INDEX IF NOT EXISTS schedules_boss_idx ON schedules (boss_id);

CREATE TABLE IF NOT EXISTS op_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id INTEGER,
  action      TEXT NOT NULL,
  actor       TEXT NOT NULL DEFAULT '',
  title       TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS op_logs_created_idx ON op_logs (created_at);

CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT NOT NULL UNIQUE,
  pass_hash  TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`

// OpenDB 打开（必要时创建）数据库，建表，保证默认对象存在
func OpenDB(path string) (*sql.DB, error) {
	dir := filepath.Dir(path)
	if dir != "" {
		_ = os.MkdirAll(dir, 0o755)
	}
	created := false
	if _, err := os.Stat(path); err != nil {
		created = true
	}
	dsn := path + "?_pragma=journal_mode(DELETE)&_pragma=synchronous(FULL)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	if created {
		fmt.Println("[db] 新建数据库文件:", path)
	}
	return db, nil
}

// Bootstrap 补齐默认数据与默认账号
func (a *App) Bootstrap() error {
	var n int
	if err := a.DB.QueryRow("SELECT count(*) FROM bosses").Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		if _, err := a.DB.Exec("INSERT INTO bosses (name, title, color, sort, created_at) VALUES (?,?,?,?,?)",
			"老板", "总经理", "#4a63e7", 0, nowIso()); err != nil {
			return err
		}
	}
	var users int
	if err := a.DB.QueryRow("SELECT count(*) FROM users").Scan(&users); err != nil {
		return err
	}
	if users == 0 {
		hash, err := hashPassword(DefaultPassword)
		if err != nil {
			return err
		}
		if _, err := a.DB.Exec("INSERT INTO users (username, pass_hash, created_at) VALUES (?,?,?)",
			DefaultUser, hash, nowIso()); err != nil {
			return err
		}
		fmt.Printf("[db] 已创建默认账号：%s / %s（登录后请在设置里修改）\n", DefaultUser, DefaultPassword)
	}
	_, _ = a.DB.Exec("DELETE FROM sessions WHERE expires_at < ?", nowIso())
	fmt.Println("[db] SQLite 就绪:", a.DBFile)
	return nil
}

func nowIso() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

// isoOf 把时间统一成 JS 的 toISOString 格式
func isoOf(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

// fmtLocal 2026-12-18 15:30（本机时区）
func fmtLocal(iso string) string {
	if strings.TrimSpace(iso) == "" {
		return ""
	}
	t, err := parseTime(iso)
	if err != nil {
		return iso
	}
	return t.In(time.Local).Format("2006-01-02 15:04")
}

func parseTime(v string) (time.Time, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return time.Time{}, errors.New("空时间")
	}
	layouts := []string{
		time.RFC3339Nano,
		"2006-01-02T15:04:05.000Z07:00",
		"2006-01-02T15:04:05Z07:00",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05",
		"2006-01-02 15:04",
		"2006-01-02",
	}
	for _, l := range layouts {
		if t, err := time.Parse(l, v); err == nil {
			return t, nil
		}
	}
	return time.Time{}, fmt.Errorf("不是合法时间：%s", v)
}

func (a *App) logOp(scheduleID *int64, action, actor, title, detail string) {
	var sid any
	if scheduleID != nil {
		sid = *scheduleID
	}
	_, err := a.DB.Exec("INSERT INTO op_logs (schedule_id, action, actor, title, detail, created_at) VALUES (?,?,?,?,?,?)",
		sid, action, actor, title, detail, nowIso())
	if err != nil {
		fmt.Println("[db] 写操作日志失败:", err)
	}
}
