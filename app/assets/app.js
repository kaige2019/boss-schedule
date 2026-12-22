/* 老板日程 · 1.10.0 前端（原生 JS，无构建） */

import { ready, getAppToken, getUserInfo, getTheme, onThemeChange } from "./dootask-tools.esm.js";
import solarLunar from "./solarlunar.esm.js?v=192";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const DAY_MS = 86400000;
const HOUR_PX = 44;

/* 类别色：取沉一档的色相，跟灰白界面放在一起不刺眼，白底上也认得出 */
const CATS = {
  meeting: { n: "会议", c: "#3c6e9e" },
  travel: { n: "出行", c: "#b07a2e" },
  reception: { n: "接待", c: "#b0574a" },
  personal: { n: "私事", c: "#5f7d6c" },
  other: { n: "其他", c: "#8a8a92" },
};
const PRI = { high: "重要", normal: "普通", low: "次要" };
const STATUS = { pending: "待确认", confirmed: "已确认", done: "已完成", canceled: "已取消" };
const WEEKDAY = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
/* 经典日历习惯：一周从周日排起 */
const WEEK_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

const S = {
  view: "month",
  cursor: new Date(),
  selected: new Date(),
  bosses: [],
  events: [],
  hidden: new Set(),
  q: "",
  me: null,
  editing: null,
  formCat: "meeting",
  formPri: "normal",
  formBoss: null,
  loading: false,
  logs: [],
  hosted: false,      // 是否在 DooTask 里打开（能拿到应用令牌与登录身份）
  oper: "",           // 当前添加人：DooTask 模式取登录昵称，本地模式取本机保存的名字
  panelTab: "today",  // 右栏页签：all=全部日程，today=今日日程（默认）
  setPane: "display", // 设置弹窗左栏当前页：display 日历显示 / net 手机与局域网 / logs 操作记录
};

/* ───────────── 基础工具 ───────────── */

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const startOfWeek = (d) => addDays(d, -((d.getDay() + 6) % 7));
const sameDay = (a, b) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6;

/* 已经过去（结束时间早于现在，或没有结束时间但开始时间已过），已完成/已取消不算“过期待办” */
function pastOf(e) {
  if (!e || e.status === "done" || e.status === "canceled") return false;
  const start = new Date(e.start_at).getTime();
  const end = e.end_at ? new Date(e.end_at).getTime() : start + 30 * 60000;
  const ref = Number.isFinite(end) ? end : start;
  return ref < Date.now();
}
const pastCls = (e) => (pastOf(e) ? " past" : "");
const dragAttrs = (e) => ` draggable="true" data-drag="${e.id}"`;

function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function hexToRgb(hex) {
  const h = String(hex || "").replace("#", "");
  const full = h.length === 3 ? h.split("").map((x) => x + x).join("") : h;
  const n = parseInt(full, 16);
  if (full.length !== 6 || Number.isNaN(n)) return [142, 142, 147];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgba = (hex, a) => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
};

function parseDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ""));
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function toast(msg) {
  const wrap = $("#toasts");
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

/* ───────────── 万年历：农历 / 节气 / 节日 ───────────── */

const lunarCache = new Map();

function lunarInfo(d) {
  const key = ymd(d);
  if (lunarCache.has(key)) return lunarCache.get(key);

  let r = null;
  let fest = [];
  try {
    r = solarLunar.solar2lunar(d.getFullYear(), d.getMonth() + 1, d.getDate());
    fest = solarLunar.getFestivals(d.getFullYear(), d.getMonth() + 1, d.getDate()) || [];
  } catch (_) {
    r = null;
  }

  let out = null;
  if (r && r !== -1) {
    const festName = fest[0] || festNameOf(d, r);
    const term = r.isTerm ? r.term : "";
    out = {
      key,
      fest: festName,
      term,
      // 格子里显示：节日 > 节气 > 农历初一显示月名 > 农历日
      cell: festName || term || (r.lDay === 1 ? r.monthCn : r.dayCn),
      monthCn: r.monthCn,
      dayCn: r.dayCn,
      lunarText: `${r.isLeap && !String(r.monthCn).startsWith("闰") ? "闰" : ""}${r.monthCn}${r.dayCn}`,
      gzYear: r.gzYear,
      gzMonth: r.gzMonth,
      gzDay: r.gzDay,
      animal: r.animal,
    };
  }
  lunarCache.set(key, out);
  return out;
}

/* 全年 24 节气：小寒起，两两一月 */
const termCache = new Map();

function yearTerms(y) {
  if (termCache.has(y)) return termCache.get(y);
  const names = solarLunar.lunarTerm || [];
  const out = [];
  for (let n = 1; n <= 24; n += 1) {
    const day = solarLunar.getTerm(y, n);
    const month = Math.ceil(n / 2);
    out.push({ name: names[n - 1] || "", month, day, date: new Date(y, month - 1, day) });
  }
  termCache.set(y, out);
  return out;
}

function almanacHtml(d) {
  const li = lunarInfo(d);
  const week = WEEKDAY[(d.getDay() + 6) % 7];
  const isToday = sameDay(d, new Date());
  const tags = [];
  if (li && li.term) tags.push(`<i class="t-term">${esc(li.term)}</i>`);
  if (li && li.fest) tags.push(`<i class="t-fest">${esc(li.fest)}</i>`);

  const y = d.getFullYear();

  return `<div class="al">
    <div class="al-top">
      <b>${d.getDate()}</b>
      <div><span>${d.getMonth() + 1}月 · ${week}${isToday ? " · 今天" : ""}</span><em>${li ? esc(li.lunarText) : ""}</em></div>
    </div>
    ${li ? `<div class="al-meta">${esc(li.gzYear)}年 ${esc(li.gzMonth)}月 ${esc(li.gzDay)}日 · 属${esc(li.animal)}</div>` : ""}
    ${tags.length ? `<div class="al-tags">${tags.join("")}</div>` : ""}
    <button type="button" class="al-add" data-add="${ymd(d)}">＋ 新日程</button>
  </div>`;
}

/* 固定节日（solarlunar 自带节日表为空，这里补常用的一批） */
const FEST_SOLAR = {
  "1-1": "元旦",
  "2-14": "情人节",
  "3-8": "妇女节",
  "3-12": "植树节",
  "4-1": "愚人节",
  "5-1": "劳动节",
  "5-4": "青年节",
  "6-1": "儿童节",
  "7-1": "建党节",
  "8-1": "建军节",
  "9-10": "教师节",
  "10-1": "国庆节",
  "12-24": "平安夜",
  "12-25": "圣诞节",
};

const FEST_LUNAR = {
  "1-1": "春节",
  "1-15": "元宵",
  "2-2": "龙抬头",
  "5-5": "端午",
  "7-7": "七夕",
  "7-15": "中元",
  "8-15": "中秋",
  "9-9": "重阳",
  "12-8": "腊八",
  "12-23": "小年",
};

/* 母亲节：5月第2个周日；父亲节：6月第3个周日；感恩节：11月第4个周四 */
function nthWeekday(y, month, weekday, n) {
  const first = new Date(y, month - 1, 1);
  const shift = (weekday - first.getDay() + 7) % 7;
  return 1 + shift + (n - 1) * 7;
}

function festNameOf(d, moon) {
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const fixed = FEST_SOLAR[`${m}-${day}`];
  if (fixed) return fixed;
  if (m === 5 && day === nthWeekday(y, 5, 0, 2)) return "母亲节";
  if (m === 6 && day === nthWeekday(y, 6, 0, 3)) return "父亲节";
  if (m === 11 && day === nthWeekday(y, 11, 4, 4)) return "感恩节";
  if (moon && !moon.isLeap) {
    const lm = FEST_LUNAR[`${moon.lMonth}-${moon.lDay}`];
    if (lm) return lm;
  }
  return "";
}

/* 身份：DooTask 模式下令牌每次现取（失效自动续期），本地模式用本机保存的名字当添加人 */
let tokenCache = { v: "", at: 0 };

async function appToken(force) {
  if (!S.hosted) return "";
  const now = Date.now();
  if (!force && tokenCache.v && now - tokenCache.at < 4 * 60 * 1000) return tokenCache.v;
  try {
    const t = await getAppToken();
    tokenCache = { v: String(t || ""), at: now };
    return tokenCache.v;
  } catch (_) {
    return "";
  }
}

function operName() {
  return String(S.oper || "").trim();
}

async function buildHeaders(force = false) {
  const headers = { "Content-Type": "application/json" };
  const token = await appToken(force);
  if (token) headers.Authorization = `Bearer ${token}`;
  const who = operName();
  if (who) headers["x-doo-user-name"] = encodeURIComponent(who);
  return headers;
}

/* 连不上服务时顶部挂一条提示，别让人以为日程被删了 */
function netTip(bad, msg) {
  let el = document.getElementById("netTip");
  if (!el) {
    el = document.createElement("div");
    el.id = "netTip";
    el.style.cssText =
      "position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:9999;display:none;" +
      "padding:7px 14px;border-radius:9px;font-size:13px;line-height:1.4;" +
      "background:rgba(255,149,0,.14);color:#8a5a00;border:1px solid rgba(255,149,0,.4)";
    document.body.appendChild(el);
  }
  el.textContent = msg || "与本地服务的连接中断了，正在重试…";
  el.style.display = bad ? "block" : "none";
}

async function api(path, options = {}) {
  const send = async (force) =>
    fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: await buildHeaders(force),
    });

  let res;
  try {
    res = await send(false);
  } catch (err) {
    netTip(true);
    throw new Error("连不上本地服务（可能正在重启），稍后自动恢复");
  }
  netTip(false);
  if (res.status === 401 && S.hosted) res = await send(true); // 令牌过期重取一次
  if (res.status === 401 && !S.hosted) {
    // 本地版：没登录 / 会话过期，回登录页
    location.replace("/login.html?next=" + encodeURIComponent(location.pathname + location.search));
    throw new Error("请先登录");
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (_) {
    data = null;
  }
  if (!res.ok) {
    const err = new Error((data && data.message) || `请求失败（${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ───────────── 数据 ───────────── */

function visibleEvents() {
  const q = S.q.trim().toLowerCase();
  return S.events.filter((e) => {
    if (e.boss_id && S.hidden.has(e.boss_id)) return false;
    if (!q) return true;
    return [e.title, e.place, e.attendees, e.note]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  });
}

/* 1.17.0：跨天的日程要在开始日和后面每一天都看得见
   后面那些天用的是「延续段」：同一条日程的副本，带 _cont 标记，点击仍打开原条 */
function spanOf(e) {
  if (!e.end_at) return null;
  const s = new Date(e.start_at);
  const en = new Date(e.end_at);
  if (!(en.getTime() > s.getTime())) return null;
  const sKey = ymd(s);
  const eKey = ymd(en);
  if (sKey === eKey) return null;
  return { sKey, eKey, endsMidnight: en.getHours() === 0 && en.getMinutes() === 0 };
}

function eventsByDay(list) {
  const map = new Map();
  const add = (key, item) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  };
  for (const e of list) {
    add(ymd(new Date(e.start_at)), e);
    const sp = spanOf(e);
    if (!sp) continue;
    // 结束在次日 00:00 的不占结束那天
    const lastDay = sp.endsMidnight ? addDays(parseDate(sp.eKey), -1) : parseDate(sp.eKey);
    let d = addDays(parseDate(sp.sKey), 1);
    let guard = 0;
    while (startOfDay(d) <= startOfDay(lastDay) && guard < 90) {
      guard += 1;
      add(ymd(d), Object.assign({}, e, { _cont: true, _contLast: sameDay(d, lastDay) }));
      d = addDays(d, 1);
    }
  }
  for (const arr of map.values()) {
    arr.sort((a, b) => {
      const ca = a._cont ? 0 : 1;
      const cb = b._cont ? 0 : 1;
      return ca - cb || new Date(a.start_at) - new Date(b.start_at);
    });
  }
  return map;
}

function rangeOf(view, cursor) {
  if (view === "dash") {
    // 看板要同时看得到「本月」和「未来 7 天」，取两者的并集
    const now = new Date();
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const from = startOfWeek(first);
    const monthEnd = addDays(startOfWeek(last), 7);
    const ahead = addDays(startOfDay(now), 15);
    return [from, monthEnd > ahead ? monthEnd : ahead];
  }
  if (view === "week") {
    const s0 = startOfWeek(cursor);
    return [s0, addDays(s0, 7)];
  }
  if (view === "day") {
    const s0 = startOfDay(cursor);
    return [s0, addDays(s0, 1)];
  }
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  const gridStart = startOfWeek(first);
  const gridEnd = addDays(startOfWeek(last), 7);
  return [gridStart, gridEnd];
}

async function loadEvents() {
  // 右栏「全部日程」始终看整月，所以取数范围 = 当前视图范围 ∪ 本月网格范围
  const [vFrom, vTo] = rangeOf(S.view, S.cursor);
  const [mFrom, mTo] = rangeOf("month", S.cursor);
  const from = new Date(Math.min(vFrom.getTime(), mFrom.getTime()));
  const to = new Date(Math.max(vTo.getTime(), mTo.getTime()));
  // 并发保护：翻月/切视图/自动同步可能同时在取数，只认最后发出的那次结果，
  // 否则先发后到的空结果会把整块日程清空（表现为「点一下日历日程全不见了」）
  const seq = (S._loadSeq = (S._loadSeq || 0) + 1);
  S.loading = true;
  const limit = 2000;
  try {
    const data = await api(
      `/api/schedules?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&limit=${limit}`
    );
    if (seq !== S._loadSeq) return;
    S.events = Array.isArray(data) ? data : [];
    S.loaded = true;
    // 记下这次到底覆盖到哪一段，点击日期时据此判断要不要补取
    S._range = [from, to];
    // 1.17.0：条数顶到上限时说一声，别让人以为日程丢了
    if (S.events.length >= limit) {
      toast(`这段时间日程超过 ${limit} 条，只显示了前 ${limit} 条，请缩小范围或先搜索`);
    }
  } catch (err) {
    if (seq !== S._loadSeq) return;
    if (!S.loaded) S.events = []; // 从没成功过才清空；有旧数据就先留着，别让界面变空白
    toast(err.message || "读取日程失败，稍后自动重试");
  } finally {
    if (seq === S._loadSeq) S.loading = false;
  }
}

/* ───────────── 侧栏 ───────────── */

function renderSidebar() {
  renderOperator();
}

/* ───────────── 右栏：万年历 + 全部日程 ───────────── */

function renderPanel() {
  const box = $("#arpList");
  const alBox = $("#almanac");
  if (!box || !alBox) return;

  alBox.innerHTML = almanacHtml(S.selected);

  const todayBox = $("#todayList");
  if (todayBox) {
    const todayKey = ymd(new Date());
    const todayList = (eventsByDay(visibleEvents()).get(todayKey) || [])
      .slice()
      // 今天的所有日程都要看得见：已过时间的排在后面淡显，不再被过滤掉
      .sort((a, b) => {
        const pa = pastOf(a) ? 1 : 0;
        const pb = pastOf(b) ? 1 : 0;
        return pa - pb || new Date(a.start_at) - new Date(b.start_at);
      });
    const cnt = $("#todayCount");
    if (cnt) cnt.textContent = todayList.length ? `${todayList.length} 项` : "0 项";
    todayBox.innerHTML = todayList.length
      ? todayList
          .map((e) => {
            const c = (CATS[e.category] || CATS.other).c;
            const time = e._cont ? "延续" : e.all_day ? "全天" : hm(new Date(e.start_at));
            const meta = [e.place, e.created_by ? `${e.created_by} 添加` : ""].filter(Boolean).join(" · ");
            return `<button type="button" class="prow ${esc(e.status)}${pastCls(e)}${e._cont ? " cont" : ""}" data-open="${e.id}"${e._cont ? "" : dragAttrs(e)} style="--c:${esc(c)}">
              <span class="pt">${time}</span>
              <i class="pd"></i>
              <span class="pn">${esc(e.title)}</span>
              <span class="pm">${esc(meta)}</span>
            </button>`;
          })
          .join("")
      : `<button type="button" class="al-add" data-add="${todayKey}">＋ 添加今天日程</button>`;
  }

  // 「全部日程」固定按本月整月来列，切到日/周视图也不会只剩一天
  const [mFrom, mTo] = rangeOf("month", S.cursor);
  const byDay = eventsByDay(visibleEvents());
  const keys = [...byDay.keys()]
    .filter((k) => {
      const t = parseDate(k).getTime();
      return t >= mFrom.getTime() && t < mTo.getTime();
    })
    .sort();
  const monthCount = keys.reduce((n, k) => n + (byDay.get(k) || []).length, 0);

  $("#arpCount").textContent = monthCount ? `${monthCount} 项` : "本月暂无";
  renderLogs();

  const today = new Date();

  // 月视图里点中的这天即使没有日程也列出来，写「这天没有安排」，不然点了像什么都没了
  const selKey = ymd(S.selected);
  if (S.view === "month" && !keys.includes(selKey)) {
    keys.push(selKey);
    keys.sort();
  }

  if (!keys.length) {
    box.innerHTML = `<p class="empty" style="padding:28px 0">这段时间没有安排</p>`;
    return;
  }
  box.innerHTML = keys
    .map((key) => {
      const d = parseDate(key);
      const li = lunarInfo(d);
      const isToday = sameDay(d, today);
      const dayEvents = byDay.get(key) || [];
      const rows = dayEvents
        .map((e) => {
          const c = (CATS[e.category] || CATS.other).c;
          const time = e._cont ? "延续" : e.all_day ? "全天" : hm(new Date(e.start_at));
          const meta = [e.place, e.created_by ? `${e.created_by} 添加` : ""].filter(Boolean).join(" · ");
          return `<button type="button" class="prow ${esc(e.status)}${pastCls(e)}${e._cont ? " cont" : ""}" data-open="${e.id}"${e._cont ? "" : dragAttrs(e)} style="--c:${esc(c)}">
            <span class="pt">${time}</span>
            <i class="pd"></i>
            <span class="pn">${esc(e.title)}</span>
            <span class="pm">${esc(meta)}</span>
          </button>`;
        })
        .join("");
      return `<div class="pgroup${isToday ? " today" : ""}${sameDay(d, S.selected) ? " pick" : ""}" data-day="${key}">
        <button type="button" class="pdate" data-pick="${key}">
          ${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAY[(d.getDay() + 6) % 7].slice(1)}
          <em>${esc(li ? li.cell : "")}</em>${isToday ? `<i class="pn-today">今天</i>` : ""}
        </button>
        ${rows || `<p class="empty" style="padding:6px 2px;font-size:12px">这天没有安排</p>`}
      </div>`;
    })
    .join("");

  renderLogs();
  applyPanelTab();
}

/* 右栏「全部日程 / 今日日程」同一排两个页签，点哪个下面看哪个 */
function applyPanelTab() {
  const tab = S.panelTab === "today" ? "today" : "all";
  const a = $("#paneAll");
  const b = $("#paneToday");
  if (a) a.hidden = tab !== "all";
  if (b) b.hidden = tab !== "today";
  document.querySelectorAll(".arp-tab").forEach((el) => {
    el.classList.toggle("on", el.dataset.tab === tab);
    el.setAttribute("aria-selected", el.dataset.tab === tab ? "true" : "false");
  });
}

/* ───────────── 操作记录 ───────────── */

const LOG_ACTION = {
  add: "添加",
  move: "移动",
  update: "修改",
  delete: "删除",
  login: "登录",
  logout: "退出",
  register: "注册",
  password: "改密码",
  login_fail: "登录失败",
};

// 登录类日志只显示人、时间、设备，不带日程日期
const LOG_AUTH_ACTIONS = new Set(["login", "logout", "register", "password", "login_fail"]);

async function loadLogs() {
  try {
    S.logs = await api("/api/logs?limit=60");
  } catch (_) {
    S.logs = [];
  }
}

async function loadUsers() {
  try {
    S.users = await api("/api/users");
  } catch (_) {
    S.users = [];
  }
}

function renderUsers() {
  const box = $("#spUsers");
  if (!box) return;
  const list = S.users || [];
  if (!list.length) {
    box.innerHTML = `<p class="empty tiny">只有你一个</p>`;
    return;
  }
  box.innerHTML = list
    .map((u) => {
      const d = u.created_at ? new Date(u.created_at) : null;
      const joined = d && !isNaN(d) ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : "";
      const n = u.schedule_count || 0;
      return `<div class="sp-user${u.is_me ? " me" : ""}">
        <span class="sp-user-n">${esc(u.username)}${u.is_me ? "（我）" : ""}</span>
        <span class="sp-user-m">${n ? `排过 ${n} 条` : "还没排过"}${joined ? ` · ${joined} 加入` : ""}</span>
      </div>`;
    })
    .join("");
}

function renderLogs() {
  const box = $("#spLog");
  if (!box) return;
  const list = S.logs || [];
  const cnt = $("#spLogCount");
  if (cnt) cnt.textContent = list.length ? `${list.length} 条` : "";
  if (!list.length) {
    box.innerHTML = `<p class="empty tiny">还没有操作记录</p>`;
    return;
  }
  box.innerHTML = list
    .map((r) => {
      const d = new Date(r.created_at);
      const when = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm(d)}`;
      const who = r.actor || "未署名";
      const label = esc(LOG_ACTION[r.action] || r.action);
      if (LOG_AUTH_ACTIONS.has(r.action)) {
        return `<div class="lg lg-auth ${esc(r.action)}">
        <span class="lg-a">${label}</span>
        <span class="lg-m">${esc(who)} · ${when}${r.detail ? ` · ${esc(r.detail)}` : ""}</span>
      </div>`;
      }
      return `<div class="lg ${esc(r.action)}">
        <span class="lg-a">${label}</span>
        <span class="lg-n">${esc(r.title || "")}</span>
        <span class="lg-m">${esc(who)} · ${when}${r.detail ? ` · ${esc(r.detail)}` : ""}</span>
      </div>`;
    })
    .join("");
}

