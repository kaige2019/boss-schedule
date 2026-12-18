"use strict";

const path = require("path");
const express = require("express");
const { initDb, all, get, run, nowIso, logOp } = require("./db");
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
    all_day: Boolean(row.all_day),
    start_at: row.start_at,
    end_at: row.end_at,
    place: row.place,
    attendees: row.attendees,
    note: row.note,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const SELECT_BASE = `
  SELECT s.*, b.name AS boss_name, b.color AS boss_color
  FROM schedules s
  LEFT JOIN bosses b ON b.id = s.boss_id
`;

function actorOf(req, body) {
  return (
    text((body || {}).actor, 40) ||
    (req.user && req.user.name) ||
    ""
  );
}

function fmtLocal(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ------------------------------------------------------------------ routes */

app.get(["/api/health", "/healthz"], wrap((req, res) => {
  try {
    get("SELECT 1 AS ok");
    res.json({ ok: true, version: process.env.APP_VERSION || "", db: "up", engine: "sqlite" });
  } catch (err) {
    res.status(503).json({ ok: false, db: "down", message: err.message });
  }
}));

app.use("/api", auth);

app.get("/api/me", wrap((req, res) => {
  const n = Number(get("SELECT count(*) AS n FROM bosses").n || 0);
  res.json({ user: req.user, boss_count: n, version: process.env.APP_VERSION || "" });
}));

/* bosses */
app.get("/api/bosses", wrap((req, res) => {
  const rows = all("SELECT * FROM bosses ORDER BY sort, id");
  res.json(rows.map((r) => ({ id: Number(r.id), name: r.name, title: r.title, color: r.color })));
}));

app.post("/api/bosses", wrap((req, res) => {
  const name = text(req.body && req.body.name, 40);
  if (!name) return res.status(400).json({ error: "invalid", message: "请填写称呼" });
  const maxSort = Number(get("SELECT COALESCE(max(sort), -1) AS m FROM bosses").m || -1);
  const info = run(
    "INSERT INTO bosses (name, title, color, sort, created_at) VALUES (?, ?, ?, ?, ?)",
    [name, text(req.body.title, 40), text(req.body.color, 20) || "#4a63e7", maxSort + 1, nowIso()]
  );
  const row = get("SELECT * FROM bosses WHERE id = ?", [Number(info.lastInsertRowid)]);
  res.status(201).json({ id: Number(row.id), name: row.name, title: row.title, color: row.color });
}));

app.patch("/api/bosses/:id", wrap((req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid", message: "id 不合法" });
  const cur = get("SELECT * FROM bosses WHERE id = ?", [id]);
  if (!cur) return res.status(404).json({ error: "not_found", message: "对象不存在" });
  const b = req.body || {};
  run("UPDATE bosses SET name = ?, title = ?, color = ? WHERE id = ?", [
    b.name !== undefined ? text(b.name, 40) : cur.name,
    b.title !== undefined ? text(b.title, 40) : cur.title,
    b.color !== undefined ? text(b.color, 20) : cur.color,
    id,
  ]);
  const row = get("SELECT * FROM bosses WHERE id = ?", [id]);
  res.json({ id: Number(row.id), name: row.name, title: row.title, color: row.color });
}));

app.delete("/api/bosses/:id", wrap((req, res) => {
  run("DELETE FROM bosses WHERE id = ?", [Number(req.params.id)]);
  res.json({ ok: true });
}));

/* schedules */
app.get("/api/schedules", wrap((req, res) => {
  const params = [];
  const where = [];

  const from = toDate(req.query.from, "from");
  const to = toDate(req.query.to, "to");
  if (from) {
    params.push(from.toISOString(), from.toISOString());
    where.push("(COALESCE(s.end_at, s.start_at) >= ? OR s.start_at >= ?)");
  }
  if (to) {
    params.push(to.toISOString());
    where.push("s.start_at < ?");
  }

  const bossId = toBossId(req.query.boss_id);
  if (bossId) {
    params.push(bossId);
    where.push("s.boss_id = ?");
  }

  const status = oneOf(req.query.status, STATUSES, "");
  if (status) {
    params.push(status);
    where.push("s.status = ?");
  }

  const q = text(req.query.q, 60);
  if (q) {
    const like = `%${q}%`;
    params.push(like, like, like, like);
    where.push("(s.title LIKE ? OR s.place LIKE ? OR s.attendees LIKE ? OR s.note LIKE ?)");
  }

  const limit = Math.min(Math.max(Number(req.query.limit) || 800, 1), 3000);
  const sql = `${SELECT_BASE}
    ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY s.start_at ASC, s.id ASC
    LIMIT ${limit}`;

  res.json(all(sql, params).map(mapRow));
}));

app.get("/api/schedules/:id", wrap((req, res) => {
  const row = get(`${SELECT_BASE} WHERE s.id = ?`, [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: "not_found", message: "日程不存在" });
  res.json(mapRow(row));
}));

function readPayload(body, current) {
  const data = body || {};
  const cur = current || {};
  const title = data.title !== undefined ? text(data.title, 120) : text(cur.title, 120);
  const startAt = toDate(data.start_at !== undefined ? data.start_at : cur.start_at, "开始时间");
  const endAt = toDate(data.end_at !== undefined ? data.end_at : cur.end_at, "结束时间");
  if (endAt && startAt && endAt.getTime() < startAt.getTime()) {
    const err = new Error("结束时间不能早于开始时间");
    err.status = 400;
    throw err;
  }
  return {
    title,
    boss_id: data.boss_id !== undefined ? toBossId(data.boss_id) : toBossId(cur.boss_id),
    category: data.category !== undefined ? oneOf(data.category, CATEGORIES, "meeting") : oneOf(cur.category, CATEGORIES, "meeting"),
    status: data.status !== undefined ? oneOf(data.status, STATUSES, "confirmed") : oneOf(cur.status, STATUSES, "confirmed"),
    priority: data.priority !== undefined ? oneOf(data.priority, PRIORITIES, "normal") : oneOf(cur.priority, PRIORITIES, "normal"),
    all_day: data.all_day !== undefined ? Boolean(data.all_day) : Boolean(cur.all_day),
    start_at: startAt,
    end_at: endAt,
    place: data.place !== undefined ? text(data.place, 120) : text(cur.place, 120),
    attendees: data.attendees !== undefined ? text(data.attendees, 200) : text(cur.attendees, 200),
    note: data.note !== undefined ? text(data.note, 1000) : text(cur.note, 1000),
  };
}

/* 重复日程：同一天、标题相同 */
function findDuplicate(p, excludeId) {
  const day = p.start_at.toISOString().slice(0, 10);
  return all(
    "SELECT id, title, start_at FROM schedules WHERE substr(start_at, 1, 10) = ? AND title = ? AND id != ?",
    [day, p.title, excludeId || -1]
  );
}

app.post("/api/schedules", wrap((req, res) => {
  const p = readPayload(req.body);
  if (!p.title) return res.status(400).json({ error: "invalid", message: "请填写日程标题" });
  if (!p.start_at) return res.status(400).json({ error: "invalid", message: "请选择日期" });
  if (!p.boss_id) {
    const bs = get("SELECT id FROM bosses ORDER BY sort, id LIMIT 1");
    if (bs) p.boss_id = Number(bs.id);
  }

  const dup = findDuplicate(p, 0);
  const actor = text((req.body || {}).created_by, 40) || (req.user && req.user.name) || "";
  const now = nowIso();

  const info = run(
    `INSERT INTO schedules
      (boss_id, title, category, status, priority, all_day, start_at, end_at, place, attendees, note,
       created_by, created_by_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      p.boss_id, p.title, p.category, p.status, p.priority, p.all_day ? 1 : 0,
      p.start_at.toISOString(), p.end_at ? p.end_at.toISOString() : null,
      p.place, p.attendees, p.note,
      actor, String((req.user && req.user.id) || ""), now, now,
    ]
  );
  const id = Number(info.lastInsertRowid);
  logOp({ schedule_id: id, action: "add", actor, title: p.title, detail: fmtLocal(p.start_at.toISOString()) });

  const created = get(`${SELECT_BASE} WHERE s.id = ?`, [id]);
  res.status(201).json({
    ...mapRow(created),
    duplicates: dup.map((d) => ({ id: Number(d.id), title: d.title, start_at: d.start_at })),
  });
}));

app.patch("/api/schedules/:id", wrap((req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid", message: "id 不合法" });
  const cur = get("SELECT * FROM schedules WHERE id = ?", [id]);
  if (!cur) return res.status(404).json({ error: "not_found", message: "日程不存在" });

  const p = readPayload(req.body, cur);
  if (!p.title) return res.status(400).json({ error: "invalid", message: "请填写日程标题" });

  const newIso = p.start_at.toISOString();
  run(
    `UPDATE schedules SET
       boss_id = ?, title = ?, category = ?, status = ?, priority = ?, all_day = ?,
       start_at = ?, end_at = ?, place = ?, attendees = ?, note = ?, updated_at = ?
     WHERE id = ?`,
    [
      p.boss_id, p.title, p.category, p.status, p.priority, p.all_day ? 1 : 0,
      newIso, p.end_at ? p.end_at.toISOString() : null,
      p.place, p.attendees, p.note, nowIso(), id,
    ]
  );

  const actor = actorOf(req, req.body);
  const oldDay = String(cur.start_at || "").slice(0, 10);
  const newDay = newIso.slice(0, 10);
  if (oldDay && oldDay !== newDay) {
    logOp({
      schedule_id: id,
      action: "move",
      actor,
      title: p.title,
      detail: `${fmtLocal(cur.start_at)} → ${fmtLocal(newIso)}`,
    });
  } else {
    logOp({ schedule_id: id, action: "update", actor, title: p.title, detail: fmtLocal(newIso) });
  }

  const row = get(`${SELECT_BASE} WHERE s.id = ?`, [id]);
  const dup = findDuplicate(p, id);
  res.json({ ...mapRow(row), duplicates: dup.map((d) => ({ id: Number(d.id), title: d.title, start_at: d.start_at })) });
}));

app.delete("/api/schedules/:id", wrap((req, res) => {
  const id = Number(req.params.id);
  const cur = get("SELECT * FROM schedules WHERE id = ?", [id]);
  if (!cur) return res.status(404).json({ error: "not_found", message: "日程不存在" });
  run("DELETE FROM schedules WHERE id = ?", [id]);
  logOp({
    schedule_id: id,
    action: "delete",
    actor: actorOf(req, req.body || req.query),
    title: cur.title,
    detail: fmtLocal(cur.start_at),
  });
  res.json({ ok: true });
}));

/* 操作日志 */
app.get("/api/logs", wrap((req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const rows = all("SELECT * FROM op_logs ORDER BY id DESC LIMIT ?", [limit]);
  res.json(rows.map((r) => ({
    id: Number(r.id),
    schedule_id: r.schedule_id == null ? null : Number(r.schedule_id),
    action: r.action,
    actor: r.actor,
    title: r.title,
    detail: r.detail,
    created_at: r.created_at,
  })));
}));

/* 局域网访问地址（手机扫码用） */
app.get("/api/net", wrap((req, res) => {
  const os = require("os");
  const nic = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nic)) {
    for (const addr of nic[name] || []) {
      if (addr.family === "IPv4" && !addr.internal) ips.push({ name, ip: addr.address });
    }
  }
  // 常见家用/办公网段优先
  const rank = (ip) => (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  ips.sort((a, b) => rank(a.ip) - rank(b.ip));
  res.json({
    port: PORT,
    local: `http://127.0.0.1:${PORT}/`,
    lan: ips.map((x) => ({ ...x, url: `http://${x.ip}:${PORT}/` })),
  });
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

app.get("/api/export.ics", wrap((req, res) => {
  const params = [];
  const where = [];
  const from = toDate(req.query.from, "from");
  const to = toDate(req.query.to, "to");
  if (from) {
    params.push(from.toISOString());
    where.push("s.start_at >= ?");
  }
  if (to) {
    params.push(to.toISOString());
    where.push("s.start_at < ?");
  }
  const bossId = toBossId(req.query.boss_id);
  if (bossId) {
    params.push(bossId);
    where.push("s.boss_id = ?");
  }

  const rows = all(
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

try {
  initDb();
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[boss-schedule] listening on ${PORT} (sqlite)`);
  });
} catch (err) {
  console.error("[boss-schedule] startup failed:", err.message);
  process.exit(1);
}

module.exports = app;
