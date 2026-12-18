"use strict";

/**
 * 数据库层：本地 SQLite（Node 22 内置 node:sqlite，不装数据库、不编译任何东西）
 * 数据库文件默认落在程序根目录：boss-schedule.db（没有就自动创建）
 * 可用环境变量 DB_FILE 指定别的路径。
 */

const path = require("path");
const fs = require("fs");
const { DatabaseSync } = require("node:sqlite");

const DB_FILE = process.env.DB_FILE || path.join(__dirname, "..", "..", "boss-schedule.db");

let db = null;

const SCHEMA = `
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
`;

function open() {
  const dir = path.dirname(DB_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const created = !fs.existsSync(DB_FILE);
  db = new DatabaseSync(DB_FILE);
  // 单机自用：不用 WAL，保证直接复制 .db 文件就是完整备份
  db.exec("PRAGMA journal_mode = DELETE");
  db.exec("PRAGMA synchronous = FULL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  if (created) console.log("[db] 新建数据库文件:", DB_FILE);
  return db;
}

function getDb() {
  if (!db) open();
  return db;
}

function all(sql, params = []) {
  return getDb().prepare(sql).all(...params);
}

function get(sql, params = []) {
  return getDb().prepare(sql).get(...params);
}

function run(sql, params = []) {
  return getDb().prepare(sql).run(...params);
}

const nowIso = () => new Date().toISOString();

function initDb() {
  const conn = getDb();
  const n = Number(conn.prepare("SELECT count(*) AS n FROM bosses").get().n || 0);
  if (n === 0) {
    conn
      .prepare("INSERT INTO bosses (name, title, color, sort, created_at) VALUES (?, ?, ?, ?, ?)")
      .run("老板", "总经理", "#4a63e7", 0, nowIso());
    console.log("[db] 已创建默认对象：老板");
  }
  console.log("[db] SQLite 就绪:", DB_FILE);
  return DB_FILE;
}

function logOp({ schedule_id = null, action, actor = "", title = "", detail = "" }) {
  try {
    run(
      "INSERT INTO op_logs (schedule_id, action, actor, title, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [schedule_id == null ? null : Number(schedule_id), action, String(actor || ""), String(title || ""), String(detail || ""), nowIso()]
    );
  } catch (err) {
    console.warn("[db] 写操作日志失败:", err.message);
  }
}

module.exports = { DB_FILE, getDb, initDb, all, get, run, nowIso, logOp };