/* ───────────── 月视图 ───────────── */

function pillHtml(e) {
  const c = (CATS[e.category] || CATS.other).c;
  if (e._cont) {
    return `<button type="button" class="ev cont ${esc(e.status)}${pastCls(e)}" data-open="${e.id}"
      title="${esc("延续自前一天：" + e.title)}"
      style="--c:${esc(c)};--tint:${rgba(c, 0.1)};--tint2:${rgba(c, 0.18)}">
      <i class="dot"></i><span class="n">↳ ${esc(e.title)}</span></button>`;
  }
  const time = e.all_day ? "" : `<span class="t">${hm(new Date(e.start_at))}</span>`;
  const tip = [e.all_day ? "全天" : hm(new Date(e.start_at)), e.title, e.created_by ? `${e.created_by} 添加` : ""]
    .filter(Boolean)
    .join(" · ");
  return `<button type="button" class="ev ${esc(e.status)}${pastCls(e)}" data-open="${e.id}"${dragAttrs(e)} title="${esc(tip)}"
    style="--c:${esc(c)};--tint:${rgba(c, 0.16)};--tint2:${rgba(c, 0.26)}">
    <i class="dot"></i>${time}<span class="n">${esc(e.title)}</span></button>`;
}

function dotsHtml(list) {
  return `<span class="dots">${list
    .slice(0, 4)
    .map((e) => `<i style="--c:${esc((CATS[e.category] || CATS.other).c)}"></i>`)
    .join("")}</span>`;
}

