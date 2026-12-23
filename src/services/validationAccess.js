"use strict";
const crypto = require("node:crypto");
const COOKIE = "accent_mirror_validation";
const MAX_AGE = 30 * 24 * 60 * 60;
function equal(a, b) {
  const hash = value => crypto.createHash("sha256").update(String(value)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}
function signature(secret, expiry) {
  return crypto.createHmac("sha256", secret).update("validation-session:" + expiry).digest("hex");
}
function readCookie(header) {
  return String(header || "").split(";").map(x => x.trim()).find(x => x.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1) || "";
}
function createValidationAccess(secret = process.env.VALIDATION_ACCESS_KEY) {
  const configured = typeof secret === "string" && secret.length >= 24;
  const attempts = new Map();
  function authenticated(req) {
    if (!configured) return false;
    const [expiry, mac, extra] = readCookie(req.headers.cookie).split(".");
    return !extra && !!mac && /^\d+$/.test(expiry || "") && Number(expiry) > Date.now() && equal(mac, signature(secret, expiry));
  }
  function status(req, res) {
    res.set("Cache-Control", "no-store").json({ configured, authenticated: authenticated(req) });
  }
  function requireAccess(req, res, next) {
    res.set("Cache-Control", "no-store");
    if (!configured) return res.status(503).json({ error: "検証ログの管理キーがサーバーに未設定です。" });
    if (!authenticated(req)) return res.status(401).json({ error: "検証ログに接続してください。" });
    next();
  }
  function login(req, res) {
    res.set("Cache-Control", "no-store");
    if (!configured) return res.status(503).json({ error: "検証ログの管理キーが未設定です。" });
    if (!req.is("application/json")) return res.status(415).json({ error: "JSON required" });
    const now = Date.now();
    for (const [ip, value] of attempts) if (value.until <= now) attempts.delete(ip);
    const ip = req.ip || "unknown";
    const old = attempts.get(ip) || { count: 0, until: now + 60000 };
    if (old.count >= 8 || attempts.size >= 1000 && !attempts.has(ip)) return res.status(429).json({ error: "少し待って再試行してください。" });
    if (typeof req.body?.key !== "string" || !equal(req.body.key, secret)) {
      attempts.set(ip, { ...old, count: old.count + 1 });
      return res.status(401).json({ error: "管理キーが一致しません。" });
    }
    attempts.delete(ip);
    const expiry = String(now + MAX_AGE * 1000);
    const secure = process.env.RENDER === "true" || process.env.NODE_ENV === "production";
    res.cookie(COOKIE, expiry + "." + signature(secret, expiry), { httpOnly: true, sameSite: "strict", secure, maxAge: MAX_AGE * 1000, path: "/" });
    res.json({ ok: true });
  }
  return { status, requireAccess, login };
}
module.exports = { createValidationAccess };
