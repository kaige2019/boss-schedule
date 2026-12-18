"use strict";

const path = require("path");
const express = require("express");
const { pool, initDb } = require("./db");
const { auth } = require("./auth");

const PORT = Number(process.env.APP_PORT || 8080);
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const CATEGORIES = ["meeting", "travel", "reception", "personal", "other"];
const STATUSES = ["pending", "confirmed", "done", "canceled"];
const PRIORITIES = ["high", "normal", "low"];

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true);
app.use(express.json({ limit: "1mb" }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------------------------------------------------------------- helpers */

function text(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

function oneOf(value, allowed, fallback) {
  const v = String(value || "").trim();
  return allowed.includes(v) ? v : fallback;
}

function toDate(value, field) {
  if (value === undefined || value === null || value === "") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    const err = new Error(`${field} 不是合法时间`);
    err.status = 400;
    throw err;
  }
  return d;
}

function toBossId(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

function mapRow(row) {
  return {
    id: Number(row.id),
    boss_id: row.boss_id == null ? null : Number(row.boss_id),
    boss_name: row.boss_name || "",
    boss_color: row.boss_color || "",
    title: row.title,
    category: row.category,
    status: row.status,
    priority: row.priority,
    all_day: row.all_day,
    start_at: row.start_at,
    end_at: row.end_at,
    place: row.place,
    attendees: row.attendees,
    note: row.note,
    created_by: row.created_by,
    updated_at: row.updated_at,
  };
}

const SELECT_BASE = `
  SELECT s.*, b.name AS boss_name, b.color AS boss_color
  FROM schedules s
  LEFT JOIN bosses b ON b.id = s.boss_id
`;

/* ------------------------------------------------------------------ routes */

app.get(["/api/health", "/healthz"], wrap(async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, version: process.env.APP_VERSION || "", db: "up" });
  } catch (err) {
    res.status(503).json({ ok: false, db: "down", message: err.message });
  }
}));

app.use("/api", auth);

app.get("/api/me", wrap(async (req, res) => {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM bosses");
  res.json({ user: req.user, boss_count: rows[0].n, version: process.env.APP_VERSION || "" });
}));

/* bosses */
app.get("/api/bosses", wrap(async (req, res) => {
  const { rows } = await pool.query("SELECT * FROM bosses ORDER BY sort, id");
  res.json(rows.map((r) => ({ id: Number(r.id), name: r.name, title: r.title, color: r.color })));
}));

app.post("/api/bosses", wrap(async (req, res) => {
  const name = text(req.body && req.body.name, 40);
  if (!name) return res.status(400).json({ error: "invalid", message: "请填写称呼" });
  const { rows } = await pool.query(
    "INSERT INTO bosses (name, title, color, sort) VALUES ($1,$2,$3,COALESCE((SELECT max(sort)+1 FROM bosses),0)) RETURNING *",
    [name, text(req.body.title, 40), text(req.body.color, 20) || "#4a63e7"]
  );
  res.status(201).json({ id: Number(rows[0].id), name: rows[0].name, title: rows[0].title, color: rows[0].color });
}));

app.patch("/api/bosses/:id", wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid", message: "id 不合法" });
  const { rows } = await pool.query(
    `UPDATE bosses SET
       name  = COALESCE($2, name),
       title = COALESCE($3, title),
       color = COALESCE($4, color)
     WHERE id = $1 RETURNING *`,
    [
      id,
      req.body && req.body.name !== undefined ? text(req.body.name, 40) : null,
      req.body && req.body.title !== undefined ? text(req.body.title, 40) : null,
      req.body && req.body.color !== undefined ? text(req.body.color, 20) : null,
    ]
  );
  if (!rows.length) return res.status(404).json({ error: "not_found", message: "对象不存在" });
  res.json({ id: Number(rows[0].id), name: rows[0].name, title: rows[0].title, color: rows[0].color });
}));