function renderMonth() {
  const byDay = eventsByDay(visibleEvents());
  const first = new Date(S.cursor.getFullYear(), S.cursor.getMonth(), 1);
  const gridStart = startOfWeek(first);
  const last = new Date(S.cursor.getFullYear(), S.cursor.getMonth() + 1, 0);
  const weeks = Math.max(5, Math.ceil((addDays(startOfWeek(last), 7) - gridStart) / (7 * DAY_MS)));
  const today = new Date();

  let cells = "";
  for (let i = 0; i < weeks * 7; i += 1) {
    const d = addDays(gridStart, i);
    const key = ymd(d);
    const list = byDay.get(key) || [];
    const cls = [
      "day",
      d.getMonth() === first.getMonth() ? "" : "out",
      isWeekend(d) ? "weekend" : "",
      sameDay(d, today) ? "today" : "",
      sameDay(d, S.selected) ? "sel" : "",
      startOfDay(d) < startOfDay(today) ? "pastday" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const li = lunarInfo(d);
    const lunCls = li && li.fest ? "fest" : li && li.term ? "term" : "";
    cells += `<div class="${cls}" data-date="${key}">
      <span class="chead">
        <span class="num">${d.getDate()}</span>
        ${li ? `<span class="lun ${lunCls}">${esc(li.cell)}</span>` : ""}
      </span>
      ${list.map(pillHtml).join("")}
      ${list.length > 1 ? `<button type="button" class="more" data-more="${key}" hidden></button>` : ""}
      ${dotsHtml(list)}
    </div>`;
  }

  return `<div class="month">
    <div class="mhead">${WEEK_LABELS.map((w) => `<span>${w}</span>`).join("")}</div>
    <div class="grid" style="--rows:${weeks}">${cells}</div>
    ${agendaHtml(byDay)}
  </div>`;
}

function agendaHtml(byDay) {
  const key = ymd(S.selected);
  const list = byDay.get(key) || [];
  const d = S.selected;
  const rows = list.length
    ? list
        .map((e) => {
          const c = (CATS[e.category] || CATS.other).c;
          return `<button type="button" class="ag-row ${esc(e.status)}${pastCls(e)}${e._cont ? " cont" : ""}" data-open="${e.id}"${e._cont ? "" : dragAttrs(e)} style="--c:${esc(c)}">
            <span class="ag-t">${e._cont ? "延续" : e.all_day ? "全天" : hm(new Date(e.start_at))}</span>
            <i class="ag-d"></i>
            <span class="ag-n">${esc(e.title)}</span>
            <span class="ag-m">${esc(e.created_by ? `${e.created_by} 添加` : STATUS[e.status] || "")}</span>
          </button>`;
        })
        .join("")
    : `<p class="empty" style="padding:24px 0">这天还没有安排</p>`;

  return `<div class="agenda"><div class="ag">
    <div class="ag-day">${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAY[(d.getDay() + 6) % 7].slice(1)}${
      lunarInfo(d) ? `<em>${esc(lunarInfo(d).lunarText)}</em>` : ""
    }</div>
    ${rows}
    <div class="ag-actions">
      <button type="button" data-add="${key}" class="primary">＋ 新日程</button>
      <button type="button" data-copyday="${key}">复制这天</button>
    </div>
  </div></div>`;
}

/* 月视图格子内“放不下就折叠成 +N 更多”，模拟原生日历的裁剪行为 */
function fitMonthCells() {
  $$(".day").forEach((cell) => {
    const pills = $$(".ev", cell);
    const more = $(".more", cell);
    if (!pills.length || !more) return;

    pills.forEach((p) => (p.hidden = false));
    more.hidden = true;

    const cb = cell.getBoundingClientRect();
    let hidden = 0;

    const overflowing = () => {
      const vis = pills.filter((p) => !p.hidden);
      const lastEl = more.hidden ? vis[vis.length - 1] : more;
      if (!lastEl) return false;
      return lastEl.getBoundingClientRect().bottom > cb.bottom - 1;
    };

    let guard = 0;
    while (overflowing() && guard < 40) {
      guard += 1;
      const vis = pills.filter((p) => !p.hidden);
      if (!vis.length) break;
      if (vis.length === 1 && !more.hidden) break;
      vis[vis.length - 1].hidden = true;
      hidden += 1;
      more.hidden = false;
      more.textContent = `+${hidden} 更多`;
    }

    if (hidden === 0) more.hidden = true;
  });
}

/* ───────────── 周 / 日视图 ───────────── */

/* 同一天里时间重叠的日程并排放，跟原生日历一致 */
function layoutColumn(list) {
  const items = list
    .map((e) => {
      const s = new Date(e.start_at);
      const en = e.end_at ? new Date(e.end_at) : new Date(s.getTime() + 30 * 60000);
      const startMin = s.getHours() * 60 + s.getMinutes();
      // 跨天的块画到当天 24:00 为止，剩下的交给次日的延续块
      const rawEnd = (en.getTime() - new Date(s.getFullYear(), s.getMonth(), s.getDate()).getTime()) / 60000;
      const endMin = Math.min(1440, Math.max(startMin + 20, rawEnd));
      return {
        e,
        startMin,
        endMin,
        top: startMin * (HOUR_PX / 60),
        height: Math.max(18, (endMin - startMin) * (HOUR_PX / 60)),
      };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

  const out = [];
  let cluster = [];
  let clusterEnd = -1;

  const flush = () => {
    if (!cluster.length) return;
    const lanes = [];
    for (const it of cluster) {
      let idx = lanes.findIndex((end) => end <= it.startMin);
      if (idx === -1) {
        lanes.push(it.endMin);
        idx = lanes.length - 1;
      } else {
        lanes[idx] = it.endMin;
      }
      it.lane = idx;
    }
    const total = lanes.length;
    for (const it of cluster) {
      it.lanes = total;
      out.push(it);
    }
    cluster = [];
    clusterEnd = -1;
  };

  for (const it of items) {
    if (it.startMin >= clusterEnd) flush();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.endMin);
  }
  flush();
  return out;
}

function renderTimeGrid(days) {
  const today = new Date();
  const byDay = eventsByDay(visibleEvents());
  const cols = days.length;

  const head = days
    .map((d) => {
      const q = sameDay(d, today) ? "today" : "";
      return `<div class="dh ${q}">${WEEKDAY[(d.getDay() + 6) % 7]}<b>${d.getDate()}</b></div>`;
    })
    .join("");

  const allDay = days
    .map((d) => {
      const list = (byDay.get(ymd(d)) || []).filter((e) => e.all_day);
      return `<div class="adcell">${list
        .map((e) => {
          const c = (CATS[e.category] || CATS.other).c;
          return `<button type="button" class="ev" data-open="${e.id}" style="--c:${esc(c)};--tint:${rgba(
            c,
            0.16
          )};--tint2:${rgba(c, 0.26)}"><i class="dot"></i><span class="n">${esc(e.title)}</span></button>`;
        })
        .join("")}</div>`;
    })
    .join("");

  const hours = Array.from({ length: 25 }, (_, i) =>
    i === 0 ? "" : `<span style="top:${i * HOUR_PX}px">${pad(i)}:00</span>`
  ).join("");

  const now = new Date();
  const nowTop = (now.getHours() * 60 + now.getMinutes()) * (HOUR_PX / 60);

  const colsHtml = days
    .map((d) => {
      const key = ymd(d);
      const dayList = byDay.get(key) || [];
      const list = dayList.filter((e) => !e.all_day && !e._cont);
      const blocks = layoutColumn(list)
        .map((it) => {
          const e = it.e;
          const c = (CATS[e.category] || CATS.other).c;
          const s = new Date(e.start_at);
          const en = e.end_at ? new Date(e.end_at) : new Date(s.getTime() + 30 * 60000);
          const left = (it.lane / it.lanes) * 100;
          const width = (1 / it.lanes) * 100;
          return `<button type="button" class="blk ${esc(e.status)}" data-open="${e.id}" title="${esc(e.title)}"
            style="--c:${esc(c)};top:${it.top}px;height:${it.height}px;left:calc(${left}% + 2px);width:calc(${width}% - 5px)">
            <b>${esc(e.title)}</b>${it.height >= 32 ? `<i>${hm(s)}${e.end_at ? "–" + hm(en) : ""}</i>` : ""}</button>`;
        })
        .join("");
      // 跨天日程的延续段：从当天 00:00 画到结束时间
      const dayStart = startOfDay(d).getTime();
      const contBlocks = dayList
        .filter((e) => e._cont && !e.all_day)
        .map((e) => {
          const c = (CATS[e.category] || CATS.other).c;
          const en = new Date(e.end_at);
          const endMin = Math.min(1440, Math.max(10, (en.getTime() - dayStart) / 60000));
          const h = Math.max(14, endMin * (HOUR_PX / 60));
          const tail = endMin < 1440 ? `延续至 ${hm(en)}` : "延续";
          return `<button type="button" class="blk cont ${esc(e.status)}" data-open="${e.id}" title="${esc("延续：" + e.title)}"
            style="--c:${esc(c)};top:0;height:${h}px;left:calc(0% + 2px);width:calc(100% - 5px)">
            <b>↳ ${esc(e.title)}</b>${h >= 32 ? `<i>${tail}</i>` : ""}</button>`;
        })
        .join("");
      const nowLine = sameDay(d, now) ? `<div class="now" style="top:${nowTop}px"></div>` : "";
      return `<div class="col ${isWeekend(d) ? "weekend" : ""}" style="height:${24 * HOUR_PX}px">${contBlocks}${blocks}${nowLine}</div>`;
    })
    .join("");

  return `<div class="wk">
    <div class="wk-scroll">
      <div class="wk-inner ${cols === 1 ? "one" : ""}" style="--cols:${cols};--hh:${HOUR_PX}px">
        <div class="wk-top">
          ${cols > 1 ? `<div class="wk-head"><div></div>${head}</div>` : ""}
          <div class="allday"><div></div>${allDay}</div>
        </div>
        <div class="tg" id="tg">
          <div class="gut">${hours}</div>
          ${colsHtml}
        </div>
      </div>
    </div>
  </div>`;
}

/* ───────────── 清单视图 ───────────── */

/* 手机上「周」用按天分段的日程表，比 7 列时间轴更好读 */
function renderWeekAgenda(days) {
  const byDay = eventsByDay(visibleEvents());
  const today = new Date();
  const html = days
    .map((d) => {
      const list = byDay.get(ymd(d)) || [];
      const rows = list.length
        ? list
            .map((e) => {
              const c = (CATS[e.category] || CATS.other).c;
              const time = e._cont ? "延续" : e.all_day ? "全天" : hm(new Date(e.start_at));
              return `<button type="button" class="lrow ${esc(e.status)}${e._cont ? " cont" : ""}" data-open="${e.id}" style="--c:${esc(c)}">
                <span class="lt">${time}</span>
                <i class="ld"></i>
                <span class="ln">${esc(e.title)}</span>
                <span class="lm">${esc(e.created_by || "")}</span>
              </button>`;
            })
            .join("")
        : `<p class="empty" style="padding:14px 0;text-align:left;font-size:12px">没有安排</p>`;
      const tag = sameDay(d, today) ? " · 今天" : "";
      return `<div class="lgroup">
        <div class="lg-date">${d.getMonth() + 1}月${d.getDate()}日 周${
          WEEKDAY[(d.getDay() + 6) % 7].slice(1)
        }<em>${tag}</em></div>
        ${rows}
      </div>`;
    })
    .join("");
  return `<div class="list">${html}</div>`;
}

/* ───────────── 看板：首页总览 ───────────── */

function renderDash() {
  const now = new Date();
  const today = startOfDay(now);
  const todayKey = ymd(today);
  const byDay = eventsByDay(visibleEvents());
  const list = S.events.filter((e) => !e._cont && !(e.boss_id && S.hidden.has(e.boss_id)));
  const q = S.q.trim().toLowerCase();
  const shown = q
    ? list.filter((e) =>
        [e.title, e.place, e.attendees, e.note].filter(Boolean).some((v) => String(v).toLowerCase().includes(q))
      )
    : list;

  const todays = (byDay.get(todayKey) || []).filter((e) => !e._cont);
  const inRange = (e, a, b) => {
    const s = new Date(e.start_at);
    return s >= a && s < b;
  };
  const wkStart = startOfWeek(today);
  const week = shown.filter((e) => inRange(e, wkStart, addDays(wkStart, 7)));
  const mStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const mEnd = new Date(today.getFullYear(), today.getMonth() + 1, 1);
  const month = shown.filter((e) => inRange(e, mStart, mEnd));
  const pending = month.filter((e) => e.status === "pending").length;

  const upcoming = shown
    .filter((e) => e.status !== "canceled" && e.status !== "done")
    .filter((e) => new Date(e.start_at).getTime() >= Date.now())
    .sort((a, b) => new Date(a.start_at) - new Date(b.start_at))[0];

  const rows = todays
    .slice()
    .sort((a, b) => Number(b.all_day) - Number(a.all_day) || new Date(a.start_at) - new Date(b.start_at))
    .map((e) => {
      const cat = CATS[e.category] || CATS.other;
      const time = e.all_day ? "全天" : hm(new Date(e.start_at)) + (e.end_at ? "–" + hm(new Date(e.end_at)) : "");
      const meta = [e.place, e.attendees].filter(Boolean).join(" · ");
      const off = e.status === "done" || e.status === "canceled";
      return `<button type="button" class="drow${off ? " off" : pastCls(e)}" data-open="${e.id}" style="--c:${cat.c}">
        <span class="dt">${esc(time)}</span>
        <span class="dti">${esc(e.title)}${e.status === "pending" ? '<em class="dp">待确认</em>' : ""}</span>
        ${meta ? `<span class="dpl">${esc(meta)}</span>` : ""}
      </button>`;
    })
    .join("");

  const nextDays = Array.from({ length: 7 }, (_, i) => addDays(today, i + 1));
  const counts = nextDays.map((d) => (byDay.get(ymd(d)) || []).length);
  const maxC = Math.max(1, ...counts);
  const bars = nextDays
    .map((d, i) => {
      const n = counts[i];
      const w = Math.round((n / maxC) * 100);
      return `<button type="button" class="dbar${n ? "" : " zero"}" data-day="${ymd(d)}">
        <span class="dd">${d.getDate()}</span>
        <span class="dw">${WEEKDAY[(d.getDay() + 6) % 7].slice(1)}</span>
        <i class="dfill" style="--w:${n ? w : 0}"></i>
        <b>${n || ""}</b>
      </button>`;
    })
    .join("");

  const catTotal = month.length;
  const catRows = Object.keys(CATS)
    .map((k) => {
      const n = month.filter((e) => (e.category || "other") === k).length;
      const pct = catTotal ? Math.round((n / catTotal) * 100) : 0;
      return `<div class="dcat" style="--c:${CATS[k].c}"><i></i><span>${CATS[k].n}</span><b>${n}</b><em style="--w:${pct}%"></em></div>`;
    })
    .join("");

  const nextTxt = upcoming ? `${hm(new Date(upcoming.start_at))} ${upcoming.title}` : "没有待办";

  return `<div class="dash">
    <div class="dash-kpis">
      <div class="kpi"><span>今天</span><b>${todays.length}<i>场</i></b></div>
      <div class="kpi"><span>本周</span><b>${week.length}<i>场</i></b></div>
      <div class="kpi"><span>待确认</span><b class="${pending ? "warn" : ""}">${pending}<i>场</i></b></div>
      <div class="kpi wide"><span>下一场</span><b class="next">${esc(nextTxt)}</b></div>
    </div>
    <div class="dash-grid">
      <section class="dcard">
        <header><h2>今天</h2><em>${todays.length ? todays.length + " 场" : ""}</em></header>
        <div class="dlist">${rows || '<p class="dempty">今天没有日程</p>'}</div>
      </section>
      <section class="dcard">
        <header><h2>未来 7 天</h2><em>共 ${counts.reduce((a, b) => a + b, 0)} 场</em></header>
        <div class="dbars">${bars}</div>
      </section>
    </div>
    <section class="dcard">
      <header><h2>本月类别</h2><em>${catTotal} 场</em></header>
      <div class="dcats">${catRows}</div>
    </section>
  </div>`;
}

function renderList() {
  const byDay = eventsByDay(visibleEvents());
  const keys = [...byDay.keys()].sort();
  if (!keys.length) return `<div class="list"><p class="empty">这个月还没有安排</p></div>`;

  const html = keys
    .map((key) => {
      const d = parseDate(key);
      const rows = byDay
        .get(key)
        .map((e) => {
          const c = (CATS[e.category] || CATS.other).c;
          const time = e._cont ? "延续" : e.all_day ? "全天" : hm(new Date(e.start_at));
          const meta = [e.created_by ? `${e.created_by} 添加` : "", e.place]
            .filter(Boolean)
            .join(" · ");
          return `<button type="button" class="lrow ${esc(e.status)}${pastCls(e)}${e._cont ? " cont" : ""}" data-open="${e.id}"${e._cont ? "" : dragAttrs(e)} style="--c:${esc(c)}">
            <span class="lt">${time}</span>
            <i class="ld"></i>
            <span class="ln">${esc(e.title)}</span>
            <span class="lm">${esc(meta)}</span>
          </button>`;
        })
        .join("");
      return `<div class="lgroup">
        <div class="lg-date">${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAY[(d.getDay() + 6) % 7].slice(1)}<em>${rows ? "" : ""}</em></div>
        ${rows}
      </div>`;
    })
    .join("");

  return `<div class="list">${html}</div>`;
}

/* ───────────── 拖拽改日期 ───────────── */

/* 操作人：移动、删除也要能用它写进操作记录；不知道是谁时问一次并记住 */
function ensureActor() {
  let who = operName();
  if (who) return who;
  try {
    const v = (window.prompt("谁在操作？（会记进操作日志，之后不再问）") || "").trim();
    if (v) {
      S.oper = v;
      try { localStorage.setItem("bs_oper", v); } catch (_) { /* 隐私模式忽略 */ }
      renderOperator();
      who = v;
    }
  } catch (_) { /* 弹窗被拦时忽略 */ }
  return who;
}

async function moveToDay(id, key) {
  const item = S.events.find((x) => x.id === Number(id));
  if (!item) return;
  const oldStart = new Date(item.start_at);
  const target = parseDate(key);
  if (sameDay(oldStart, target)) return;

  const ns = new Date(target.getFullYear(), target.getMonth(), target.getDate(), oldStart.getHours(), oldStart.getMinutes());
  const body = { start_at: ns.toISOString(), actor: ensureActor() };
  if (item.end_at) {
    const dur = new Date(item.end_at).getTime() - oldStart.getTime();
    body.end_at = new Date(ns.getTime() + Math.max(0, dur)).toISOString();
  }

  try {
    const saved = await api(`/api/schedules/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    toast(`已挪到 ${target.getMonth() + 1}月${target.getDate()}日 ${hm(ns)}`);
    if (saved && Array.isArray(saved.duplicates) && saved.duplicates.length) {
      toast(`提醒：这一天已经有同名日程「${saved.title}」`);
    }
    await refresh();
    await loadLogs();
    renderLogs();
  } catch (err) {
    toast(err.message || "移动失败");
  }
}

