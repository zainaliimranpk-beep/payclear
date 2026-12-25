// ADHD planner user accounts — Vercel serverless function.
//
// Only credentials live in the database: email, optional name, and a salted
// scrypt password hash. Budget data is NEVER stored here; it stays in the
// user's private local JSON/IndexedDB on their own device. (The one other
// thing in KV is a short share-link snapshot a user creates on purpose,
// in api/share.js, deleted after 30 days.)
//
// POST { action: "register", email, password, name? }
//   Email-code sign-up (owner's chosen flow): when the email service is
//   configured (RESEND_API_KEY set) this does NOT create the account yet.
//   It emails a 6-digit one-time code and returns { otpRequired: true }.
//   POST { action: "register-verify", email, code } then creates the
//   account -> { user, recoveryCode } + cookie. Calling "register" again
//   with the same details resends a fresh code (60s cooldown).
//   When no email service is configured and OTP_REQUIRED is not set,
//   "register" keeps the old direct behaviour -> { user, recoveryCode }
//   + cookie, so sign-up never breaks before the owner sets up Resend.
//   OTP_REQUIRED=1 without RESEND_API_KEY: 501 email_not_configured and
//   NO account is created (never a fake "code sent").
// POST { action: "login",    email, password }        -> { user } + cookie
// POST { action: "logout" }                           -> { ok: true }
// POST { action: "generate-recovery-code", password } -> { recoveryCode } (logged in)
// POST { action: "reset-with-code", email, recoveryCode, newPassword }
//      -> { user, recoveryCode } + cookie (old password/code/sessions die)
//
// Recovery code: shown once at register/reset/generate, only its salted
// scrypt hash is stored. There is no password-reset email; lost password
// AND lost recovery code means the account cannot be recovered. The
// sign-up code is stored only as a salted hash, expires in 10 minutes,
// allows 5 tries, and is deleted the moment it is used.
// GET  (session cookie)                               -> { user } or 401
//
// Storage: Vercel KV / Upstash Redis REST, same env vars as api/share.js.
// Without them: 501 { error: "storage_not_configured" } and the app offers
// "Continue without account on this device" so nobody is locked out.

const crypto = require("crypto");
const { promisify } = require("util");
const scrypt = promisify(crypto.scrypt);

const SESSION_COOKIE = "payclear_session";
const SESSION_SECONDS = 30 * 24 * 60 * 60; // 30 days
const MAX_BODY_CHARS = 4096;
const MAX_FAILED_LOGINS = 10;
const FAILED_WINDOW_SECONDS = 15 * 60;
const USER_PREFIX = "payclear:user:";
const SESSION_PREFIX = "payclear:session:";
const FAIL_PREFIX = "payclear:loginfail:";
const RESET_FAIL_PREFIX = "payclear:resetfail:";
const OTP_PENDING_PREFIX = "payclear:otp-register:";
const OTP_SEND_PREFIX = "payclear:otp-send:";
const OTP_TTL_SECONDS = 10 * 60;      // code lives 10 minutes
const OTP_MAX_ATTEMPTS = 5;           // wrong-code tries before it dies
const OTP_RESEND_COOLDOWN_SECONDS = 60;
const OTP_MAX_SENDS_PER_HOUR = 5;