app.delete("/api/bosses/:id", wrap(async (req, res) => {
  const id = Number(req.params.id);
  await pool.query("DELETE FROM bosses WHERE id = $1", [id]);
  res.json({ ok: true });
}));

/* schedules */
app.get("/api/schedules", wrap(async (req, res) => {
  const params = [];
  const where = [];

  const from = toDate(req.query.from, "from");
  const to = toDate(req.query.to, "to");
  if (from) {
    params.push(from);
    where.push(`COALESCE(s.end_at, s.start_at + interval '30 minutes') > $${params.length}`);
  }
  if (to) {
    params.push(to);
    where.push(`s.start_at < $${params.length}`);
  }

  const bossId = toBossId(req.query.boss_id);
  if (bossId) {
    params.push(bossId);
    where.push(`s.boss_id = $${params.length}`);
  }

  const status = oneOf(req.query.status, STATUSES, "");
  if (status) {
    params.push(status);
    where.push(`s.status = $${params.length}`);
  }

  const q = text(req.query.q, 60);
  if (q) {
    params.push(`%${q}%`);
    where.push(`(s.title ILIKE $${params.length} OR s.place ILIKE $${params.length} OR s.attendees ILIKE $${params.length} OR s.note ILIKE $${params.length})`);
  }

  const limit = Math.min(Math.max(Number(req.query.limit) || 800, 1), 2000);
  const sql = `${SELECT_BASE}
    ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY s.start_at ASC, s.id ASC
    LIMIT ${limit}`;

  const { rows } = await pool.query(sql, params);
  res.json(rows.map(mapRow));
}));

app.get("/api/schedules/:id", wrap(async (req, res) => {
  const { rows } = await pool.query(`${SELECT_BASE} WHERE s.id = $1`, [Number(req.params.id)]);
  if (!rows.length) return res.status(404).json({ error: "not_found", message: "日程不存在" });
  res.json(mapRow(rows[0]));
}));

function readPayload(body) {
  const data = body || {};
  const title = text(data.title, 120);
  const startAt = toDate(data.start_at, "开始时间");
  const endAt = toDate(data.end_at, "结束时间");
  if (endAt && startAt && endAt.getTime() < startAt.getTime()) {
    const err = new Error("结束时间不能早于开始时间");
    err.status = 400;
    throw err;
  }
  return {
    title,
    boss_id: toBossId(data.boss_id),
    category: oneOf(data.category, CATEGORIES, "meeting"),
    status: oneOf(data.status, STATUSES, "confirmed"),
    priority: oneOf(data.priority, PRIORITIES, "normal"),
    all_day: Boolean(data.all_day),
    start_at: startAt,
    end_at: endAt,
    place: text(data.place, 120),
    attendees: text(data.attendees, 200),
    note: text(data.note, 1000),
  };
}