/* ───────────── 手机访问地址与二维码 ───────────── */

function drawQr(url) {
  const box = $("#qrBox");
  if (!box) return;
  if (!url) {
    box.innerHTML = `<span class="qr-empty">没有可用的局域网地址</span>`;
    return;
  }
  try {
    const qr = window.qrcode(0, "M");
    qr.addData(url);
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 1, scalable: true });
  } catch (err) {
    box.innerHTML = `<span class="qr-empty">二维码生成失败</span>`;
  }
}

async function loadNet() {
  try {
    const net = await api("/api/net");
    const lan = (net.lan && net.lan[0] && net.lan[0].url) || "";
    const a = $("#netLocal");
    const b = $("#netLan");
    if (a) a.textContent = net.local || "";
    if (b) b.textContent = lan || "未接入局域网";
    drawQr(lan || net.local);
  } catch (_) {
    const b = $("#netLan");
    if (b) b.textContent = "读取失败";
  }
}

/* ───────────── 渲染主流程 ───────────── */

function renderTitle() {
  const c = S.cursor;
  const t = $("#periodTitle");
  const nav = $(".titlebar .nav");
  if (S.view === "dash") {
    // 看板不分"上一个月/下一个"，标题写今天，翻页按钮让位
    const now = new Date();
    t.textContent = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 周${
      WEEKDAY[(now.getDay() + 6) % 7].slice(1)
    }`;
    if (nav) nav.style.visibility = "hidden";
    if (t.textContent !== S._titleShown) {
      S._titleShown = t.textContent;
      if (!S._quiet) replayAnim(t, "anim");
    }
    return;
  }
  if (nav) nav.style.visibility = "";
  if (S.view === "month" || S.view === "list") {
    t.textContent = `${c.getFullYear()}年${c.getMonth() + 1}月`;
  } else if (S.view === "week") {
    const s0 = startOfWeek(c);
    const e0 = addDays(s0, 6);
    const sameMonth = s0.getMonth() === e0.getMonth();
    t.textContent = sameMonth
      ? `${s0.getFullYear()}年${s0.getMonth() + 1}月${s0.getDate()}日 – ${e0.getDate()}日`
      : `${s0.getMonth() + 1}月${s0.getDate()}日 – ${e0.getMonth() + 1}月${e0.getDate()}日`;
  } else {
    t.textContent = `${c.getFullYear()}年${c.getMonth() + 1}月${c.getDate()}日 周${
      WEEKDAY[(c.getDay() + 6) % 7].slice(1)
    }`;
  }
  // 左右按钮的字跟着视图走：月视图读「上月/下月」，日视图读「前一天/后一天」，
  // 免得两个光秃秃的箭头被当成"昨天、前天"
  const pair =
    S.view === "month" || S.view === "list"
      ? ["上月", "下月", "上个月", "下个月"]
      : S.view === "week"
        ? ["上周", "下周", "上一周", "下一周"]
        : ["前一天", "后一天", "前一天", "后一天"];
  [["#prevBtn", 0, 2], ["#nextBtn", 1, 3]].forEach(([sel, iShort, iLong]) => {
    const btn = $(sel);
    if (!btn) return;
    const lbl = btn.querySelector(".lbl");
    if (lbl) lbl.textContent = pair[iShort];
    btn.setAttribute("aria-label", pair[iLong]);
    btn.title = pair[iLong];
  });
  // 期间标题换字时轻轻上浮一下，翻月不会像"整块刷新"
  if (t.textContent !== S._titleShown) {
    S._titleShown = t.textContent;
    if (!S._quiet) replayAnim(t, "anim");
  }
}

function render() {
  renderTitle();
  $$("#viewSeg button").forEach((btn) => btn.classList.toggle("on", btn.dataset.view === S.view));
  const board = $("#board");

  if (S.view === "dash") {
    board.innerHTML = renderDash();
  } else if (S.view === "month") {
    board.innerHTML = renderMonth();
    requestAnimationFrame(fitMonthCells);
  } else if (S.view === "week") {
    const s0 = startOfWeek(S.cursor);
    const days = Array.from({ length: 7 }, (_, i) => addDays(s0, i));
    if (window.innerWidth <= 760) {
      board.innerHTML = renderWeekAgenda(days);
    } else {
      board.innerHTML = renderTimeGrid(days);
      const tg = $("#tg");
      if (tg) tg.scrollTop = Math.max(0, 7.5 * HOUR_PX - 8);
    }
  } else if (S.view === "day") {
    board.innerHTML = renderTimeGrid([startOfDay(S.cursor)]);
    const tg = $("#tg");
    if (tg) tg.scrollTop = Math.max(0, 7.5 * HOUR_PX - 8);
  } else {
    board.innerHTML = renderList();
  }
  renderSidebar();
  renderPanel();
  renderFilterTip();
  // 只有"用户主动换视图/翻页"才播入场动效；后台 60 秒静默同步用的是 render()，
  // 走 S._quiet 开关，避免每分钟整块日历闪一下
  if (!S._quiet) {
    // 事件条依次浮起：给每块一个序号，CSS 按序号错峰，播完就撤掉 class，
    // 免得 animation 的 fill 状态压住 hover 的位移
    board.querySelectorAll(".ev, .blk").forEach((n, i) => n.style.setProperty("--i", Math.min(i, 18)));
    replayAnim(board, "anim");
  }
}

/* 搜索条件生效时说清楚"是被筛掉了"，不然日历一空就像日程丢了 */
function renderFilterTip() {
  const board = $("#board");
  const host = board && board.parentElement;
  if (!host) return;
  let tip = $("#filterTip");
  const q = (S.q || "").trim();
  if (!q) {
    if (tip) tip.remove();
    return;
  }
  const hit = visibleEvents().length;
  if (!tip) {
    tip = document.createElement("div");
    tip.id = "filterTip";
    tip.className = "filter-tip";
    tip.addEventListener("click", (ev) => {
      if (!ev.target.closest("[data-filter-clear]")) return;
      const el = $("#searchInput");
      if (el) {
        el.value = "";
        el.dataset.touched = "1";
      }
      S.q = "";
      render();
    });
    host.insertBefore(tip, board);
  }
  tip.innerHTML = `<span>正在按“${esc(q)}”筛选 · 命中 ${hit} 条</span><button type="button" data-filter-clear>清除筛选</button>`;
}

/* ───────────── 到点提醒（页面内弹窗，带倒计时） ───────────── */

const DUE = { on: true, secs: 10 };
const dueDone = new Set(); // 已提醒过的「id@开始时间」，同一场不会重复弹
let dueTimer = null;

function loadDuePref() {
  try {
    const raw = localStorage.getItem("bs_due");
    if (!raw) return;
    const s = JSON.parse(raw);
    if (s && typeof s.on === "boolean") DUE.on = s.on;
    if (s && Number.isFinite(s.secs)) DUE.secs = Math.min(60, Math.max(3, Math.round(s.secs)));
  } catch (_) { /* 存坏了就用默认值 */ }
}

function saveDuePref() {
  try { localStorage.setItem("bs_due", JSON.stringify(DUE)); } catch (_) {}
}

function renderDuePref() {
  const on = $("#dueOn");
  if (on) on.checked = DUE.on;
  const v = $("#vDue");
  if (v) v.textContent = DUE.secs;
}

function dueKey(e) {
  return e.id + "@" + e.start_at;
}

/* 每 10 秒扫一次：只认 2 分钟内刚开始的、非全天、未完成/未取消的日程 */
function checkDue() {
  if (!DUE.on || S.editing) return;
  const card = $("#dueCard");
  if (card && !card.hidden) return;
  const now = Date.now();
  const hit = (S.events || []).find((e) => {
    if (!e.start_at || e.all_day) return false;
    if (e.status === "done" || e.status === "canceled") return false;
    if (dueDone.has(dueKey(e))) return false;
    const st = new Date(e.start_at).getTime();
    return st <= now && now - st < 120000;
  });
  if (hit) showDue(hit);
}

function showDue(ev) {
  const card = $("#dueCard");
  const scrim = $("#dueScrim");
  if (!card || !scrim) return;
  dueDone.add(dueKey(ev));
  card.dataset.id = ev.id;
  card.dataset.start = ev.start_at;
  const clock = $("#dueClock");
  if (clock) {
    const s = hm(new Date(ev.start_at));
    clock.textContent = ev.end_at ? `${s}–${hm(new Date(ev.end_at))}` : s;
  }
  const title = $("#dueTitle");
  if (title) title.textContent = ev.title || "未命名日程";
  const meta = $("#dueMeta");
  const extra = [ev.place, ev.attendees].filter(Boolean).join(" · ");
  if (meta) {
    meta.textContent = extra;
    meta.hidden = !extra;
  }
  scrim.hidden = false;
  card.hidden = false;
  requestAnimationFrame(() => {
    scrim.classList.add("on");
    card.classList.add("on");
  });
  startDueCountdown();
}

function startDueCountdown() {
  const left = $("#dueLeft");
  const bar = $("#dueBar");
  const total = Math.min(60, Math.max(3, DUE.secs || 10));
  let remain = total;
  if (left) left.textContent = remain;
  if (bar) {
    bar.style.animation = "none";
    void bar.offsetWidth; // 强制重排，让动画每次都从头播
    bar.style.animation = `dueBarRun ${total}s linear forwards`;
  }
  clearInterval(dueTimer);
  dueTimer = setInterval(() => {
    remain -= 1;
    if (left) left.textContent = Math.max(0, remain);
    if (remain <= 0) hideDue();
  }, 1000);
}

function hideDue() {
  clearInterval(dueTimer);
  dueTimer = null;
  const card = $("#dueCard");
  const scrim = $("#dueScrim");
  if (card) {
    card.classList.remove("on");
    setTimeout(() => {
      if (card && !card.classList.contains("on")) card.hidden = true;
    }, 200);
  }
  if (scrim) {
    scrim.classList.remove("on");
    setTimeout(() => {
      if (scrim && !scrim.classList.contains("on")) scrim.hidden = true;
    }, 200);
  }
}

/* 重播一次入场动画：先摘掉 class 触发 reflow，再加回去，播完自动摘除 */
function replayAnim(el, cls, ttl = 460) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  clearTimeout(el._animT);
  el._animT = setTimeout(() => el.classList.remove(cls), ttl);
}

async function refresh() {
  await loadEvents();
  render();
}

/* 点到的日期如果不在当前已取数的范围内，先把范围挪过去再取一次，
   否则会出现「点了一下别的日期，日程就全不见了」 */
async function ensureDayLoaded(date) {
  const d = startOfDay(date);
  const r = S._range;
  if (S.loaded && r && d >= r[0] && d < r[1]) return false;
  S.cursor = d;
  S.selected = d;
  await loadEvents();
  return true;
}

/* ───────────── 当天浮层 ───────────── */

function openDayPopover(anchor, key) {
  const pop = $("#dayPopover");
  const list = (eventsByDay(visibleEvents()).get(key) || []);
  const d = parseDate(key);
  const li = lunarInfo(d);
  pop.innerHTML = `<div class="pv-head">${d.getMonth() + 1}月${d.getDate()}日 周${
    WEEKDAY[(d.getDay() + 6) % 7].slice(1)
  }${li ? `<span class="pv-lun">${esc(li.lunarText)}${li.term ? " · " + esc(li.term) : ""}${
    li.fest ? " · " + esc(li.fest) : ""
  }</span>` : ""}<em>${list.length} 项</em></div>
    ${list
      .map((e) => {
        const c = (CATS[e.category] || CATS.other).c;
        return `<button type="button" class="pv-row ${esc(e.status)}${e._cont ? " cont" : ""}" data-open="${e.id}" style="--c:${esc(c)}">
          <span class="pv-t">${e._cont ? "延续" : e.all_day ? "全天" : hm(new Date(e.start_at))}</span>
          <i class="pv-d"></i>
          <span class="pv-n">${esc(e.title)}</span>
          <span class="pv-m">${esc(e.created_by || "")}</span>
        </button>`;
      })
      .join("")}
    <div class="pv-foot">
      <button type="button" data-add="${key}">新日程</button>
      <button type="button" data-copyday="${key}">复制这天</button>
    </div>`;

  pop.hidden = false;
  $("#popoverScrim").hidden = false;

  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  let left = r.left;
  let top = r.bottom + 6;
  if (left + w > window.innerWidth - 10) left = window.innerWidth - w - 10;
  if (top + h > window.innerHeight - 10) top = Math.max(10, r.top - h - 6);
  if (window.innerWidth > 760) {
    pop.style.left = `${Math.max(10, left)}px`;
    pop.style.top = `${top}px`;
  }
}

function closePopover() {
  $("#dayPopover").hidden = true;
  $("#popoverScrim").hidden = true;
}

/* ───────────── 表单 ───────────── */

const sheet = $("#sheet");
const el = sheet.elements;

function renderChips() {
  $("#catChips").innerHTML = Object.entries(CATS)
    .map(
      ([k, v]) =>
        `<button type="button" data-cat="${k}" class="${S.formCat === k ? "on" : ""}" style="${
          S.formCat === k ? "" : ""
        }">${v.n}</button>`
    )
    .join("");
  $("#priChips").innerHTML = Object.entries(PRI)
    .map(
      ([k, v]) =>
        `<button type="button" data-pri="${k}" class="${S.formPri === k ? "on" : ""}">${v}</button>`
    )
    .join("");
}