function storageConfig(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || "";
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || "";
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}
// Strict email validation (format only — this cannot prove a mailbox
// exists; there is no email sending or MX lookup, and the recovery code
// remains the way back into an account). Shared rules, mirrored in
// api/auth.js where the server is the authority.
const EMAIL_LOCAL_CHARS = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+$/;
const EMAIL_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
// Small, well-known disposable/temporary inbox domains, blocked at
// register only (login/reset stay format-only so nobody is locked out).
const DISPOSABLE_EMAIL_DOMAINS = [
  "mailinator.com", "tempmail.com", "temp-mail.org", "10minutemail.com",
  "guerrillamail.com", "guerrillamailblock.com", "yopmail.com",
  "throwawaymail.com", "getnada.com", "sharklasers.com", "grr.la",
  "dispostable.com", "fakeinbox.com", "maildrop.cc", "trashmail.com",
  "mintemail.com", "mohmal.com", "emailondeck.com", "tempinbox.com",
  "burnermail.io",
];
const EMAIL_DOMAIN_TYPOS = {
  "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gmai.com": "gmail.com",
  "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gmaill.com": "gmail.com",
  "gnail.com": "gmail.com", "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com",
  "hotmail.co": "hotmail.com", "hotmail.con": "hotmail.com", "outlok.com": "outlook.com",
  "outlook.co": "outlook.com", "outlook.con": "outlook.com", "yaho.com": "yahoo.com",
  "yahoo.co": "yahoo.com", "yahoo.con": "yahoo.com", "yhaoo.com": "yahoo.com",
  "iclod.com": "icloud.com", "icloud.co": "icloud.com", "icloud.con": "icloud.com",
  "protonmal.com": "protonmail.com", "live.co": "live.com", "live.con": "live.com",
};
function emailDomain(email) {
  const e = normalizeEmail(email);
  const at = e.lastIndexOf("@");
  return at > 0 ? e.slice(at + 1) : "";
}
function isDisposableEmail(email) {
  const d = emailDomain(email);
  return DISPOSABLE_EMAIL_DOMAINS.some((x) => d === x || d.endsWith("." + x));
}
function emailTypoSuggestion(email) {
  const e = normalizeEmail(email);
  const fixed = EMAIL_DOMAIN_TYPOS[emailDomain(e)];
  return fixed ? e.slice(0, e.lastIndexOf("@") + 1) + fixed : null;
}
// -> { ok, email, reason?, suggestion? } reason: empty|too_long|spaces|
//    format|local|domain|tld|disposable. Disposable only fails when
//    blockDisposable is set (register); typo suggestion never blocks.
function validateEmail(email, { blockDisposable = false } = {}) {
  const e = normalizeEmail(email);
  const fail = (reason) => ({ ok: false, email: e, reason, suggestion: emailTypoSuggestion(e) });
  if (!e) return fail("empty");
  if (e.length > 254) return fail("too_long");
  if (/\s/.test(e)) return fail("spaces");
  const parts = e.split("@");
  if (parts.length !== 2) return fail("format");
  const [local, domain] = parts;
  if (!local || local.length > 64 || !EMAIL_LOCAL_CHARS.test(local) ||
      local.startsWith(".") || local.endsWith(".") || local.includes("..")) return fail("local");
  if (!domain || domain.length > 253 || domain.includes("..")) return fail("domain");
  const labels = domain.split(".");
  if (labels.length < 2 || labels.some((l) => !l || l.length > 63 || !EMAIL_LABEL.test(l))) return fail("domain");
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return fail("tld");
  if (blockDisposable && isDisposableEmail(e)) return fail("disposable");
  return { ok: true, email: e, suggestion: emailTypoSuggestion(e) };
}
function isValidEmail(email) {
  return validateEmail(email).ok;
}
function isValidPassword(password) {
  return typeof password === "string" && password.length >= 8 && password.length <= 200;
}
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const userKey = (email) => USER_PREFIX + sha256(normalizeEmail(email));
const sessionKey = (token) => SESSION_PREFIX + sha256(token);
const failKey = (email) => FAIL_PREFIX + sha256(normalizeEmail(email));
const resetFailKey = (email) => RESET_FAIL_PREFIX + sha256(normalizeEmail(email));