app.post("/api/schedules", wrap(async (req, res) => {
  const p = readPayload(req.body);
  if (!p.title) return res.status(400).json({ error: "invalid", message: "请填写日程标题" });
  if (!p.start_at) return res.status(400).json({ error: "invalid", message: "请选择日期" });
  // 界面里已经不再有“对象”这个概念，没传就归到默认对象（老板）名下
  if (!p.boss_id) {
    const { rows: bs } = await pool.query("SELECT id FROM bosses ORDER BY sort, id LIMIT 1");
    if (bs.length) p.boss_id = Number(bs[0].id);
  }
  const { rows } = await pool.query(
    `INSERT INTO schedules
      (boss_id, title, category, status, priority, all_day, start_at, end_at, place, attendees, note, created_by, created_by_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [
      p.boss_id, p.title, p.category, p.status, p.priority, p.all_day,
      p.start_at, p.end_at, p.place, p.attendees, p.note,
      String(text((req.body || {}).created_by, 40) || (req.user && req.user.name) || ""),
      String((req.user && req.user.id) || ""),
    ]
  );
  const { rows: created } = await pool.query(`${SELECT_BASE} WHERE s.id = $1`, [rows[0].id]);
  res.status(201).json(mapRow(created[0]));
}));

app.patch("/api/schedules/:id", wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid", message: "id 不合法" });
  const { rows: existing } = await pool.query("SELECT * FROM schedules WHERE id = $1", [id]);
  if (!existing.length) return res.status(404).json({ error: "not_found", message: "日程不存在" });

  const cur = existing[0];
  const merged = { ...cur, ...(req.body || {}) };
  const p = readPayload(merged);
  if (!p.title) return res.status(400).json({ error: "invalid", message: "请填写日程标题" });

  await pool.query(
    `UPDATE schedules SET
       boss_id = $2, title = $3, category = $4, status = $5, priority = $6, all_day = $7,
       start_at = $8, end_at = $9, place = $10, attendees = $11, note = $12, updated_at = now()
     WHERE id = $1`,
    [id, p.boss_id, p.title, p.category, p.status, p.priority, p.all_day,
      p.start_at, p.end_at, p.place, p.attendees, p.note]
  );
  const { rows } = await pool.query(`${SELECT_BASE} WHERE s.id = $1`, [id]);
  res.json(mapRow(rows[0]));
}));

app.delete("/api/schedules/:id", wrap(async (req, res) => {
  const id = Number(req.params.id);
  await pool.query("DELETE FROM schedules WHERE id = $1", [id]);
  res.json({ ok: true });
}));

/* ICS 导出：直接拖进手机日历或订阅 */
function icsText(value) {
  return String(value == null ? "" : value)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function icsStamp(date) {
  return new Date(date).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

app.get("/api/export.ics", wrap(async (req, res) => {
  const params = [];
  const where = [];
  const from = toDate(req.query.from, "from");
  const to = toDate(req.query.to, "to");
  if (from) {
    params.push(from);
    where.push(`s.start_at >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    where.push(`s.start_at < $${params.length}`);
  }
  const bossId = toBossId(req.query.boss_id);
  if (bossId) {
    params.push(bossId);
    where.push(`s.boss_id = $${params.length}`);
  }

  const { rows } = await pool.query(
    `${SELECT_BASE} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY s.start_at ASC LIMIT 2000`,
    params
  );

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//DooTask//Boss Schedule//CN",
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:老板日程",
  ];
  for (const row of rows) {
    const start = new Date(row.start_at);
    const end = row.end_at ? new Date(row.end_at) : new Date(start.getTime() + 30 * 60000);
    const descParts = [];
    if (row.boss_name) descParts.push(`对象：${row.boss_name}`);
    if (row.attendees) descParts.push(`参与人：${row.attendees}`);
    if (row.note) descParts.push(row.note);
    lines.push(
      "BEGIN:VEVENT",
      `UID:boss-schedule-${row.id}@dootask`,
      `DTSTAMP:${icsStamp(new Date())}`,
      `DTSTART:${icsStamp(start)}`,
      `DTEND:${icsStamp(end)}`,
      `SUMMARY:${icsText(row.title)}`,
      `LOCATION:${icsText(row.place)}`,
      `DESCRIPTION:${icsText(descParts.join("\n"))}`,
      `STATUS:${row.status === "canceled" ? "CANCELLED" : row.status === "pending" ? "TENTATIVE" : "CONFIRMED"}`,
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");

  const name = encodeURIComponent("老板日程.ics");
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="boss-schedule.ics"; filename*=UTF-8''${name}`);
  res.send(lines.join("\r\n"));
}));

/* ------------------------------------------------------------------ static */

app.use(express.static(PUBLIC_DIR, { index: "index.html", etag: true, maxAge: 0, lastModified: true }));
app.get(/^\/(?!api\/).*/, (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

/* ------------------------------------------------------------------ errors */

app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error("[api]", err);
  res.status(status).json({ error: status >= 500 ? "server_error" : "invalid", message: err.message || "出错了" });
});

/* -------------------------------------------------------------------- boot */

initDb()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`[boss-schedule] listening on ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("[boss-schedule] startup failed:", err.message);
    process.exit(1);
  });

module.exports = app;