function syncAllDay() {
  const on = el.all_day.checked;
  el.start.disabled = on;
  el.end.disabled = on;
}

/* 日程默认记到老板名下：优先找名字/职务里带“老板、董事长、总经理、CEO”的对象，否则用第一个 */
function defaultBossId() {
  const named = S.bosses.find((b) => /老板|董事长|总经理|总裁|CEO/i.test(`${b.name} ${b.title || ""}`));
  const pick = named || S.bosses[0];
  return pick ? pick.id : null;
}

/* 新建日程的默认时间：从「下一个半点」起，往后推 hours 小时 */
function nextSlot(hours = 0) {
  const n = new Date();
  n.setMinutes(n.getMinutes() > 30 ? 60 : 30, 0, 0);
  n.setHours(n.getHours() + hours);
  return `${pad(n.getHours())}:${pad(n.getMinutes())}`;
}

function openSheet(event, defaults = {}) {
  S.editing = event || null;

  const target = event
    ? {
        title: event.title,
        date: ymd(new Date(event.start_at)),
        all_day: event.all_day,
        start: hm(new Date(event.start_at)),
        end: event.end_at ? hm(new Date(event.end_at)) : "",
        category: event.category,
        status: event.status,
        priority: event.priority,
        place: event.place,
        attendees: event.attendees,
        note: event.note,
        recurrence: event.recurrence || "",
        recurrence_until: event.recurrence_until
          ? ymd(new Date(event.recurrence_until))
          : "",
      }
    : {
        title: "",
        date: defaults.date || ymd(S.selected),
        all_day: false,
        start: defaults.start || nextSlot(0),
        end: defaults.end || nextSlot(1),
        category: "meeting",
        status: "confirmed",
        priority: "normal",
        place: "",
        attendees: "",
        note: "",
        recurrence: "",
        recurrence_until: "",
      };

  el.title.value = target.title || "";
  el.date.value = target.date;
  el.all_day.checked = Boolean(target.all_day);
  el.start.value = target.start || "";
  el.end.value = target.end || "";
  el.status.value = target.status || "confirmed";
  el.place.value = target.place || "";
  el.attendees.value = target.attendees || "";
  el.note.value = target.note || "";
  if (el.recurrence) el.recurrence.value = target.recurrence || "";
  if (el.recurrence_until) el.recurrence_until.value = target.recurrence_until || "";
  syncRecField();

  S.formCat = target.category || "meeting";
  S.formPri = target.priority || "normal";
  renderChips();
  syncAllDay();

  $("#sheetTitle").textContent = event ? "编辑日程" : "新日程";
  $("#deleteBtn").hidden = !event;
  const dsb = $("#deleteSeriesBtn");
  if (dsb) dsb.hidden = !(event && event.series_id);
  updateCrossDay();
  // 底部主按钮：新建叫「添加」，编辑叫「保存」，一按就明白
  const saveBtn = $("#saveBtn");
  if (saveBtn) saveBtn.textContent = event ? "保存" : "添加";

  // 添加人：编辑时只读显示原记录人；新建时本地模式可自己填，DooTask 模式自动取登录账号
  const operField = el.oper ? el.oper.closest(".oper-field") : null;
  if (operField) {
    const showOper = !event;
    operField.hidden = !showOper;
    if (showOper) el.oper.value = operName();
  }
  $("#sheetHint").textContent = event
    ? (event.created_by ? `由 ${event.created_by} 添加` : "")
    : (S.hosted && operName() ? `记录为 ${operName()}` : "");

  $("#scrim").hidden = false;
  sheet.hidden = false;
  updateConflict();
  setTimeout(() => el.title.focus(), 30);
}

function closeSheet() {
  sheet.hidden = true;
  $("#scrim").hidden = true;
  // 1.15.4：顺手把重叠提示收起，否则下次打开校验没通过时会露出上一条的旧提示
  const tip = $("#sheetConflict");
  if (tip) tip.hidden = true;
  const cd = $("#crossDay");
  if (cd) cd.hidden = true;
  S.editing = null;
}

// 选了重复才显示「重复到」，默认给三个月后
function syncRecField() {
  const sel = $("#recSel");
  const box = $("#recUntilField");
  const until = $("#recUntil");
  if (!sel || !box) return;
  const on = sel.value !== "";
  box.hidden = !on;
  if (on && until && !until.value) {
    const d = new Date();
    d.setMonth(d.getMonth() + 3);
    until.value = ymd(d);
  }
}

// 结束时间早于开始时间时，在时间后面标「次日」
function updateCrossDay() {
  const badge = $("#crossDay");
  if (!badge) return;
  const s = el.start.value;
  const e = el.end.value;
  if (!s || !e) { badge.hidden = true; return; }
  badge.hidden = !(e <= s);
}

function collect() {
  const dateStr = el.date.value;
  if (!el.title.value.trim()) throw new Error("请填写日程标题");
  if (!dateStr) throw new Error("请选择日期");

  const d = parseDate(dateStr);
  const allDay = el.all_day.checked;
  let startAt;
  let endAt = null;

  if (allDay) {
    startAt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0);
    endAt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 0);
  } else {
    const [sh, sm] = (el.start.value || "09:00").split(":").map(Number);
    startAt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), sh || 0, sm || 0, 0);
    if (el.end.value) {
      const [eh, em] = el.end.value.split(":").map(Number);
      endAt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), eh || 0, em || 0, 0);
      // 1.16.0：结束时间早于开始时间 = 跨到第二天（23:00 → 01:00 这种）
      if (endAt.getTime() === startAt.getTime()) throw new Error("结束时间不能和开始时间一样");
      if (endAt < startAt) {
        endAt = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, eh || 0, em || 0, 0);
      }
    }
  }

  const rec = el.recurrence ? el.recurrence.value : "";
  return {
    title: el.title.value.trim(),
    boss_id: (S.editing && S.editing.boss_id) || defaultBossId(),
    category: S.formCat,
    status: el.status.value,
    priority: S.formPri,
    all_day: allDay,
    start_at: startAt.toISOString(),
    end_at: endAt ? endAt.toISOString() : null,
    place: el.place.value.trim(),
    attendees: el.attendees.value.trim(),
    note: el.note.value.trim(),
    recurrence: rec,
    recurrence_until: rec && el.recurrence_until && el.recurrence_until.value
      ? new Date(el.recurrence_until.value + "T23:59:00").toISOString()
      : "",
    created_by: operName() || "",
    actor: operName() || "",
  };
}

/* 1.17.0：编辑重复系列里的某条时，先问改动要落到哪几条 */
function seriesChanged(p) {
  const e = S.editing;
  if (!e) return false;
  const iso = (v) => (v ? new Date(v).toISOString() : "");
  return (
    (e.title || "") !== p.title ||
    iso(e.start_at) !== iso(p.start_at) ||
    iso(e.end_at) !== iso(p.end_at) ||
    (e.recurrence || "") !== (p.recurrence || "") ||
    (e.place || "") !== (p.place || "")
  );
}

function pickScope() {
  return new Promise((resolve) => {
    const box = $("#scopePick");
    const scrim = $("#scopeScrim");
    if (!box || !scrim) {
      resolve("single");
      return;
    }
    const done = (v) => {
      box.hidden = true;
      scrim.hidden = true;
      box.removeEventListener("click", onClick);
      scrim.removeEventListener("click", onScrim);
      resolve(v);
    };
    const onClick = (ev) => {
      const b = ev.target.closest("[data-scope]");
      if (b) {
        done(b.dataset.scope);
        return;
      }
      if (ev.target.closest("#scopeCancel")) done("");
    };
    const onScrim = () => done("");
    box.addEventListener("click", onClick);
    scrim.addEventListener("click", onScrim);
    scrim.hidden = false;
    box.hidden = false;
  });
}