// Unambiguous alphabet: no I, L, O, 0, 1 to misread when copying by hand.
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function generateRecoveryCode() {
  const bytes = crypto.randomBytes(16);
  const chars = [...bytes].map((b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join("")).join("-");
}
const normalizeRecoveryCode = (code) =>
  typeof code === "string" ? code.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
const isValidRecoveryCode = (code) => /^[A-HJ-KM-NP-Z2-9]{16}$/.test(normalizeRecoveryCode(code));



/* ---------- email one-time code (sign-up validation) ---------- */
// Configured = RESEND_API_KEY present. Required = configured, or the
// owner explicitly set OTP_REQUIRED. Required-but-not-configured blocks
// sign-up honestly (501) instead of pretending a code was sent.
function emailOtpConfig(env = process.env) {
  const apiKey = typeof env.RESEND_API_KEY === "string" ? env.RESEND_API_KEY.trim() : "";
  const from = (typeof env.OTP_FROM_EMAIL === "string" && env.OTP_FROM_EMAIL.trim())
    || "ADHD planner <onboarding@resend.dev>";
  const flag = /^(1|true|yes)$/i.test(String(env.OTP_REQUIRED || "").trim());
  return { configured: Boolean(apiKey), required: Boolean(apiKey) || flag, apiKey, from };
}
const otpPendingKey = (email) => OTP_PENDING_PREFIX + sha256(normalizeEmail(email));
const otpSendKey = (email) => OTP_SEND_PREFIX + sha256(normalizeEmail(email));
const generateOtpCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, "0");
const normalizeOtpCode = (code) => String(code ?? "").replace(/\s/g, "");
const isValidOtpCode = (code) => /^\d{6}$/.test(normalizeOtpCode(code));
function hashOtpCode(code, salt = crypto.randomBytes(16).toString("hex")) {
  return { salt, hash: sha256(`${salt}:${normalizeOtpCode(code)}`) };
}
function verifyOtpCode(code, salt, expectedHash) {
  if (!isValidOtpCode(code)) return false;
  const a = Buffer.from(hashOtpCode(code, salt).hash, "hex");
  const b = Buffer.from(String(expectedHash || ""), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function otpEmailContent(code) {
  const subject = `${code} is your ADHD planner sign-up code`;
  const text = [
    "ADHD planner",
    "",
    "Here is your one-time sign-up code:",
    "",
    `    ${code}`,
    "",
    "Type it into the sign-up screen to finish creating your account.",
    "The code works for 10 minutes and can be used once.",
    "",
    "Did not ask for this? You can ignore this email — no account",
    "will be created without the code.",
  ].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;color:#23402f;max-width:480px;margin:0 auto;padding:24px">`
    + `<p style="font-size:15px;margin:0 0 8px"><strong>ADHD planner</strong></p>`
    + `<p style="font-size:16px">Here is your one-time sign-up code:</p>`
    + `<p style="font-size:40px;font-weight:bold;letter-spacing:8px;margin:16px 0">${code}</p>`
    + `<p style="font-size:15px">Type it into the sign-up screen to finish creating your account. `
    + `The code works for 10 minutes and can be used once.</p>`
    + `<p style="font-size:14px;color:#5b6b60">Did not ask for this? You can ignore this email — `
    + `no account will be created without the code.</p></div>`;
  return { subject, text, html };
}
// Scrub anything that must never reach logs/responses from a provider
// error message: the API key, the OTP code, and full email addresses
// (keep only the domain, which is what diagnoses sandbox/domain issues).
function scrubEmailError(text, config, code) {
  let out = String(text || "").slice(0, 500);
  if (config && config.apiKey) out = out.split(config.apiKey).join("[redacted]");
  if (code) out = out.split(String(code)).join("[redacted]");
  out = out.replace(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, "***@$1");
  return out;
}
async function sendOtpEmail(config, email, code, fetchImpl = fetch) {
  const { subject, text, html } = otpEmailContent(code);
  let res;
  try {
    res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: config.from, to: [email], subject, text, html }),
    });
  } catch (err) {
    const e = new Error(scrubEmailError(err && err.message, config, code) || "network error");
    e.resendStatus = null; e.resendError = "network_error";
    throw e;
  }
  if (!res.ok) {
    // Resend error body: { statusCode, name, message } — e.g. 403
    // validation_error when the sender domain is unverified / the
    // account is still in testing (sandbox) mode.
    let detail = {};
    try { detail = (await res.json()) || {}; } catch { /* non-JSON body */ }
    const e = new Error(scrubEmailError(detail.message, config, code)
      || `email service responded ${res.status}`);
    e.resendStatus = typeof detail.statusCode === "number" ? detail.statusCode : res.status;
    e.resendError = /^[A-Za-z0-9_.-]{1,80}$/.test(String(detail.name || ""))
      ? String(detail.name) : "unknown_error";
    throw e;
  }
  return true;
}

