"use strict";

/**
 * 身份校验
 * - 配置了 DOOTASK_URL：用应用令牌调主程序 users/info，校验通过才放行（推荐）。
 * - 未配置：以未校验模式运行，身份取自 DooTask / doo app call 注入的头部，仅用于记录“谁写的”。
 * 两种模式都不信任前端自报的 userid（前端只传显示名）。
 */

const CACHE_TTL = 60 * 1000;
const cache = new Map();

function baseUrl() {
  return String(process.env.DOOTASK_URL || "").trim().replace(/\/+$/, "");
}

async function verifyWithDooTask(token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${baseUrl()}/api/users/info`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`dootask responded ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const body = await res.json();
    const data = (body && (body.data || body)) || {};
    return {
      id: String(data.userid ?? data.user_id ?? data.id ?? ""),
      name: data.nickname || data.name || data.email || "",
      email: data.email || "",
      identity: Array.isArray(data.identity) ? data.identity : [],
      verified: true,
    };
  } finally {
    clearTimeout(timer);
  }
}

function decodeHeader(value) {
  if (!value) return "";
  try {
    return decodeURIComponent(String(value));
  } catch {
    return String(value);
  }
}

function unverifiedUser(req) {
  return {
    id: String(req.headers["x-doo-user-id"] || ""),
    name: decodeHeader(req.headers["x-doo-user-name"]),
    email: decodeHeader(req.headers["x-doo-user-email"]),
    identity: [],
    verified: false,
  };
}

function pruneCache() {
  const now = Date.now();
  for (const [key, item] of cache) if (item.expires <= now) cache.delete(key);
  if (cache.size > 500) cache.clear();
}

async function auth(req, res, next) {
  // 本地单机模式：launcher 设 LOCAL_OPEN=1，跳过 DooTask 令牌校验，身份只用于记「谁写的」
  if (process.env.LOCAL_OPEN === "1") {
    req.user = unverifiedUser(req);
    return next();
  }
  const header = String(req.headers.authorization || "");
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token) {
    return res.status(401).json({ error: "unauthorized", message: "缺少应用令牌，请从 DooTask 里打开应用" });
  }

  pruneCache();
  const hit = cache.get(token);
  if (hit && hit.expires > Date.now()) {
    req.user = hit.user;
    return next();
  }

  if (!baseUrl()) {
    req.user = unverifiedUser(req);
    cache.set(token, { user: req.user, expires: Date.now() + CACHE_TTL });
    return next();
  }

  try {
    const user = await verifyWithDooTask(token);
    cache.set(token, { user, expires: Date.now() + CACHE_TTL });
    req.user = user;
    return next();
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      return res.status(401).json({ error: "unauthorized", message: "应用令牌已失效，请重新打开应用" });
    }
    console.error("[auth] verify failed:", err.message);
    return res.status(502).json({
      error: "dootask_unreachable",
      message: "无法连接主程序校验身份，请检查安装时填写的“主程序地址”是否正确",
    });
  }
}

module.exports = { auth };