async function save(ev) {
  ev.preventDefault();
  let payload;
  try {
    payload = collect();
  } catch (err) {
    toast(err.message);
    return;
  }

  const btn = $('button[type="submit"]', sheet);
  let scope = "";
  if (S.editing && S.editing.series_id && seriesChanged(payload)) {
    scope = await pickScope();
    if (!scope) return;
  }
  btn.disabled = true;
  try {
    let saved = null;
    if (S.editing) {
      const body = Object.assign({}, payload);
      if (scope) body.scope = scope;
      saved = await api(`/api/schedules/${S.editing.id}`, { method: "PATCH", body: JSON.stringify(body) });
      toast(scope === "all" ? "整个系列已更新" : scope === "future" ? "这一天及以后已更新" : "已保存");
    } else {
      saved = await api("/api/schedules", { method: "POST", body: JSON.stringify(payload) });
      const d = new Date((saved && saved.start_at) || payload.start_at);
      const today = ymd(d) === ymd(new Date());
      toast(
        `已添加到 ${d.getMonth() + 1}月${d.getDate()}日 ${saved && saved.all_day ? "全天" : hm(d)}${
          today ? "" : "，已跳到这天"
        }`
      );
    }
    // 重复日程提醒：同一天、同名
    if (saved && Array.isArray(saved.duplicates) && saved.duplicates.length) {
      const t = hm(new Date(saved.duplicates[0].start_at));
      toast(`提醒：这一天已经有同名日程「${saved.title}」（${t}）`);
    }
    closeSheet();
    // 先定位到这条日程那天，再按那一天的范围取数——顺序反了会出现
    // 「保存完看不见、刷新才出来」（跨月新建时尤其明显）
    const target = new Date((saved && saved.start_at) || payload.start_at);
    jumpToDate(target);
    await refresh();
    await loadLogs();
    renderLogs();
  } catch (err) {
    toast(err.message || "保存失败");
  } finally {
    btn.disabled = false;
  }
}

/* 把视图定位到某一天：月/周/日视图翻到那个日期，右栏若停在“今日日程”且不是今天则切到“全部日程” */
function jumpToDate(date) {
  const d = startOfDay(date);
  S.selected = d;
  S.cursor = d;
  if (S.panelTab === "today" && !sameDay(d, new Date())) S.panelTab = "all";
  render();
  applyPanelTab();
}

async function removeEvent() {
  if (!S.editing) return;
  if (!window.confirm("删除这条日程？")) return;
  try {
    const who = ensureActor();
    await api(`/api/schedules/${S.editing.id}`, {
      method: "DELETE",
      body: JSON.stringify({ actor: who }),
    });
    toast("已删除");
    closeSheet();
    await refresh();
    await loadLogs();
    renderLogs();
  } catch (err) {
    toast(err.message || "删除失败");
  }
}

/* ───────────── 导出 / 复制 ───────────── */

async function exportXlsx() {
  const [from, to] = rangeOf(S.view === "list" || S.view === "dash" ? "month" : S.view, S.cursor);
  const url = `/api/export.xlsx?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(
    to.toISOString()
  )}`;
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new Error("导出失败");
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `老板日程-${S.cursor.getFullYear()}-${pad(S.cursor.getMonth() + 1)}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast("已导出 Excel");
  } catch (err) {
    toast(err.message);
  }
}

async function exportIcs() {
  const [from, to] = rangeOf(S.view === "list" || S.view === "dash" ? "month" : S.view, S.cursor);
  const url = `/api/export.ics?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(
    to.toISOString()
  )}`;
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new Error("导出失败");
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `老板日程-${S.cursor.getFullYear()}${pad(S.cursor.getMonth() + 1)}.ics`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast("已导出 .ics");
  } catch (err) {
    toast(err.message);
  }
}

async function removeSeries() {
  if (!S.editing || !S.editing.series_id) return;
  if (!window.confirm("删除这个重复日程的全部日期？已过去的不受影响。")) return;
  try {
    await api(`/api/schedules/${S.editing.id}?series=1`, {
      method: "DELETE",
      body: JSON.stringify({ actor: ensureActor() }),
    });
    toast("整个系列已删除");
    closeSheet();
    await refresh();
    await loadLogs();
    renderLogs();
  } catch (err) {
    toast(err.message || "删除失败");
  }
}

/* 导出菜单：点「导出」先选 Excel 还是 .ics */
function bindExportMenu() {
  const btn = $("#exportBtn");
  const menu = $("#exportMenu");
  if (!btn || !menu) return;
  const place = () => {
    const r = btn.getBoundingClientRect();
    menu.style.top = `${Math.round(r.bottom + 6)}px`;
    menu.style.right = `${Math.max(10, Math.round(window.innerWidth - r.right))}px`;
  };
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!menu.hidden) {
      menu.hidden = true;
      return;
    }
    place();
    menu.hidden = false;
  });
  menu.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-export]");
    if (!b) return;
    menu.hidden = true;
    if (b.dataset.export === "xlsx") exportXlsx();
    else exportIcs();
  });
  document.addEventListener("click", (ev) => {
    if (!menu.hidden && !menu.contains(ev.target)) menu.hidden = true;
  });
  window.addEventListener("resize", () => {
    if (!menu.hidden) place();
  });
}

/* ───────────── 手机日历订阅（1.17.0） ───────────── */

let feedUrls = [];

function feedSay(text, bad) {
  const m = $("#feedMsg");
  if (!m) return;
  m.textContent = text || "";
  m.classList.toggle("bad", Boolean(bad));
}

async function loadFeed() {
  const inp = $("#feedUrl");
  if (!inp) return;
  try {
    const r = await api("/api/settings/feed");
    feedUrls = (r && r.urls) || [];
    const lan = feedUrls.find((x) => x.name !== "本机") || feedUrls[0];
    inp.value = lan ? lan.url : "";
  } catch (_) {
    /* 老版本后端没有这个接口，静默跳过 */
  }
}

async function copyFeed() {
  const inp = $("#feedUrl");
  const text = inp ? inp.value : "";
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    feedSay("已复制，粘到手机日历的「添加订阅日历」里");
  } catch (_) {
    try {
      inp.select();
      document.execCommand("copy");
      feedSay("已复制，粘到手机日历的「添加订阅日历」里");
    } catch (e2) {
      feedSay("复制失败，请手动选中复制", true);
    }
  }
}

async function resetFeed() {
  if (!window.confirm("重新生成后，手机里已添加的订阅会失效，需要重新添加一次。确定？")) return;
  const btn = $("#feedReset");
  if (btn) btn.disabled = true;
  try {
    const r = await api("/api/settings/feed", { method: "POST", body: JSON.stringify({ reset: true }) });
    feedUrls = (r && r.urls) || [];
    const lan = feedUrls.find((x) => x.name !== "本机") || feedUrls[0];
    const inp = $("#feedUrl");
    if (inp && lan) inp.value = lan.url;
    feedSay("已换新地址，请在手机上重新添加");
  } catch (err) {
    feedSay(err.message || "重新生成失败", true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ───────────── 到点提醒（webhook） ───────────── */

async function loadPush() {
  const url = $("#pushUrl");
  if (!url) return;
  try {
    const r = await api("/api/settings/push");
    url.value = r.url || "";
    $("#pushAhead").value = r.ahead || 15;
    $("#pushOn").checked = Boolean(r.enabled);
  } catch (_) {
    /* 老版本后端没有这个接口，静默跳过 */
  }
}

function pushMsg(text, bad) {
  const m = $("#pushMsg");
  if (!m) return;
  m.textContent = text || "";
  m.classList.toggle("bad", Boolean(bad));
}

async function savePush() {
  const btn = $("#pushSave");
  if (btn) btn.disabled = true;
  try {
    const body = {
      url: $("#pushUrl").value.trim(),
      ahead: Number($("#pushAhead").value) || 15,
      enabled: $("#pushOn").checked,
    };
    if (body.enabled && !body.url) throw new Error("开推送前先填 webhook 地址");
    await api("/api/settings/push", { method: "POST", body: JSON.stringify(body) });
    pushMsg("已保存" + (body.enabled ? "，到点会推送到手机" : "（推送关闭）"));
    toast("设置已保存");
  } catch (err) {
    pushMsg(err.message || "保存失败", true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function testPush() {
  const btn = $("#pushTest");
  if (btn) btn.disabled = true;
  pushMsg("正在发送…");
  try {
    const r = await api("/api/settings/push/test", {
      method: "POST",
      body: JSON.stringify({ url: $("#pushUrl").value.trim() }),
    });
    if (r.ok) pushMsg("发送成功，看看手机上有没有收到");
    else pushMsg("没发出去：" + (r.detail || "地址可能不对"), true);
  } catch (err) {
    pushMsg(err.message || "发送失败", true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function copyDay(key) {
  const list = eventsByDay(visibleEvents()).get(key) || [];
  const d = parseDate(key);
  const head = `${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAY[(d.getDay() + 6) % 7].slice(1)}`;
  const body = list.length
    ? list
        .map((e) => {
          const t = e._cont
            ? "延续"
            : e.all_day
            ? "全天"
            : `${hm(new Date(e.start_at))}${e.end_at ? "–" + hm(new Date(e.end_at)) : ""}`;
          const extra = [e.place, e.attendees].filter(Boolean).join(" / ");
          return `${t} ${e.title}${extra ? `（${extra}）` : ""}`;
        })
        .join("\n")
    : "暂无安排";
  const text = `${head}\n${body}`;
  try {
    await navigator.clipboard.writeText(text);
    toast("当天清单已复制");
  } catch (_) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    toast("当天清单已复制");
  }
}

/* ───────────── 显示设置（字号 + 字体） ───────────── */

const FONTS = [
  { label: "系统默认", v: "" },
  { label: "微软雅黑", v: '"Microsoft YaHei", "PingFang SC", sans-serif' },
  { label: "等线", v: 'DengXian, "Microsoft YaHei", sans-serif' },
  { label: "宋体", v: '"Songti SC", SimSun, serif' },
  { label: "西文衬线", v: 'Georgia, "Times New Roman", serif' },
  { label: "等宽数字", v: 'Consolas, "SF Mono", Menlo, monospace' },
];

const STYLE_KEYS = ["num", "head", "lun", "ev", "clock"];
const STYLE_LIMIT = { num: [12, 44], head: [10, 28], lun: [8, 26], ev: [8, 32], clock: [14, 52] };

function baseStyle() {
  const w = window.innerWidth;
  const size = w >= 1600
    ? { num: 27, head: 18, lun: 15, ev: 17, clock: 38 }
    : w <= 760
      ? { num: 15.5, head: 12, lun: 10.5, ev: 13, clock: 20 }
      : { num: 23, head: 16, lun: 13, ev: 15, clock: 34 };
  return { ...size, fontNum: "", fontHead: "", fontLun: "", fontEv: "", fontClock: "" };
}

let STYLE = baseStyle();

function applyStyle(persist) {
  const r = document.documentElement.style;
  STYLE_KEYS.forEach((k) => r.setProperty(`--fs-${k}`, `${STYLE[k]}px`));
  ["Num", "Head", "Lun", "Ev", "Clock"].forEach((k) => {
    const key = `font${k}`;
    if (STYLE[key]) r.setProperty(`--font-${k.toLowerCase()}`, STYLE[key]);
    else r.removeProperty(`--font-${k.toLowerCase()}`);
  });
  const vName = { num: "vNum", head: "vHead", lun: "vLun", ev: "vEv", clock: "vClock" };
  Object.entries(vName).forEach(([k, id]) => {
    const el = document.getElementById(id);
    if (el) el.textContent = STYLE[k];
  });
  ["Num", "Head", "Lun", "Ev", "Clock"].forEach((k) => {
    const sel = document.getElementById(`f${k}`);
    if (sel) sel.value = STYLE[`font${k}`] || "";
  });
  if (persist) {
    try {
      localStorage.setItem("bs_style", JSON.stringify(STYLE));
    } catch (_) { /* 隐私模式忽略 */ }
  }
  if (S.view === "month") requestAnimationFrame(fitMonthCells);
}

function initStyle() {
  const base = baseStyle();
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem("bs_style") || "null");
  } catch (_) { saved = null; }
  STYLE = { ...base, ...(saved && typeof saved === "object" ? saved : {}) };
  STYLE_KEYS.forEach((k) => {
    const n = Number(STYLE[k]);
    STYLE[k] = Number.isFinite(n) ? Math.min(STYLE_LIMIT[k][1], Math.max(STYLE_LIMIT[k][0], n)) : base[k];
  });
  if (!saved) STYLE = { ...base };
  applyStyle(false);
  // 字体下拉
  const opts = FONTS.map((f) => `<option value="${f.v.replace(/"/g, "&quot;")}">${f.label}</option>`).join("");
  ["fNum", "fHead", "fLun", "fEv", "fClock"].forEach((id) => {
    const sel = document.getElementById(id);
    if (sel && !sel.options.length) sel.innerHTML = opts;
  });
  applyStyle(false);
}

/* ───────────── 主题色板（1.15.0）：只换强调色 ───────────── */

const ACCENTS = [
  { k: "crimson", n: "绯红", c: "#d93b32" },
  { k: "navy", n: "藏青", c: "#2f5580" },
  { k: "pine", n: "松绿", c: "#2f6b52" },
  { k: "clay", n: "赭石", c: "#9a5a34" },
  { k: "slate", n: "石板", c: "#3f5b6b" },
  { k: "graphite", n: "石墨", c: "#35353c" },
];