async function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = (await scrypt(password, salt, 64)).toString("hex");
  return { salt, hash };
}
async function verifyPassword(password, salt, expectedHash) {
  const { hash } = await hashPassword(password, salt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(String(expectedHash || ""), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function redis(config, command, fetchImpl = fetch) {
  const res = await fetchImpl(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error(`storage responded ${res.status}`);
  const body = await res.json();
  return body ? body.result : null;
}

function send(res, status, body, cookie) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  if (cookie) res.setHeader("Set-Cookie", cookie);
  res.end(JSON.stringify(body));
}
const sessionCookie = (token) =>
  `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}`;
const clearedCookie = () =>
  `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

function readCookie(req, name) {
  const header = (req.headers && (req.headers.cookie || req.headers.Cookie)) || "";
  for (const part of String(header).split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return "";
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    if (req.body.length > MAX_BODY_CHARS) throw new Error("too_large");
    return JSON.parse(req.body);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_CHARS) throw new Error("too_large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function startSession(config, user) {
  const token = crypto.randomBytes(32).toString("base64url");
  await redis(config, ["SET", sessionKey(token),
    JSON.stringify({ email: user.email, name: user.name || "",
      sessionVersion: user.sessionVersion || 0, createdAt: new Date().toISOString() }),
    "EX", SESSION_SECONDS]);
  return token;
}
const publicUser = (user) => ({ email: user.email, name: user.name || "" });

async function getSessionUser(config, req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const sessionRaw = await redis(config, ["GET", sessionKey(token)]);
  if (!sessionRaw) return null;
  const session = JSON.parse(sessionRaw);
  const userRaw = await redis(config, ["GET", userKey(session.email)]);
  const user = userRaw ? JSON.parse(userRaw) : null;
  if (!user || (session.sessionVersion || 0) !== (user.sessionVersion || 0)) return null;
  return user;
}
async function noteLoginFailure(config, email) {
  const count = await redis(config, ["INCR", failKey(email)]);
  if (count === 1) await redis(config, ["EXPIRE", failKey(email), FAILED_WINDOW_SECONDS]);
}

async function handler(req, res) {
  const config = storageConfig();
  if (!config) return send(res, 501, { error: "storage_not_configured" });

  try {
    if (req.method === "GET") {
      const token = readCookie(req, SESSION_COOKIE);
      if (!token) return send(res, 401, { error: "not_logged_in" });
      const raw = await redis(config, ["GET", sessionKey(token)]);
      if (!raw) return send(res, 401, { error: "not_logged_in" }, clearedCookie());
      const session = JSON.parse(raw);
      const userRaw = await redis(config, ["GET", userKey(session.email)]);
      const user = userRaw ? JSON.parse(userRaw) : null;
      // Password reset bumps sessionVersion, killing every older session.
      if (!user || (session.sessionVersion || 0) !== (user.sessionVersion || 0)) {
        await redis(config, ["DEL", sessionKey(token)]);
        return send(res, 401, { error: "not_logged_in" }, clearedCookie());
      }
      return send(res, 200, { user: publicUser(user) });
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return send(res, 405, { error: "method_not_allowed" });
    }

    let body;
    try { body = await readJsonBody(req); }
    catch (e) {
      return send(res, e.message === "too_large" ? 413 : 400,
        { error: e.message === "too_large" ? "too_large" : "invalid_body" });
    }
    const action = body && body.action;

    if (action === "logout") {
      const token = readCookie(req, SESSION_COOKIE);
      if (token) await redis(config, ["DEL", sessionKey(token)]);
      return send(res, 200, { ok: true }, clearedCookie());
    }

    if (action === "generate-recovery-code") {
      const token = readCookie(req, SESSION_COOKIE);
      if (!token) return send(res, 401, { error: "not_logged_in" });
      const sessionRaw = await redis(config, ["GET", sessionKey(token)]);
      if (!sessionRaw) return send(res, 401, { error: "not_logged_in" }, clearedCookie());
      const session = JSON.parse(sessionRaw);
      const userRaw = await redis(config, ["GET", userKey(session.email)]);
      const user = userRaw ? JSON.parse(userRaw) : null;
      if (!user || (session.sessionVersion || 0) !== (user.sessionVersion || 0)) {
        return send(res, 401, { error: "not_logged_in" }, clearedCookie());
      }
      if (!isValidPassword(body.password)) return send(res, 400, { error: "weak_password" });
      const fails = Number(await redis(config, ["GET", failKey(user.email)])) || 0;
      if (fails >= MAX_FAILED_LOGINS) return send(res, 429, { error: "too_many_attempts" });
      if (!(await verifyPassword(body.password, user.salt, user.hash))) {
        const count = await redis(config, ["INCR", failKey(user.email)]);
        if (count === 1) await redis(config, ["EXPIRE", failKey(user.email), FAILED_WINDOW_SECONDS]);
        return send(res, 401, { error: "invalid_credentials" });
      }
      const recoveryCode = generateRecoveryCode();
      const rec = await hashPassword(normalizeRecoveryCode(recoveryCode));
      user.recoverySalt = rec.salt; user.recoveryHash = rec.hash;
      await redis(config, ["SET", userKey(user.email), JSON.stringify(user)]);
      return send(res, 200, { recoveryCode });
    }

    if (action === "reset-with-code") {
      const email = normalizeEmail(body.email);
      if (!isValidEmail(email)) return send(res, 400, { error: "invalid_email" });
      if (!isValidPassword(body.newPassword)) return send(res, 400, { error: "weak_password" });
      if (!isValidRecoveryCode(body.recoveryCode)) return send(res, 400, { error: "invalid_recovery" });
      const fails = Number(await redis(config, ["GET", resetFailKey(email)])) || 0;
      if (fails >= MAX_FAILED_LOGINS) return send(res, 429, { error: "too_many_attempts" });
      const raw = await redis(config, ["GET", userKey(email)]);
      const user = raw ? JSON.parse(raw) : null;
      const code = normalizeRecoveryCode(body.recoveryCode);
      // Dummy hash for unknown/no-code accounts: same generic error, same timing.
      const ok = user && user.recoveryHash
        ? await verifyPassword(code, user.recoverySalt, user.recoveryHash)
        : await verifyPassword(code, "0".repeat(32), "0".repeat(128)).then(() => false);
      if (!ok) {
        const count = await redis(config, ["INCR", resetFailKey(email)]);
        if (count === 1) await redis(config, ["EXPIRE", resetFailKey(email), FAILED_WINDOW_SECONDS]);
        return send(res, 401, { error: "invalid_recovery" });
      }
      const pw = await hashPassword(body.newPassword);
      user.salt = pw.salt; user.hash = pw.hash;
      const recoveryCode = generateRecoveryCode();
      const rec = await hashPassword(normalizeRecoveryCode(recoveryCode));
      user.recoverySalt = rec.salt; user.recoveryHash = rec.hash;
      user.sessionVersion = (user.sessionVersion || 0) + 1; // kill all old sessions
      await redis(config, ["SET", userKey(email), JSON.stringify(user)]);
      await redis(config, ["DEL", resetFailKey(email)]);
      await redis(config, ["DEL", failKey(email)]);
      const token = await startSession(config, user);
      return send(res, 200, { user: publicUser(user), recoveryCode }, sessionCookie(token));
    }

    if (action === "register-verify") {
      const email = normalizeEmail(body.email);
      if (!isValidEmail(email)) return send(res, 400, { error: "invalid_email" });
      const rawPending = await redis(config, ["GET", otpPendingKey(email)]);
      const pending = rawPending ? JSON.parse(rawPending) : null;
      const now = Date.now();
      if (!pending || !pending.expiresAt || pending.expiresAt <= now) {
        if (pending) await redis(config, ["DEL", otpPendingKey(email)]);
        return send(res, 400, { error: "otp_expired" });
      }
      if ((pending.attempts || 0) >= OTP_MAX_ATTEMPTS) {
        await redis(config, ["DEL", otpPendingKey(email)]);
        return send(res, 429, { error: "otp_too_many_attempts" });
      }
      if (!verifyOtpCode(body.code, pending.codeSalt, pending.codeHash)) {
        pending.attempts = (pending.attempts || 0) + 1;
        if (pending.attempts >= OTP_MAX_ATTEMPTS) {
          await redis(config, ["DEL", otpPendingKey(email)]);
          return send(res, 429, { error: "otp_too_many_attempts" });
        }
        const ttl = Math.max(1, Math.ceil((pending.expiresAt - now) / 1000));
        await redis(config, ["SET", otpPendingKey(email), JSON.stringify(pending), "EX", ttl]);
        return send(res, 401, { error: "invalid_otp",
          attemptsLeft: OTP_MAX_ATTEMPTS - pending.attempts });
      }
      // Correct code: single use. Delete first so it can never replay,
      // then create the account exactly once (NX never overwrites).
      await redis(config, ["DEL", otpPendingKey(email)]);
      const recoveryCode = generateRecoveryCode();
      const rec = await hashPassword(normalizeRecoveryCode(recoveryCode));
      const user = { email, name: pending.name || "", salt: pending.salt, hash: pending.hash,
        recoverySalt: rec.salt, recoveryHash: rec.hash,
        sessionVersion: 0, createdAt: new Date().toISOString() };
      const result = await redis(config, ["SET", userKey(email), JSON.stringify(user), "NX"]);
      if (result !== "OK") return send(res, 409, { error: "account_exists" });
      const token = await startSession(config, user);
      return send(res, 201, { user: publicUser(user), recoveryCode }, sessionCookie(token));
    }

    if (action !== "register" && action !== "login") {
      return send(res, 400, { error: "invalid_action" });
    }
    const email = normalizeEmail(body.email);
    const password = body.password;
    const emailCheck = validateEmail(email, { blockDisposable: action === "register" });
    if (!emailCheck.ok) return send(res, 400,
      { error: emailCheck.reason === "disposable" ? "disposable_email" : "invalid_email" });
    if (!isValidPassword(password)) return send(res, 400, { error: "weak_password" });

    if (action === "register") {
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
      const otp = emailOtpConfig();
      if (otp.required && !otp.configured) {
        // Owner demanded codes but no email service: say so plainly and
        // create nothing — never fake a sent code.
        return send(res, 501, { error: "email_not_configured" });
      }
      if (otp.configured) {
        // Email-code flow: account is created only in register-verify.
        const now = Date.now();
        const rawPending = await redis(config, ["GET", otpPendingKey(email)]);
        const pending = rawPending ? JSON.parse(rawPending) : null;
        if (pending && pending.lastSentAt &&
            now - pending.lastSentAt < OTP_RESEND_COOLDOWN_SECONDS * 1000) {
          return send(res, 429, { error: "otp_resend_too_soon",
            retryAfterSeconds: Math.ceil(
              (OTP_RESEND_COOLDOWN_SECONDS * 1000 - (now - pending.lastSentAt)) / 1000) });
        }
        const sends = Number(await redis(config, ["GET", otpSendKey(email)])) || 0;
        if (sends >= OTP_MAX_SENDS_PER_HOUR)
          return send(res, 429, { error: "otp_too_many_sends" });
        // Hash the password now; the pending record never holds it plain.
        const { salt, hash } = await hashPassword(password);
        const existing = await redis(config, ["GET", userKey(email)]);
        if (existing) {
          // Generic reply, no code sent: do not reveal the email is taken.
          return send(res, 200, { otpRequired: true, email,
            message: "If this email can be registered, a code is on its way." });
        }
        const code = generateOtpCode();
        const codeHash = hashOtpCode(code);
        const record = { email, name, salt, hash,
          codeSalt: codeHash.salt, codeHash: codeHash.hash,
          attempts: 0, lastSentAt: now, expiresAt: now + OTP_TTL_SECONDS * 1000 };
        await redis(config, ["SET", otpPendingKey(email), JSON.stringify(record),
          "EX", OTP_TTL_SECONDS]);
        const sendCount = await redis(config, ["INCR", otpSendKey(email)]);
        if (sendCount === 1) await redis(config, ["EXPIRE", otpSendKey(email), 3600]);
        try {
          await sendOtpEmail(otp, email, code);
        } catch (err) {
          // Log the cause for Vercel logs — status + provider error
          // name/message and recipient DOMAIN only. Never the API
          // key, the code, or the full recipient address.
          console.error("[auth] Resend OTP email send failed", {
            resendStatus: err && err.resendStatus !== undefined ? err.resendStatus : null,
            resendError: (err && err.resendError) || "unknown_error",
            message: scrubEmailError(err && err.message, otp, code),
            recipientDomain: email.split("@")[1] || "",
            from: scrubEmailError(otp.from, otp, code),
          });
          await redis(config, ["DEL", otpPendingKey(email)]);
          return send(res, 502, { error: "email_send_failed",
            resendStatus: err && err.resendStatus !== undefined ? err.resendStatus : null,
            resendError: (err && err.resendError) || "unknown_error" });
        }
        return send(res, 200, { otpRequired: true, email,
          message: "If this email can be registered, a code is on its way." });
      }
      // No email service configured: direct registration (legacy), so
      // sign-up keeps working until the owner enables Resend.
      const { salt, hash } = await hashPassword(password);
      const recoveryCode = generateRecoveryCode();
      const rec = await hashPassword(normalizeRecoveryCode(recoveryCode));
      const user = { email, name, salt, hash, recoverySalt: rec.salt, recoveryHash: rec.hash,
        sessionVersion: 0, createdAt: new Date().toISOString() };
      // NX: never overwrite an existing account.
      const result = await redis(config, ["SET", userKey(email), JSON.stringify(user), "NX"]);
      if (result !== "OK") return send(res, 409, { error: "account_exists" });
      const token = await startSession(config, user);
      return send(res, 201, { user: publicUser(user), recoveryCode }, sessionCookie(token));
    }

    // login
    const fails = Number(await redis(config, ["GET", failKey(email)])) || 0;
    if (fails >= MAX_FAILED_LOGINS) return send(res, 429, { error: "too_many_attempts" });
    const raw = await redis(config, ["GET", userKey(email)]);
    const user = raw ? JSON.parse(raw) : null;
    // Dummy hash for unknown users so timing does not reveal who exists.
    const ok = user
      ? await verifyPassword(password, user.salt, user.hash)
      : await verifyPassword(password, "0".repeat(32), "0".repeat(128)).then(() => false);
    if (!ok) {
      await noteLoginFailure(config, email);
      return send(res, 401, { error: "invalid_credentials" });
    }
    await redis(config, ["DEL", failKey(email)]);
    const token = await startSession(config, user);
    return send(res, 200, { user: publicUser(user) }, sessionCookie(token));
  } catch {
    return send(res, 502, { error: "storage_unavailable" });
  }
}

module.exports = handler;
module.exports._test = {
  storageConfig, normalizeEmail, isValidEmail, validateEmail, isDisposableEmail, emailTypoSuggestion, isValidPassword,
  hashPassword, verifyPassword, userKey, sessionKey, readCookie,
  SESSION_COOKIE, SESSION_SECONDS, MAX_FAILED_LOGINS,
  generateRecoveryCode, normalizeRecoveryCode, isValidRecoveryCode,
  emailOtpConfig, generateOtpCode, normalizeOtpCode, isValidOtpCode,
  hashOtpCode, verifyOtpCode, otpEmailContent, sendOtpEmail,
  otpPendingKey, otpSendKey, OTP_TTL_SECONDS, OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS, OTP_MAX_SENDS_PER_HOUR,
};
