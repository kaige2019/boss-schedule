"use strict";

const { Pool } = require("pg");

const pool = new Pool({
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || "boss_schedule",
  user: process.env.DB_USER || "boss",
  password: process.env.DB_PASSWORD || "boss",
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000,
});

pool.on("error", (err) => {
  console.error("[db] idle client error:", err.message);
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bosses (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  color      TEXT NOT NULL DEFAULT '#4a63e7',
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS schedules (
  id            BIGSERIAL PRIMARY KEY,
  boss_id       BIGINT REFERENCES bosses(id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'meeting',
  status        TEXT NOT NULL DEFAULT 'confirmed',
  priority      TEXT NOT NULL DEFAULT 'normal',
  all_day       BOOLEAN NOT NULL DEFAULT false,
  start_at      TIMESTAMPTZ NOT NULL,
  end_at        TIMESTAMPTZ,
  place         TEXT NOT NULL DEFAULT '',
  attendees     TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  created_by    TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS schedules_start_at_idx ON schedules (start_at);
CREATE INDEX IF NOT EXISTS schedules_boss_idx ON schedules (boss_id);
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function initDb() {
  const attempts = 40;
  for (let i = 1; i <= attempts; i++) {
    try {
      await pool.query("SELECT 1");
      await pool.query(SCHEMA);
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM bosses");
      if (rows[0].n === 0) {
        await pool.query(
          "INSERT INTO bosses (name, title, color, sort) VALUES ($1, $2, $3, $4)",
          ["老板", "总经理", "#4a63e7", 0]
        );
        console.log("[db] seeded default boss");
      }
      console.log("[db] ready");
      return;
    } catch (err) {
      console.warn(`[db] not ready (${i}/${attempts}): ${err.message}`);
      await sleep(2000);
    }
  }
  throw new Error("database is not reachable");
}

module.exports = { pool, initDb };