function applyAccent(key, persist) {
  const hit = ACCENTS.some((a) => a.k === key) ? key : "crimson";
  const rootEl = document.documentElement;
  /* 1.15.2：切换瞬间停掉颜色过渡。.num 这类元素带 background/color transition，
     变量一换会卡在旧主题色，必须整棵树先不做过渡再换色 */
  rootEl.classList.add("accent-swap");
  rootEl.dataset.accent = hit;
  /* 读一次布局把新色算完，再立刻撤掉 accent-swap；
     用同步重排而不是 rAF，页面在后台时 rAF 会被节流，class 会一直挂着导致全站没过渡 */
  void rootEl.offsetWidth;
  rootEl.classList.remove("accent-swap");
  const box = $("#swatches");
  if (box) {
    $$(".swatch", box).forEach((b) =>
      b.setAttribute("aria-checked", b.dataset.k === hit ? "true" : "false")
    );
  }
  if (persist) {
    try {
      localStorage.setItem("bs_accent", hit);
    } catch (_) { /* 隐私模式忽略 */ }
  }
}

function initAccent() {
  const box = $("#swatches");
  if (box) {
    box.innerHTML = ACCENTS.map(
      (a) =>
        `<button type="button" class="swatch" data-k="${a.k}" style="--sw:${a.c}" title="${a.n}" aria-label="${a.n}" role="radio" aria-checked="false"></button>`
    ).join("");
    box.addEventListener("click", (e) => {
      const b = e.target.closest(".swatch");
      if (b) applyAccent(b.dataset.k, true);
    });
  }
  let saved = "crimson";
  try {
    saved = localStorage.getItem("bs_accent") || "crimson";
  } catch (_) { saved = "crimson"; }
  applyAccent(saved, false);
}

/* ───────────── 时间重叠提示（1.15.0）：只提示，不拦保存 ───────────── */

function conflictOf(payload) {
  const s = new Date(payload.start_at).getTime();
  const e = payload.end_at ? new Date(payload.end_at).getTime() : s + 3600000;
  const hit = (S.events || []).find((x) => {
    if (S.editing && x.id === S.editing.id) return false;
    if (x.status === "canceled") return false;
    const xs = new Date(x.start_at).getTime();
    const xe = x.end_at ? new Date(x.end_at).getTime() : xs + 3600000;
    return xs < e && s < xe;
  });
  return hit || null;
}

function updateConflict() {
  const node = $("#sheetConflict");
  if (!node) return;
  if (sheet.hidden) { node.hidden = true; return; }
  let payload = null;
  try {
    payload = collect();
  } catch (_) {
    node.hidden = true;
    return;
  }
  const hit = conflictOf(payload);
  if (!hit) { node.hidden = true; return; }
  const when = hit.all_day ? "全天" : hm(new Date(hit.start_at));
  node.innerHTML = `<i aria-hidden="true">⚠</i><span>与 <b>${when} ${esc(hit.title)}</b> 时间重叠</span>`;
  node.hidden = false;
}

function openSetPanel() {  const panel = $("#setPanel");
  if (!panel) return;
  panel.hidden = false;
  applySetPane(S.setPane);
  renderDuePref();
  loadNet();
  loadFeed();
  loadLogs().then(renderLogs);
  loadUsers().then(renderUsers);
  const acct = $("#acctName");
  if (acct) acct.textContent = (S.me && (S.me.name || S.me.username)) || "—";
}

function closeSetPanel() {
  const panel = $("#setPanel");
  if (panel) panel.hidden = true;
  const scrim = $("#spScrim");
  if (scrim) scrim.hidden = true;
}

/* 设置弹窗左栏：日历显示 / 手机与局域网 / 操作记录 */
function applySetPane(name) {
  const pane = ["display", "net", "push", "logs", "account"].includes(name) ? name : "display";
  S.setPane = pane;
  $$(".sp-nav-item").forEach((el) => {
    const on = el.dataset.pane === pane;
    el.classList.toggle("on", on);
    el.setAttribute("aria-selected", on ? "true" : "false");
  });
  $$(".sp-pane").forEach((el) => el.classList.toggle("on", el.dataset.pane === pane));
  const box = $(".sp-content");
  if (box) box.scrollTop = 0;
}

/* 选中某天：月内就直接换选中环，跨月就把视图挪过去 */
function pickDate(key) {
  S.selected = parseDate(key);
  const d = S.selected;
  const inMonth = d.getFullYear() === S.cursor.getFullYear() && d.getMonth() === S.cursor.getMonth();
  if (!inMonth) {
    S.cursor = new Date(d.getFullYear(), d.getMonth(), 1);
    refresh();
    return;
  }
  $$(".day.sel").forEach((x) => x.classList.remove("sel"));
  const cell = $(`.day[data-date="${key}"]`);
  if (cell) cell.classList.add("sel");
  renderPanel();
}

/* ───────────── 交互绑定 ───────────── */

function bind() {
  $("#viewSeg").addEventListener("click", (ev) => {
    const btn = ev.target.closest("button[data-view]");
    if (!btn) return;
    S.view = btn.dataset.view;
    // 日/周视图要停在你选中的那天：之前从周视图切日视图会沿用周一，
    // 19 日的日程就"消失"在 14 日那天的空白时间轴里
    const base = startOfDay(S.selected || new Date());
    if (S.view === "week") S.cursor = startOfWeek(base);
    else if (S.view === "day") S.cursor = base;
    else S.cursor = base;
    if (S.view === "day" || S.view === "week") S.selected = base;
    refresh();
  });

  $("#prevBtn").addEventListener("click", () => {
    step(-1);
  });
  $("#nextBtn").addEventListener("click", () => {
    step(1);
  });
  $("#todayBtn").addEventListener("click", () => {
    const now = new Date();
    S.cursor = S.view === "week" ? startOfWeek(now) : startOfDay(now);
    S.selected = startOfDay(now);
    refresh();
  });

  function step(dir) {
    if (S.view === "month" || S.view === "list") S.cursor = addMonths(S.cursor, dir);
    else if (S.view === "week") S.cursor = addDays(S.cursor, dir * 7);
    else S.cursor = addDays(S.cursor, dir);
    // 翻动后把"选中那天"一起带走，右栏与新建默认日期才不会跟可视区域脱节
    if (S.view === "day" || S.view === "week") S.selected = startOfDay(S.cursor);
    refresh();
  }

  $("#addBtn").addEventListener("click", () => {
    openSheet(null, { date: ymd(S.selected) });
  });

  // 浏览器自动填充 / 密码管理器会把账号名直接塞进这个搜索框，
  // 一旦 S.q 变成账号名，所有日程都会被过滤掉——看着就像"日程全没了"。
  // 所以：没被用户点过就冒出来的值，一律还原。
  const qInput = $("#searchInput");
  qInput.addEventListener("focus", () => {
    qInput.dataset.touched = "1";
  });
  qInput.addEventListener("input", (ev) => {
    if (qInput.dataset.touched !== "1") {
      qInput.value = "";
      if (S.q) {
        S.q = "";
        render();
      }
      return;
    }
    S.q = ev.target.value;
    render();
  });

  $("#searchBox").addEventListener("click", () => {
    if (window.innerWidth > 760) return;
    $("#searchBox").classList.add("open");
    $("#searchInput").focus();
  });
  $("#searchInput").addEventListener("blur", () => {
    if (window.innerWidth > 760) return;
    setTimeout(() => {
      if (!$("#searchInput").value) $("#searchBox").classList.remove("open");
    }, 160);
  });

  const dueCardEl = $("#dueCard");
  if (dueCardEl) {
    const okBtn = $("#dueOk");
    const xBtn = $("#dueX");
    const scrimEl = $("#dueScrim");
    const openBtn = $("#dueOpen");
    if (okBtn) okBtn.addEventListener("click", hideDue);
    if (xBtn) xBtn.addEventListener("click", hideDue);
    if (scrimEl) scrimEl.addEventListener("click", hideDue);
    if (openBtn) {
      openBtn.addEventListener("click", () => {
        const id = Number(dueCardEl.dataset.id);
        hideDue();
        const item = (S.events || []).find((x) => x.id === id);
        if (item) openSheet(item);
      });
    }
  }
  const dueOnEl = $("#dueOn");
  if (dueOnEl) {
    renderDuePref();
    dueOnEl.addEventListener("change", () => {
      DUE.on = dueOnEl.checked;
      saveDuePref();
      if (DUE.on) checkDue();
    });
  }
  $$("[data-due]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const step = Number(btn.dataset.due) || 0;
      DUE.secs = Math.min(60, Math.max(3, (DUE.secs || 10) + step));
      saveDuePref();
      renderDuePref();
      const card = $("#dueCard");
      if (card && !card.hidden) startDueCountdown();
    });
  });

  bindExportMenu();
  const pushSaveBtn = $("#pushSave");
  if (pushSaveBtn) pushSaveBtn.addEventListener("click", savePush);
  const pushTestBtn = $("#pushTest");
  if (pushTestBtn) pushTestBtn.addEventListener("click", testPush);
  const pushUrlInput = $("#pushUrl");
  if (pushUrlInput) {
    pushUrlInput.addEventListener("input", () => pushMsg(""));
    loadPush();
  }
  const feedCopyBtn = $("#feedCopy");
  if (feedCopyBtn) {
    feedCopyBtn.addEventListener("click", copyFeed);
    loadFeed();
  }
  const feedResetBtn = $("#feedReset");
  if (feedResetBtn) feedResetBtn.addEventListener("click", resetFeed);
  const arpAdd = $("#arpAdd");
  if (arpAdd) arpAdd.addEventListener("click", () => openSheet(null, { date: ymd(new Date()) }));

  document.querySelectorAll(".arp-tab").forEach((el) => {
    el.addEventListener("click", () => {
      S.panelTab = el.dataset.tab === "today" ? "today" : "all";
      applyPanelTab();
    });
  });

  const todayBoxEl = $("#todayList");
  if (todayBoxEl) {
    todayBoxEl.addEventListener("click", (ev) => {
      const add = ev.target.closest("[data-add]");
      if (add) {
        openSheet(null, { date: add.dataset.add });
        return;
      }
      const item = ev.target.closest("[data-open]");
      if (item) openSheet(S.events.find((x) => String(x.id) === item.dataset.open));
    });
  }

  const alBox = $("#almanac");
  if (alBox) {
    alBox.addEventListener("click", (ev) => {
      const add = ev.target.closest("[data-add]");
      if (!add) return;
      openSheet(null, { date: add.dataset.add });
    });
  }

  const fsBtn = $("#fsBtn");
  const setPanel = $("#setPanel");
  if (fsBtn) {
    fsBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (setPanel.hidden) openSetPanel();
      else closeSetPanel();
    });
  }
  if (setPanel) {
    setPanel.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const stepBtn = ev.target.closest("[data-k][data-d]");
      if (stepBtn) {
        const k = stepBtn.dataset.k;
        const step = Number(stepBtn.dataset.d) * (k === "num" || k === "head" || k === "clock" ? 1 : 0.5);
        const lim = STYLE_LIMIT[k];
        STYLE[k] = Math.min(lim[1], Math.max(lim[0], Math.round((STYLE[k] + step) * 10) / 10));
        applyStyle(true);
        return;
      }
    });
    setPanel.addEventListener("change", (ev) => {
      const sel = ev.target.closest("select[data-k]");
      if (!sel) return;
      STYLE[sel.dataset.k] = sel.value;
      applyStyle(true);
    });
    $("#setClose").addEventListener("click", () => {
      closeSetPanel();
    });
    $$(".sp-nav-item").forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        applySetPane(el.dataset.pane);
      });
    });
    $("#setReset").addEventListener("click", () => {
      STYLE = baseStyle();
      applyStyle(true);
    });

    /* 账号与密码 */
    const pwMsg = $("#pwMsg");
    const say = (text, ok) => {
      if (!pwMsg) return;
      pwMsg.textContent = text || "";
      pwMsg.classList.toggle("ok", Boolean(ok));
    };
    const pwSave = $("#pwSave");
    if (pwSave) {
      pwSave.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const oldPwd = ($("#pwOld") || {}).value || "";
        const p1 = ($("#pwNew") || {}).value || "";
        const p2 = ($("#pwNew2") || {}).value || "";
        if (!oldPwd || !p1) return say("请填写当前密码和新密码");
        if (p1.length < 6) return say("新密码至少 6 位");
        if (p1 !== p2) return say("两次输入的新密码不一致");
        pwSave.disabled = true;
        try {
          await api("/api/password", { method: "POST", body: JSON.stringify({ old: oldPwd, new: p1 }) });
          say("密码已更新，下次登录用新密码", true);
          ["#pwOld", "#pwNew", "#pwNew2"].forEach((sel) => {
            const el = $(sel);
            if (el) el.value = "";
          });
        } catch (err) {
          say(err.message || "保存失败");
        } finally {
          pwSave.disabled = false;
        }
      });
    }
    const logoutBtn = $("#logoutBtn");
    if (logoutBtn) {
      logoutBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        try {
          await api("/api/logout", { method: "POST" });
        } catch (_) {
          /* 忽略，直接跳登录页 */
        }
        location.replace("/login.html");
      });
    }
  }
  document.addEventListener("click", (ev) => {
    const panel = $("#setPanel");
    if (panel && !panel.hidden && !ev.target.closest("#setPanel") && !ev.target.closest("#fsBtn")) closeSetPanel();
  });

  /* 拖拽：把日程条拖到某一天，时间跟着走，落到那天里按时间自动排好 */
  let dragId = 0;
  document.addEventListener("dragstart", (ev) => {
    const it = ev.target.closest("[data-drag]");
    if (!it) return;
    dragId = Number(it.dataset.drag);
    it.classList.add("dragging");
    try {
      ev.dataTransfer.setData("text/plain", String(dragId));
      ev.dataTransfer.effectAllowed = "move";
    } catch (_) { /* 老浏览器忽略 */ }
  });
  document.addEventListener("dragend", () => {
    dragId = 0;
    $$(".dragging").forEach((x) => x.classList.remove("dragging"));
    $$(".day.dragover").forEach((x) => x.classList.remove("dragover"));
  });
  document.addEventListener("dragover", (ev) => {
    if (!dragId) return;
    const cell = ev.target.closest(".day[data-date]");
    if (!cell) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
    $$(".day.dragover").forEach((x) => { if (x !== cell) x.classList.remove("dragover"); });
    cell.classList.add("dragover");
  });
  document.addEventListener("drop", (ev) => {
    if (!dragId) return;
    const cell = ev.target.closest(".day[data-date]");
    if (!cell) return;
    ev.preventDefault();
    const id = dragId;
    dragId = 0;
    $$(".day.dragover").forEach((x) => x.classList.remove("dragover"));
    moveToDay(id, cell.dataset.date);
  });

  const board = $("#board");
  board.addEventListener("click", async (ev) => {
    const open = ev.target.closest("[data-open]");
    if (open) {
      const item = S.events.find((x) => x.id === Number(open.dataset.open));
      if (item) openSheet(item);
      closePopover();
      return;
    }
    const dayBtn = ev.target.closest("[data-day]");
    if (dayBtn) {
      const d = parseDate(dayBtn.dataset.day);
      S.view = "day";
      S.selected = d;
      S.cursor = d;
      if (S.panelTab === "today" && !sameDay(d, new Date())) S.panelTab = "all";
      closePopover();
      refresh();
      return;
    }
    const more = ev.target.closest("[data-more]");
    if (more) {
      openDayPopover(more, more.dataset.more);
      return;
    }
    const add = ev.target.closest("[data-add]");
    if (add) {
      closePopover();
      openSheet(null, { date: add.dataset.add });
      return;
    }
    const cp = ev.target.closest("[data-copyday]");
    if (cp) {
      copyDay(cp.dataset.copyday);
      return;
    }
    const cell = ev.target.closest(".day[data-date]");
    if (cell) {
      S.selected = parseDate(cell.dataset.date);
      // 这一格不在已取数的范围里（多半是月视图首尾那些上/下月的日期）：
      // 先把范围挪到那天重新取数再画，否则会出现「点一下别的日期，日程全没了」
      const moved = await ensureDayLoaded(S.selected);
      if (moved) {
        render();
        const again = document.querySelector(`.day[data-date="${ymd(S.selected)}"]`);
        if (again) again.classList.add("sel");
        applyPanelTab();
        return;
      }
      if (S.view === "month" && cell.dataset.date) {
        if (window.innerWidth <= 760) {
          render();
        } else {
          $$(".day.sel").forEach((x) => x.classList.remove("sel"));
          cell.classList.add("sel");
          // 选中哪天就把右栏切到「全部日程」并滚到那天，别让人以为日程没了
          S.panelTab = sameDay(S.selected, new Date()) ? S.panelTab : "all";
          renderPanel();
          const grp = document.querySelector(`.pgroup[data-day="${cell.dataset.date}"]`);
          if (grp) grp.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      }
    }
  });

  const panel = $("#panel");
  if (panel) {
    panel.addEventListener("click", (ev) => {
      const open = ev.target.closest("[data-open]");
      if (open) {
        const item = S.events.find((x) => x.id === Number(open.dataset.open));
        if (item) openSheet(item);
        return;
      }
      const pick = ev.target.closest("[data-pick]");
      if (pick) pickDate(pick.dataset.pick);
    });
  }

  board.addEventListener("dblclick", (ev) => {
    const cell = ev.target.closest(".day[data-date]");
    if (!cell) return;
    openSheet(null, { date: cell.dataset.date });
  });

  $("#popoverScrim").addEventListener("click", closePopover);
  $("#dayPopover").addEventListener("click", (ev) => {
    const open = ev.target.closest("[data-open]");
    if (open) {
      const item = S.events.find((x) => x.id === Number(open.dataset.open));
      closePopover();
      if (item) openSheet(item);
      return;
    }
    const add = ev.target.closest("[data-add]");
    if (add) {
      closePopover();
      openSheet(null, { date: add.dataset.add });
      return;
    }
    const cp = ev.target.closest("[data-copyday]");
    if (cp) copyDay(cp.dataset.copyday);
  });

  sheet.addEventListener("submit", save);
  // 时间/标题一变就重算重叠，提示跟着走
  sheet.addEventListener("input", updateConflict);
  sheet.addEventListener("change", updateConflict);
  $("#cancelBtn").addEventListener("click", closeSheet);
  $("#cancelBtn2").addEventListener("click", closeSheet);
  $("#deleteBtn").addEventListener("click", removeEvent);
  const dsBtn = $("#deleteSeriesBtn");
  if (dsBtn) dsBtn.addEventListener("click", removeSeries);
  const recSel = $("#recSel");
  if (recSel) recSel.addEventListener("change", syncRecField);
  el.start.addEventListener("change", updateCrossDay);
  el.end.addEventListener("change", updateCrossDay);
  $("#scrim").addEventListener("click", () => {
    if (!sheet.hidden) closeSheet();
  });

  el.all_day.addEventListener("change", syncAllDay);

  $("#catChips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-cat]");
    if (!b) return;
    S.formCat = b.dataset.cat;
    renderChips();
  });
  $("#priChips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-pri]");
    if (!b) return;
    S.formPri = b.dataset.pri;
    renderChips();
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (!$("#dueCard").hidden) return void hideDue();
    if (!$("#setPanel").hidden) return void closeSetPanel();
    if (!sheet.hidden) return closeSheet();
    if (!$("#dayPopover").hidden) return closePopover();
  });

  let narrow = window.innerWidth <= 760;
  window.addEventListener("resize", () => {
    const nowNarrow = window.innerWidth <= 760;
    if (nowNarrow !== narrow) {
      narrow = nowNarrow;
      render();
      if (S.view === "month") requestAnimationFrame(fitMonthCells);
      return;
    }
    if (S.view === "month") fitMonthCells();
  });
}

/* ───────────── 启动 ───────────── */

function applyThemeValue(value) {
  if (value === "dark" || value === "light") document.documentElement.dataset.theme = value;
}

function applyTheme() {
  const q = new URLSearchParams(location.search).get("theme");
  if (q === "dark" || q === "light") {
    document.documentElement.dataset.theme = q;
    return;
  }
  if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    document.documentElement.dataset.theme = "dark";
  }
}

function renderOperator() {
  const box = $("#railUser");
  const who = operName();
  const whoEl = $("#operWho");
  if (whoEl) whoEl.textContent = who || "—";
  if (box) {
    const initial = who ? who.slice(0, 1) : "?";
    box.innerHTML = `<b>${esc(initial)}</b><span>${esc(who || "未登录")}</span>`;
  }
}

/* 在 DooTask 里拿令牌与登录昵称；不在 DooTask 里就用本机保存的名字 */
function withTimeout(promise, ms, fallback = null) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

async function bootIdentity() {
  try {
    // 3 秒内握不上手就按“不在 DooTask 里”处理，避免页面卡在加载中
    const env = await withTimeout(ready(), 3000, null);
    if (!env) throw new Error("not hosted");
    S.hosted = true;
  } catch (_) {
    S.hosted = false;
    try {
      S.oper = localStorage.getItem("bs_oper") || "";
    } catch (_) {
      S.oper = "";
    }
    return;
  }

  try {
    const theme = await getTheme();
    applyThemeValue(theme);
    onThemeChange((next) => applyThemeValue(next));
  } catch (_) { /* 跟随系统 */ }

  try {
    const user = await getUserInfo();
    S.me = user || null;
    const who = (user && (user.nickname || user.email)) || "";
    if (who) S.oper = who;
  } catch (_) { /* 身份缺失时记录人会留空 */ }
}

/* ───────────── 页眉实时时间 ───────────── */

function tickClock() {
  const now = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const t = document.getElementById("clockTime");
  if (!t) return;
  t.textContent = `${p(now.getHours())}:${p(now.getMinutes())}`;
  const s = document.getElementById("clockSec");
  if (s) s.textContent = p(now.getSeconds());
  const m = document.getElementById("clockMeta");
  if (m) m.textContent = `${now.getMonth() + 1}月${now.getDate()}日 周${"日一二三四五六"[now.getDay()]}`;
}

function startClock() {
  tickClock();
  setInterval(tickClock, 1000);
}

async function boot() {
  applyTheme();
  startClock();
  initStyle();
  initAccent();
  bind();
  $("#board").innerHTML = `<p class="empty">加载中…</p>`;
  await bootIdentity();
  renderOperator();

  loadDuePref();
  renderDuePref();
  checkDue();
  // 到点提醒：每 5 秒对一次表；标签页从后台回来时立刻补一次
  setInterval(checkDue, 5 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkDue();
  });
  window.addEventListener("focus", checkDue);
  try {
    const [me, bosses] = await Promise.all([api("/api/me"), api("/api/bosses")]);
    if (me && me.user && me.user.name && !S.oper) S.oper = me.user.name;
    if (me && me.user) S.me = me.user;
    S.bosses = bosses || [];
    renderOperator();
    await loadEvents();
    // 清掉可能被浏览器自动填充塞进来的搜索词，避免一进页面就被筛成空
    const qReset = $("#searchInput");
    if (qReset) qReset.value = "";
    S.q = "";
    render();
    await loadLogs();
    renderLogs();
    // 别人在自己电脑或手机上加了日程，这边每分钟自动同步一次，不用手动刷新页面
    setInterval(async () => {
      if (!document.getElementById("sheet").hidden || S.editing) return; // 正在编辑不打断
      try {
        S._quiet = true;
        await loadEvents();
        render();
      } catch (_) { /* 网络抖动忽略 */ } finally {
        S._quiet = false;
      }
    }, 60 * 1000);
  } catch (err) {
    $("#board").innerHTML = `<p class="empty">${esc(
      err.status === 401 ? "没有访问权限，请从 DooTask 打开这个应用" : err.message || "加载失败"
    )}</p>`;
  }
}

boot();


/* ───────────── 访客只读模式（未登录只看日程，新增/设置要登录） ───────────── */
(function guestMode() {
  let guest = false;
  try { guest = sessionStorage.getItem("bs.guest") === "1"; } catch (_) {}
  if (!guest) return;

  const goLogin = () => {
    const next = location.pathname.split("/").pop() ? location.pathname + location.search : "/";
    location.href = "/login.html?manual=1&next=" + encodeURIComponent(next);
  };

  document.documentElement.classList.add("guest");

  // 右上角用户区改成「登录」
  const chip = document.getElementById("railUser");
  const paint = () => {
    if (!chip || chip.querySelector("#guestLoginBtn")) return;
    chip.innerHTML = '<button type="button" class="tool-link" id="guestLoginBtn" title="登录后可新增或修改日程">登录</button>';
    const b = document.getElementById("guestLoginBtn");
    if (b) b.addEventListener("click", (e) => { e.stopPropagation(); goLogin(); });
  };
  paint();
  if (chip) new MutationObserver(paint).observe(chip, { childList: true, subtree: true });

  // 新增 / 设置 / 编辑 / 更多 / 添加入口一律先登录
  const BLOCKED = "#addBtn, #fsBtn, #arpAdd, [data-open], [data-more], [data-add]";
  document.addEventListener("click", (e) => {
    const hit = e.target.closest(BLOCKED);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    goLogin();
  }, true);
  document.addEventListener("dblclick", (e) => {
    if (e.target.closest(".day, .board, .arp")) { e.preventDefault(); goLogin(); }
  }, true);
  document.addEventListener("dragstart", (e) => { e.preventDefault(); goLogin(); }, true);
  document.addEventListener("keydown", (e) => {
    const k = (e.key || "").toLowerCase();
    if ((k === "n" && !e.ctrlKey && !e.metaKey) || (k === "insert" && !e.ctrlKey)) { e.preventDefault(); goLogin(); }
  }, true);
})();
