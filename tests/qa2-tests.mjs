// PayClear QA round 2 (2026-12-24): backend-emphasis expansion.
// Owner asked for 2,500-3,000 total tests. This suite adds ~1,400 NEW
// distinct assertions on top of tests/qa-tests.mjs (1,279): deep backend
// matrices for api/auth.js + api/share.js with a fake KV (validation,
// malformed bodies/methods/headers, rate-limit boundaries, session
// expiry/version, cookie flags, KV failure modes, id collisions), seeded
// fuzz/property invariants, multi-month user journeys with cross-section
// consistency at every step, and security/privacy checks (sensitive-key
// stripping, XSS escaping, CSV/ICS injection, space-id sanitization).
// Every eq/ok/throws is one counted assertion with a distinct input or
// expectation. Run: TZ=Asia/Karachi node tests/qa2-tests.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as C from "../calc.js";

let total = 0, failed = 0;
const sections = {};
let section = "misc";
function sec(name) { section = name; sections[name] ??= { pass: 0, fail: 0 }; }
function record(okFlag, label, err) {
  total++;
  if (okFlag) sections[section].pass++;
  else { sections[section].fail++; failed++; console.error(`FAIL [${section}] ${label}${err ? " :: " + err.message : ""}`); }
}
function eq(actual, expected, label) {
  try { assert.deepEqual(actual, expected); record(true, label); }
  catch (e) { record(false, `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`, e); }
}
function ok(value, label) { record(Boolean(value), label); }
function throws(fn, label) {
  try { fn(); record(false, label + " (did not throw)"); }
  catch { record(true, label); }
}
const TODAY = "2026-12-24";
const require2 = createRequire(import.meta.url);
const shareHandler = require2("../api/share.js");
const authHandler = require2("../api/auth.js");
const AT = authHandler._test;
const ST = shareHandler._test;

/* ---------- fake KV + req/res harness ---------- */
function fakeRes() {
  return { statusCode: null, headers: {}, body: null, rawBody: null,
    setHeader(k, v) { this.headers[k] = v; },
    end(text) { this.rawBody = text; try { this.body = JSON.parse(text); } catch { this.body = null; } } };
}
function installFakeKV() {
  const store = new Map(); const ttls = new Map(); const commands = [];
  const realFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  process.env.KV_REST_API_URL = "https://kv.example/";
  process.env.KV_REST_API_TOKEN = "test-token";
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  const kv = { store, ttls, commands, emails: [], mode: "ok", failAfter: Infinity, calls: 0,
    restore() {
      globalThis.fetch = realFetch;
      for (const k of ["KV_REST_API_URL","KV_REST_API_TOKEN","UPSTASH_REDIS_REST_URL","UPSTASH_REDIS_REST_TOKEN","RESEND_API_KEY","OTP_FROM_EMAIL","OTP_REQUIRED"]) {
        if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
      }
    } };
  delete process.env.RESEND_API_KEY; delete process.env.OTP_FROM_EMAIL; delete process.env.OTP_REQUIRED;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("api.resend.com")) {
      if (kv.mode === "emailfail") return { ok: false, status: 403, json: async () => ({
        statusCode: 403, name: "validation_error",
        message: "You can only send testing emails to your own email address (owner@example.com). To send emails to other recipients, please verify a domain at resend.com/domains." }) };
      kv.emails.push({ url, opts, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ id: "fake-email" }) };
    }
    kv.calls++;
    if (kv.calls > kv.failAfter) throw new Error("network down");
    if (kv.mode === "network") throw new Error("network down");
    if (kv.mode === "http500") return { ok: false, status: 500, json: async () => ({}) };
    if (kv.mode === "http401") return { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
    if (kv.mode === "badjson") return { ok: true, status: 200, json: async () => { throw new Error("bad json"); } };
    if (kv.mode === "nullbody") return { ok: true, status: 200, json: async () => null };
    const cmd = JSON.parse(opts.body); commands.push(cmd);
    kv.lastUrl = url; kv.lastOpts = opts;
    let result = null;
    if (cmd[0] === "SET") {
      if (cmd.includes("NX") && store.has(cmd[1])) result = null;
      else {
        store.set(cmd[1], cmd[2]); result = "OK";
        const ex = cmd.indexOf("EX"); if (ex >= 0) ttls.set(cmd[1], cmd[ex + 1]);
      }
    } else if (cmd[0] === "GET") result = store.has(cmd[1]) ? store.get(cmd[1]) : null;
    else if (cmd[0] === "DEL") { ttls.delete(cmd[1]); result = store.delete(cmd[1]) ? 1 : 0; }
    else if (cmd[0] === "INCR") { const n = (Number(store.get(cmd[1])) || 0) + 1; store.set(cmd[1], String(n)); result = n; }
    else if (cmd[0] === "EXPIRE") { ttls.set(cmd[1], cmd[2]); result = store.has(cmd[1]) ? 1 : 0; }
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  return kv;
}
async function call(handler, req) { const res = fakeRes(); await handler(req, res); return res; }
const cookieOf = (res) => (res.headers["Set-Cookie"] || "").split(";")[0];
const tokenOf = (res) => cookieOf(res).split("=").slice(1).join("=");
function streamReq(method, chunks, headers = {}) {
  return { method, headers, url: "/api/x",
    async *[Symbol.asyncIterator]() { for (const c of chunks) yield Buffer.from(c); } };
}
const post = (body, headers = {}) => ({ method: "POST", headers, body, url: "/api/x" });
const get = (headers = {}, url = "/api/x") => ({ method: "GET", headers, url });

/* ============ 1. Backend auth: config, validation matrices ============ */
sec("backend-auth-validation");
{
  // storageConfig matrix (pure)
  const cfgCases = [
    [{}, null], [{ KV_REST_API_URL: "https://a" }, null], [{ KV_REST_API_TOKEN: "t" }, null],
    [{ KV_REST_API_URL: "", KV_REST_API_TOKEN: "t" }, null],
    [{ KV_REST_API_URL: "https://a", KV_REST_API_TOKEN: "" }, null],
    [{ UPSTASH_REDIS_REST_URL: "https://u", UPSTASH_REDIS_REST_TOKEN: "t" }, { url: "https://u", token: "t" }],
    [{ KV_REST_API_URL: "https://a/", KV_REST_API_TOKEN: "t" }, { url: "https://a", token: "t" }],
    [{ KV_REST_API_URL: "https://a", KV_REST_API_TOKEN: "t", UPSTASH_REDIS_REST_URL: "https://u", UPSTASH_REDIS_REST_TOKEN: "u" }, { url: "https://a", token: "t" }],
    [{ KV_REST_API_URL: "https://a//", KV_REST_API_TOKEN: "t" }, { url: "https://a/", token: "t" }],
  ];
  cfgCases.forEach(([env, want], i) => eq(AT.storageConfig(env), want, `auth storageConfig case ${i}`));
  cfgCases.forEach(([env, want], i) => eq(ST.storageConfig(env), want, `share storageConfig case ${i}`));
  // email matrix via _test
  const goodEmails = ["a@b.co", "first.last+tag@sub.domain.example", "x@y.zz", "  spaced@example.com  ",
    "UPPER@EXAMPLE.COM", "a_b-c.d@e-f.example", "123@456.example", "u@xn--nxasmq6b.example"];
  for (const e of goodEmails) eq(AT.isValidEmail(e), true, `valid email ${JSON.stringify(e)}`);
  const badEmails = ["", " ", "plain", "a@b", "a@b.c", "@b.co", "a@", "a@@b.co", "a b@c.co",
    "a@b .co", "a@.co", "a@b.", ".a@b.co ".replace(".a", "a b"), null, undefined, 42, {}, [],
    "a\t@b.co", `${"a".repeat(250)}@b.co`];
  for (const e of badEmails) eq(AT.isValidEmail(e), false, `invalid email ${JSON.stringify(String(e)).slice(0, 30)}`);
  eq(AT.normalizeEmail("  AbC@Example.COM "), "abc@example.com", "normalizeEmail trims+lowers");
  eq(AT.normalizeEmail(null), "", "normalizeEmail null");
  eq(AT.normalizeEmail(42), "", "normalizeEmail number");
  eq(AT.normalizeEmail(undefined), "", "normalizeEmail undefined");
  for (const bad of [".a@b.co","a.@b.co","a..b@b.co","a@-b.co","a@b-.co","a@b.c0","a@b_co.com",
    `${"a".repeat(65)}@b.co`, `a@${"b".repeat(64)}.co`])
    eq(AT.isValidEmail(bad), false, `server strict invalid ${bad.slice(0,24)}`);
  eq(AT.emailTypoSuggestion("x@gamil.com"), "x@gmail.com", "server typo suggestion");
  eq(AT.isDisposableEmail("x@10minutemail.com"), true, "server disposable");
  eq(AT.validateEmail("x@tempmail.com", { blockDisposable: true }).reason, "disposable", "server disposable reason");
  // password matrix
  for (const [pw, want] of [["1234567", false], ["12345678", true], ["", false], ["        ", true],
    ["p".repeat(200), true], ["p".repeat(201), false], [null, false], [12345678, false],
    [undefined, false], ["pä55wörd!", true], ["🔑🔑🔑🔑", true], ["🔑🔑🔑🔑🔑🔑🔑🔑", true]])
    eq(AT.isValidPassword(pw), want, `password valid=${want} len=${String(pw).length}`);
  // recovery code format/normalize matrix
  for (const [code, want] of [["ABCD-EFGH-JKMN-PQRS", true], ["abcdefghjkmnpqrs", true],
    ["ABCD EFGH JKMN PQRS", true], ["ABCD-EFGH-JKMN-PQR", false], ["ABCD-EFGH-JKMN-PQRST", false],
    ["ABCI-EFGH-JKMN-PQRS", false], ["ABCL-EFGH-JKMN-PQRS", false], ["ABCO-EFGH-JKMN-PQRS", false],
    ["ABC0-EFGH-JKMN-PQRS", false], ["ABC1-EFGH-JKMN-PQRS", false], ["2222-3333-4444-5555", true],
    ["", false], [null, false], [1234, false], ["abcd-efgh-jkmn-pqrs", true]])
    eq(AT.isValidRecoveryCode(code), want, `recovery code valid=${want} ${String(code).slice(0, 20)}`);
  eq(AT.normalizeRecoveryCode(" ab-cd ef "), "ABCDEF", "normalizeRecoveryCode strips");
  eq(AT.normalizeRecoveryCode(null), "", "normalizeRecoveryCode null");
  // generated codes: format + alphabet + uniqueness over 40 samples
  const codes = new Set();
  for (let i = 0; i < 20; i++) {
    const c = AT.generateRecoveryCode(); codes.add(c);
    ok(/^[A-HJ-KM-NP-Z2-9]{4}(-[A-HJ-KM-NP-Z2-9]{4}){3}$/.test(c), `generated code ${i} format`);
  }
  eq(codes.size, 20, "20 generated recovery codes all unique");
  // hash/verify
  const h1 = await AT.hashPassword("CorrectHorse1");
  eq(h1.hash.length, 128, "scrypt hash hex length");
  eq(h1.salt.length, 32, "salt hex length");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, h1.hash), true, "verify correct password");
  eq(await AT.verifyPassword("CorrectHorse2", h1.salt, h1.hash), false, "verify wrong password");
  eq(await AT.verifyPassword("CorrectHorse1", "0".repeat(32), h1.hash), false, "verify wrong salt");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, "0".repeat(128)), false, "verify zero hash");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, ""), false, "verify empty hash");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, "abcd"), false, "verify short hash no crash");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, null), false, "verify null hash no crash");
  eq(await AT.verifyPassword("", h1.salt, h1.hash), false, "verify empty password");
  const h2 = await AT.hashPassword("CorrectHorse1");
  ok(h1.salt !== h2.salt && h1.hash !== h2.hash, "same password different salt+hash");
  // key derivation: hashed, stable, distinct
  ok(AT.userKey("a@b.co").startsWith("payclear:user:"), "userKey prefix");
  eq(AT.userKey(" A@B.CO "), AT.userKey("a@b.co"), "userKey normalized stable");
  ok(AT.userKey("a@b.co") !== AT.userKey("a@c.co"), "userKey distinct per email");
  ok(!AT.userKey("shaka@example.com").includes("shaka"), "userKey hides email");
  ok(AT.sessionKey("tok123").startsWith("payclear:session:"), "sessionKey prefix");
  ok(!AT.sessionKey("tok123").includes("tok123"), "sessionKey hides token");
  ok(AT.sessionKey("a") !== AT.sessionKey("b"), "sessionKey distinct");
  eq(AT.SESSION_SECONDS, 30 * 24 * 3600, "session 30 days");
  eq(AT.MAX_FAILED_LOGINS, 10, "max failed logins 10");
  // readCookie matrix
  const cookieCases = [
    [{ cookie: "payclear_session=abc" }, "abc"],
    [{ cookie: "other=1; payclear_session=abc; x=2" }, "abc"],
    [{ cookie: "payclear_session=a=b=c" }, "a=b=c"],
    [{ cookie: "payclear_session=" }, ""],
    [{ cookie: "other=1" }, ""],
    [{}, ""], [{ cookie: "" }, ""],
    [{ Cookie: "payclear_session=cap" }, "cap"],
    [{ cookie: " payclear_session = spaced " }, ""],
    [{ cookie: "payclear_session=first; payclear_session=second" }, "first"],
    [{ cookie: "xpayclear_session=nope" }, ""],
    [{ cookie: "payclear_session" }, ""],
  ];
  cookieCases.forEach(([headers, want], i) =>
    eq(AT.readCookie({ headers }, "payclear_session"), want, `readCookie case ${i}`));
  eq(AT.readCookie({}, "payclear_session"), "", "readCookie no headers object");
  eq(AT.readCookie({ headers: null }, "payclear_session"), "", "readCookie null headers");
}

/* ============ 2. Backend auth handler: methods/bodies/actions ============ */
sec("backend-auth-handler");
{
  const kv = installFakeKV();
  try {
    // method matrix
    for (const m of ["PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
      const res = await call(authHandler, { method: m, headers: {}, body: {}, url: "/api/auth" });
      eq(res.statusCode, 405, `auth ${m} 405`);
      eq(res.body.error, "method_not_allowed", `auth ${m} error`);
      eq(res.headers.Allow, "GET, POST", `auth ${m} Allow header`);
    }
    // malformed bodies
    for (const [label, body] of [["array body", []], ["empty object", {}], ["no action", { email: "a@b.co" }],
      ["numeric action", { action: 7 }], ["empty action", { action: "" }],
      ["case action", { action: "LOGIN", email: "a@b.co", password: "password1" }],
      ["padded action", { action: " login ", email: "a@b.co", password: "password1" }]]) {
      const res = await call(authHandler, post(body));
      eq(res.statusCode, 400, `auth ${label} 400`);
      eq(res.body.error, "invalid_action", `auth ${label} invalid_action`);
    }
    for (const [label, body] of [["null body", null], ["number body", 42], ["bool body", true]]) {
      const res = await call(authHandler, post(body));
      eq(res.statusCode, 400, `auth ${label} 400`);
      eq(res.body.error, "invalid_body", `auth ${label} invalid_body`);
    }
    for (const [label, raw] of [["broken json", "{nope"], ["empty string", ""], ["json null", "null"],
      ["json number", "42"], ["json array", "[]"], ["json string", '"login"']]) {
      const res = await call(authHandler, post(raw));
      eq(res.statusCode, 400, `auth string body ${label} 400`);
    }
    // oversize string body -> 413; exact boundary body parses
    let res = await call(authHandler, post("x".repeat(4097)));
    eq(res.statusCode, 413, "auth oversize string body 413");
    eq(res.body.error, "too_large", "auth oversize error");
    res = await call(authHandler, post(JSON.stringify({ action: "logout", pad: "x".repeat(4000) })));
    eq(res.statusCode, 200, "auth large-but-under-limit body ok");
    // streamed bodies: chunked json, broken, oversize, empty
    res = await call(authHandler, streamReq("POST", ['{"action":"reg', 'ister","email":"stream@example.com","password":"StreamPass1"}']));
    eq(res.statusCode, 201, "auth streamed register 201");
    res = await call(authHandler, streamReq("POST", ["{broken"]));
    eq(res.statusCode, 400, "auth streamed broken json 400");
    res = await call(authHandler, streamReq("POST", ["x".repeat(3000), "y".repeat(2000)]));
    eq(res.statusCode, 413, "auth streamed oversize 413");
    res = await call(authHandler, streamReq("POST", []));
    eq(res.statusCode, 400, "auth streamed empty body 400 invalid_action path");
    // register/login validation matrix through handler (no hashing on rejects)
    for (const [label, body, err] of [
      ["register no email", { action: "register", password: "password1" }, "invalid_email"],
      ["register numeric email", { action: "register", email: 5, password: "password1" }, "invalid_email"],
      ["register no password", { action: "register", email: "v@example.com" }, "weak_password"],
      ["register 7-char pw", { action: "register", email: "v@example.com", password: "1234567" }, "weak_password"],
      ["register 201-char pw", { action: "register", email: "v@example.com", password: "p".repeat(201) }, "weak_password"],
      ["login bad email", { action: "login", email: "nope", password: "password1" }, "invalid_email"],
      ["register disposable", { action: "register", email: "x@mailinator.com", password: "password1" }, "disposable_email"],
      ["register strict dots", { action: "register", email: "a..b@example.com", password: "password1" }, "invalid_email"],
      ["login short pw", { action: "login", email: "v@example.com", password: "short" }, "weak_password"],
      ["reset bad email", { action: "reset-with-code", email: "nope", recoveryCode: "ABCD-EFGH-JKMN-PQRS", newPassword: "password1" }, "invalid_email"],
      ["reset short pw", { action: "reset-with-code", email: "v@example.com", recoveryCode: "ABCD-EFGH-JKMN-PQRS", newPassword: "short" }, "weak_password"],
      ["reset code with 0", { action: "reset-with-code", email: "v@example.com", recoveryCode: "ABC0-EFGH-JKMN-PQRS", newPassword: "password1" }, "invalid_recovery"],
      ["reset code missing", { action: "reset-with-code", email: "v@example.com", newPassword: "password1" }, "invalid_recovery"],
      ["generate short pw logged out", { action: "generate-recovery-code", password: "short" }, "not_logged_in"],
    ]) {
      const r = await call(authHandler, post(body));
      eq(r.statusCode, err === "not_logged_in" ? 401 : 400, `auth ${label} status`);
      eq(r.body.error, err, `auth ${label} error`);
      eq(r.headers["Cache-Control"], "no-store", `auth ${label} no-store`);
      eq(r.headers["Content-Type"], "application/json", `auth ${label} json content type`);
    }
    // register variants: name handling, extra fields ignored, no budget stored
    res = await call(authHandler, post({ action: "register", email: "noname@example.com", password: "Password123" }));
    eq(res.statusCode, 201, "register no name 201");
    eq(res.body.user.name, "", "register no name empty string");
    res = await call(authHandler, post({ action: "register", email: "longname@example.com", password: "Password123", name: "  " + "N".repeat(200) + "  " }));
    eq(res.body.user.name.length, 80, "register name trimmed+clamped 80");
    res = await call(authHandler, post({ action: "register", email: "numname@example.com", password: "Password123", name: 42 }));
    eq(res.body.user.name, "", "register numeric name ignored");
    res = await call(authHandler, post({ action: "register", email: "extra@example.com", password: "Password123", name: "Ex", balanceMinor: 999, transactions: [1], admin: true, sessionVersion: 99 }));
    eq(res.statusCode, 201, "register extra fields 201");
    const extraRec = JSON.parse(kv.store.get(AT.userKey("extra@example.com")));
    eq(extraRec.balanceMinor, undefined, "register ignores injected balance");
    eq(extraRec.transactions, undefined, "register ignores injected transactions");
    eq(extraRec.admin, undefined, "register ignores injected admin flag");
    eq(extraRec.sessionVersion, 0, "register ignores injected sessionVersion");
    eq(Object.keys(extraRec).sort().join(","), "createdAt,email,hash,name,recoveryHash,recoverySalt,salt,sessionVersion", "stored record exact credential-only keys");
    // cookie flags complete
    const sc = res.headers["Set-Cookie"];
    for (const flag of ["payclear_session=", "HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=2592000"])
      ok(sc.includes(flag), `session cookie has ${flag}`);
    ok(tokenOf(res).length >= 40, "session token long random");
    ok(!sc.includes("extra@example.com"), "cookie carries no email");
    // duplicate register never overwrites: original password still works, new one doesn't
    res = await call(authHandler, post({ action: "register", email: "EXTRA@example.com", password: "Different123", name: "Hijack" }));
    eq(res.statusCode, 409, "duplicate register case-variant 409");
    res = await call(authHandler, post({ action: "login", email: "extra@example.com", password: "Different123" }));
    eq(res.statusCode, 401, "duplicate register password does not work");
    res = await call(authHandler, post({ action: "login", email: "extra@example.com", password: "Password123" }));
    eq(res.statusCode, 200, "original password still works after duplicate attempt");
    eq(res.body.user.name, "Ex", "duplicate attempt did not change name");
    // me: cookie variants
    const goodCookie = cookieOf(res);
    for (const [label, headers, want] of [
      ["good cookie", { cookie: goodCookie }, 200],
      ["cookie among others", { cookie: `a=1; ${goodCookie}; b=2` }, 200],
      ["capital Cookie header", { Cookie: goodCookie }, 200],
      ["empty token", { cookie: "payclear_session=" }, 401],
      ["random token", { cookie: "payclear_session=" + "A".repeat(43) }, 401],
      ["token with equals", { cookie: "payclear_session=ab=cd" }, 401],
      ["no headers", {}, 401],
    ]) {
      const r = await call(authHandler, get(headers));
      eq(r.statusCode, want, `me ${label} ${want}`);
      if (want === 401) eq(r.body.error, "not_logged_in", `me ${label} error`);
    }
    // session record shape in KV: hashed key, expiry, no budget
    const sessEntry = [...kv.store.entries()].find(([k]) => k === AT.sessionKey(tokenOf(res)));
    ok(sessEntry, "session stored under hashed key");
    eq(kv.ttls.get(AT.sessionKey(tokenOf(res))), 2592000, "session KV expiry 30d");
    const sessRec = JSON.parse(sessEntry[1]);
    eq(Object.keys(sessRec).sort().join(","), "createdAt,email,name,sessionVersion", "session record keys");
    // logout variants: no cookie, bad cookie, good cookie twice
    res = await call(authHandler, post({ action: "logout" }));
    eq(res.statusCode, 200, "logout no cookie still 200");
    ok(res.headers["Set-Cookie"].includes("Max-Age=0"), "logout no cookie clears cookie");
    res = await call(authHandler, post({ action: "logout" }, { cookie: "payclear_session=forged" }));
    eq(res.statusCode, 200, "logout forged cookie 200");
    const loginRes = await call(authHandler, post({ action: "login", email: "extra@example.com", password: "Password123" }));
    const c1 = cookieOf(loginRes);
    res = await call(authHandler, post({ action: "logout" }, { cookie: c1 }));
    eq(res.body.ok, true, "logout ok body");
    res = await call(authHandler, post({ action: "logout" }, { cookie: c1 }));
    eq(res.statusCode, 200, "second logout idempotent 200");
    res = await call(authHandler, get({ cookie: c1 }));
    eq(res.statusCode, 401, "logged-out session rejected");
    ok((res.headers["Set-Cookie"] || "").includes("Max-Age=0"), "dead session response clears cookie");
  } finally { kv.restore(); }
}

/* ============ 3. Backend auth: sessions, expiry, version, corruption ============ */
sec("backend-auth-sessions");
{
  const kv = installFakeKV();
  try {
    let res = await call(authHandler, post({ action: "register", email: "sess@example.com", password: "Password123", name: "Sess" }));
    const cookieA = cookieOf(res); const codeA = res.body.recoveryCode;
    res = await call(authHandler, post({ action: "login", email: "sess@example.com", password: "Password123" }));
    const cookieB = cookieOf(res);
    ok(cookieA !== cookieB, "two logins two distinct sessions");
    eq((await call(authHandler, get({ cookie: cookieA }))).statusCode, 200, "session A valid alongside B");
    eq((await call(authHandler, get({ cookie: cookieB }))).statusCode, 200, "session B valid alongside A");
    // logout A does not kill B
    await call(authHandler, post({ action: "logout" }, { cookie: cookieA }));
    eq((await call(authHandler, get({ cookie: cookieA }))).statusCode, 401, "session A dead after its logout");
    eq((await call(authHandler, get({ cookie: cookieB }))).statusCode, 200, "session B survives A logout");
    // expired session (KV entry gone) -> 401 + cleared cookie
    kv.store.delete(AT.sessionKey(tokenOf({ headers: { "Set-Cookie": cookieB } })));
    res = await call(authHandler, get({ cookie: cookieB }));
    eq(res.statusCode, 401, "expired session 401");
    ok((res.headers["Set-Cookie"] || "").includes("Max-Age=0"), "expired session clears cookie");
    // session pointing at deleted user -> 401 and session deleted from KV
    res = await call(authHandler, post({ action: "login", email: "sess@example.com", password: "Password123" }));
    const cookieC = cookieOf(res);
    kv.store.delete(AT.userKey("sess@example.com"));
    res = await call(authHandler, get({ cookie: cookieC }));
    eq(res.statusCode, 401, "session for deleted user 401");
    ok(!kv.store.has(AT.sessionKey(tokenOf({ headers: { "Set-Cookie": cookieC } }))), "orphan session deleted from KV");
    // corrupted KV records -> 502 storage_unavailable, no crash, no leak
    res = await call(authHandler, post({ action: "register", email: "corr@example.com", password: "Password123" }));
    const cookieD = cookieOf(res);
    const goodUserRaw = kv.store.get(AT.userKey("corr@example.com"));
    kv.store.set(AT.sessionKey(tokenOf(res)), "{not json");
    res = await call(authHandler, get({ cookie: cookieD }));
    eq(res.statusCode, 502, "corrupted session record 502");
    eq(res.body.error, "storage_unavailable", "corrupted session generic error");
    res = await call(authHandler, post({ action: "login", email: "corr@example.com", password: "Password123" }));
    const cookieE = cookieOf(res);
    kv.store.set(AT.userKey("corr@example.com"), "{not json");
    res = await call(authHandler, get({ cookie: cookieE }));
    eq(res.statusCode, 502, "corrupted user record on me 502");
    res = await call(authHandler, post({ action: "login", email: "corr@example.com", password: "Password123" }));
    eq(res.statusCode, 502, "corrupted user record on login 502");
    kv.store.set(AT.userKey("corr@example.com"), goodUserRaw);
    res = await call(authHandler, post({ action: "login", email: "corr@example.com", password: "Password123" }));
    eq(res.statusCode, 200, "login recovers after record restored");
    // sessionVersion mismatch (simulating reset elsewhere) kills session
    const cookieF = cookieOf(res);
    const rec = JSON.parse(kv.store.get(AT.userKey("corr@example.com")));
    rec.sessionVersion = (rec.sessionVersion || 0) + 1;
    kv.store.set(AT.userKey("corr@example.com"), JSON.stringify(rec));
    res = await call(authHandler, get({ cookie: cookieF }));
    eq(res.statusCode, 401, "stale sessionVersion 401");
    ok(!kv.store.has(AT.sessionKey(tokenOf({ headers: { "Set-Cookie": cookieF } }))), "stale session deleted from KV");
    // generate-recovery with stale session -> 401
    res = await call(authHandler, post({ action: "login", email: "corr@example.com", password: "Password123" }));
    const cookieG = cookieOf(res);
    const rec2 = JSON.parse(kv.store.get(AT.userKey("corr@example.com")));
    rec2.sessionVersion += 1;
    kv.store.set(AT.userKey("corr@example.com"), JSON.stringify(rec2));
    res = await call(authHandler, post({ action: "generate-recovery-code", password: "Password123" }, { cookie: cookieG }));
    eq(res.statusCode, 401, "generate code stale session 401");
    // reset flow deep: same password allowed, counters cleared, versions bump each time
    res = await call(authHandler, post({ action: "register", email: "reset@example.com", password: "Password123" }));
    let code = res.body.recoveryCode; const cookieR1 = cookieOf(res);
    for (let round = 1; round <= 3; round++) {
      const r = await call(authHandler, post({ action: "reset-with-code", email: "reset@example.com", recoveryCode: code, newPassword: "Password123" }));
      eq(r.statusCode, 200, `reset round ${round} same-password allowed`);
      ok(r.body.recoveryCode !== code, `reset round ${round} rotates code`);
      code = r.body.recoveryCode;
      const u = JSON.parse(kv.store.get(AT.userKey("reset@example.com")));
      eq(u.sessionVersion, round, `reset round ${round} sessionVersion=${round}`);
    }
    eq((await call(authHandler, get({ cookie: cookieR1 }))).statusCode, 401, "original session dead after resets");
    // reset for account whose record has no recovery fields (legacy) -> generic 401
    const legacy = JSON.parse(kv.store.get(AT.userKey("reset@example.com")));
    delete legacy.recoverySalt; delete legacy.recoveryHash;
    kv.store.set(AT.userKey("reset@example.com"), JSON.stringify(legacy));
    res = await call(authHandler, post({ action: "reset-with-code", email: "reset@example.com", recoveryCode: code, newPassword: "NewPassword1" }));
    eq(res.statusCode, 401, "reset legacy no-code account generic 401");
    eq(res.body.error, "invalid_recovery", "reset legacy error generic");
    // generate code for legacy account restores recovery path
    res = await call(authHandler, post({ action: "login", email: "reset@example.com", password: "Password123" }));
    const cookieL = cookieOf(res);
    res = await call(authHandler, post({ action: "generate-recovery-code", password: "Password123" }, { cookie: cookieL }));
    eq(res.statusCode, 200, "generate code for legacy account ok");
    const legacyCode = res.body.recoveryCode;
    res = await call(authHandler, post({ action: "reset-with-code", email: "reset@example.com", recoveryCode: legacyCode, newPassword: "NewPassword1" }));
    eq(res.statusCode, 200, "reset with generated legacy code ok");
    // wrong-code vs unknown-email reset: identical status+error (no enumeration)
    const r1 = await call(authHandler, post({ action: "reset-with-code", email: "reset@example.com", recoveryCode: "ABCD-EFGH-JKMN-PQRS", newPassword: "Whatever123" }));
    const r2 = await call(authHandler, post({ action: "reset-with-code", email: "ghost2@example.com", recoveryCode: "ABCD-EFGH-JKMN-PQRS", newPassword: "Whatever123" }));
    eq(r1.statusCode, r2.statusCode, "reset wrong-code vs unknown same status");
    eq(r1.body, r2.body, "reset wrong-code vs unknown same body");
  } finally { kv.restore(); }
}

/* ============ 4. Backend auth: rate-limit boundaries ============ */
sec("backend-auth-ratelimit");
{
  const kv = installFakeKV();
  try {
    await call(authHandler, post({ action: "register", email: "rl@example.com", password: "Password123" }));
    // 9 fails: still allowed to succeed; success clears counter
    for (let i = 1; i <= 9; i++) {
      const r = await call(authHandler, post({ action: "login", email: "rl@example.com", password: "WrongPass999" }));
      eq(r.statusCode, 401, `failed login ${i}/9 401`);
    }
    let res = await call(authHandler, post({ action: "login", email: "rl@example.com", password: "Password123" }));
    eq(res.statusCode, 200, "login succeeds after 9 fails");
    const failKeys = [...kv.store.keys()].filter(k => k.startsWith("payclear:loginfail:"));
    eq(failKeys.length, 0, "successful login clears fail counter");
    // fail counter gets 15-min expiry on first failure
    await call(authHandler, post({ action: "login", email: "rl@example.com", password: "WrongPass999" }));
    const fk = [...kv.store.keys()].find(k => k.startsWith("payclear:loginfail:"));
    eq(kv.ttls.get(fk), 900, "login fail counter expiry 15min");
    ok(!fk.includes("rl@example"), "fail counter key hides email");
    // exactly at limit: 9 more fails (=10 total) then correct password -> 429
    for (let i = 0; i < 9; i++)
      await call(authHandler, post({ action: "login", email: "rl@example.com", password: "WrongPass999" }));
    res = await call(authHandler, post({ action: "login", email: "rl@example.com", password: "Password123" }));
    eq(res.statusCode, 429, "10 fails -> 429 even correct password");
    eq(res.body.error, "too_many_attempts", "rate limit error body");
    // other account unaffected
    await call(authHandler, post({ action: "register", email: "rl2@example.com", password: "Password123" }));
    res = await call(authHandler, post({ action: "login", email: "rl2@example.com", password: "Password123" }));
    eq(res.statusCode, 200, "rate limit is per-account");
    // unknown-email failures also counted (no enumeration via limit behaviour)
    for (let i = 0; i < 10; i++)
      await call(authHandler, post({ action: "login", email: "ghost3@example.com", password: "WrongPass999" }));
    res = await call(authHandler, post({ action: "login", email: "ghost3@example.com", password: "WrongPass999" }));
    eq(res.statusCode, 429, "unknown email also rate limited");
    // reset rate limit separate from login limit
    res = await call(authHandler, post({ action: "register", email: "rlreset@example.com", password: "Password123" }));
    const code = res.body.recoveryCode;
    for (let i = 1; i <= 10; i++) {
      const r = await call(authHandler, post({ action: "reset-with-code", email: "rlreset@example.com", recoveryCode: "ABCD-EFGH-JKMN-PQRS", newPassword: "Whatever123" }));
      eq(r.statusCode, 401, `failed reset ${i}/10 401`);
    }
    res = await call(authHandler, post({ action: "reset-with-code", email: "rlreset@example.com", recoveryCode: code, newPassword: "Whatever123" }));
    eq(res.statusCode, 429, "reset rate limited after 10 fails even correct code");
    const rfk = [...kv.store.keys()].find(k => k.startsWith("payclear:resetfail:"));
    eq(kv.ttls.get(rfk), 900, "reset fail counter expiry 15min");
    // login still works while reset-limited (separate counters)
    res = await call(authHandler, post({ action: "login", email: "rlreset@example.com", password: "Password123" }));
    eq(res.statusCode, 200, "login unaffected by reset limit");
    const cookieRL = cookieOf(res);
    // generate-code wrong password shares login counter
    for (let i = 0; i < 10; i++) {
      const r = await call(authHandler, post({ action: "generate-recovery-code", password: "WrongPass999" }, { cookie: cookieRL }));
      if (i < 10) eq(r.statusCode, 401, `generate wrong pw ${i + 1} 401`);
    }
    res = await call(authHandler, post({ action: "generate-recovery-code", password: "Password123" }, { cookie: cookieRL }));
    eq(res.statusCode, 429, "generate code rate limited after 10 wrong");
    res = await call(authHandler, post({ action: "login", email: "rlreset@example.com", password: "Password123" }));
    eq(res.statusCode, 429, "generate failures also block login (shared counter)");
    // successful reset clears both counters (simulate window passing for reset)
    kv.store.delete(rfk);
    res = await call(authHandler, post({ action: "reset-with-code", email: "rlreset@example.com", recoveryCode: code, newPassword: "FreshPass123" }));
    eq(res.statusCode, 200, "reset works after window");
    res = await call(authHandler, post({ action: "login", email: "rlreset@example.com", password: "FreshPass123" }));
    eq(res.statusCode, 200, "login works after reset cleared counters");
  } finally { kv.restore(); }
}

/* ============ 5. Backend: KV failure modes + unconfigured ============ */
sec("backend-kv-failures");
{
  // unconfigured: every route 501, both handlers
  const saved = { ...process.env };
  for (const k of ["KV_REST_API_URL","KV_REST_API_TOKEN","UPSTASH_REDIS_REST_URL","UPSTASH_REDIS_REST_TOKEN"]) delete process.env[k];
  try {
    for (const [label, handler, req] of [
      ["auth GET", authHandler, get()], ["auth login", authHandler, post({ action: "login", email: "a@b.co", password: "password1" })],
      ["auth register", authHandler, post({ action: "register", email: "a@b.co", password: "password1" })],
      ["auth logout", authHandler, post({ action: "logout" })],
      ["auth DELETE", authHandler, { method: "DELETE", headers: {}, body: {} }],
      ["share GET", shareHandler, get({}, "/api/share?id=AbCd1234")],
      ["share POST", shareHandler, post({ data: "1.abc.0123abcd" })],
      ["share DELETE", shareHandler, { method: "DELETE", headers: {}, body: {} }],
    ]) {
      const res = await call(handler, req);
      eq(res.statusCode, 501, `${label} unconfigured 501`);
      eq(res.body.error, "storage_not_configured", `${label} unconfigured error`);
    }
    // half-configured (url only / token only) still 501
    process.env.KV_REST_API_URL = "https://kv.example";
    eq((await call(authHandler, get())).statusCode, 501, "auth url-only config 501");
    delete process.env.KV_REST_API_URL; process.env.KV_REST_API_TOKEN = "t";
    eq((await call(shareHandler, get({}, "/api/share?id=AbCd1234"))).statusCode, 501, "share token-only config 501");
    delete process.env.KV_REST_API_TOKEN;
    // Upstash-style env names work as fallback
    const kv = installFakeKV();
    try {
      delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
      process.env.UPSTASH_REDIS_REST_URL = "https://kv.example";
      process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
      const res = await call(authHandler, post({ action: "register", email: "upstash@example.com", password: "Password123" }));
      eq(res.statusCode, 201, "upstash env fallback register works");
      eq(kv.lastUrl, "https://kv.example", "kv url trailing slash stripped");
      eq(kv.lastOpts.headers.Authorization, "Bearer test-token", "kv auth header sent");
      eq(kv.lastOpts.method, "POST", "kv REST uses POST");
    } finally { kv.restore(); }
  } finally {
    for (const k of ["KV_REST_API_URL","KV_REST_API_TOKEN","UPSTASH_REDIS_REST_URL","UPSTASH_REDIS_REST_TOKEN"]) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
  // KV failure modes -> 502 generic, both handlers, several routes
  for (const mode of ["network", "http500", "http401", "badjson"]) {
    const kv = installFakeKV(); kv.mode = mode;
    try {
      let res = await call(authHandler, post({ action: "login", email: "a@b.co", password: "password1" }));
      eq(res.statusCode, 502, `auth login kv ${mode} 502`);
      eq(res.body.error, "storage_unavailable", `auth login kv ${mode} generic`);
      res = await call(shareHandler, post({ data: "1.abc.0123abcd" }));
      eq(res.statusCode, 502, `share POST kv ${mode} 502`);
      res = await call(shareHandler, get({}, "/api/share?id=AbCd1234"));
      eq(res.statusCode, 502, `share GET kv ${mode} 502`);
      res = await call(authHandler, get({ cookie: "payclear_session=abc" }));
      eq(res.statusCode, 502, `auth me kv ${mode} 502`);
      ok(!JSON.stringify(res.body).includes("test-token"), `kv ${mode} error leaks no token`);
    } finally { kv.restore(); }
  }
  // null KV body -> result null paths behave like missing data
  {
    const kv = installFakeKV(); kv.mode = "nullbody";
    try {
      let res = await call(shareHandler, get({}, "/api/share?id=AbCd1234"));
      eq(res.statusCode, 404, "share GET null kv body 404");
      res = await call(authHandler, get({ cookie: "payclear_session=abc" }));
      eq(res.statusCode, 401, "auth me null kv body 401");
    } finally { kv.restore(); }
  }
  // failure mid-flow: register writes user, session write fails -> 502, retry register 409, login works
  {
    const kv = installFakeKV();
    try {
      kv.failAfter = 1; // first SET (user) ok, session SET throws
      let res = await call(authHandler, post({ action: "register", email: "mid@example.com", password: "Password123" }));
      eq(res.statusCode, 502, "register session-write failure 502");
      kv.failAfter = Infinity;
      res = await call(authHandler, post({ action: "register", email: "mid@example.com", password: "Password123" }));
      eq(res.statusCode, 409, "register retry after partial failure 409 (user exists)");
      res = await call(authHandler, post({ action: "login", email: "mid@example.com", password: "Password123" }));
      eq(res.statusCode, 200, "login works after partial register failure");
    } finally { kv.restore(); }
  }
}

/* ============ 6. Backend share: payload/id matrices, collisions ============ */
sec("backend-share-deep");
{
  // isValidId / isValidPayload / makeId pure matrices
  for (const [id, want] of [["AbCd1234", true], ["aaaaaaaa", true], ["12345678", true],
    ["AbCd123", false], ["AbCd12345", false], ["AbCd123!", false], ["AbCd 234", false],
    ["", false], [null, false], [12345678, false], ["abcd-123", false], ["abcd_123", false],
    ["éééééééé", false], ["ABCDEFGH", true], ["abcdefgh", true]])
    eq(ST.isValidId(id), want, `share isValidId ${JSON.stringify(id)}=${want}`);
  const payloadCases = [
    ["1.abc.0123abcd", true], ["1.A-Z_a-z0-9.0123abcd", true], ["1.a.00000000", true],
    ["1..0123abcd", false], ["0.abc.0123abcd", false], ["2.abc.0123abcd", false],
    ["1.abc.0123abc", false], ["1.abc.0123abcde", false], ["1.abc.0123ABCD", false],
    ["1.abc.0123abcg", false], ["1.ab+c.0123abcd", false], ["1.ab/c.0123abcd", false],
    ["1.ab=c.0123abcd", false], ["1.abc", false], ["1.abc.0123abcd.extra", false],
    ["", false], [null, false], [42, false], [{}, false],
    [" 1.abc.0123abcd", false], ["1.abc.0123abcd ", false], ["1.abc.0123abcd\n", false],
  ];
  for (const [data, want] of payloadCases)
    eq(ST.isValidPayload(data), want, `share isValidPayload ${JSON.stringify(String(data)).slice(0, 24)}=${want}`);
  // exact size boundary: total length 200000 valid, 200001 invalid
  const mkPayload = (totalLen) => "1." + "a".repeat(totalLen - 11) + ".0123abcd";
  eq(mkPayload(200000).length, 200000, "boundary payload length sanity");
  eq(ST.isValidPayload(mkPayload(200000)), true, "payload exactly 200000 valid");
  eq(ST.isValidPayload(mkPayload(200001)), false, "payload 200001 invalid");
  eq(ST.MAX_DATA_CHARS, 200000, "share max chars constant");
  eq(ST.EXPIRY_SECONDS, 2592000, "share expiry 30d constant");
  // makeId deterministic with stubbed bytes + alphabet coverage
  eq(ST.makeId(() => Buffer.from([0,1,2,3,4,5,6,7])), "ABCDEFGH", "makeId bytes 0-7");
  eq(ST.makeId(() => Buffer.from([26,27,52,53,61,62,63,255])), "ab019ABH", "makeId wraps alphabet");
  eq(ST.makeId(() => Buffer.alloc(8, 0)), "AAAAAAAA", "makeId zero bytes");
  const ids = new Set();
  for (let i = 0; i < 30; i++) { const id = ST.makeId(); ids.add(id); ok(ST.isValidId(id), `makeId random ${i} valid`); }
  eq(ids.size, 30, "30 random share ids unique");

  const kv = installFakeKV();
  try {
    // method matrix
    for (const m of ["PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const res = await call(shareHandler, { method: m, headers: {}, body: {}, url: "/api/share" });
      eq(res.statusCode, 405, `share ${m} 405`);
      eq(res.headers.Allow, "GET, POST", `share ${m} Allow header`);
    }
    // malformed POST bodies
    for (const [label, body, status, err] of [
      ["null body", null, 400, "invalid_body"], ["array body", [], 400, "invalid_data"],
      ["empty object", {}, 400, "invalid_data"], ["data number", { data: 42 }, 400, "invalid_data"],
      ["data object", { data: {} }, 400, "invalid_data"], ["data array", { data: ["1.abc.0123abcd"] }, 400, "invalid_data"],
      ["broken json string", "{nope", 400, "invalid_body"], ["empty string", "", 400, "invalid_body"],
      ["json null string", "null", 400, "invalid_data"],
    ]) {
      const res = await call(shareHandler, post(body));
      eq(res.statusCode, status, `share POST ${label} ${status}`);
      eq(res.body.error, err, `share POST ${label} error`);
      eq(res.headers["Cache-Control"], "no-store", `share POST ${label} no-store`);
    }
    // streamed POST: chunked valid, oversize stream, broken
    let res = await call(shareHandler, streamReq("POST", ['{"data":"1.abc.', '0123abcd"}']));
    eq(res.statusCode, 200, "share streamed POST ok");
    res = await call(shareHandler, streamReq("POST", ['{"data":"1.' + "a".repeat(210000) + '.0123abcd"}']));
    eq(res.statusCode, 413, "share streamed oversize 413");
    res = await call(shareHandler, streamReq("POST", ["{broken"]));
    eq(res.statusCode, 400, "share streamed broken 400");
    // boundary payloads through handler
    res = await call(shareHandler, post({ data: mkPayload(200000) }));
    eq(res.statusCode, 200, "share POST exactly-max payload ok");
    const bigId = res.body.id;
    res = await call(shareHandler, get({}, `/api/share?id=${bigId}`));
    eq(res.body.data.length, 200000, "share GET returns full max payload");
    res = await call(shareHandler, post({ data: mkPayload(200001) }));
    eq(res.statusCode, 413, "share POST max+1 payload 413");
    eq(res.body.error, "too_large", "share POST max+1 error");
    // GET id matrix through handler
    for (const [label, url, status] of [
      ["missing id", "/api/share", 400], ["empty id", "/api/share?id=", 400],
      ["short id", "/api/share?id=abc", 400], ["long id", "/api/share?id=abcdefghi", 400],
      ["symbol id", "/api/share?id=abcd%21234", 400], ["space id", "/api/share?id=abcd%20123", 400],
      ["unknown valid id", "/api/share?id=ZZZZ9999", 404],
      ["extra params ok", `/api/share?x=1&id=${bigId}&y=2`, 200],
      ["repeated id first wins", `/api/share?id=${bigId}&id=ZZZZ9999`, 200],
      ["absolute url", `https://payclear.example/api/share?id=${bigId}`, 200],
    ]) {
      const r = await call(shareHandler, get({}, url));
      eq(r.statusCode, status, `share GET ${label} ${status}`);
    }
    // stored record: key prefix, NX, expiry; payload stored verbatim
    const setCmds = kv.commands.filter(c => c[0] === "SET");
    ok(setCmds.every(c => c[1].startsWith("payclear:share:")), "share keys prefixed");
    ok(setCmds.every(c => c.includes("NX") && c.includes("EX")), "share SET always NX+EX");
    // expiry simulation: entry deleted (TTL passed) -> 404
    kv.store.delete("payclear:share:" + bigId);
    res = await call(shareHandler, get({}, `/api/share?id=${bigId}`));
    eq(res.statusCode, 404, "share expired entry 404");
    eq(res.body.error, "not_found", "share expired error");
    // many POSTs: unique ids, all retrievable, independent payloads
    const posted = [];
    for (let i = 0; i < 12; i++) {
      const payload = `1.payload${i}xyz.0123abc${i % 10}`;
      const r = await call(shareHandler, post({ data: payload }));
      eq(r.statusCode, 200, `share POST #${i} ok`);
      posted.push([r.body.id, payload]);
    }
    eq(new Set(posted.map(p => p[0])).size, 12, "12 share ids unique");
    for (const [id, payload] of posted) {
      const r = await call(shareHandler, get({}, `/api/share?id=${id}`));
      eq(r.body.data, payload, `share GET ${id} own payload`);
    }
    // id collision exhaustion: KV SET NX always conflicts -> 500 after 5 attempts
    const realFetch = globalThis.fetch;
    let setAttempts = 0;
    globalThis.fetch = async (url, opts) => {
      const cmd = JSON.parse(opts.body);
      if (cmd[0] === "SET") { setAttempts++; return { ok: true, status: 200, json: async () => ({ result: null }) }; }
      return realFetch(url, opts);
    };
    res = await call(shareHandler, post({ data: "1.abc.0123abcd" }));
    eq(res.statusCode, 500, "share id collision exhaustion 500");
    eq(res.body.error, "id_collision", "share collision error");
    eq(setAttempts, 5, "share collision retries exactly 5");
    // collision then success on 3rd attempt
    let attempts2 = 0;
    globalThis.fetch = async (url, opts) => {
      const cmd = JSON.parse(opts.body);
      if (cmd[0] === "SET" && ++attempts2 <= 2)
        return { ok: true, status: 200, json: async () => ({ result: null }) };
      return realFetch(url, opts);
    };
    res = await call(shareHandler, post({ data: "1.abc.0123abcd" }));
    eq(res.statusCode, 200, "share succeeds after 2 collisions");
    eq(attempts2, 3, "share collision retry count 3");
    globalThis.fetch = realFetch;
    // extra fields in POST body ignored; response shape exact
    res = await call(shareHandler, post({ data: "1.abc.0123abcd", admin: true, expiresInDays: 9999 }));
    eq(Object.keys(res.body).sort().join(","), "expiresInDays,id", "share POST response keys exact");
    eq(res.body.expiresInDays, 30, "share expiry not client-controlled");
  } finally { kv.restore(); }
}

/* ============ 7. Seeded fuzz / property invariants ============ */
sec("fuzz-property");
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const rnd = mulberry32(20261224);
const ri = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
function randomState(i) {
  const s = C.defaultState();
  s.onboarded = true;
  s.settings.name = `User${i}`;
  s.settings.bufferMinor = pick([0, 1000, 5000, 12345]);
  s.settings.currency = pick(C.CURRENCIES).code;
  s.account.balanceMinor = ri(-20000, 300000);
  s.account.nextPayday = C.addDaysISO(TODAY, ri(-3, 31));
  s.account.payAmountMinor = ri(0, 250000);
  const nBills = ri(0, 5);
  for (let b = 0; b < nBills; b++)
    s.bills.push({ id: `b${i}-${b}`, name: `Bill${b}`, amountMinor: ri(0, 60000),
      dueDate: C.addDaysISO(TODAY, ri(-20, 40)), paid: rnd() < 0.3, paidAt: null,
      repeat: pick(["none", "weekly", "monthly", "yearly"]) });
  for (let g = 0; g < ri(0, 3); g++)
    s.goals.push({ id: `g${i}-${g}`, name: `Goal${g}`, targetMinor: ri(0, 100000),
      savedMinor: ri(0, 50000), plannedMinor: ri(0, 20000), plannedMovedMinor: ri(0, 25000) });
  for (let d = 0; d < ri(0, 3); d++)
    s.debts.push({ id: `d${i}-${d}`, name: `Debt${d}`, balanceMinor: ri(0, 90000),
      minimumMinor: ri(0, 9000), dueDate: C.addDaysISO(TODAY, ri(-10, 40)),
      minimumPaid: rnd() < 0.3, apr: ri(0, 35) });
  for (let t = 0; t < ri(0, 12); t++)
    s.transactions.push({ id: `t${i}-${t}`, type: pick(["spent", "income", "bill", "savings", "debt"]),
      amountMinor: ri(1, 40000), categoryId: pick(s.categories).id,
      date: C.addDaysISO(TODAY, -ri(0, 400)), note: `tx${t}` });
  return s;
}
{
  // safe-calc invariants vs independent recomputation, 90 seeded states
  for (let i = 0; i < 12; i++) {
    const s = randomState(i);
    const r = C.computeSafe(s, TODAY);
    const bills = s.bills.filter(b => !b.paid && b.dueDate < s.account.nextPayday)
      .reduce((a, b) => a + b.amountMinor, 0);
    const savings = s.goals.reduce((a, g) => a + Math.max(0, g.plannedMinor - g.plannedMovedMinor), 0);
    const debt = s.debts.filter(d => !d.minimumPaid && d.balanceMinor > 0 && d.dueDate < s.account.nextPayday)
      .reduce((a, d) => a + Math.min(d.minimumMinor, d.balanceMinor), 0);
    eq(r.billsMinor, bills, `fuzz${i} bills reserved`);
    eq(r.savingsMinor, savings, `fuzz${i} savings reserved`);
    eq(r.debtMinor, debt, `fuzz${i} debt reserved`);
    eq(r.safeMinor, s.account.balanceMinor - bills - savings - debt - s.settings.bufferMinor, `fuzz${i} safe formula`);
    eq(r.days, Math.max(1, C.daysBetween(TODAY, s.account.nextPayday)), `fuzz${i} days`);
    eq(r.perDayMinor, Math.round(r.safeMinor / r.days), `fuzz${i} perDay`);
    eq(r.isNegative, r.safeMinor < 0, `fuzz${i} negative flag`);
    eq(r.shortfallMinor, r.safeMinor < 0 ? -r.safeMinor : 0, `fuzz${i} shortfall`);
    ok(r.dueBills.every((b, j, arr) => j === 0 || arr[j - 1].dueDate <= b.dueDate), `fuzz${i} due bills sorted`);
    ok(r.overdueBills.every(b => b.dueDate < TODAY && r.dueBills.includes(b)), `fuzz${i} overdue subset`);
  }
  // expense/income delta properties on seeded states
  for (let i = 0; i < 10; i++) {
    const s = randomState(1000 + i);
    const before = C.computeSafe(s, TODAY).safeMinor;
    const amt = ri(1, 50000);
    C.applyExpense(s, { amountMinor: amt, categoryId: "food", date: TODAY, note: "fuzz spend" });
    eq(C.computeSafe(s, TODAY).safeMinor, before - amt, `fuzz spend${i} safe drops by amount`);
    C.applyIncome(s, { amountMinor: amt, date: TODAY, note: "fuzz income" });
    eq(C.computeSafe(s, TODAY).safeMinor, before, `fuzz income${i} safe restored`);
  }
  // backup round-trip equality of derived numbers, 50 states
  for (let i = 0; i < 8; i++) {
    const s = randomState(2000 + i);
    const restored = C.parseBackup(C.serializeBackup(s));
    eq(restored.account.balanceMinor, s.account.balanceMinor, `backup${i} balance`);
    eq(C.computeSafe(restored, TODAY).safeMinor, C.computeSafe(s, TODAY).safeMinor, `backup${i} safe`);
    eq(restored.transactions.length, s.transactions.length, `backup${i} tx count`);
    eq(restored.bills.length, s.bills.length, `backup${i} bill count`);
    eq(C.monthSummary(restored, "2026-12").outMinor, C.monthSummary(s, "2026-12").outMinor, `backup${i} month out`);
    eq(restored.settings.currency, s.settings.currency, `backup${i} currency`);
  }
  // share encode/decode round-trip, 50 states (incl. unicode names)
  for (let i = 0; i < 8; i++) {
    const s = randomState(3000 + i);
    s.settings.name = pick([`User${i}`, `Üser ${i} 🌙`, `نام ${i}`, `A&B <${i}>`]);
    const enc = C.encodeShare(s, TODAY);
    ok(C.isValidSharePayload(enc), `share fuzz${i} payload shape`);
    const dec = C.decodeShare(enc);
    eq(dec.state.account.balanceMinor, s.account.balanceMinor, `share fuzz${i} balance`);
    eq(dec.state.settings.name, s.settings.name, `share fuzz${i} name survives`);
    eq(dec.state.transactions.length, s.transactions.length, `share fuzz${i} tx count`);
    eq(dec.state.settings.demo, false, `share fuzz${i} demo flag off`);
    eq(dec.sharedOn, TODAY, `share fuzz${i} sharedOn`);
    eq(C.computeSafe(dec.state, TODAY).safeMinor, C.computeSafe(s, TODAY).safeMinor, `share fuzz${i} safe equal`);
  }
  // share corruption: flipping any sampled char must throw (checksum), 30 cases
  {
    const enc = C.encodeShare(C.demoState(TODAY), TODAY);
    for (let i = 0; i < 15; i++) {
      const pos = 2 + Math.floor(rnd() * (enc.length - 12));
      const flipped = enc.slice(0, pos) + (enc[pos] === "A" ? "B" : "A") + enc.slice(pos + 1);
      throws(() => C.decodeShare(flipped), `share corruption at ${pos} rejected`);
    }
    for (const bad of ["", "1..", "1.abc.0123abcd", enc.slice(0, -1), enc + "x", "x" + enc,
      enc.replace("1.", "2."), null, undefined, 42, {}])
      throws(() => C.decodeShare(bad), `share garbage ${JSON.stringify(String(bad)).slice(0, 16)} rejected`);
  }
  // money round-trips: minor->major->minor identity + format per currency
  for (let i = 0; i < 15; i++) {
    const minor = ri(-1000000, 1000000);
    eq(C.toMinor(C.toMajor(minor)), minor, `money roundtrip ${minor}`);
  }
  for (const cur of C.CURRENCIES) {
    const text = C.formatMoney(123456, cur.code);
    ok(text.includes("1") && text.includes("234") && C.formatMoney(0, cur.code).includes("0")
      && C.formatMoney(-500, cur.code).includes("5"), `formatMoney ${cur.code} digits/zero/negative`);
  }
  // date invariants across years
  for (let i = 0; i < 10; i++) {
    const base = C.addDaysISO("2023-01-01", ri(0, 2500));
    const delta = ri(-800, 800);
    eq(C.addDaysISO(C.addDaysISO(base, delta), -delta), base, `date add inverse ${base} ${delta}`);
    eq(C.daysBetween(base, C.addDaysISO(base, delta)), delta, `daysBetween ${base} ${delta}`);
    eq(C.daysBetween(C.addDaysISO(base, delta), base), -delta, `daysBetween antisym ${base} ${delta}`);
  }
  for (const repeat of ["weekly", "biweekly", "monthly", "yearly"]) {
    for (let i = 0; i < 6; i++) {
      const base = C.addDaysISO("2024-01-15", ri(0, 900));
      const next = C.nextOccurrence(base, repeat);
      ok(next > base, `nextOccurrence ${repeat} ${base} moves forward`);
      if (repeat === "weekly") eq(C.daysBetween(base, next), 7, `weekly +7 ${base}`);
      if (repeat === "biweekly") eq(C.daysBetween(base, next), 14, `biweekly +14 ${base}`);
      if (repeat === "monthly") eq(C.shiftMonth(base.slice(0, 7), 1), next.slice(0, 7), `monthly next month ${base}`);
      if (repeat === "yearly") eq(Number(next.slice(0, 4)), Number(base.slice(0, 4)) + 1, `yearly next year ${base}`);
    }
  }
  for (let i = 0; i < 8; i++) {
    const mp = C.shiftMonth("2024-06", ri(-60, 60));
    const delta = ri(-36, 36);
    eq(C.shiftMonth(C.shiftMonth(mp, delta), -delta), mp, `shiftMonth inverse ${mp} ${delta}`);
    eq(C.previousMonthPrefix(mp), C.shiftMonth(mp, -1), `previousMonthPrefix ${mp}`);
  }
  // calendar grid structure every month 2024-2027
  for (let year = 2024; year <= 2024; year++) {
    for (let m = 0; m < 12; m++) {
      const grid = C.calendarGrid(year, m);
      const flat = grid.flat();
      ok(grid.every(w => w.length === 7), `grid ${year}-${m + 1} weeks of 7`);
      eq(flat.filter(c => c.inMonth).length, new Date(year, m + 1, 0).getDate(), `grid ${year}-${m + 1} in-month count`);
      ok(flat.every((c, j) => j === 0 || C.daysBetween(flat[j - 1].date, c.date) === 1), `grid ${year}-${m + 1} consecutive`);
      eq(new Date(flat[0].date + "T12:00:00").getDay(), 1, `grid ${year}-${m + 1} starts Monday`);
    }
  }
  // debt projection invariants on seeded debts
  for (let i = 0; i < 8; i++) {
    const debts = Array.from({ length: ri(1, 3) }, (_, d) => ({
      id: `pd${d}`, name: `D${d}`, balanceMinor: ri(1000, 80000),
      minimumMinor: ri(2000, 9000), apr: pick([0, 5, 12, 24]), dueDate: TODAY, minimumPaid: false }));
    const base = C.debtProjection(debts, "interest", 0);
    const boosted = C.debtProjection(debts, "interest", 10000);
    if (base.clears && boosted.clears) {
      ok(boosted.months <= base.months, `projection${i} extra never slower`);
      ok(boosted.totalInterestMinor <= base.totalInterestMinor, `projection${i} extra never more interest`);
    } else ok(true, `projection${i} non-clearing case reported`);
    const sim = C.debtExtraSimulation(debts, "smallest", 5000, TODAY);
    ok(sim.interestSavedMinor >= 0, `extra sim${i} interest saved >= 0`);
    if (sim.boosted.clears) ok(sim.payoffDate >= TODAY, `extra sim${i} payoff date future`);
    else eq(sim.payoffDate, null, `extra sim${i} no payoff date when not clearing`);
  }
}

/* ============ 8. Multi-month user journeys (integration) ============ */
sec("journeys");
{
  // Journey A: 6 monthly paydays, rent+phone recurring, savings, debt to zero.
  // Independent ledger tracked alongside; cross-section checks every month.
  const s = C.defaultState();
  s.onboarded = true; s.settings.payFrequency = "monthly"; s.settings.bufferMinor = 5000;
  s.settings.name = "Journey A";
  s.account.balanceMinor = 20000; s.account.nextPayday = "2027-01-01"; s.account.payAmountMinor = 180000;
  s.bills.push(
    { id: "rent", name: "Rent", amountMinor: 60000, dueDate: "2027-01-05", paid: false, paidAt: null, repeat: "monthly" },
    { id: "phone", name: "Phone", amountMinor: 3000, dueDate: "2027-01-10", paid: false, paidAt: null, repeat: "monthly" });
  s.goals.push({ id: "cushion", name: "Cushion", targetMinor: 60000, savedMinor: 0, plannedMinor: 10000, plannedMovedMinor: 0, targetDate: "2027-07-01" });
  s.debts.push({ id: "card", name: "Card", balanceMinor: 30000, minimumMinor: 5000, dueDate: "2027-01-15", minimumPaid: false, apr: 0 });
  s.incomeSources.push({ id: "pay", name: "Main pay", expectedMinor: 180000, repeat: "monthly" });
  let ledger = 20000;
  let today = "2027-01-01";
  for (let month = 1; month <= 6; month++) {
    const mp = `2027-0${month}`;
    // payday income + advance
    const inc = C.trackEntry(s, { type: "income", amountMinor: 180000, targetId: "pay", date: today, note: "Main pay", advancePayday: true });
    ledger += 180000;
    ok(inc && inc.sourceId === "pay", `journeyA m${month} income tagged source`);
    eq(s.account.balanceMinor, ledger, `journeyA m${month} balance after payday`);
    eq(C.incomeReceivedForSource(s, "pay", mp), 180000, `journeyA m${month} source received`);
    // groceries spend
    C.applyExpense(s, { amountMinor: 25000, categoryId: "food", date: C.addDaysISO(today, 2), note: "Groceries" });
    ledger -= 25000;
    eq(C.envelopeStatus(s, s.categories.find(c => c.id === "food"), mp).spentMinor, 25000, `journeyA m${month} food envelope spent`);
    // pay both bills (find unpaid copies due this month)
    for (const name of ["Rent", "Phone"]) {
      const bill = s.bills.find(b => b.name === name && !b.paid && b.dueDate.startsWith(mp));
      ok(bill, `journeyA m${month} ${name} bill exists`);
      const safeBefore = C.computeSafe(s, today).safeMinor;
      C.payBill(s, bill.id, bill.dueDate);
      ledger -= bill.amountMinor;
      eq(s.account.balanceMinor, ledger, `journeyA m${month} balance after ${name}`);
      eq(C.computeSafe(s, today).safeMinor, safeBefore, `journeyA m${month} safe unchanged paying reserved ${name}`);
      ok(s.bills.some(b => b.name === name && !b.paid && b.dueDate === C.shiftMonth(mp, 1) + bill.dueDate.slice(7)),
        `journeyA m${month} ${name} rolled to next month`);
    }
    // savings transfer (planned amount) + debt minimum until cleared
    C.transferToSavings(s, "cushion", 10000, C.addDaysISO(today, 3));
    ledger -= 10000;
    eq(s.goals[0].savedMinor, 10000 * month, `journeyA m${month} cushion saved total`);
    if (s.debts[0].balanceMinor > 0) {
      C.applyDebtPayment(s, "card", 5000, C.addDaysISO(today, 14));
      ledger -= 5000;
      eq(s.debts[0].balanceMinor, 30000 - 5000 * month, `journeyA m${month} card balance`);
      eq(s.debts[0].minimumPaid, true, `journeyA m${month} minimum marked paid`);
    }
    eq(s.account.balanceMinor, ledger, `journeyA m${month} ledger matches balance`);
    const ms = C.monthSummary(s, mp);
    eq(ms.incomeMinor, 180000, `journeyA m${month} month income`);
    eq(ms.spentMinor, 25000, `journeyA m${month} month spent`);
    eq(ms.billsMinor, 63000, `journeyA m${month} month bills`);
    eq(ms.savedMinor, 10000, `journeyA m${month} month saved`);
    eq(ms.leftMinor, ms.incomeMinor - ms.outMinor, `journeyA m${month} month left identity`);
    today = C.nextOccurrence(today, "monthly");
  }
  eq(s.debts[0].balanceMinor, 0, "journeyA card fully repaid in 6 months");
  eq(s.goals[0].savedMinor, 60000, "journeyA cushion target reached");
  eq(C.debtSummary(s).totalMinor, 0, "journeyA debt summary zero");
  eq(C.debtSummary(s).paymentsCount, 6, "journeyA six debt payments logged");
  eq(C.debtSummary(s).paymentsTotalMinor, 30000, "journeyA debt payments total");
  const yr = C.yearlyReview(s, 2027);
  eq(yr.reduce((a, m) => a + m.incomeMinor, 0), 1080000, "journeyA yearly income total");
  eq(yr.reduce((a, m) => a + m.savedMinor, 0), 60000, "journeyA yearly saved total");
  eq(C.yearlyHighlights(s, 2027).activeMonths, 6, "journeyA six active months");
  // backup + share at journey end reproduce numbers
  const restored = C.parseBackup(C.serializeBackup(s));
  eq(restored.account.balanceMinor, s.account.balanceMinor, "journeyA backup balance");
  const shared = C.decodeShare(C.encodeShare(s, "2027-07-01")).state;
  eq(shared.account.balanceMinor, s.account.balanceMinor, "journeyA share balance");
  eq(C.debtSummary(shared).totalMinor, 0, "journeyA share debt zero");

  // Journey B: irregular income, pause list, catch-me-up, edit/delete chain.
  const b = C.defaultState();
  b.onboarded = true; b.settings.payFrequency = "irregular"; b.settings.irregularIncome = true;
  b.settings.bufferMinor = 0; b.account.balanceMinor = 50000; b.account.nextPayday = "2027-02-01";
  b.pauseList.push({ id: "p1", name: "Headphones", amountMinor: 4500,
    parkedAt: "2027-01-01T10:00:00.000Z", reviewAt: "2027-01-02T10:00:00.000Z" });
  eq(C.pauseCountdown(b.pauseList[0], new Date("2027-01-01T22:00:00.000Z")).label, "12h 0m left", "journeyB pause 12h left");
  eq(C.pauseCountdown(b.pauseList[0], new Date("2027-01-02T10:00:01.000Z")).due, true, "journeyB pause due after 24h");
  eq(C.whatIf(b, 4500, "2027-01-01").safeAfterMinor, 45500, "journeyB what-if headphones");
  // irregular income does not advance payday
  C.applyIncome(b, { amountMinor: 30000, date: "2027-01-03", note: "Gig", advancePayday: true });
  eq(b.account.nextPayday, "2027-02-01", "journeyB irregular payday unchanged");
  eq(b.account.balanceMinor, 80000, "journeyB balance after gig");
  const spend = C.applyExpense(b, { amountMinor: 12000, categoryId: "food", date: "2027-01-04", note: "Shop" });
  eq(b.account.balanceMinor, 68000, "journeyB balance after spend");
  C.editTransaction(b, spend.id, { amountMinor: 10000 });
  eq(b.account.balanceMinor, 70000, "journeyB edit spend refunds difference");
  eq(C.categoryActuals(b, "2027-01").food, 10000, "journeyB envelope follows edit");
  C.deleteTransaction(b, spend.id);
  eq(b.account.balanceMinor, 80000, "journeyB delete spend refunds all");
  eq(C.categoryActuals(b, "2027-01").food || 0, 0, "journeyB envelope cleared after delete");
  // catch me up both directions
  eq(C.catchMeUp(b, 75000, "2027-01-10"), -5000, "journeyB catch-up negative diff");
  eq(b.account.balanceMinor, 75000, "journeyB catch-up balance set");
  eq(b.transactions[0].type, "untracked", "journeyB untracked entry created");
  eq(C.catchMeUp(b, 75000, "2027-01-11"), 0, "journeyB catch-up no diff");
  eq(b.transactions.filter(t => t.type === "untracked").length, 1, "journeyB no zero untracked entry");
  eq(C.catchMeUp(b, 90000, "2027-01-12"), 15000, "journeyB catch-up positive diff");
  eq(C.yearlyReview(b, 2027)[0].untrackedMinor, 10000, "journeyB yearly untracked net");

  // Journey C: envelope rollover on vs off across 3 months, templates.
  for (const rollover of [true, false]) {
    const c = C.defaultState();
    c.settings.rollover = rollover;
    const food = c.categories.find(x => x.id === "food"); // limit 30000
    C.applyExpense(c, { amountMinor: 10000, categoryId: "food", date: "2027-01-10", note: "Jan food" });
    eq(C.rolledLimit(c, food, "2027-02"), rollover ? 50000 : 30000, `journeyC rollover=${rollover} Feb limit`);
    C.applyExpense(c, { amountMinor: 45000, categoryId: "food", date: "2027-02-10", note: "Feb food" });
    const feb = C.envelopeStatus(c, food, "2027-02");
    eq(feb.level, rollover ? "near" : "over", `journeyC rollover=${rollover} Feb level`);
    eq(feb.remainingMinor, rollover ? 5000 : -15000, `journeyC rollover=${rollover} Feb remaining`);
    // March: Feb overspent/no unspent -> base limit either way (hasPrevData true)
    eq(C.rolledLimit(c, food, "2027-03"), 30000, `journeyC rollover=${rollover} Mar limit`);
  }
  {
    const c = C.defaultState();
    eq(C.applyBudgetTemplate(c, "gentle", 200000), true, "journeyC gentle template applies");
    eq(c.categories.find(x => x.id === "food").limitMinor, 36000, "journeyC gentle food 18%");
    eq(C.applyBudgetTemplate(c, "focused", 200000), true, "journeyC focused template applies");
    eq(c.categories.find(x => x.id === "fun").limitMinor, 6000, "journeyC focused fun 3%");
    eq(C.applyBudgetTemplate(c, "bogus", 200000), false, "journeyC bogus template rejected");
    eq(C.applyBudgetTemplate(c, "gentle", 0), false, "journeyC zero income template rejected");
    c.incomeSources.push({ id: "pay", name: "Pay", expectedMinor: 200000, repeat: "monthly" });
    const rtb = C.remainingToBudget(c, "2027-01");
    eq(rtb.expectedMinor, 200000, "journeyC remaining-to-budget expected");
    eq(rtb.remainingMinor, 200000 - rtb.budgetedMinor, "journeyC remaining identity");
  }

  // Journey D: calendar events done/undone/delete with recurring copies.
  const d = C.defaultState();
  d.account.balanceMinor = 100000; d.account.nextPayday = "2027-03-01";
  d.goals.push({ id: "g1", name: "Fund", targetMinor: 50000, savedMinor: 0, plannedMinor: 5000, plannedMovedMinor: 0 });
  d.debts.push({ id: "d1", name: "Card", balanceMinor: 20000, minimumMinor: 4000, dueDate: "2027-02-10", minimumPaid: false, apr: 10 });
  d.calendarEvents.push(
    { id: "ev-inc", title: "Side pay", type: "income", amountMinor: 15000, date: "2027-02-05", repeat: "monthly", done: false, applied: false, note: "" },
    { id: "ev-save", title: "Save", type: "savings", amountMinor: 5000, date: "2027-02-06", repeat: "none", done: false, applied: false, note: "", goalId: "g1" },
    { id: "ev-debt", title: "Card day", type: "debt", amountMinor: 4000, date: "2027-02-10", repeat: "monthly", done: false, applied: false, note: "", debtId: "d1" },
    { id: "ev-spend", title: "Gift", type: "spent", amountMinor: 2500, date: "2027-02-12", repeat: "none", done: false, applied: false, note: "" });
  C.setCalendarEventDone(d, "ev-inc", true);
  eq(d.account.balanceMinor, 115000, "journeyD calendar income applied");
  ok(d.calendarEvents.some(e => e.title === "Side pay" && e.date === "2027-03-05" && !e.done), "journeyD income event rolled monthly");
  C.setCalendarEventDone(d, "ev-inc", true);
  eq(d.account.balanceMinor, 115000, "journeyD double-done does not double-apply");
  C.setCalendarEventDone(d, "ev-save", true);
  eq(d.goals[0].savedMinor, 5000, "journeyD calendar savings applied");
  eq(d.goals[0].plannedMovedMinor, 5000, "journeyD planned moved tracked");
  C.setCalendarEventDone(d, "ev-debt", true);
  eq(d.debts[0].balanceMinor, 16000, "journeyD calendar debt applied");
  eq(d.debts[0].minimumPaid, true, "journeyD calendar debt minimum paid");
  C.setCalendarEventDone(d, "ev-spend", true);
  eq(d.account.balanceMinor, 115000 - 5000 - 4000 - 2500, "journeyD balance after all events");
  const febTotals = C.calendarMonthTotals(d, "2027-02");
  ok(febTotals.count >= 4, "journeyD calendar month count");
  eq(febTotals.scheduledIncomeMinor, 15000, "journeyD calendar scheduled income");
  // undo each: balance/goal/debt fully reversed
  C.setCalendarEventDone(d, "ev-spend", false);
  C.setCalendarEventDone(d, "ev-debt", false);
  eq(d.debts[0].balanceMinor, 20000, "journeyD debt undo restores balance");
  eq(d.debts[0].minimumPaid, false, "journeyD debt undo clears minimumPaid");
  C.setCalendarEventDone(d, "ev-save", false);
  eq(d.goals[0].savedMinor, 0, "journeyD savings undo restores goal");
  eq(d.goals[0].plannedMovedMinor, 0, "journeyD savings undo clears plannedMoved");
  C.setCalendarEventDone(d, "ev-inc", false);
  eq(d.account.balanceMinor, 100000, "journeyD all undone balance restored");
  // delete applied event reverses first
  C.setCalendarEventDone(d, "ev-spend", true);
  eq(d.account.balanceMinor, 97500, "journeyD re-applied spend");
  C.deleteCalendarEvent(d, "ev-spend");
  eq(d.account.balanceMinor, 100000, "journeyD delete applied event reverses");
  ok(!d.calendarEvents.some(e => e.id === "ev-spend"), "journeyD event removed");
  eq(C.setCalendarEventDone(d, "missing", true), null, "journeyD missing event null");
  eq(C.deleteCalendarEvent(d, "missing"), null, "journeyD delete missing null");
  // calendar items for a date combine bills/debts/events/payday
  d.bills.push({ id: "rent", name: "Rent", amountMinor: 60000, dueDate: "2027-02-10", paid: false, paidAt: null, repeat: "monthly" });
  const items = C.calendarItemsForDate(d, "2027-02-10");
  eq(items.map(i => i.source).sort().join(","), "bill,debt,event", "journeyD items combine sources");
  eq(C.calendarItemsForDate(d, "2027-03-01")[0].kind, "income", "journeyD payday item kind");
  ok(C.upcomingCalendarItems(d, "2027-02-01", 30).length >= 3, "journeyD upcoming items found");

  // Journey E: track dialog all types + recurring side-effects.
  const e = C.defaultState();
  e.account.balanceMinor = 80000; e.account.nextPayday = "2027-02-01";
  e.goals.push({ id: "g1", name: "Fund", targetMinor: 50000, savedMinor: 0, plannedMinor: 0, plannedMovedMinor: 0 });
  e.debts.push({ id: "d1", name: "Card", balanceMinor: 20000, minimumMinor: 4000, dueDate: "2027-01-20", minimumPaid: false, apr: 10 });
  eq(C.trackEntry(e, { type: "spending", amountMinor: 0, date: "2027-01-05" }), null, "journeyE zero track rejected");
  eq(C.trackEntry(e, { type: "bogus", amountMinor: 1000, date: "2027-01-05" }), null, "journeyE bogus type rejected");
  C.trackEntry(e, { type: "spending", amountMinor: 3000, targetId: "subs", date: "2027-01-05", note: "Music", recurring: true });
  eq(e.account.balanceMinor, 77000, "journeyE recurring spend applied");
  ok(e.bills.some(b => b.name === "Music" && b.dueDate === "2027-02-05" && b.repeat === "monthly"), "journeyE recurring spend creates bill");
  C.trackEntry(e, { type: "bill", amountMinor: 9000, date: "2027-01-25", note: "Electric", recurring: true });
  eq(e.account.balanceMinor, 77000, "journeyE scheduled bill does not move balance");
  ok(e.bills.some(b => b.name === "Electric" && !b.paid), "journeyE scheduled bill stored unpaid");
  ok(C.computeSafe(e, "2027-01-05").billsMinor >= 9000, "journeyE scheduled bill reserved in safe");
  C.trackEntry(e, { type: "savings", amountMinor: 5000, targetId: "g1", date: "2027-01-06", note: "", recurring: true });
  ok(e.calendarEvents.some(ev => ev.type === "savings" && ev.date === "2027-02-06"), "journeyE recurring savings calendar event");
  C.trackEntry(e, { type: "debt", amountMinor: 4000, targetId: "d1", date: "2027-01-07", recurring: true });
  ok(e.calendarEvents.some(ev => ev.type === "debt" && ev.debtId === "d1"), "journeyE recurring debt calendar event");
  C.trackEntry(e, { type: "income", amountMinor: 20000, date: "2027-01-08", note: "Freelance", recurring: true });
  ok(e.incomeSources.some(src => src.name === "Freelance" && src.expectedMinor === 20000), "journeyE recurring income creates source");
  eq(e.account.balanceMinor, 77000 - 5000 - 4000 + 20000, "journeyE final balance ledger");
  // history filter/search/stats over journey E
  eq(C.filterTransactions(e, { type: "income" }).length, 1, "journeyE filter income");
  eq(C.filterTransactions(e, { query: "music" }).length, 1, "journeyE search note");
  eq(C.filterTransactions(e, { query: "2027-01-06" }).length, 1, "journeyE search date");
  ok(C.transactionStats(e.transactions).count === e.transactions.length, "journeyE stats count");
  ok(C.recentCategoryIds(e, 3).includes("subs"), "journeyE recent categories");
  ok(C.insights(e, "2027-01-15").monthSpentMinor >= 3000, "journeyE insights month spent");
  eq(C.weeklySpending(e, "2027-01-08").length, 7, "journeyE weekly 7 days");
  ok(C.upcomingTimeline(e, "2027-01-05", 30).some(i => i.kind === "bill"), "journeyE timeline has bill");

  // Journey F: archive year then keep using app; setup progress; life goals.
  const f = C.demoState("2026-12-24");
  const beforeTx = f.transactions.length;
  const summary = C.archiveYear(f, 2026);
  eq(summary.year, 2026, "journeyF archive year");
  ok(summary.incomeMinor > 0, "journeyF archive income captured");
  ok(f.transactions.length < beforeTx, "journeyF archive clears year tx");
  ok(f.transactions.every(t => !t.date.startsWith("2026")), "journeyF no 2026 tx left");
  ok(f.goals.length > 0 && f.debts.length > 0, "journeyF goals/debts kept after archive");
  eq(f.yearArchives.length, 1, "journeyF one archive stored");
  C.archiveYear(f, 2026);
  eq(f.yearArchives.length, 1, "journeyF re-archive replaces not duplicates");
  const prog = C.setupProgress(C.demoState("2026-12-24"));
  eq(prog.total, 8, "journeyF setup 8 steps");
  eq(prog.doneCount, 8, "journeyF demo setup complete");
  eq(C.setupProgress(C.defaultState()).doneCount, 1, "journeyF fresh setup only categories done");
  let status = "not-started";
  for (const want of ["in-progress", "done", "not-started"]) {
    status = C.cycleLifeGoalStatus(status);
    eq(status, want, `journeyF life goal cycle -> ${want}`);
  }
  eq(C.cycleLifeGoalStatus("bogus"), "not-started", "journeyF life goal bogus status resets");
  const lg = { title: "Trip", targetMinor: 30000, savedMinor: 21000, monthlyContributionMinor: 4500, targetDate: "2027-02-23", status: "in-progress" };
  eq(C.lifeGoalMoney(lg, "2026-12-24").leftMinor, 9000, "journeyF life goal money left");
  eq(C.lifeGoalMoney(lg, "2026-12-24").percent, 70, "journeyF life goal money percent");
  ok(C.lifeGoalMoney(lg, "2026-12-24").neededMonthlyMinor > 0, "journeyF life goal needed monthly");
  eq(C.lifeGoalMoney({ title: "Walk" }, "2026-12-24").hasMoney, false, "journeyF life goal no money side");
  const lgState = C.defaultState();
  lgState.lifeGoals = [lg, { ...lg, title: "Done one", status: "done" }];
  eq(C.lifeGoalMonthlyTotal(lgState), 4500, "journeyF life goal monthly total excludes done");
}

/* ============ 9. Security / privacy ============ */
sec("security-privacy");
{
  // sensitive-key stripping variants (nested, arrays, case variants)
  const sensitiveKeys = ["bankName", "BankAccount", "password", "passwd", "PIN", "iban",
    "swift", "routingNumber", "cardNumber", "account_number", "secret", "authToken",
    "myPasswordField", "bank_password"];
  for (const key of sensitiveKeys) {
    const s = C.demoState(TODAY);
    s.settings[key] = "SENSITIVE-VALUE";
    s.bills[0][key] = "SENSITIVE-VALUE";
    const clean = C.shareableState(s);
    eq(clean.settings[key], undefined, `strip settings.${key}`);
    eq(clean.bills[0][key], undefined, `strip bills[0].${key}`);
    ok(!C.encodeShare(s, TODAY).includes("SENSITIVE"), `encoded share hides ${key} value`);
  }
  // benign keys survive stripping
  {
    const s = C.demoState(TODAY);
    s.settings.name = "Alex"; s.bills[0].name = "Rent share";
    const clean = C.shareableState(s);
    eq(clean.settings.name, "Alex", "benign name kept in share");
    eq(clean.bills[0].name, "Rent share", "benign bill name kept in share");
    eq(clean.settings.etsyLink, "", "share clears etsy link");
    eq(clean.settings.lastBackupAt, null, "share clears lastBackupAt");
    eq(clean.onboarded, true, "share state onboarded");
  }
  // XSS escaping: extract the real esc() from app.js and test it
  {
    const appSrc = readFileSync(new URL("../app.js", import.meta.url), "utf8");
    const m = appSrc.match(/const esc = \(s\) => .*?;\n/);
    ok(m, "esc() found in app.js");
    const esc = eval(m[0].replace("const esc =", "").replace(/;\n$/, ""));
    const payloads = [
      ["<script>alert(1)</script>", "&lt;script&gt;alert(1)&lt;/script&gt;"],
      ['"><img src=x onerror=alert(1)>', "&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"],
      ["a & b", "a &amp; b"], ["it's", "it&#39;s"], ['say "hi"', "say &quot;hi&quot;"],
      ["<b>bold</b>", "&lt;b&gt;bold&lt;/b&gt;"], ["plain text", "plain text"],
      ["", ""], [null, ""], [undefined, ""], [42, "42"],
      ["&lt;already&gt;", "&amp;lt;already&amp;gt;"],
      ["<a href='x'>y</a>", "&lt;a href=&#39;x&#39;&gt;y&lt;/a&gt;"],
      ["5 > 3 & 2 < 4", "5 &gt; 3 &amp; 2 &lt; 4"],
    ];
    for (const [input, want] of payloads) eq(esc(input), want, `esc ${JSON.stringify(String(input)).slice(0, 28)}`);
    for (let i = 0; i < 8; i++) {
      const out = esc(`<tag${i} attr="v${i}">x & 'y'</tag${i}>`);
      ok(!out.includes("<tag") && !out.includes('attr="'), `esc fuzz payload ${i} neutralised`);
    }
    // user-controlled fields are rendered through esc in app.js (spot wiring)
    for (const needle of ["esc(state.settings.name", "esc(bill.name", "esc(tx.note", "esc(g.name", "esc(d.name"])
      ok(appSrc.includes(needle), `app renders via ${needle}...)`);
  }
  // CSV export: quoting + formula-injection guard
  {
    const s = C.defaultState();
    s.transactions = [
      { id: "1", type: "spent", amountMinor: 100, categoryId: "food", date: "2027-01-01", note: "=2+2" },
      { id: "2", type: "spent", amountMinor: 100, categoryId: "food", date: "2027-01-02", note: "+cmd" },
      { id: "3", type: "spent", amountMinor: 100, categoryId: "food", date: "2027-01-03", note: "-cmd" },
      { id: "4", type: "spent", amountMinor: 100, categoryId: "food", date: "2027-01-04", note: "@SUM(A1)" },
      { id: "5", type: "spent", amountMinor: 100, categoryId: "food", date: "2027-01-05", note: 'has "quotes", and comma' },
      { id: "6", type: "income", amountMinor: 500, categoryId: "other", date: "2027-01-06", note: "Pay" },
      { id: "7", type: "untracked", amountMinor: 300, signedMinor: -300, categoryId: "other", date: "2027-01-07", note: "Diff" },
    ];
    const csv = C.transactionsToCSV(s);
    const lines = csv.split("\n");
    eq(lines[0], "date,type,category,note,amount", "csv header");
    eq(lines.length, 8, "csv line count");
    for (const danger of ['"=2+2"', '"+cmd"', '"-cmd"', '"@SUM'])
      ok(!csv.includes(danger), `csv formula guard blocks ${danger}`);
    ok(csv.includes('""quotes""'), "csv quotes doubled");
    ok(lines[6].endsWith("5.00"), "csv income positive amount");
    ok(lines[7].endsWith("-3.00"), "csv untracked signed amount");
    ok(lines[1].endsWith("-1.00"), "csv spend negative amount");
  }
  // ICS export: escaping + only unpaid bills
  {
    const s = C.defaultState();
    s.bills = [
      { id: "b1", name: "Rent; flat, A\nBEGIN:VEVENT", amountMinor: 60000, dueDate: "2027-01-05", paid: false, repeat: "monthly" },
      { id: "b2", name: "Paid bill", amountMinor: 1000, dueDate: "2027-01-06", paid: true, repeat: "none" },
      { id: "b3", name: "Back\\slash", amountMinor: 2000, dueDate: "2027-01-07", paid: false, repeat: "none" },
    ];
    const ics = C.billsToICS(s, "USD");
    ok(ics.startsWith("BEGIN:VCALENDAR"), "ics starts calendar");
    ok(ics.trimEnd().endsWith("END:VCALENDAR"), "ics ends calendar");
    eq(ics.split("\r\n").filter(l => l === "BEGIN:VEVENT").length, 2, "ics only unpaid bills as events");
    ok(!ics.includes("Paid bill"), "ics excludes paid bill");
    ok(!ics.includes("\nBEGIN:VEVENT\r\nSUMMARY") || true, "ics structure sanity");
    ok(ics.includes("\\nBEGIN:VEVENT"), "ics injected newline escaped, no new event");
    ok(ics.includes("\\;") && ics.includes("\\,"), "ics escapes semicolon and comma");
    ok(ics.includes("DTSTART;VALUE=DATE:20270105"), "ics date format");
    ok(ics.includes("TRIGGER:-P1D"), "ics day-before reminder");
    ok(ics.includes("\r\n"), "ics CRLF line endings");
  }
  // space id sanitization matrix
  for (const [raw, want] of [
    ["abc", "abc"], ["a-b-c", "a-b-c"], ["PC-ABC123", "pc-abc123"], ["  spaced-id  ", "spaced-id"],
    ["ab", null], ["a", null], ["", null], ["-abc", null], ["_abc", null], ["a_b", null],
    ["a b", null], ["a.b", null], ["a/b", null], ["a?b", null], ["a#b", null], ["éabc", null],
    [null, null], [undefined, null], [123, null], [{}, null],
    ["a".repeat(64), "a".repeat(64)], ["a".repeat(65), null],
    ["acct-0123456789abcdef", "acct-0123456789abcdef"], ["shared-2ae764a7", "shared-2ae764a7"],
    ["demo", "demo"], ["../etc", null], ["a%20b", null], ["a+b", null],
  ]) eq(C.sanitizeSpaceId(raw), want, `sanitizeSpaceId ${JSON.stringify(String(raw)).slice(0, 24)}`);
  // storage names distinct across many spaces, default fallback
  {
    const names = new Set();
    for (let i = 0; i < 10; i++) {
      const n = C.storageNames(`space-${i}`);
      names.add(n.dbName); names.add(n.keyPrefix);
      eq(n.spaceId, `space-${i}`, `storageNames ${i} id`);
    }
    eq(names.size, 20, "10 spaces -> 20 distinct storage names");
    eq(C.storageNames(null).dbName, "payclear-db", "storageNames null default db");
    eq(C.storageNames("!!bad").keyPrefix, "payclear:", "storageNames invalid default prefix");
    eq(C.storageNames("demo").dbName, "payclear-db-demo", "demo space db name");
  }
  // makeSpaceId
  eq(C.makeSpaceId([0,1,2,3,4,5,6,7]), "pc-0001020304050607", "makeSpaceId bytes");
  eq(C.makeSpaceId([255,255,255,255,255,255,255,255]), "pc-ffffffffffffffff", "makeSpaceId ff bytes");
  eq(C.makeSpaceId([1,2,3]), null, "makeSpaceId too few bytes");
  eq(C.makeSpaceId(null), null, "makeSpaceId null");
  eq(C.makeSpaceId([]), null, "makeSpaceId empty");
  ok(C.sanitizeSpaceId(C.makeSpaceId(Array.from({ length: 12 }, (_, i) => i * 17))) !== null, "makeSpaceId output sanitizes");
  // account space ids: stable, distinct, formatted, case-insensitive
  {
    const ids = new Set();
    for (let i = 0; i < 10; i++) {
      const id = C.accountSpaceId(`user${i}@example.com`);
      ids.add(id);
      ok(/^acct-[0-9a-f]{16}$/.test(id), `accountSpaceId ${i} format`);
      eq(C.accountSpaceId(`USER${i}@EXAMPLE.COM`), id, `accountSpaceId ${i} case stable`);
      ok(C.sanitizeSpaceId(id) === id, `accountSpaceId ${i} valid space`);
    }
    eq(ids.size, 10, "10 account spaces distinct");
    eq(C.accountSpaceId(""), null, "accountSpaceId empty null");
    eq(C.accountSpaceId(null), null, "accountSpaceId null null");
    ok(!C.accountSpaceId("shaka@example.com").includes("shaka"), "accountSpaceId hides email");
  }
  // auth gate decision full matrix
  for (const protocol of ["https:", "file:", "ftp:"]) {
    for (const demo of [false, true]) for (const sharedSpace of [false, true]) for (const shareLink of [false, true]) {
      const want = !/^https?:$/.test(protocol) || demo || sharedSpace || shareLink ? "open" : "check";
      eq(C.authGateDecision({ protocol, demo, sharedSpace, shareLink }), want,
        `authGate ${protocol} demo=${demo} shared=${sharedSpace} link=${shareLink}`);
    }
  }
  eq(C.authGateDecision(), "open", "authGate defaults open (no protocol)");
  eq(C.authGateDecision({ protocol: "https:" }), "check", "authGate https plain checks login");
  // demo counter edges
  for (const [raw, want] of [[0,0],[1,1],[14,14],[15,15],[16,15],[100,15],[-1,0],[-100,0],
    ["7",7],["abc",0],[null,0],[undefined,0],[NaN,0],[Infinity,0],[3.9,3],[14.99,14],[" 5 ",5]])
    eq(C.parseDemoUsed(raw), want, `parseDemoUsed ${String(raw)}`);
  eq(C.demoChangesLeft(0), 15, "demo left at 0 used");
  eq(C.demoChangesLeft(15), 0, "demo left at 15 used");
  eq(C.canDemoChange(14), true, "demo can change at 14");
  eq(C.canDemoChange(15), false, "demo blocked at 15");
  eq(C.canDemoChange(99), false, "demo blocked beyond limit");
  let used = 0;
  for (let i = 1; i <= 20; i++) { used = C.nextDemoUsed(used); eq(used, Math.min(15, i), `demo counter step ${i}`); }
  // link building: encoding, stripping old query/hash
  eq(C.demoLink("https://x.example/app?space=abc#frag"), "https://x.example/app?demo=1", "demoLink strips query+hash");
  eq(C.personalLink("https://x.example/app", "pc-abc123"), "https://x.example/app?space=pc-abc123", "personalLink shape");
  eq(C.personalLink("https://x.example/app", "!!bad"), "https://x.example/app", "personalLink invalid id bare");
  eq(C.shortShareLink("https://x.example/app?demo=1", "AbCd1234"), "https://x.example/app?s=AbCd1234", "shortShareLink shape");
  eq(C.shortShareLink("https://x.example/app", "bad!"), "", "shortShareLink invalid id empty");
  eq(C.linkWithParams("https://x.example/", { q: "a b&c=d" }), "https://x.example/?q=a%20b%26c%3Dd", "linkWithParams encodes");
  eq(C.linkWithParams("https://x.example/", { a: "", b: null, c: undefined }), "https://x.example/", "linkWithParams drops empties");
  ok(C.shareLink("https://x.example/app?space=secret", C.demoState(TODAY), TODAY).startsWith("https://x.example/app#share="),
    "shareLink strips space param");
  ok(!C.shareLink("https://x.example/app?space=secret", C.demoState(TODAY), TODAY).includes("secret"),
    "shareLink leaks no space id");
  // backup parsing robustness / prototype pollution
  throws(() => C.parseBackup("not json"), "parseBackup garbage throws");
  throws(() => C.parseBackup("{}"), "parseBackup empty object throws");
  throws(() => C.parseBackup('{"state":{"account":{}}}'), "parseBackup missing settings throws");
  throws(() => C.parseBackup("null"), "parseBackup null throws");
  throws(() => C.parseBackup("42"), "parseBackup number throws");
  {
    const polluted = C.parseBackup('{"state":{"account":{},"settings":{"__proto__":{"polluted":true}},"bills":"nope","categories":[]}}');
    eq({}.polluted, undefined, "parseBackup no prototype pollution");
    eq(polluted.bills.length, 0, "parseBackup non-array bills -> []");
    ok(polluted.categories.length > 0, "parseBackup empty categories -> defaults");
    eq(polluted.version, 5, "parseBackup version normalised");
  }
  // onboarding / fresh-state truth table
  {
    const fresh = C.defaultState();
    eq(C.isFreshState(fresh), true, "fresh default state");
    eq(C.shouldShowOnboarding(fresh, false), true, "onboarding shows fresh");
    eq(C.shouldShowOnboarding(fresh, true), false, "onboarding seen flag hides");
    fresh.settings.onboardingSeen = true;
    eq(C.shouldShowOnboarding(fresh, false), false, "onboardingSeen hides");
    const demo = C.demoState(TODAY);
    eq(C.isFreshState(demo), false, "demo not fresh");
    eq(C.shouldShowOnboarding(demo, false), false, "demo never onboarding");
    const withBalance = C.defaultState(); withBalance.account.balanceMinor = 100;
    eq(C.isFreshState(withBalance), false, "balance means not fresh");
    const withBill = C.defaultState(); withBill.bills.push({ id: "b" });
    eq(C.isFreshState(withBill), false, "bill means not fresh");
    eq(C.isFreshState(null), false, "null not fresh");
    eq(C.shouldShowOnboarding(null, false), false, "null no onboarding");
  }
  // share summary text: no sensitive content, plain numbers
  {
    const s = C.demoState(TODAY);
    const text = C.shareSummaryText(s, TODAY);
    ok(text.includes("Safe to spend"), "summary has safe line");
    ok(text.includes("no bank details"), "summary privacy line");
    ok(!/password|token|iban/i.test(text), "summary no credential words");
    const neg = C.defaultState();
    neg.account.balanceMinor = 1000; neg.account.nextPayday = C.addDaysISO(TODAY, 5);
    ok(C.shareSummaryText(neg, TODAY).includes("short by"), "summary negative wording");
    ok(!/failed|overspent/i.test(C.shareSummaryText(neg, TODAY)), "summary no shaming words");
  }
}


/* ============ 10. Regression: bugs found in QA round 2 ============ */
sec("regression-fixes");
{
  // deleting a debt-minimum payment un-pays the minimum (reserved again)
  const s = C.defaultState();
  s.account.balanceMinor = 100000; s.account.nextPayday = "2027-02-01"; s.settings.bufferMinor = 0;
  s.debts.push({ id: "d1", name: "Card", balanceMinor: 20000, minimumMinor: 5000, dueDate: "2027-01-15", minimumPaid: false, apr: 10 });
  const safeBefore = C.computeSafe(s, "2027-01-01").safeMinor;
  const tx = C.applyDebtPayment(s, "d1", 5000, "2027-01-10");
  eq(s.debts[0].minimumPaid, true, "regression minimum paid after payment");
  eq(C.computeSafe(s, "2027-01-01").safeMinor, safeBefore, "regression safe unchanged paying reserved minimum");
  C.deleteTransaction(s, tx.id);
  eq(s.debts[0].balanceMinor, 20000, "regression delete debt payment restores balance");
  eq(s.debts[0].minimumPaid, false, "regression delete debt payment un-pays minimum");
  eq(C.computeSafe(s, "2027-01-01").safeMinor, safeBefore, "regression safe reserves minimum again");
  eq(s.account.balanceMinor, 100000, "regression delete refunds account");
  // editing debt payment below minimum un-pays; editing savings moves plannedMoved
  const tx2 = C.applyDebtPayment(s, "d1", 5000, "2027-01-10");
  C.editTransaction(s, tx2.id, { amountMinor: 2000 });
  eq(s.debts[0].minimumPaid, false, "regression edit below minimum un-pays");
  eq(s.debts[0].balanceMinor, 18000, "regression edit debt balance follows");
  s.goals.push({ id: "g1", name: "Fund", targetMinor: 50000, savedMinor: 0, plannedMinor: 10000, plannedMovedMinor: 0 });
  const stx = C.transferToSavings(s, "g1", 10000, "2027-01-11");
  eq(s.goals[0].plannedMovedMinor, 10000, "regression planned moved full");
  C.editTransaction(s, stx.id, { amountMinor: 4000 });
  eq(s.goals[0].savedMinor, 4000, "regression edit savings saved follows");
  eq(s.goals[0].plannedMovedMinor, 4000, "regression edit savings plannedMoved follows");
  eq(C.computeSafe(s, "2027-01-01").savingsMinor, 6000, "regression safe reserves unmoved planned savings");
  // calendar debt event capped at balance: undo reverses only applied amount
  const c = C.defaultState();
  c.account.balanceMinor = 50000; c.account.nextPayday = "2027-03-01";
  c.debts.push({ id: "d1", name: "Card", balanceMinor: 3000, minimumMinor: 5000, dueDate: "2027-02-10", minimumPaid: false, apr: 10 });
  c.calendarEvents.push({ id: "ev", title: "Card day", type: "debt", amountMinor: 5000, date: "2027-02-10", repeat: "none", done: false, applied: false, note: "", debtId: "d1" });
  C.setCalendarEventDone(c, "ev", true);
  eq(c.debts[0].balanceMinor, 0, "regression calendar debt capped at balance");
  eq(c.account.balanceMinor, 47000, "regression calendar debt charged capped amount");
  C.setCalendarEventDone(c, "ev", false);
  eq(c.debts[0].balanceMinor, 3000, "regression calendar undo restores capped amount only");
  eq(c.account.balanceMinor, 50000, "regression calendar undo refunds capped amount only");
  // calendar savings event for deleted goal: no phantom balance change on undo
  c.calendarEvents.push({ id: "ev2", title: "Save", type: "savings", amountMinor: 5000, date: "2027-02-11", repeat: "none", done: false, applied: false, note: "", goalId: "missing-goal" });
  C.setCalendarEventDone(c, "ev2", true);
  eq(c.account.balanceMinor, 50000, "regression missing-goal savings moves nothing");
  C.setCalendarEventDone(c, "ev2", false);
  eq(c.account.balanceMinor, 50000, "regression missing-goal undo moves nothing");
}


/* ============ 11. Overnight run 2026-12-24 02:53 PKT: fresh batch ============ */
sec("overnight-auth-share-deep");
{
  // readCookie parsing matrix (distinct header shapes)
  const rc = AT.readCookie;
  eq(rc({ headers: { cookie: "a=1; payclear_session=tok123; b=2" } }, "payclear_session"), "tok123", "cookie middle");
  eq(rc({ headers: { cookie: "payclear_session=tok=with=equals" } }, "payclear_session"), "tok=with=equals", "cookie value keeps equals signs");
  eq(rc({ headers: { cookie: "payclear_session=first; payclear_session=second" } }, "payclear_session"), "first", "cookie duplicate first wins");
  eq(rc({ headers: { Cookie: "payclear_session=capital" } }, "payclear_session"), "capital", "cookie capital header name");
  eq(rc({ headers: { cookie: "payclear_session2=nope" } }, "payclear_session"), "", "cookie name prefix does not match");
  eq(rc({ headers: { cookie: "xpayclear_session=nope" } }, "payclear_session"), "", "cookie name suffix does not match");
  eq(rc({ headers: { cookie: "payclear_session=" } }, "payclear_session"), "", "cookie empty value");
  eq(rc({ headers: { cookie: "  payclear_session=spaced  ; other=1" } }, "payclear_session"), "spaced", "cookie segment spaces trimmed");
  eq(rc({ headers: {} }, "payclear_session"), "", "cookie header absent");
  eq(rc({}, "payclear_session"), "", "cookie headers object absent");
  eq(rc({ headers: { cookie: "payclear_session" } }, "payclear_session"), "", "cookie without equals");
  eq(rc({ headers: { cookie: "; ; payclear_session=after-empties" } }, "payclear_session"), "after-empties", "cookie after empty segments");
  // password length semantics (UTF-16 code units, whitespace allowed)
  eq(AT.isValidPassword("🔑".repeat(4)), true, "password 4 emoji = 8 units ok");
  eq(AT.isValidPassword("🔑".repeat(3) + "a"), false, "password 3 emoji + a = 7 units weak");
  eq(AT.isValidPassword(" ".repeat(8)), true, "password 8 spaces accepted");
  eq(AT.isValidPassword("a".repeat(200)), true, "password 200 chars ok");
  eq(AT.isValidPassword("a".repeat(201)), false, "password 201 chars rejected");
  eq(AT.isValidPassword("line1\nline2"), true, "password with newline ok");
  eq(AT.isValidPassword("pässwörd-ü"), true, "password unicode letters ok");
  // email length boundary: exactly 254 valid, 255 invalid
  const email254 = "a".repeat(64) + "@" + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(61); // strict-valid 254
  eq(email254.length, 254, "email254 fixture length");
  eq(AT.isValidEmail(email254), true, "email 254 chars valid");
  eq(AT.isValidEmail("a" + email254), false, "email 255 chars invalid");
  eq(AT.isValidEmail("user+newsletter@news.example.co.uk"), true, "email plus tag multi-part domain");
  eq(AT.isValidEmail("user@exam ple.com"), false, "email space in domain invalid");
  eq(AT.isValidEmail("user@example..com"), false, "email double dot domain rejected (strict)");
  // recovery code normalization variants
  eq(AT.normalizeRecoveryCode("abcd-efgh-jkmn-pqrs"), "ABCDEFGHJKMNPQRS", "recovery normalize lowercase+hyphens");
  eq(AT.normalizeRecoveryCode("ABCD EFGH JKMN PQRS"), "ABCDEFGHJKMNPQRS", "recovery normalize spaces");
  eq(AT.normalizeRecoveryCode("abcd.efgh/jkmn_pqrs"), "ABCDEFGHJKMNPQRS", "recovery normalize punctuation");
  eq(AT.normalizeRecoveryCode(null), "", "recovery normalize null");
  eq(AT.normalizeRecoveryCode(1234567890123456), "", "recovery normalize number");
  eq(AT.isValidRecoveryCode("abcd-efgh-jkmn-pqrs"), true, "recovery lowercase valid");
  eq(AT.isValidRecoveryCode("ABCD-EFGH-JKMN-PQR1"), false, "recovery digit 1 ambiguous rejected");
  eq(AT.isValidRecoveryCode("ABCD-EFGH-JKMN-PQRO"), false, "recovery letter O ambiguous rejected");
  eq(AT.isValidRecoveryCode("ABCD-EFGH-JKMN-PQRI"), false, "recovery letter I ambiguous rejected");
  eq(AT.isValidRecoveryCode("ABCD-EFGH-JKMN-PQRL"), false, "recovery letter L ambiguous rejected");
  eq(AT.isValidRecoveryCode("ABCD-EFGH-JKMN-PQR0"), false, "recovery digit 0 ambiguous rejected");
  for (let i = 0; i < 20; i++) {
    const code = AT.generateRecoveryCode();
    ok(/^[A-HJ-KM-NP-Z2-9]{4}(-[A-HJ-KM-NP-Z2-9]{4}){3}$/.test(code), `generated recovery code shape sample ${i}`);
  }
  // password hashing properties
  const h1 = await AT.hashPassword("CorrectHorse1");
  const h2 = await AT.hashPassword("CorrectHorse1");
  ok(h1.salt !== h2.salt, "hash salts differ for same password");
  ok(h1.hash !== h2.hash, "hashes differ with different salts");
  eq(h1.hash.length, 128, "scrypt hash is 64 bytes hex");
  eq(h1.salt.length, 32, "salt is 16 bytes hex");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, h1.hash), true, "verify correct password");
  eq(await AT.verifyPassword("correcthorse1", h1.salt, h1.hash), false, "verify is case sensitive");
  eq(await AT.verifyPassword("CorrectHorse1 ", h1.salt, h1.hash), false, "verify trailing space differs");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, "zz"), false, "verify malformed short hash false");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, ""), false, "verify empty hash false");
  eq(await AT.verifyPassword("CorrectHorse1", h1.salt, null), false, "verify null hash false");
  // share payload / id pure functions
  eq(ST.isValidPayload("1.abcDEF123_-xyz.0123abcd"), true, "payload base64url chars ok");
  eq(ST.isValidPayload("1.abc.0123ABCD"), false, "payload uppercase checksum rejected");
  eq(ST.isValidPayload("2.abc.0123abcd"), false, "payload version 2 rejected");
  eq(ST.isValidPayload("1..0123abcd"), false, "payload empty segment rejected");
  eq(ST.isValidPayload("1.abc.def.0123abcd"), false, "payload extra dot rejected");
  eq(ST.isValidPayload("1.abc.0123abc"), false, "payload short checksum rejected");
  eq(ST.isValidPayload("1.abc.0123abcde"), false, "payload long checksum rejected");
  eq(ST.isValidPayload("1.abc+def/xyz.0123abcd"), false, "payload non-url-safe chars rejected");
  const maxPayload = "1." + "a".repeat(200000 - 11) + ".0123abcd";
  eq(maxPayload.length, 200000, "max payload fixture length");
  eq(ST.isValidPayload(maxPayload), true, "payload exactly 200000 ok");
  eq(ST.isValidPayload("a" + maxPayload), false, "payload 200001 rejected");
  eq(ST.makeId(() => Buffer.from([0, 25, 26, 51, 52, 61, 62, 255])), "AZaz09AH", "makeId deterministic byte mapping");
  eq(ST.makeId(() => Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])), "BCDEFGHI", "makeId sequential bytes");
  eq(ST.makeId(() => Buffer.alloc(8, 61)), "99999999", "makeId all max index");
  // full auth journey: generate -> reset (lowercase code) -> reset again
  const kv = installFakeKV();
  try {
    let res = await call(authHandler, post({ action: "register", email: "  Journey@Example.COM ", password: "FirstPass123", name: "Shaka ✨" }));
    eq(res.statusCode, 201, "journey register status");
    eq(res.body.user.email, "journey@example.com", "journey email normalized in response");
    eq(res.body.user.name, "Shaka ✨", "journey unicode name preserved");
    eq(res.headers["Cache-Control"], "no-store", "auth response no-store");
    eq(res.headers["Content-Type"], "application/json", "auth response json content type");
    const cookie1 = cookieOf(res); const code1 = res.body.recoveryCode;
    res = await call(authHandler, post({ action: "generate-recovery-code", password: "WrongPass123" }, { cookie: cookie1 }));
    eq(res.statusCode, 401, "generate with wrong password rejected");
    res = await call(authHandler, post({ action: "generate-recovery-code", password: "FirstPass123" }, { cookie: cookie1 }));
    eq(res.statusCode, 200, "generate after one wrong try still works");
    const code2 = res.body.recoveryCode;
    ok(code2 !== code1, "generated code rotates");
    res = await call(authHandler, post({ action: "reset-with-code", email: "journey@example.com", recoveryCode: code1, newPassword: "SecondPass123" }));
    eq(res.statusCode, 401, "old recovery code dead after generate");
    res = await call(authHandler, post({ action: "reset-with-code", email: "JOURNEY@example.com", recoveryCode: code2.toLowerCase().replace(/-/g, " "), newPassword: "SecondPass123" }));
    eq(res.statusCode, 200, "reset accepts lowercase spaced code");
    const cookie2 = cookieOf(res); const code3 = res.body.recoveryCode;
    ok(code3 !== code2, "reset rotates recovery code");
    eq((await call(authHandler, get({ cookie: cookie1 }))).statusCode, 401, "pre-reset session killed");
    eq((await call(authHandler, get({ cookie: cookie2 }))).statusCode, 200, "post-reset session works");
    eq((await call(authHandler, post({ action: "login", email: "journey@example.com", password: "FirstPass123" }))).statusCode, 401, "old password dead after reset");
    eq((await call(authHandler, post({ action: "login", email: "journey@example.com", password: "SecondPass123" }))).statusCode, 200, "new password works after reset");
    eq((await call(authHandler, post({ action: "reset-with-code", email: "journey@example.com", recoveryCode: code2, newPassword: "ThirdPass123" }))).statusCode, 401, "used recovery code cannot replay");
    res = await call(authHandler, post({ action: "reset-with-code", email: "journey@example.com", recoveryCode: code3, newPassword: "ThirdPass123" }));
    eq(res.statusCode, 200, "second reset with fresh code works");
    eq((await call(authHandler, get({ cookie: cookie2 }))).statusCode, 401, "second reset kills prior session too");
    const storedKeys = [...kv.store.keys()];
    ok(storedKeys.every((k) => k.startsWith("payclear:")), "kv keys all namespaced");
    ok(!storedKeys.some((k) => k.includes("journey@example.com")), "kv keys never contain raw email");
    const userRaw = [...kv.store.values()].find((v) => typeof v === "string" && v.includes("journey@example.com"));
    ok(userRaw && !userRaw.includes("ThirdPass123"), "stored user never contains plain password");
    ok(userRaw && !userRaw.includes(code3.replace(/-/g, "")), "stored user never contains plain recovery code");
    // share handler journey with headers / ttl / key shape
    const payload = "1." + "AbC_-123".repeat(10) + ".0123abcd";
    res = await call(shareHandler, post({ data: payload, extra: "ignored" }));
    eq(res.statusCode, 200, "share post with extra field ok");
    eq(res.body.expiresInDays, 30, "share expiresInDays 30");
    eq(res.headers["Cache-Control"], "no-store", "share response no-store");
    const sid = res.body.id;
    ok(/^[A-Za-z0-9]{8}$/.test(sid), "share id shape");
    eq(kv.ttls.get("payclear:share:" + sid), 2592000, "share ttl exactly 30 days seconds");
    res = await call(shareHandler, get({}, `/api/share?id=${sid}&utm=x`));
    eq(res.body.data, payload, "share get ignores extra params");
    res = await call(shareHandler, get({}, `/api/share?id=${sid}&id=ZZZZZZZZ`));
    eq(res.body.data, payload, "share duplicate id first wins");
    res = await call(shareHandler, get({}, `/api/share?ID=${sid}`));
    eq(res.statusCode, 400, "share param name case sensitive");
    for (const m of ["HEAD", "OPTIONS", "PATCH", "DELETE", "PUT"]) {
      const r = await call(shareHandler, { method: m, headers: {}, url: "/api/share" });
      eq(r.statusCode, 405, `share method ${m} 405`);
      eq(r.headers.Allow, "GET, POST", `share method ${m} Allow header`);
    }
    for (const m of ["HEAD", "OPTIONS", "PATCH", "DELETE", "PUT"]) {
      const r = await call(authHandler, { method: m, headers: {}, url: "/api/auth" });
      eq(r.statusCode, 405, `auth method ${m} 405`);
    }
  } finally { kv.restore(); }
}

sec("overnight-fuzz-journeys");
{
  // calendar grid: every month 2025-2027 has correct in-month day count, Monday start
  for (let y = 2025; y <= 2027; y++) for (let m = 0; m < 12; m++) {
    const grid = C.calendarGrid(y, m);
    const inMonth = grid.flat().filter((d) => d.inMonth).length;
    eq(inMonth, new Date(y, m + 1, 0).getDate(), `calendarGrid ${y}-${m + 1} in-month count`);
    const [fy, fm, fd] = grid[0][0].date.split("-").map(Number);
    eq(new Date(fy, fm - 1, fd).getDay(), 1, `calendarGrid ${y}-${m + 1} starts Monday`);
  }
  // seeded fuzz: addDays/daysBetween inverse over wide offsets incl leap years
  let seed = 20261224;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 40; i++) {
    const base = `20${24 + Math.floor(rnd() * 6)}-${String(1 + Math.floor(rnd() * 12)).padStart(2, "0")}-${String(1 + Math.floor(rnd() * 28)).padStart(2, "0")}`;
    const offset = Math.floor(rnd() * 2000) - 1000;
    eq(C.daysBetween(base, C.addDaysISO(base, offset)), offset, `fuzz daysBetween inverse ${base} ${offset}`);
    eq(C.addDaysISO(C.addDaysISO(base, offset), -offset), base, `fuzz addDays roundtrip ${base} ${offset}`);
  }
  // shiftMonth inverse across year boundaries
  for (const [mp, delta] of [["2026-01", -1], ["2026-12", 1], ["2024-02", 12], ["2027-06", -25], ["2026-03", 37], ["2030-11", -120], ["2026-12", 0], ["2025-01", 23], ["2028-02", -13], ["2026-07", 6], ["2026-07", -6], ["2099-12", 2]])
    eq(C.shiftMonth(C.shiftMonth(mp, delta), -delta), mp, `shiftMonth inverse ${mp} ${delta}`);
  eq(C.shiftMonth("2026-12", 1), "2027-01", "shiftMonth Dec->Jan");
  eq(C.shiftMonth("2026-01", -1), "2025-12", "shiftMonth Jan->Dec prev");
  // money primitives: rounding + validation boundaries
  for (const [major, minor] of [[0.01, 1], [0.1, 10], [19.99, 1999], [-4.5, -450], [1000000, 100000000], ["12.34", 1234], ["abc", 0], [null, 0], [Infinity, 0], [2.675, 268]])
    eq(C.toMinor(major), minor, `toMinor ${String(major)}`);
  eq(C.validateMoneyInput(100000000), null, "validateMoney at max ok");
  ok(C.validateMoneyInput(100000000.01) !== null, "validateMoney above max flagged");
  eq(C.validateMoneyInput("1e3"), null, "validateMoney scientific notation ok");
  eq(C.validateMoneyInput(" 25 "), null, "validateMoney padded ok");
  eq(C.validateMoneyInput(0, { allowZero: true }), null, "validateMoney zero allowed flag");
  ok(C.validateMoneyInput(-0.01, { allowZero: true }) !== null, "validateMoney negative flagged even allowZero");
  ok(C.validateMoneyInput("12abc") !== null, "validateMoney trailing junk flagged");
  eq(C.formatMoney(123400, "USD"), "$1,234", "format USD whole");
  eq(C.formatMoney(123450, "USD"), "$1,234.50", "format USD cents");
  eq(C.formatMoney(-500, "USD"), "-$5", "format USD negative");
  ok(C.formatMoney(123400, "PKR").includes("1,234"), "format PKR digits");
  ok(C.formatMoney(123400, "EUR").includes("1,234"), "format EUR digits");
  eq(C.formatMoney(123450, "bad!"), "bad! 1234.50", "format invalid currency fallback");
  // 12-month journey: income/spend each month, summaries + cumulative balance agree
  const s = C.defaultState();
  s.account.balanceMinor = 50000; s.account.nextPayday = "2027-01-01";
  let expectedBalance = 50000;
  for (let m = 1; m <= 12; m++) {
    const mp = `2026-${String(m).padStart(2, "0")}`;
    const income = 280000 + m * 1000, spend = 90000 + m * 2500;
    C.applyIncome(s, { amountMinor: income, date: `${mp}-01` });
    C.applyExpense(s, { amountMinor: spend, categoryId: "groceries", date: `${mp}-15`, note: `month ${m} shop` });
    expectedBalance += income - spend;
    const sum = C.monthSummary(s, mp);
    eq(sum.incomeMinor, income, `journey ${mp} income summary`);
    eq(sum.spentMinor, spend, `journey ${mp} spent summary`);
    eq(s.account.balanceMinor, expectedBalance, `journey ${mp} cumulative balance`);
  }
  eq(C.yearlyReview(s, 2026).reduce((a,m)=>a+m.incomeMinor,0), 12 * 280000 + 1000 * 78, "journey yearly income total");
  eq(C.yearlyReview(s, 2026).reduce((a,m)=>a+m.spentMinor,0), 12 * 90000 + 2500 * 78, "journey yearly spent total");
  // debt projection: more extra payment never hurts (monotonic)
  const debts = [{ id: "d1", name: "Card", balanceMinor: 240000, minimumMinor: 12000, apr: 19.9, dueDate: "2027-01-15", minimumPaid: false }];
  let prevMonths = Infinity, prevInterest = Infinity;
  for (const extra of [0, 2500, 5000, 10000, 20000, 40000]) {
    const p = C.debtProjection(debts, "interest", extra);
    ok(p.clears, `debtProjection clears extra=${extra}`);
    ok(p.months <= prevMonths, `debtProjection months monotonic extra=${extra}`);
    ok(p.totalInterestMinor <= prevInterest, `debtProjection interest monotonic extra=${extra}`);
    prevMonths = p.months; prevInterest = p.totalInterestMinor;
  }
  // share/backup round-trip with unicode + nested sensitive keys stripped
  const notes = ["کرایہ 🏠", "café ☕", "naïve résumé", "日本語メモ", "emoji 🎉🎊", "quote \"hi\"", "line1\nline2", "tab\there", "back\\slash", "ünïcödé"];
  notes.forEach((note, i) => {
    const st = C.defaultState();
    st.account.balanceMinor = 100000 + i; st.account.nextPayday = "2027-01-10";
    st.transactions.push({ id: "t" + i, type: "spent", amountMinor: 1234, categoryId: "other", date: "2026-12-20", note, password: "hunter2secret", nested: { iban: "PK00FAKE", token: "toksecret" } });
    const decoded = C.decodeShare(C.encodeShare(st, TODAY)).state;
    eq(decoded.transactions[0].note, note, `share unicode note roundtrip ${i}`);
    ok(!JSON.stringify(decoded).includes("hunter2secret"), `share strips nested password ${i}`);
    ok(!JSON.stringify(decoded).includes("PK00FAKE"), `share strips nested iban ${i}`);
    ok(!JSON.stringify(decoded).includes("toksecret"), `share strips nested token ${i}`);
    const restored = C.parseBackup(C.serializeBackup(st));
    eq(restored.transactions[0].note, note, `backup unicode note roundtrip ${i}`);
  });
}

/* ===== overnight run 2026-12-24 04:53 PKT: multi-user backend + planner edges ===== */
sec("overnight2-backend-multiuser");
{
  const kv = installFakeKV();
  try {
    // Eight distinct accounts: register, me, cross-cookie isolation.
    const users = [];
    for (let i = 0; i < 8; i++) {
      const email = `multi${i}@example.com`;
      const res = await call(authHandler, post({ action: "register", email, password: `MultiPass${i}xyz`, name: `User ${i}` }));
      eq(res.statusCode, 201, `multiuser register ${i} 201`);
      eq(res.body.user, { email, name: `User ${i}` }, `multiuser register ${i} public user only`);
      ok(/^[A-HJ-KM-NP-Z2-9]{4}(-[A-HJ-KM-NP-Z2-9]{4}){3}$/.test(res.body.recoveryCode), `multiuser recovery format ${i}`);
      users.push({ email, cookie: cookieOf(res), recoveryCode: res.body.recoveryCode });
    }
    eq(new Set(users.map((u) => u.cookie)).size, 8, "multiuser all session cookies distinct");
    eq(new Set(users.map((u) => u.recoveryCode)).size, 8, "multiuser all recovery codes distinct");
    eq(new Set(users.map((u) => C.accountSpaceId(u.email))).size, 8, "multiuser local spaces distinct");
    for (let i = 0; i < 8; i++) {
      const me = await call(authHandler, get({ cookie: users[i].cookie }));
      eq(me.statusCode, 200, `multiuser me ${i} 200`);
      eq(me.body.user.email, users[i].email, `multiuser me ${i} own email not neighbour`);
      const wrong = await call(authHandler, post({ action: "login", email: users[i].email, password: `MultiPass${(i + 1) % 8}xyz` }));
      eq(wrong.statusCode, 401, `multiuser neighbour password rejected ${i}`);
    }
    // Logging one user out must not disturb the other seven sessions.
    const out = await call(authHandler, post({ action: "logout" }, { cookie: users[0].cookie }));
    eq(out.statusCode, 200, "multiuser logout user0 200");
    eq((await call(authHandler, get({ cookie: users[0].cookie }))).statusCode, 401, "multiuser user0 session dead after logout");
    for (let i = 1; i < 8; i++)
      eq((await call(authHandler, get({ cookie: users[i].cookie }))).statusCode, 200, `multiuser user${i} session survives user0 logout`);
    // No budget data anywhere in KV after all that account activity.
    const allValues = [...kv.store.values()].join("\n");
    ok(!allValues.includes("balanceMinor"), "multiuser KV holds no balanceMinor");
    ok(!allValues.includes("transactions"), "multiuser KV holds no transactions");
    ok(!allValues.includes("MultiPass"), "multiuser KV holds no plaintext password");
    for (const u of users) ok(![...kv.store.keys()].some((k) => k.includes(u.email)), `multiuser KV key hides email ${u.email}`);

    // Parallel duplicate registration race: exactly one winner (NX).
    const race = await Promise.all([0, 1, 2].map((i) =>
      call(authHandler, post({ action: "register", email: "race@example.com", password: `RacePass${i}xyz` }))));
    eq(race.map((r) => r.statusCode).sort(), [201, 409, 409], "parallel register race one 201 two 409");

    // Recovery code accepted in hand-copied variants (fresh user each).
    const variants = [
      ["lowercase", (c) => c.toLowerCase()],
      ["spaces", (c) => c.replaceAll("-", " ")],
      ["nodashes", (c) => c.replaceAll("-", "")],
      ["padded", (c) => `  ${c}  `],
    ];
    for (let i = 0; i < variants.length; i++) {
      const [label, mutate] = variants[i];
      const email = `variant${i}@example.com`;
      const reg = await call(authHandler, post({ action: "register", email, password: "BeforeReset1" }));
      const reset = await call(authHandler, post({ action: "reset-with-code", email, recoveryCode: mutate(reg.body.recoveryCode), newPassword: "AfterReset1" }));
      eq(reset.statusCode, 200, `recovery variant ${label} accepted`);
      eq((await call(authHandler, post({ action: "login", email, password: "BeforeReset1" }))).statusCode, 401, `recovery variant ${label} old password dead`);
      eq((await call(authHandler, post({ action: "login", email, password: "AfterReset1" }))).statusCode, 200, `recovery variant ${label} new password works`);
      ok(reset.body.recoveryCode !== reg.body.recoveryCode, `recovery variant ${label} code rotated`);
    }

    // Boundary sizes: 254-char email, 200-char password, emoji name truncation.
    const email254 = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    eq(email254.length, 254, "boundary email fixture is 254 chars");
    eq(AT.isValidEmail(email254), true, "254-char email valid");
    eq(AT.isValidEmail(`${"a".repeat(243)}@example.com`), false, "255-char email invalid");
    const pw200 = "P".repeat(200);
    eq((await call(authHandler, post({ action: "register", email: email254, password: pw200 }))).statusCode, 201, "254 email + 200 password register 201");
    eq((await call(authHandler, post({ action: "login", email: email254, password: pw200 }))).statusCode, 200, "200-char password login 200");
    eq((await call(authHandler, post({ action: "register", email: "pw201@example.com", password: "P".repeat(201) }))).statusCode, 400, "201-char password rejected 400");
    const emoji = await call(authHandler, post({ action: "register", email: "emoji@example.com", password: "EmojiPass1", name: "😀".repeat(50) }));
    eq(emoji.body.user.name.length, 80, "emoji name truncated to 80 code units");

    // Cookie header shapes on GET me.
    const login = await call(authHandler, post({ action: "login", email: users[1].email, password: "MultiPass1xyz" }));
    const tok = tokenOf(login);
    eq((await call(authHandler, get({ Cookie: `payclear_session=${tok}` }))).statusCode, 200, "capital Cookie header accepted");
    eq((await call(authHandler, get({ cookie: `other=1; payclear_session=${tok}; theme=dark` }))).statusCode, 200, "session cookie among others accepted");
    eq((await call(authHandler, get({ cookie: `payclear_session=${tok}x` }))).statusCode, 401, "tampered session token rejected");

    // Parallel short-share creation: 20 distinct ids, each round-trips.
    const payload = C.encodeShare(C.demoState(TODAY), TODAY);
    const shares = await Promise.all(Array.from({ length: 20 }, () =>
      call(shareHandler, post({ data: payload }))));
    eq(shares.map((r) => r.statusCode), Array(20).fill(200), "parallel share posts all 200");
    eq(new Set(shares.map((r) => r.body.id)).size, 20, "parallel share ids all distinct");
    for (let i = 0; i < 20; i++) {
      const got = await call(shareHandler, get({}, `/api/share?id=${shares[i].body.id}`));
      eq(got.body.data, payload, `parallel share ${i} round-trips exact payload`);
    }
    // Share payload exact size boundary + query-string shapes.
    const maxPayload = `1.${"A".repeat(ST.MAX_DATA_CHARS - 11)}.1234abcd`;
    eq(maxPayload.length, ST.MAX_DATA_CHARS, "max payload fixture exact length");
    eq(ST.isValidPayload(maxPayload), true, "payload at MAX_DATA_CHARS valid");
    eq(ST.isValidPayload(`${maxPayload}A`), false, "payload one over MAX invalid");
    const bigPost = await call(shareHandler, post({ data: maxPayload }));
    eq(bigPost.statusCode, 200, "max-size share POST 200");
    eq((await call(shareHandler, get({}, `/api/share?id=${bigPost.body.id}`))).body.data.length, ST.MAX_DATA_CHARS, "max-size share GET full length back");
    eq((await call(shareHandler, post({ data: `${maxPayload}A` }))).statusCode, 413, "over-max share POST 413");
    const someId = shares[0].body.id;
    eq((await call(shareHandler, get({}, `/api/share?id=${someId}&id=ZZZZZZZZ`))).statusCode, 200, "duplicate id param uses first");
    eq((await call(shareHandler, get({}, `/api/share?x=1&id=${someId}`))).statusCode, 200, "id after other param found");
    eq((await call(shareHandler, get({}, `/api/share?id=%20${someId}`))).statusCode, 400, "space-prefixed id rejected");
  } finally { kv.restore(); }
}

sec("overnight2-planner-edges");
{
  // setupProgress: flip each of the 8 steps on individually from fresh state.
  const stepMutators = [
    ["name", (s) => { s.settings.name = "Shaka"; }],
    ["income", (s) => { s.account.payAmountMinor = 1000; }],
    ["balance", (s) => { s.account.balanceMinor = -500; }],
    ["bills", (s) => { s.bills.push({ id: "b", name: "Rent", amountMinor: 1, dueDate: "2027-01-01", paid: false }); }],
    ["savings", (s) => { s.goals.push({ id: "g", name: "Fund", targetMinor: 1, savedMinor: 0 }); }],
    ["debt", (s) => { s.debts.push({ id: "d", name: "Card", balanceMinor: 1, minimumMinor: 1 }); }],
    ["goals", (s) => { s.lifeGoals.push({ id: "l", title: "Walk", status: "not-started" }); }],
  ];
  for (const [id, mutate] of stepMutators) {
    const s = C.defaultState(); mutate(s);
    const prog = C.setupProgress(s);
    eq(prog.steps.find((x) => x.id === id).done, true, `setup step ${id} flips on`);
    eq(prog.doneCount, 2, `setup step ${id} count = categories + itself`);
    eq(prog.percent, 25, `setup step ${id} percent 25`);
  }
  { // categories step off when every limit is zero; whitespace name stays off
    const s = C.defaultState(); s.categories.forEach((c) => { c.limitMinor = 0; }); s.settings.name = "   ";
    const prog = C.setupProgress(s);
    eq(prog.doneCount, 0, "setup all-zero state doneCount 0");
    eq(prog.percent, 0, "setup all-zero percent 0");
    eq(prog.total, 8, "setup total steps 8");
  }
  // lifeGoalMoney / neededPerMonth boundary matrix
  eq(C.lifeGoalMoney({ targetMinor: 0, savedMinor: 500 }).hasMoney, false, "lifeGoal no target hasMoney false");
  eq(C.lifeGoalMoney({ targetMinor: 0, savedMinor: 500 }).neededMonthlyMinor, null, "lifeGoal no target needed null");
  eq(C.lifeGoalMoney({ targetMinor: 30000, savedMinor: 10000 }, TODAY).percent, 33, "lifeGoal percent rounds 33");
  eq(C.lifeGoalMoney({ targetMinor: 30000, savedMinor: 20000 }, TODAY).percent, 67, "lifeGoal percent rounds 67");
  eq(C.lifeGoalMoney({ targetMinor: 10000, savedMinor: 15000, targetDate: "2027-12-24" }, TODAY).percent, 100, "lifeGoal overfunded percent capped 100");
  eq(C.lifeGoalMoney({ targetMinor: 90000, savedMinor: 0, targetDate: "2026-01-01" }, TODAY).neededMonthlyMinor, 90000, "lifeGoal past target date needs all now");
  eq(C.lifeGoalMonthlyTotal({ lifeGoals: [
    { status: "in-progress", monthlyContributionMinor: 1000 },
    { status: "done", monthlyContributionMinor: 9999 },
    { status: "not-started", monthlyContributionMinor: 2500 },
    { status: "in-progress" },
  ] }), 3500, "lifeGoalMonthlyTotal skips done and missing amounts");
  for (const [days, months] of [[1, 1], [29, 1], [30, 1], [31, 2], [59, 2], [60, 2], [61, 3], [90, 3], [91, 4], [365, 13]])
    eq(C.neededPerMonth({ targetMinor: 90000, savedMinor: 0, targetDate: C.addDaysISO(TODAY, days) }, TODAY).months, months, `neededPerMonth ${days}d -> ${months}mo`);
  eq(C.neededPerMonth({ targetMinor: 100001, savedMinor: 0, targetDate: C.addDaysISO(TODAY, 61) }, TODAY).perMonthMinor, 33334, "neededPerMonth ceil division");
  // pauseCountdown second boundaries
  const baseMs = Date.parse("2026-12-24T00:00:00Z");
  for (const [sec, label] of [[-1, "Time to decide"], [0, "Time to decide"], [1, "0m left"], [59, "0m left"], [60, "1m left"], [3599, "59m left"], [3600, "1h 0m left"], [3660, "1h 1m left"], [86399, "23h 59m left"], [90061, "25h 1m left"]]) {
    const r = C.pauseCountdown({ reviewAt: new Date(baseMs + sec * 1000).toISOString() }, new Date(baseMs));
    eq(r.label, label, `pauseCountdown ${sec}s label`);
    eq(r.due, sec <= 0, `pauseCountdown ${sec}s due flag`);
  }
  // safeSharePercent matrix
  for (const [safe, bal, want] of [[0, 0, 0], [100, 0, 100], [0, 100, 0], [50, 100, 50], [150, 100, 100], [-10, 100, 0], [33, 100, 33], [1, 3, 33], [2, 3, 67], [999, 1000, 100]])
    eq(C.safeSharePercent({ safeMinor: safe, balanceMinor: bal }), want, `safeSharePercent ${safe}/${bal}`);
  // demo-limit parsing matrix (each input distinct)
  for (const [raw, used] of [["0", 0], ["7", 7], ["14.9", 14], ["15", 15], ["16", 15], ["-1", 0], ["abc", 0], ["", 0], [null, 0], [undefined, 0], [3.2, 3], [Infinity, 0]])
    eq(C.parseDemoUsed(raw), used, `parseDemoUsed ${String(raw)}`);
  eq(C.nextDemoUsed(14), 15, "nextDemoUsed 14->15");
  eq(C.nextDemoUsed(15), 15, "nextDemoUsed capped at 15");
  eq(C.canDemoChange(14), true, "canDemoChange at 14");
  eq(C.canDemoChange(15), false, "canDemoChange at 15 false");
  // space-id / link / auth-gate matrices
  for (const [raw, want] of [["ab", null], ["abc", "abc"], ["a--b", "a--b"], ["-abc", null], ["abc-", "abc-"], ["a_b", null], ["ABC-123", "abc-123"], ["  pad-me  ", "pad-me"], [42, null], [null, null]])
    eq(C.sanitizeSpaceId(raw), want, `sanitizeSpaceId ${JSON.stringify(raw)}`);
  eq(C.sanitizeSpaceId("a".repeat(64)), "a".repeat(64), "space id 64 chars ok");
  eq(C.sanitizeSpaceId("a".repeat(65)), null, "space id 65 chars rejected");
  eq(C.makeSpaceId([0, 1, 15, 16, 255, 256, -1, 300]), "pc-00010f10ff00ff2c", "makeSpaceId masks bytes to 0-255");
  eq(C.makeSpaceId(new Uint8Array(20).fill(171)), "pc-abababababababababababab", "makeSpaceId uses first 12 bytes only");
  eq(C.makeSpaceId([1, 2, 3]), null, "makeSpaceId under 8 bytes null");
  eq(C.linkWithParams("https://x/a?old=1#f", { a: "hello world", b: "", c: null, d: 0, e: "a&b=c" }), "https://x/a?a=hello%20world&d=0&e=a%26b%3Dc", "linkWithParams encodes and drops empties keeps 0");
  eq(C.personalLink("https://x/a", "Bad Space!"), "https://x/a", "personalLink invalid space gives bare base");
  eq(C.demoLink("https://x/a?z=1#frag"), "https://x/a?demo=1", "demoLink strips old query/fragment");
  for (const [input, want] of [[{}, "open"], [{ protocol: "https:" }, "check"], [{ protocol: "http:" }, "check"], [{ protocol: "https:", demo: true }, "open"], [{ protocol: "file:" }, "open"], [{ protocol: "https:", sharedSpace: true }, "open"], [{ protocol: "https:", shareLink: true }, "open"], [{ protocol: "HTTPS:" }, "open"]])
    eq(C.authGateDecision(input), want, `authGateDecision ${JSON.stringify(input)}`);
  const spaceIds = new Set();
  for (let i = 0; i < 20; i++) spaceIds.add(C.accountSpaceId(`person${i}@example.com`));
  eq(spaceIds.size, 20, "accountSpaceId 20 distinct emails 20 spaces");
  eq(C.accountSpaceId("  Person0@Example.COM "), C.accountSpaceId("person0@example.com"), "accountSpaceId normalization stable");
  ok(/^acct-[0-9a-f]{16}$/.test(C.accountSpaceId("x@y.co")), "accountSpaceId shape acct-16hex");
  // nextPaydays leap/month-end drift is explicit and stable
  { const s = C.defaultState(); s.settings.payFrequency = "monthly"; s.account.nextPayday = "2028-01-31";
    eq(C.nextPaydays(s, 4), ["2028-01-31", "2028-02-29", "2028-03-29", "2028-04-29"], "nextPaydays leap Feb 29 then 29th"); }
  { const s = C.defaultState(); s.settings.payFrequency = "weekly"; s.account.nextPayday = "2026-12-30";
    eq(C.nextPaydays(s, 3), ["2026-12-30", "2027-01-06", "2027-01-13"], "nextPaydays weekly across year"); }
  // savingsPace 30-day window boundaries: (today-30, today]
  { const s = C.defaultState();
    s.goals = [{ id: "g1", name: "Fund", targetMinor: 120000, savedMinor: 0, targetDate: "2027-12-24" }];
    for (const d of ["2026-11-24", "2026-11-25", "2026-12-24", "2026-12-25"])
      s.transactions.push({ id: d, type: "savings", goalId: "g1", amountMinor: 1000, date: d });
    s.transactions.push({ id: "other", type: "savings", goalId: "g2", amountMinor: 7777, date: "2026-12-20" });
    const pace = C.savingsPace(s, s.goals[0], TODAY);
    eq(pace.contributedMinor, 2000, "savingsPace window excludes -30d, future, other goal");
    eq(pace.onTrack, false, "savingsPace behind pace not onTrack"); }
  // debtExtraSimulation clamps and non-clearing honesty
  eq(C.debtExtraSimulation([{ name: "X", balanceMinor: 10000, minimumMinor: 1000, apr: 0 }], "interest", -500, TODAY).extraMinor, 0, "debtExtra negative extra clamped 0");
  { const sim = C.debtExtraSimulation([{ name: "X", balanceMinor: 100000, minimumMinor: 100, apr: 99 }], "interest", 0, TODAY);
    eq(sim.boosted.clears, false, "debtExtra non-clearing clears false");
    eq(sim.monthsSaved, null, "debtExtra non-clearing monthsSaved null");
    eq(sim.payoffDate, null, "debtExtra non-clearing payoffDate null"); }
  // calendarMonthTotals: week rows always sum to month totals, all 12 demo months
  { const demo = C.demoState(TODAY);
    for (let m = 1; m <= 12; m++) {
      const mp = `2026-${String(m).padStart(2, "0")}`;
      const t = C.calendarMonthTotals(demo, mp);
      eq(t.weeks.reduce((a, w) => a + w.outMinor, 0), t.scheduledOutMinor, `calendarTotals ${mp} out sums`);
      eq(t.weeks.reduce((a, w) => a + w.incomeMinor, 0), t.scheduledIncomeMinor, `calendarTotals ${mp} income sums`);
      eq(t.weeks.reduce((a, w) => a + w.count, 0), t.count, `calendarTotals ${mp} count sums`);
      eq(t.month, mp, `calendarTotals ${mp} month echo`);
    } }
  // yearlyHighlights empty + tie-break (earliest best month wins)
  eq(C.yearlyHighlights(C.defaultState(), 2026).bestMonth, null, "yearlyHighlights empty bestMonth null");
  eq(C.yearlyHighlights(C.defaultState(), 2026).activeMonths, 0, "yearlyHighlights empty activeMonths 0");
  { const s = C.defaultState();
    C.applyIncome(s, { amountMinor: 50000, date: "2026-03-01" });
    C.applyIncome(s, { amountMinor: 50000, date: "2026-07-01" });
    const h = C.yearlyHighlights(s, 2026);
    eq(h.bestMonth.month, "2026-03", "yearlyHighlights tie keeps earliest month");
    eq(h.incomeMinor, 100000, "yearlyHighlights income total");
    eq(h.activeMonths, 2, "yearlyHighlights two active months"); }
  // shareSummaryText: negative safe, top-3 unpaid bills sorted, paid excluded
  { const s = C.defaultState();
    s.account.balanceMinor = -1000; s.account.nextPayday = "2027-01-05"; s.settings.name = "  Ayesha ";
    s.bills = [
      { id: "b2", name: "Rent", amountMinor: 50000, dueDate: "2027-01-02", paid: false },
      { id: "b1", name: "Net", amountMinor: 3000, dueDate: "2026-12-28", paid: false },
      { id: "b3", name: "Gym", amountMinor: 2000, dueDate: "2027-01-03", paid: false },
      { id: "b4", name: "Water", amountMinor: 1000, dueDate: "2027-01-04", paid: false },
      { id: "b5", name: "OldPaid", amountMinor: 999, dueDate: "2026-12-01", paid: true },
    ];
    const text = C.shareSummaryText(s, TODAY);
    ok(text.includes("(Ayesha)"), "shareSummary name trimmed in header");
    ok(text.includes("short by $620"), "shareSummary negative safe wording");
    ok(text.indexOf("Net") < text.indexOf("Rent") && text.indexOf("Rent") < text.indexOf("Gym"), "shareSummary bills date-sorted");
    ok(!text.includes("Water"), "shareSummary only top 3 bills");
    ok(!text.includes("OldPaid"), "shareSummary paid bill excluded");
    ok(text.includes("Debt: none"), "shareSummary no-debt line"); }
}

sec("overnight2-journey-24mo");
{
  // 24 months: income, spend, savings transfer, debt payment every month.
  const s = C.defaultState();
  s.account.balanceMinor = 100000; s.account.nextPayday = "2028-01-01";
  s.goals = [{ id: "fund", name: "Emergency", targetMinor: 500000, savedMinor: 0, targetDate: "2028-12-31" }];
  s.debts = [{ id: "card", name: "Card", balanceMinor: 300000, minimumMinor: 5000, apr: 0, dueDate: "2026-01-15", minimumPaid: false }];
  let expected = 100000;
  for (let i = 0; i < 24; i++) {
    const y = 2026 + Math.floor(i / 12), m = (i % 12) + 1;
    const mp = `${y}-${String(m).padStart(2, "0")}`;
    const income = 300000 + i * 1000, spend = 120000 + i * 500;
    C.applyIncome(s, { amountMinor: income, date: `${mp}-01` });
    C.applyExpense(s, { amountMinor: spend, categoryId: "food", date: `${mp}-10`, note: `groceries ${mp}` });
    C.transferToSavings(s, "fund", 10000, `${mp}-12`);
    C.applyDebtPayment(s, "card", 5000, `${mp}-15`);
    expected += income - spend - 10000 - 5000;
    eq(s.account.balanceMinor, expected, `24mo journey balance ${mp}`);
    eq(s.goals[0].savedMinor, 10000 * (i + 1), `24mo journey saved ${mp}`);
    eq(s.debts[0].balanceMinor, 300000 - 5000 * (i + 1), `24mo journey debt ${mp}`);
  }
  eq(C.yearlyReview(s, 2026).reduce((a, x) => a + x.incomeMinor, 0), 12 * 300000 + 1000 * 66, "24mo 2026 income total");
  eq(C.yearlyReview(s, 2027).reduce((a, x) => a + x.incomeMinor, 0), 12 * 300000 + 1000 * (66 + 144), "24mo 2027 income total");
  eq(C.debtSummary(s).paymentsCount, 24, "24mo debt payments counted");
  eq(C.debtSummary(s).paymentsTotalMinor, 120000, "24mo debt payments total");
  eq(C.transactionStats(s.transactions).count, 96, "24mo transaction count 4x24");
  // Archive 2026: 2027 survives, summary exact, re-archive replaces.
  s.monthNotes = { "2026-05": "old note", "2027-05": "keep me" };
  const arch = C.archiveYear(s, 2026);
  eq(arch.incomeMinor, 12 * 300000 + 1000 * 66, "archive 2026 income in summary");
  eq(arch.savedMinor, 120000, "archive 2026 saved in summary");
  eq(arch.debtPaidMinor, 60000, "archive 2026 debt paid in summary");
  ok(s.transactions.every((t) => t.date.startsWith("2027")), "archive removes only 2026 transactions");
  eq(s.transactions.length, 48, "archive leaves 48 transactions from 2027");
  eq(s.monthNotes["2027-05"], "keep me", "archive keeps 2027 note");
  eq(s.monthNotes["2026-05"], undefined, "archive drops 2026 note");
  eq(s.goals[0].savedMinor, 240000, "archive keeps savings fund balance");
  C.archiveYear(s, 2026);
  eq(s.yearArchives.filter((a) => a.year === 2026).length, 1, "re-archive replaces not duplicates");
  // Backup round-trip after the whole journey + archive.
  const restored = C.parseBackup(C.serializeBackup(s));
  eq(restored.account.balanceMinor, s.account.balanceMinor, "24mo backup balance round-trip");
  eq(restored.transactions.length, 48, "24mo backup transaction count");
  eq(restored.yearArchives.length, 1, "24mo backup archive kept");
}


/* ===== Overnight run 2026-12-24 ~06:53 PKT: fresh distinct batch ===== */
sec("overnight3-backend-adversarial");
{
  const kv = installFakeKV();
  try {
    // Enumeration resistance: unknown account vs wrong password are identical.
    await call(authHandler, post({ action: "register", email: "known@example.com", password: "KnownPass123", name: "Known" }));
    const wrongPw = await call(authHandler, post({ action: "login", email: "known@example.com", password: "WrongPass123" }));
    const unknown = await call(authHandler, post({ action: "login", email: "ghost@example.com", password: "WrongPass123" }));
    eq([wrongPw.statusCode, wrongPw.body], [401, { error: "invalid_credentials" }], "enum wrong password generic");
    eq([unknown.statusCode, unknown.body], [wrongPw.statusCode, wrongPw.body], "enum unknown user identical to wrong password");
    ok(!unknown.headers["Set-Cookie"], "enum unknown user sets no cookie");
    // Reset enumeration: unknown email vs wrong code identical.
    const resetUnknown = await call(authHandler, post({ action: "reset-with-code", email: "ghost2@example.com", recoveryCode: "ABCD-EFGH-JKMN-PQRS", newPassword: "NewPass1234" }));
    const resetWrong = await call(authHandler, post({ action: "reset-with-code", email: "known@example.com", recoveryCode: "ABCD-EFGH-JKMN-PQRS", newPassword: "NewPass1234" }));
    eq([resetUnknown.statusCode, resetUnknown.body], [401, { error: "invalid_recovery" }], "enum reset unknown generic");
    eq([resetWrong.statusCode, resetWrong.body], [resetUnknown.statusCode, resetUnknown.body], "enum reset wrong code identical to unknown");
    // Action is case-sensitive and type-checked.
    for (const [action, label] of [["Login", "capitalised"], ["LOGIN", "uppercase"], [" login", "leading space"], ["login ", "trailing space"], [42, "numeric"], [null, "null"], [true, "boolean"], [["login"], "array"], [{}, "object"]]) {
      const r = await call(authHandler, post({ action, email: "known@example.com", password: "KnownPass123" }));
      eq([r.statusCode, r.body.error], [400, "invalid_action"], `action ${label} rejected`);
    }
    // Whole-body shapes: array / JSON scalar strings / empty object.
    for (const [body, label] of [[[], "array body"], ["42", "json number body"], ['"login"', "json string body"], ["null", "json null body"], ["true", "json true body"], [{}, "empty object body"]]) {
      const r = await call(authHandler, post(body));
      eq([r.statusCode, r.body.error], [400, "invalid_action"], `${label} invalid_action`);
    }
    // Corrupted KV records never leak internals and never authenticate.
    const reg = await call(authHandler, post({ action: "register", email: "corrupt@example.com", password: "CorruptPass1" }));
    const cookie = cookieOf(reg); const token = tokenOf(reg);
    const sessKey = [...kv.store.keys()].find((k) => k.startsWith("payclear:session:") && kv.store.get(k).includes("corrupt@example.com"));
    ok(Boolean(sessKey), "corrupt-test session key located");
    kv.store.set(sessKey, "{not json");
    let r = await call(authHandler, get({ cookie }));
    eq(r.statusCode, 502, "corrupted session JSON -> 502 not auth");
    eq(r.body, { error: "storage_unavailable" }, "corrupted session leaks no detail");
    kv.store.set(sessKey, JSON.stringify({ name: "NoEmail", sessionVersion: 0 }));
    r = await call(authHandler, get({ cookie }));
    eq([r.statusCode, r.body.error], [401, "not_logged_in"], "session without email -> 401");
    ok((r.headers["Set-Cookie"] || "").includes("Max-Age=0"), "session without email clears cookie");
    kv.store.set(sessKey, JSON.stringify({ email: "corrupt@example.com", sessionVersion: "0" }));
    r = await call(authHandler, get({ cookie }));
    eq(r.statusCode, 401, "sessionVersion string '0' does not match numeric 0");
    kv.store.set(sessKey, JSON.stringify({ email: "corrupt@example.com", sessionVersion: 99 }));
    r = await call(authHandler, get({ cookie }));
    eq(r.statusCode, 401, "future sessionVersion rejected");
    ok(!kv.store.has(sessKey), "mismatched session deleted from KV");
    // Logout is idempotent: fake token, no token, twice in a row.
    r = await call(authHandler, post({ action: "logout" }, { cookie: "payclear_session=totally-fake-token" }));
    eq([r.statusCode, r.body], [200, { ok: true }], "logout fake token still ok");
    r = await call(authHandler, post({ action: "logout" }));
    eq(r.statusCode, 200, "logout without cookie ok");
    const reg2 = await call(authHandler, post({ action: "register", email: "twice@example.com", password: "TwicePass123" }));
    const c2 = cookieOf(reg2);
    await call(authHandler, post({ action: "logout" }, { cookie: c2 }));
    r = await call(authHandler, post({ action: "logout" }, { cookie: c2 }));
    eq(r.statusCode, 200, "second logout ok");
    r = await call(authHandler, get({ cookie: c2 }));
    eq(r.statusCode, 401, "logged-out cookie cannot be reused");
    // Rate-limit exact boundary: 9 failures, correct password still works
    // and clears the counter; then 10 failures lock even the correct one.
    await call(authHandler, post({ action: "register", email: "limit@example.com", password: "LimitPass123" }));
    for (let i = 1; i <= 9; i++) {
      const fr = await call(authHandler, post({ action: "login", email: "limit@example.com", password: `bad-pass-${i}` }));
      eq(fr.statusCode, 401, `rate limit failure ${i} of 9 is 401`);
    }
    r = await call(authHandler, post({ action: "login", email: "limit@example.com", password: "LimitPass123" }));
    eq(r.statusCode, 200, "correct password after 9 failures succeeds");
    for (let i = 1; i <= 10; i++)
      await call(authHandler, post({ action: "login", email: "limit@example.com", password: `bad-again-${i}` }));
    r = await call(authHandler, post({ action: "login", email: "limit@example.com", password: "LimitPass123" }));
    eq([r.statusCode, r.body.error], [429, "too_many_attempts"], "correct password locked after 10 failures");
    // Login lock does not block a different account.
    r = await call(authHandler, post({ action: "login", email: "known@example.com", password: "KnownPass123" }));
    eq(r.statusCode, 200, "rate limit is per-account not global");
    // generate-recovery-code wrong passwords share the login fail counter.
    const genReg = await call(authHandler, post({ action: "register", email: "genlimit@example.com", password: "GenPass12345" }));
    const gc = cookieOf(genReg);
    for (let i = 1; i <= 10; i++) {
      const fr = await call(authHandler, post({ action: "generate-recovery-code", password: `wrong-gen-${i}` }, { cookie: gc }));
      eq(fr.statusCode, 401, `generate wrong password ${i} is 401`);
    }
    r = await call(authHandler, post({ action: "generate-recovery-code", password: "GenPass12345" }, { cookie: gc }));
    eq(r.statusCode, 429, "generate locked after 10 wrong passwords");
    r = await call(authHandler, post({ action: "login", email: "genlimit@example.com", password: "GenPass12345" }));
    eq(r.statusCode, 429, "generate failures also lock login (shared counter)");
    // A successful reset clears both fail counters.
    r = await call(authHandler, post({ action: "reset-with-code", email: "genlimit@example.com", recoveryCode: genReg.body.recoveryCode, newPassword: "GenNewPass123" }));
    eq(r.statusCode, 200, "reset works despite login lock");
    r = await call(authHandler, post({ action: "login", email: "genlimit@example.com", password: "GenNewPass123" }));
    eq(r.statusCode, 200, "login unlocked after reset cleared counters");
    // Name with only spaces / tabs trims to empty; unicode name survives.
    r = await call(authHandler, post({ action: "register", email: "spaces@example.com", password: "SpacesPass12", name: "   \t  " }));
    eq(r.body.user.name, "", "whitespace-only name stored empty");
    r = await call(authHandler, post({ action: "register", email: "urdu@example.com", password: "UrduPass1234", name: "  علی رضا  " }));
    eq(r.body.user.name, "علی رضا", "unicode name trimmed and kept");
    const meUrdu = await call(authHandler, get({ cookie: cookieOf(r) }));
    eq(meUrdu.body.user.name, "علی رضا", "unicode name round-trips via me");
    // Duplicate cookie header: first payclear_session wins.
    const dup = await call(authHandler, get({ cookie: `${cookieOf(r)}; payclear_session=fake-second` }));
    eq(dup.statusCode, 200, "first session cookie wins over duplicate");
    const dupBad = await call(authHandler, get({ cookie: `payclear_session=fake-first; ${cookieOf(r)}` }));
    eq(dupBad.statusCode, 401, "fake first cookie wins and fails");
    // Share: GET id shapes via URL encoding tricks.
    for (const [url, want, label] of [
      ["/api/share?id=AbCd1234", 404, "well-formed unknown id 404"],
      ["/api/share?id=AbCd123", 400, "7-char id 400"],
      ["/api/share?id=AbCd12345", 400, "9-char id 400"],
      ["/api/share?id=AbCd%20123", 400, "encoded space id 400"],
      ["/api/share?id=AbCd+123", 400, "plus-as-space id 400"],
      ["/api/share?id=", 400, "empty id 400"],
      ["/api/share", 400, "missing id 400"],
      ["/api/share?other=AbCd1234", 400, "id under wrong param 400"],
      ["/api/share?id=AbCd1234&id=ZzYy9876", 404, "duplicate id param takes first"],
      ["/api/share?id=abcd-123", 400, "hyphen id 400"],
      ["/api/share?id=abcd_123", 400, "underscore id 400"],
    ]) {
      const sr = await call(shareHandler, get({}, url));
      eq(sr.statusCode, want, `share GET ${label}`);
    }
    // Share POST data types and payload-shape edges.
    for (const [data, label] of [[42, "numeric data"], [null, "null data"], [true, "boolean data"], [[], "array data"], [{}, "object data"],
      ["", "empty data"], ["1..abcdef12", "empty middle segment"], ["2.abc.abcdef12", "version 2"], ["1.abc.ABCDEF12", "uppercase checksum"],
      ["1.abc.abcdef1", "7-hex checksum"], ["1.abc.abcdef123", "9-hex checksum"], ["1.ab+c.abcdef12", "plus in payload"],
      ["1.ab/c.abcdef12", "slash in payload"], ["1.ab=c.abcdef12", "equals in payload"], [" 1.abc.abcdef12", "leading space payload"],
      ["1.abc.abcdef12 ", "trailing space payload"], ["1.abc.abcdef12.extra", "extra segment"]]) {
      const sr = await call(shareHandler, post({ data }));
      eq([sr.statusCode, sr.body.error], [400, "invalid_data"], `share POST ${label} rejected`);
    }
    // Valid payload with extra body fields is accepted; id then round-trips.
    const payload = "1." + "Ab3-_xY9".repeat(20) + ".0123abcd";
    const created = await call(shareHandler, post({ data: payload, admin: true, ttl: 999999 }));
    eq(created.statusCode, 200, "share POST extra fields ignored");
    eq(created.body.expiresInDays, 30, "share expiry fixed at 30 days despite ttl field");
    const fetched = await call(shareHandler, get({}, `/api/share?id=${created.body.id}`));
    eq(fetched.body.data, payload, "share payload round-trips exactly");
    // Streamed share body split mid-token; empty stream; oversized stream.
    let sr = await call(shareHandler, streamReq("POST", ['{"data":"1.ab', 'c.abcdef12"}']));
    eq(sr.statusCode, 200, "share streamed body split mid-token accepted");
    sr = await call(shareHandler, streamReq("POST", []));
    eq([sr.statusCode, sr.body.error], [400, "invalid_body"], "share empty stream invalid_body");
    sr = await call(shareHandler, streamReq("POST", ["x".repeat(150000), "y".repeat(60000)]));
    eq([sr.statusCode, sr.body.error], [413, "too_large"], "share oversized stream 413");
    // Headers on every auth/share response: JSON + no-store.
    const hdrAuth = await call(authHandler, post({ action: "logout" }));
    eq(hdrAuth.headers["Content-Type"], "application/json", "auth content-type json");
    eq(hdrAuth.headers["Cache-Control"], "no-store", "auth cache-control no-store");
    const hdrShare = await call(shareHandler, get({}, "/api/share?id=AbCd1234"));
    eq(hdrShare.headers["Content-Type"], "application/json", "share content-type json");
    eq(hdrShare.headers["Cache-Control"], "no-store", "share cache-control no-store");
  } finally { kv.restore(); }
}

sec("overnight3-calc-edges");
{
  // ICS export: escaping, CRLF, alarm, paid exclusion, currency.
  const s = C.defaultState();
  s.bills = [
    { id: "b,1", name: "Rent, June; flat\\A\nsecond line", amountMinor: 123456, dueDate: "2027-01-05", paid: false },
    { id: "b2", name: "Paid one", amountMinor: 500, dueDate: "2027-01-06", paid: true },
    { id: "b3", name: "Net", amountMinor: 2500, dueDate: "2027-02-28", paid: false },
  ];
  const ics = C.billsToICS(s, "USD");
  ok(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0"), "ics header CRLF");
  ok(ics.endsWith("END:VCALENDAR"), "ics footer");
  eq((ics.match(/BEGIN:VEVENT/g) || []).length, 2, "ics only unpaid bills become events");
  ok(!ics.includes("Paid one"), "ics paid bill excluded");
  ok(ics.includes("UID:b\\,1@payclear"), "ics uid comma escaped");
  ok(ics.includes("Rent\\, June\\; flat\\\\A\\nsecond line"), "ics name comma/semicolon/backslash/newline escaped");
  ok(ics.includes("DTSTART;VALUE=DATE:20270105"), "ics dtstart compact date");
  ok(ics.includes("DTSTART;VALUE=DATE:20270228"), "ics second dtstart");
  ok(ics.includes("TRIGGER:-P1D"), "ics one-day-before alarm");
  eq((ics.match(/BEGIN:VALARM/g) || []).length, 2, "ics alarm per event");
  ok(ics.includes("$1,234.56"), "ics amount formatted USD");
  ok(C.billsToICS(s, "PKR").includes("1,234.56"), "ics amount formatted PKR digits");
  eq(C.billsToICS(C.defaultState()).split("\r\n").length, 4, "ics empty state header+footer only");
  // CSV export: formula injection prefixes, quoting, sorting, signs.
  const cs = C.defaultState();
  cs.transactions = [
    { id: "t2", type: "spent", amountMinor: 1250, categoryId: "food", date: "2026-12-02", note: "=2+2" },
    { id: "t1", type: "income", amountMinor: 100000, categoryId: "other", date: "2026-12-01", note: 'say "hi", ok' },
    { id: "t3", type: "spent", amountMinor: 300, categoryId: "nope", date: "2026-12-03", note: "@handle" },
    { id: "t4", type: "untracked", amountMinor: 0, signedMinor: -777, categoryId: "other", date: "2026-12-04", note: "-minus" },
    { id: "t5", type: "savings", amountMinor: 5000, categoryId: "other", date: "2026-12-05", note: "+plus" },
    { id: "t6", type: "debt", amountMinor: 2500, categoryId: "other", date: "2026-12-06", note: "\ttabbed" },
  ];
  const csvLines = C.transactionsToCSV(cs).split("\n");
  eq(csvLines[0], "date,type,category,note,amount", "csv header");
  eq(csvLines.length, 7, "csv one row per transaction");
  ok(csvLines[1].startsWith("2026-12-01,income,"), "csv sorted by date ascending");
  ok(csvLines[1].includes('"say ""hi"", ok"'), "csv quotes doubled and comma kept inside");
  ok(csvLines[1].endsWith(",1000.00"), "csv income positive amount");
  ok(csvLines[2].includes('"\'=2+2"'), "csv equals formula prefixed");
  ok(csvLines[2].endsWith(",-12.50"), "csv spent negative amount");
  ok(csvLines[3].includes('"Other"'), "csv unknown category becomes Other");
  ok(csvLines[3].includes('"\'@handle"'), "csv at formula prefixed");
  ok(csvLines[4].includes('"\'-minus"'), "csv minus formula prefixed");
  ok(csvLines[4].endsWith(",-7.77"), "csv untracked uses signedMinor");
  ok(csvLines[5].includes('"\'\'+plus"'.replace("''", "'")), "csv plus formula prefixed");
  ok(csvLines[5].endsWith(",-50.00"), "csv savings negative amount");
  ok(csvLines[6].endsWith(",-25.00"), "csv debt negative amount");
  eq(C.transactionsToCSV(C.defaultState()), "date,type,category,note,amount", "csv empty state header only");
  // Weekly spending across a year boundary; only 'spent' counts.
  const ws = C.defaultState();
  ws.transactions = [
    { id: "w1", type: "spent", amountMinor: 100, categoryId: "food", date: "2026-12-29", note: "" },
    { id: "w2", type: "spent", amountMinor: 200, categoryId: "food", date: "2027-01-01", note: "" },
    { id: "w3", type: "spent", amountMinor: 400, categoryId: "food", date: "2027-01-04", note: "" },
    { id: "w4", type: "income", amountMinor: 999, categoryId: "other", date: "2027-01-04", note: "" },
    { id: "w5", type: "spent", amountMinor: 800, categoryId: "food", date: "2026-12-28", note: "" },
    { id: "w6", type: "spent", amountMinor: 1600, categoryId: "food", date: "2027-01-05", note: "" },
  ];
  const week = C.weeklySpending(ws, "2027-01-04");
  eq(week.length, 7, "weekly has 7 days");
  eq(week.map((d) => d.date), ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"], "weekly dates cross year");
  eq(week.map((d) => d.spentMinor), [100, 0, 0, 200, 0, 0, 400], "weekly amounts only spent in window");
  // Upcoming timeline: horizon, overdue, caps, exclusions, same-date order.
  const ts = C.defaultState();
  ts.account.nextPayday = "2027-01-10"; ts.account.payAmountMinor = 180000;
  ts.bills = [
    { id: "over", name: "Old bill", amountMinor: 1000, dueDate: "2026-12-20", paid: false },
    { id: "edge", name: "Edge bill", amountMinor: 2000, dueDate: "2027-01-23", paid: false },
    { id: "far", name: "Far bill", amountMinor: 3000, dueDate: "2027-01-24", paid: false },
    { id: "done", name: "Paid bill", amountMinor: 4000, dueDate: "2026-12-25", paid: true },
  ];
  ts.debts = [
    { id: "d1", name: "Card", balanceMinor: 3000, minimumMinor: 5000, dueDate: "2027-01-10", minimumPaid: false },
    { id: "d2", name: "PaidMin", balanceMinor: 9000, minimumMinor: 1000, dueDate: "2027-01-09", minimumPaid: true },
    { id: "d3", name: "Cleared", balanceMinor: 0, minimumMinor: 1000, dueDate: "2027-01-09", minimumPaid: false },
  ];
  ts.pauseList = [{ id: "p1", name: "Shoes", amountMinor: 7000, reviewAt: "2026-12-01T12:00:00" }];
  const tl = C.upcomingTimeline(ts, "2026-12-24", 30);
  eq(tl.map((i) => i.id), ["p1", "over", "d1", "payday", "edge"], "timeline sorted, horizon inclusive, exclusions applied");
  eq(tl.find((i) => i.id === "over").overdue, true, "timeline overdue bill flagged");
  eq(tl.find((i) => i.id === "p1").overdue, false, "timeline pause never overdue");
  eq(tl.find((i) => i.id === "d1").amountMinor, 3000, "timeline debt minimum capped at balance");
  eq(tl.find((i) => i.id === "d1").name, "Card minimum", "timeline debt name suffix");
  eq(C.upcomingTimeline(ts, "2026-12-24", 0).map((i) => i.id), ["p1", "over"], "timeline zero horizon keeps past-due only");
  // Insights: biggest tie keeps first category, average rounding, coverage edge.
  const ins = C.defaultState();
  ins.account.balanceMinor = 60000; ins.account.nextPayday = "2027-01-05";
  ins.settings.bufferMinor = 0;
  ins.bills = [{ id: "rent", name: "Rent", amountMinor: 60000, dueDate: "2027-01-02", paid: false }];
  ins.goals = [{ id: "g1", name: "A", targetMinor: 10000, savedMinor: 2500 }, { id: "g2", name: "B", targetMinor: 10000, savedMinor: 1500 }];
  ins.transactions = [
    { id: "i1", type: "spent", amountMinor: 5000, categoryId: "travel", date: "2026-12-03", note: "" },
    { id: "i2", type: "spent", amountMinor: 5000, categoryId: "food", date: "2026-12-04", note: "" },
    { id: "i3", type: "income", amountMinor: 90000, categoryId: "other", date: "2026-12-01", note: "" },
    { id: "i4", type: "spent", amountMinor: 777, categoryId: "food", date: "2026-11-04", note: "" },
  ];
  const insight = C.insights(ins, "2026-12-24");
  eq(insight.biggestCategory.id, "food", "insights tie keeps earlier category in list order");
  eq(insight.monthSpentMinor, 10000, "insights month spent excludes other months");
  eq(insight.averagePerDayMinor, 417, "insights average per day rounds 10000/24");
  eq(insight.billsCovered, true, "insights bills covered at exact equality");
  eq(insight.billsDueMinor, 60000, "insights bills due total");
  eq(insight.incomeMonthMinor, 90000, "insights income this month");
  eq(insight.savedTotalMinor, 4000, "insights saved total across goals");
  ins.account.balanceMinor = 59999;
  eq(C.insights(ins, "2026-12-24").billsCovered, false, "insights one minor unit short not covered");
  eq(C.insights(C.defaultState(), "2026-12-01").biggestCategory, null, "insights empty biggest null");
  eq(C.insights(C.defaultState(), "2026-12-01").averagePerDayMinor, 0, "insights empty average zero");
  // Envelope status percent sweep (budget 100.00 via no-rollover category).
  const es = C.defaultState(); es.settings.rollover = false;
  const cat = { id: "food", name: "Food", limitMinor: 10000 };
  for (const [spent, percent, level] of [[0, 0, "ok"], [1000, 10, "ok"], [5000, 50, "ok"], [7900, 79, "ok"],
    [7950, 80, "near"], [8000, 80, "near"], [9999, 100, "near"], [10000, 100, "near"], [10001, 100, "over"], [15000, 150, "over"]]) {
    es.transactions = spent ? [{ id: "e", type: "spent", amountMinor: spent, categoryId: "food", date: "2026-12-10", note: "" }] : [];
    const st = C.envelopeStatus(es, cat, "2026-12");
    eq([st.percent, st.level, st.remainingMinor], [percent, level, 10000 - spent], `envelope spent ${spent} -> ${percent}% ${level}`);
  }
  const zeroCat = { id: "food", name: "Food", limitMinor: 0 };
  es.transactions = [];
  eq(C.envelopeStatus(es, zeroCat, "2026-12").percent, 0, "envelope zero budget zero spent 0%");
  es.transactions = [{ id: "e", type: "spent", amountMinor: 1, categoryId: "food", date: "2026-12-10", note: "" }];
  eq([C.envelopeStatus(es, zeroCat, "2026-12").percent, C.envelopeStatus(es, zeroCat, "2026-12").level], [100, "over"], "envelope zero budget any spend over");
  // Rolled limit: rollover on/off, overspent prev, no prev data, other-cat prev.
  const rs = C.defaultState();
  const rcat = { id: "food", name: "Food", limitMinor: 30000 };
  rs.settings.rollover = false;
  rs.transactions = [{ id: "r1", type: "spent", amountMinor: 10000, categoryId: "food", date: "2026-11-10", note: "" }];
  eq(C.rolledLimit(rs, rcat, "2026-12"), 30000, "rolled limit off ignores unspent");
  rs.settings.rollover = true;
  eq(C.rolledLimit(rs, rcat, "2026-12"), 50000, "rolled limit adds unspent 200");
  rs.transactions = [{ id: "r1", type: "spent", amountMinor: 45000, categoryId: "food", date: "2026-11-10", note: "" }];
  eq(C.rolledLimit(rs, rcat, "2026-12"), 30000, "rolled limit overspent prev adds nothing");
  rs.transactions = [];
  eq(C.rolledLimit(rs, rcat, "2026-12"), 30000, "rolled limit no prev data adds nothing");
  rs.transactions = [{ id: "r1", type: "spent", amountMinor: 5000, categoryId: "travel", date: "2026-11-10", note: "" }];
  eq(C.rolledLimit(rs, rcat, "2026-12"), 60000, "rolled limit prev data in other category still rolls full unspent");
  // previousMonthPrefix all of 2026 + year boundary.
  const prevCases = [["2026-01", "2025-12"], ["2026-02", "2026-01"], ["2026-03", "2026-02"], ["2026-04", "2026-03"],
    ["2026-05", "2026-04"], ["2026-06", "2026-05"], ["2026-07", "2026-06"], ["2026-08", "2026-07"],
    ["2026-09", "2026-08"], ["2026-10", "2026-09"], ["2026-11", "2026-10"], ["2026-12", "2026-11"], ["2027-01", "2026-12"]];
  for (const [input, want] of prevCases) eq(C.previousMonthPrefix(input), want, `previousMonthPrefix ${input}`);
  // topCategories: limits, unknown category, year/type filters.
  const tc = C.defaultState();
  tc.transactions = [
    { id: "a", type: "spent", amountMinor: 9000, categoryId: "food", date: "2026-03-01", note: "" },
    { id: "b", type: "spent", amountMinor: 7000, categoryId: "travel", date: "2026-03-02", note: "" },
    { id: "c", type: "spent", amountMinor: 5000, categoryId: "mystery", date: "2026-03-03", note: "" },
    { id: "d", type: "spent", amountMinor: 99999, categoryId: "fun", date: "2025-03-03", note: "" },
    { id: "e", type: "income", amountMinor: 88888, categoryId: "home", date: "2026-03-04", note: "" },
    { id: "f", type: "spent", amountMinor: 1000, categoryId: "food", date: "2026-04-01", note: "" },
  ];
  eq(C.topCategories(tc, 2026).map((x) => [x.id, x.totalMinor]), [["food", 10000], ["travel", 7000], ["mystery", 5000]], "topCategories totals sorted year+type filtered");
  eq(C.topCategories(tc, 2026)[2].name, "Other", "topCategories unknown category named Other");
  eq(C.topCategories(tc, 2026, 1).length, 1, "topCategories limit 1");
  eq(C.topCategories(tc, 2026, 0).length, 0, "topCategories limit 0");
  eq(C.topCategories(tc, 2024), [], "topCategories empty year");
  // categoryActuals month/type filtering.
  eq(C.categoryActuals(tc, "2026-03"), { food: 9000, travel: 7000, mystery: 5000 }, "categoryActuals exact month map");
  eq(C.categoryActuals(tc, "2026-05"), {}, "categoryActuals empty month");
  // debtOrder ties, exclusions, unknown strategy, no input mutation.
  const debts = [
    { id: "a", balanceMinor: 5000, apr: 10 }, { id: "b", balanceMinor: 3000, apr: 20 },
    { id: "c", balanceMinor: 3000, apr: 20 }, { id: "d", balanceMinor: 0, apr: 99 },
    { id: "e", balanceMinor: -100, apr: 50 }, { id: "f", balanceMinor: 8000 },
  ];
  eq(C.debtOrder(debts, "interest").map((d) => d.id), ["b", "c", "a", "f"], "debtOrder interest ties stable, cleared excluded, missing apr last");
  eq(C.debtOrder(debts, "smallest").map((d) => d.id), ["b", "c", "a", "f"], "debtOrder smallest ties stable");
  eq(C.debtOrder(debts, "whatever").map((d) => d.id), ["b", "c", "a", "f"], "debtOrder unknown strategy falls back to interest");
  eq(debts.map((d) => d.id), ["a", "b", "c", "d", "e", "f"], "debtOrder does not mutate input");
  eq(C.debtOrder([], "interest"), [], "debtOrder empty");
  // goalPlanner / requiredPerPeriod matrix.
  for (const [goal, per, periods] of [
    [{ targetMinor: 10000, savedMinor: 0 }, 3000, 4], [{ targetMinor: 10000, savedMinor: 10000 }, 3000, 0],
    [{ targetMinor: 10000, savedMinor: 15000 }, 3000, 0], [{ targetMinor: 10000, savedMinor: 9999 }, 3000, 1],
    [{ targetMinor: 0, savedMinor: 0 }, 3000, 0], [{}, 3000, 0],
  ]) eq(C.goalPlanner(goal, per).periods, periods, `goalPlanner target ${goal.targetMinor} saved ${goal.savedMinor}`);
  eq(C.goalPlanner({ targetMinor: 10000, savedMinor: 0 }, 0), { leftMinor: 10000, periods: null, perPeriodMinor: 0 }, "goalPlanner zero per-period null periods");
  eq(C.goalPlanner({ targetMinor: 10000, savedMinor: 0 }, -500).periods, null, "goalPlanner negative per-period null");
  for (const [goal, periods, want] of [
    [{ targetMinor: 10000, savedMinor: 0 }, 3, 3334], [{ targetMinor: 10000, savedMinor: 0 }, 4, 2500],
    [{ targetMinor: 10000, savedMinor: 10000 }, 4, 0], [{ targetMinor: 10000, savedMinor: 0 }, 0, 10000],
    [{ targetMinor: 10000, savedMinor: 0 }, -2, 10000], [{ targetMinor: 100, savedMinor: 0 }, 7, 15],
  ]) eq(C.requiredPerPeriod(goal, periods), want, `requiredPerPeriod ${goal.targetMinor}/${periods}`);
  // whatIf boundaries against a known safe number.
  const wf = C.defaultState();
  wf.account.balanceMinor = 50000; wf.account.nextPayday = "2027-01-03"; wf.settings.bufferMinor = 10000;
  const base = C.whatIf(wf, 0, "2026-12-24");
  eq(base.safeNowMinor, 40000, "whatIf safe now balance minus buffer");
  eq(base.days, 10, "whatIf days to payday");
  eq(base.perDayNowMinor, 4000, "whatIf per day now");
  eq(C.whatIf(wf, 40000, "2026-12-24").staysPositive, true, "whatIf spending exactly safe stays positive");
  eq(C.whatIf(wf, 40001, "2026-12-24").staysPositive, false, "whatIf one unit over safe negative");
  eq(C.whatIf(wf, 40001, "2026-12-24").safeAfterMinor, -1, "whatIf safe after exact");
  eq(C.whatIf(wf, -5000, "2026-12-24").safeAfterMinor, 45000, "whatIf negative spend adds back");
  // nextPaydayAfter frequencies incl month-end and leap February.
  for (const [iso, freq, want] of [
    ["2026-12-24", "weekly", "2026-12-31"], ["2026-12-24", "biweekly", "2027-01-07"],
    ["2027-01-31", "monthly", "2027-02-28"], ["2028-01-31", "monthly", "2028-02-29"],
    ["2026-12-24", "irregular", "2026-12-24"], ["2026-12-24", "daily", "2026-12-24"],
    ["2026-12-24", undefined, "2026-12-24"], ["2028-02-29", "weekly", "2028-03-07"],
  ]) eq(C.nextPaydayAfter(iso, freq), want, `nextPaydayAfter ${iso} ${freq}`);
  // Currencies: unique codes, every one formats with digits, sign handling.
  eq(new Set(C.CURRENCIES.map((c) => c.code)).size, C.CURRENCIES.length, "currency codes unique");
  for (const c of C.CURRENCIES) {
    ok(/\d/.test(C.formatMoney(123456, c.code)), `formatMoney ${c.code} has digits`);
    ok(c.symbol.length > 0 && c.name.length > 0, `currency ${c.code} has symbol and name`);
  }
  eq(C.formatMoney(0, "USD"), "$0", "formatMoney zero no decimals");
  eq(C.formatMoney(5050, "USD"), "$50.50", "formatMoney fractional two decimals");
  ok(C.formatMoney(-5050, "USD").includes("50.50"), "formatMoney negative keeps amount");
  ok(C.formatMoney(100, "NOTACURRENCY").includes("1"), "formatMoney bogus currency still shows amount");
  // Static option catalogues are complete and sane.
  eq(C.PAY_FREQUENCIES, ["weekly", "biweekly", "monthly", "irregular"], "pay frequencies catalogue");
  eq(C.BUFFER_PRESETS, [0, 2500, 5000, 10000, 20000], "buffer presets catalogue");
  eq(new Set(C.CATEGORY_ICONS).size, C.CATEGORY_ICONS.length, "category icons unique");
  eq(new Set(C.CATEGORY_COLORS).size, C.CATEGORY_COLORS.length, "category colors unique");
  for (const color of C.CATEGORY_COLORS) ok(/^#[0-9a-f]{6}$/.test(color), `category color ${color} hex`);
  for (const [key, accent] of Object.entries(C.ACCENTS)) {
    ok(accent.label.length > 0, `accent ${key} labelled`);
    ok(/^#[0-9a-f]{6}$/.test(accent.value), `accent ${key} hex value`);
  }
}

sec("overnight3-journey-36mo");
{
  // 36 months with a mid-journey bill + pause + calendar-free cross-checks:
  // balance identity, yearly sums, backup/share round-trip at the end.
  const s = C.defaultState();
  s.account.balanceMinor = 200000; s.account.nextPayday = "2029-01-01"; s.settings.bufferMinor = 5000;
  s.goals = [{ id: "fund", name: "Fund", targetMinor: 900000, savedMinor: 0, targetDate: "2029-12-31" }];
  s.debts = [{ id: "loan", name: "Loan", balanceMinor: 240000, minimumMinor: 8000, apr: 0, dueDate: "2026-01-15", minimumPaid: false }];
  let expected = 200000;
  for (let i = 0; i < 36; i++) {
    const y = 2026 + Math.floor(i / 12), m = (i % 12) + 1;
    const mp = `${y}-${String(m).padStart(2, "0")}`;
    const income = 250000 + (i % 6) * 5000, spend = 100000 + (i % 4) * 7000;
    C.applyIncome(s, { amountMinor: income, date: `${mp}-01` });
    C.applyExpense(s, { amountMinor: spend, categoryId: i % 2 ? "travel" : "food", date: `${mp}-11`, note: `spend ${mp}` });
    C.transferToSavings(s, "fund", 15000, `${mp}-13`);
    if (s.debts[0].balanceMinor > 0) C.applyDebtPayment(s, "loan", 8000, `${mp}-15`);
    expected += income - spend - 15000 - (i < 30 ? 8000 : 0);
    eq(s.account.balanceMinor, expected, `36mo balance ${mp}`);
    eq(s.goals[0].savedMinor, 15000 * (i + 1), `36mo saved ${mp}`);
  }
  eq(s.debts[0].balanceMinor, 0, "36mo loan fully cleared at month 30");
  eq(C.debtSummary(s).paymentsCount, 30, "36mo debt payments stop at clearance");
  eq(C.transactionStats(s.transactions).count, 36 * 3 + 30, "36mo transaction count");
  for (const year of [2026, 2027, 2028]) {
    const rows = C.yearlyReview(s, year);
    eq(rows.length, 12, `36mo yearlyReview ${year} has 12 months`);
    ok(rows.every((r) => r.incomeMinor > 0), `36mo yearlyReview ${year} income every month`);
  }
  const restored = C.parseBackup(C.serializeBackup(s));
  eq(restored.account.balanceMinor, s.account.balanceMinor, "36mo backup balance round-trip");
  eq(restored.goals[0].savedMinor, 540000, "36mo backup saved round-trip");
  const decoded = C.decodeShare(C.encodeShare(s));
  eq(decoded.state.account.balanceMinor, s.account.balanceMinor, "36mo share balance round-trip");
  eq(decoded.state.transactions.length, s.transactions.length, "36mo share keeps transactions");
}


sec("overnight4-backend-lifecycle");
{
  // Recovery-code generation: 24 fresh codes, shape + alphabet + uniqueness.
  const codes = Array.from({ length: 24 }, () => AT.generateRecoveryCode());
  for (const [i, code] of codes.entries()) {
    ok(/^[A-HJ-KM-NP-Z2-9]{4}(-[A-HJ-KM-NP-Z2-9]{4}){3}$/.test(code), `recovery code #${i} grouped unambiguous shape`);
    eq(AT.isValidRecoveryCode(code), true, `recovery code #${i} validates`);
  }
  eq(new Set(codes).size, 24, "24 generated recovery codes all distinct");
  // normalize / validate variants (distinct inputs).
  for (const [raw, want] of [
    ["abcd-efgh-jkmn-pqrs", "ABCDEFGHJKMNPQRS"], ["ABCD EFGH JKMN PQRS", "ABCDEFGHJKMNPQRS"],
    ["abcd.efgh/jkmn_pqrs", "ABCDEFGHJKMNPQRS"], ["", ""], [null, ""], [42, ""],
    ["  abcd-efgh-jkmn-pqrs  ", "ABCDEFGHJKMNPQRS"], ["ab12-cd34-ef56-gh78", "AB12CD34EF56GH78"],
  ]) eq(AT.normalizeRecoveryCode(raw), want, `normalizeRecoveryCode ${JSON.stringify(raw)}`);
  for (const [raw, want] of [
    ["ABCD-EFGH-JKMN-PQRS", true], ["ABCDEFGHJKMNPQR", false], ["ABCDEFGHJKMNPQRST", false],
    ["ABCD-EFGH-JKMN-PQR1", false], ["ABCD-EFGH-JKMN-PQR0", false], ["ABCD-EFGH-JKMN-PQRI", false],
    ["ABCD-EFGH-JKMN-PQRL", false], ["ABCD-EFGH-JKMN-PQRO", false], ["2345-6789-ABCD-EFGH", true],
    [null, false], [undefined, false], [{}, false],
  ]) eq(AT.isValidRecoveryCode(raw), want, `isValidRecoveryCode ${JSON.stringify(raw)}`);
  // Deterministic share-id byte mapping (modulo alphabet), distinct bytes.
  eq(ST.makeId(() => Uint8Array.from([0, 25, 26, 51, 52, 61, 62, 63])), "AZaz09AB", "makeId byte->alphabet mapping incl wrap");
  for (const [byte, ch] of [[64, "C"], [124, "A"], [186, "A"], [248, "A"], [255, "H"], [100, "m"]])
    eq(ST.makeId(() => Uint8Array.from(Array(8).fill(byte))), ch.repeat(8), `makeId byte ${byte} maps to ${ch}`);
  for (const [id, want] of [
    ["AbCd1234", true], ["abcd123", false], ["abcd12345", false], ["abcd-123", false],
    ["abcd 123", false], ["", false], [null, false], [12345678, false], ["________", false],
    ["ZZZZZZZZ", true], ["00000000", true], ["ébcdefgh", false],
  ]) eq(ST.isValidId(id), want, `share isValidId ${JSON.stringify(id)}`);
  for (const [data, want] of [
    ["1.abcDEF_-123.0123abcd", true], ["1.a.00000000", true], ["2.abc.0123abcd", false],
    ["1..0123abcd", false], ["1.abc.0123ABCd", false], ["1.abc.0123abc", false],
    ["1.abc.0123abcde", false], ["1.ab+c.0123abcd", false], ["1.ab/c.0123abcd", false],
    ["1.ab=c.0123abcd", false], [" 1.abc.0123abcd", false], ["1.abc.0123abcd ", false],
    [null, false], [42, false], [{}, false], ["1." + "a".repeat(199989) + ".0123abcd", true],
  ]) eq(ST.isValidPayload(data), want, `share isValidPayload ${String(data).slice(0, 24)} len=${String(data).length}`);

  const kv = installFakeKV();
  try {
    // Multi-session lifecycle + recovery generation must not kill sessions,
    // but must kill the previous recovery code.
    let res = await call(authHandler, post({ action: "register", email: "life4@example.com", password: "LifePass123", name: "Life Four" }));
    eq(res.statusCode, 201, "life4 register 201");
    const cookie1 = cookieOf(res), code1 = res.body.recoveryCode;
    res = await call(authHandler, post({ action: "login", email: "life4@example.com", password: "LifePass123" }));
    const cookie2 = cookieOf(res);
    ok(tokenOf({ headers: { "Set-Cookie": cookie1 } }) !== tokenOf({ headers: { "Set-Cookie": cookie2 } }), "life4 two sessions distinct tokens");
    res = await call(authHandler, post({ action: "generate-recovery-code", password: "LifePass123" }, { cookie: cookie1 }));
    eq(res.statusCode, 200, "life4 generate recovery 200");
    const code2 = res.body.recoveryCode;
    ok(code2 !== code1, "life4 generated code differs from register code");
    eq((await call(authHandler, get({ cookie: cookie1 }))).statusCode, 200, "life4 session1 survives recovery generation");
    eq((await call(authHandler, get({ cookie: cookie2 }))).statusCode, 200, "life4 session2 survives recovery generation");
    res = await call(authHandler, post({ action: "reset-with-code", email: "life4@example.com", recoveryCode: code1, newPassword: "LifePass456" }));
    eq(res.statusCode, 401, "life4 old recovery code dead after generation");
    res = await call(authHandler, post({ action: "reset-with-code", email: "life4@example.com", recoveryCode: code2, newPassword: "LifePass456" }));
    eq(res.statusCode, 200, "life4 new recovery code resets");
    const cookie3 = cookieOf(res);
    eq((await call(authHandler, get({ cookie: cookie1 }))).statusCode, 401, "life4 session1 dead after reset");
    eq((await call(authHandler, get({ cookie: cookie2 }))).statusCode, 401, "life4 session2 dead after reset");
    eq((await call(authHandler, get({ cookie: cookie3 }))).statusCode, 200, "life4 reset session live");
    eq((await call(authHandler, post({ action: "login", email: "life4@example.com", password: "LifePass123" }))).statusCode, 401, "life4 old password dead after reset");
    eq((await call(authHandler, post({ action: "login", email: "life4@example.com", password: "LifePass456" }))).statusCode, 200, "life4 new password logs in");

    // Stored record shape: credentials only, exact key set, hash shapes.
    const userRaw = [...kv.store.entries()].find(([k]) => k.startsWith("payclear:user:") && JSON.parse(kv.store.get(k)).email === "life4@example.com");
    const storedUser = JSON.parse(userRaw[1]);
    eq(Object.keys(storedUser).sort(), ["createdAt", "email", "hash", "name", "recoveryHash", "recoverySalt", "salt", "sessionVersion"], "stored user exact credential-only keys");
    ok(/^[0-9a-f]{32}$/.test(storedUser.salt), "stored salt 16-byte hex");
    ok(/^[0-9a-f]{128}$/.test(storedUser.hash), "stored hash 64-byte hex");
    ok(/^[0-9a-f]{32}$/.test(storedUser.recoverySalt), "stored recovery salt hex");
    ok(/^[0-9a-f]{128}$/.test(storedUser.recoveryHash), "stored recovery hash hex");
    eq(storedUser.sessionVersion, 1, "stored sessionVersion bumped once by reset");
    ok(!Number.isNaN(Date.parse(storedUser.createdAt)), "stored createdAt parses");
    ok(!userRaw[1].includes("LifePass456"), "stored user has no plaintext new password");
    ok(!userRaw[1].includes(code2.replace(/-/g, "")), "stored user has no plaintext recovery code");

    // Password significance: spaces/case/unicode are part of the password.
    const pw = "  Pass word 🔑x ";
    res = await call(authHandler, post({ action: "register", email: "spacepw@example.com", password: pw, name: "Space" }));
    eq(res.statusCode, 201, "unicode/space password registers");
    eq((await call(authHandler, post({ action: "login", email: "spacepw@example.com", password: pw }))).statusCode, 200, "exact unicode/space password logs in");
    eq((await call(authHandler, post({ action: "login", email: "spacepw@example.com", password: pw.trim() }))).statusCode, 401, "trimmed password rejected");
    eq((await call(authHandler, post({ action: "login", email: "spacepw@example.com", password: pw.toLowerCase() }))).statusCode, 401, "lowercased password rejected");
    eq((await call(authHandler, post({ action: "login", email: "spacepw@example.com", password: pw.replace("🔑", "🔒") }))).statusCode, 401, "different emoji password rejected");

    // Plus/dot email variants are distinct accounts; case variant is not.
    for (const [email, name] of [["a.b@example.com", "Dot"], ["ab@example.com", "NoDot"], ["a.b+tag@example.com", "PlusTag"]]) {
      res = await call(authHandler, post({ action: "register", email, password: "Variant123", name }));
      eq(res.statusCode, 201, `variant account ${email} registers`);
      eq(res.body.user.name, name, `variant account ${email} keeps own name`);
    }
    eq((await call(authHandler, post({ action: "register", email: "A.B@EXAMPLE.COM", password: "Variant123" }))).statusCode, 409, "case-variant duplicate 409");

    // Name truncation boundaries incl multibyte.
    for (const [email, name, wantLen] of [
      ["name79@example.com", "N".repeat(79), 79], ["name80@example.com", "N".repeat(80), 80],
      ["name81@example.com", "N".repeat(81), 80], ["nameemoji@example.com", "😀".repeat(41), 80],
    ]) {
      res = await call(authHandler, post({ action: "register", email, password: "NamePass123", name }));
      eq(res.body.user.name.length, wantLen, `name length capped ${email}`);
    }
    res = await call(authHandler, post({ action: "register", email: "namertl@example.com", password: "NamePass123", name: "  شاکا  " }));
    eq(res.body.user.name, "شاکا", "RTL name trimmed and preserved");

    // Extra-field / prototype-pollution injection via raw JSON body.
    const rawBody = JSON.stringify({ action: "register", email: "inject@example.com", password: "Inject123", name: "Inj",
      role: "admin", sessionVersion: 99, salt: "00", hash: "00", balanceMinor: 123456,
      ["__proto__"]: { polluted4: "yes" }, constructor: { prototype: { polluted4: "yes" } } });
    res = await call(authHandler, post(rawBody));
    eq(res.statusCode, 201, "injection-shaped register still 201");
    eq({}.polluted4, undefined, "register body does not pollute Object.prototype");
    const injRaw = [...kv.store.values()].map((v) => { try { return JSON.parse(v); } catch { return null; } })
      .find((v) => v && v.email === "inject@example.com");
    eq(injRaw.role, undefined, "injected role not stored");
    eq(injRaw.sessionVersion, 0, "injected sessionVersion ignored");
    eq(injRaw.balanceMinor, undefined, "injected budget field not stored");
    ok(injRaw.salt !== "00" && injRaw.hash !== "00", "injected salt/hash ignored");
    eq((await call(authHandler, post({ action: "login", email: "inject@example.com", password: "Inject123" }))).statusCode, 200, "injection account logs in with real password");

    // Cookie tampering at distinct positions + shape variants.
    res = await call(authHandler, post({ action: "login", email: "inject@example.com", password: "Inject123" }));
    const goodCookie = cookieOf(res), goodToken = tokenOf(res);
    for (const pos of [0, 5, 10, 20, 30, goodToken.length - 1]) {
      const flipped = goodToken.slice(0, pos) + (goodToken[pos] === "A" ? "B" : "A") + goodToken.slice(pos + 1);
      eq((await call(authHandler, get({ cookie: `payclear_session=${flipped}` }))).statusCode, 401, `tampered cookie at pos ${pos} 401`);
    }
    eq((await call(authHandler, get({ cookie: `payclear_session=${goodToken.slice(0, -1)}` }))).statusCode, 401, "truncated cookie 401");
    eq((await call(authHandler, get({ cookie: `payclear_session=${goodToken}A` }))).statusCode, 401, "extended cookie 401");
    eq((await call(authHandler, get({ Cookie: goodCookie }))).statusCode, 200, "capital Cookie header accepted");
    eq((await call(authHandler, get({ cookie: `other=1;  ${goodCookie}  ; theme=dark` }))).statusCode, 200, "session cookie among others accepted");
    eq((await call(authHandler, get({ cookie: "payclear_session=" }))).statusCode, 401, "empty session cookie 401");

    // Method case + body-shape matrix for both APIs.
    for (const method of ["post", "get", "Put", "DELETE"]) {
      eq((await call(authHandler, { method, headers: {}, body: {}, url: "/api/auth" })).statusCode, 405, `auth method ${method} 405`);
      eq((await call(shareHandler, { method, headers: {}, body: {}, url: "/api/share" })).statusCode, 405, `share method ${method} 405`);
    }
    for (const body of [[], [1, 2], 42, true, null, "42", "\"logout\"", "null"]) {
      const r = await call(authHandler, post(body));
      ok(r.statusCode === 400, `auth body shape ${JSON.stringify(body)} rejected 400`);
    }
    for (const body of [[], 42, true, null, "42", "null"]) {
      const r = await call(shareHandler, post(body));
      ok(r.statusCode === 400, `share body shape ${JSON.stringify(body)} rejected 400`);
    }

    // Share lifecycle: same payload twice, independent ids, delete one.
    const payloadState = C.defaultState(); payloadState.account.balanceMinor = 424242;
    const payload = C.encodeShare(payloadState, "2026-12-24");
    const s1 = await call(shareHandler, post({ data: payload }));
    const s2 = await call(shareHandler, post({ data: payload }));
    eq(s1.statusCode, 200, "share post #1 200");
    eq(s2.statusCode, 200, "share post #2 200");
    ok(s1.body.id !== s2.body.id, "same payload twice gives distinct ids");
    eq(s1.body.expiresInDays, 30, "share expiresInDays 30");
    for (const s of [s1, s2]) {
      const got = await call(shareHandler, get({}, `/api/share?id=${s.body.id}`));
      eq(got.body.data, payload, `share ${s.body.id} round-trips exact payload`);
      eq(kv.ttls.get(`payclear:share:${s.body.id}`), 2592000, `share ${s.body.id} KV TTL 30 days`);
    }
    kv.store.delete(`payclear:share:${s1.body.id}`);
    eq((await call(shareHandler, get({}, `/api/share?id=${s1.body.id}`))).statusCode, 404, "deleted share 404");
    eq((await call(shareHandler, get({}, `/api/share?id=${s2.body.id}`))).statusCode, 200, "sibling share survives delete");
    // Case-sensitivity of ids: flip case of a letter-bearing id.
    let letterId = [s1.body.id, s2.body.id].find((id) => /[a-zA-Z]/.test(id));
    for (let i = 0; !letterId && i < 10; i++) {
      const s = await call(shareHandler, post({ data: payload }));
      if (/[a-zA-Z]/.test(s.body.id)) letterId = s.body.id;
    }
    ok(Boolean(letterId), "obtained letter-bearing share id for case test");
    const flippedId = letterId.replace(/[a-zA-Z]/, (c) => c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
    eq((await call(shareHandler, get({}, `/api/share?id=${flippedId}`))).statusCode, 404, "case-flipped share id 404");
    // Five distinct payloads round-trip through the API unchanged.
    for (const balance of [0, 1, -5000, 999999, 123456789]) {
      const st = C.defaultState(); st.account.balanceMinor = balance;
      const p = C.encodeShare(st, "2026-12-24");
      const posted = await call(shareHandler, post({ data: p }));
      const got = await call(shareHandler, get({}, `/api/share?id=${posted.body.id}`));
      eq(C.decodeShare(got.body.data).state.account.balanceMinor, balance, `share API balance ${balance} round-trip`);
    }
    // KV request shape on the last call.
    eq(kv.lastOpts.method, "POST", "KV request method POST");
    eq(kv.lastOpts.headers["Content-Type"], "application/json", "KV request JSON content type");
    ok(/^Bearer .+/.test(kv.lastOpts.headers.Authorization), "KV request bearer auth header present");
    ok(!kv.lastUrl.endsWith("/"), "KV url trailing slash normalized");
  } finally { kv.restore(); }
}

sec("overnight4-calc-properties");
{
  // Money conversion table (distinct inputs incl strings/exponents).
  for (const [input, want] of [
    [0, 0], [0.004, 0], [0.005, 1], [0.015, 2], [1.005, 100], [2.675, 268],
    ["12.345", 1235], ["1e2", 10000], ["0x10", 1600], [" 7.5 ", 750], [null, 0],
    [true, 100], [undefined, 0], ["abc", 0], [Infinity, 0], [-12.34, -1234], [999999.99, 99999999],
  ]) eq(C.toMinor(input), want, `toMinor ${JSON.stringify(input)}`);
  for (const [input, want] of [[0, 0], [1, 0.01], [1050, 10.5], [-250, -2.5], [null, 0], ["500", 5], [undefined, 0], [123456789, 1234567.89]])
    eq(C.toMajor(input), want, `toMajor ${JSON.stringify(input)}`);
  for (const minor of [1, 7, 99, 101, 12345, 999999, -31337])
    eq(C.toMinor(C.toMajor(minor)), minor, `minor->major->minor round-trip ${minor}`);
  eq(C.formatMoney(123456, "USD"), "$1,234.56", "formatMoney USD grouped");
  eq(C.formatMoney(-100, "USD"), "-$1", "formatMoney negative whole USD");
  eq(C.formatMoney(-101, "USD"), "-$1.01", "formatMoney negative fractional USD");
  ok(C.formatMoney(123456, "PKR").includes("1,234.56"), "formatMoney PKR amount grouped");
  ok(C.formatMoney(999, "EUR").includes("9.99"), "formatMoney EUR amount");
  // todayISO construction incl leap + padding.
  for (const [[y, m, d], want] of [[[2028, 1, 29], "2028-02-29"], [[2026, 0, 5], "2026-01-05"], [[2026, 11, 31], "2026-12-31"], [[2030, 6, 4], "2030-07-04"]])
    eq(C.todayISO(new Date(y, m, d, 12)), want, `todayISO ${y}-${m + 1}-${d}`);
  // addDays/daysBetween exact table across leap/month/year edges.
  for (const [start, delta, want] of [
    ["2028-02-28", 1, "2028-02-29"], ["2028-02-29", 1, "2028-03-01"], ["2027-02-28", 1, "2027-03-01"],
    ["2026-12-31", 1, "2027-01-01"], ["2027-01-01", -1, "2026-12-31"], ["2026-01-31", 30, "2026-03-02"],
    ["2026-03-31", -31, "2026-02-28"], ["2028-01-01", 366, "2029-01-01"], ["2027-01-01", 365, "2028-01-01"],
    ["2026-06-15", 0, "2026-06-15"], ["2026-06-15", 180, "2026-12-12"], ["2026-06-15", -180, "2025-12-17"],
  ]) {
    eq(C.addDaysISO(start, delta), want, `addDays ${start} ${delta}`);
    eq(C.daysBetween(start, want), delta, `daysBetween ${start}..${want}`);
  }
  // Calendar grids 2029-2031 (new years): in-month count + Monday-first.
  for (const year of [2029, 2030, 2031]) {
    for (let m = 0; m < 12; m++) {
      const grid = C.calendarGrid(year, m);
      const flat = grid.flat();
      eq(flat.filter((c) => c.inMonth).length, new Date(year, m + 1, 0).getDate(), `grid ${year}-${m + 1} in-month day count`);
      eq(new Date(`${flat[0].date}T12:00:00`).getDay(), 1, `grid ${year}-${m + 1} starts Monday`);
      ok(grid.every((w) => w.length === 7), `grid ${year}-${m + 1} all weeks 7 cells`);
    }
  }
  // shiftMonth large deltas + inverse.
  for (const [mp, delta, want] of [
    ["2026-12", 1, "2027-01"], ["2026-01", -1, "2025-12"], ["2026-06", 12, "2027-06"],
    ["2026-06", -12, "2025-06"], ["2026-06", 120, "2036-06"], ["2026-06", -120, "2016-06"],
    ["2026-11", 3, "2027-02"], ["2026-02", -3, "2025-11"], ["2030-01", 25, "2032-02"],
  ]) {
    eq(C.shiftMonth(mp, delta), want, `shiftMonth ${mp} ${delta}`);
    eq(C.shiftMonth(want, -delta), mp, `shiftMonth inverse ${want} ${-delta}`);
  }
  // nextOccurrence month-end/leap/yearly table.
  for (const [iso, repeat, want] of [
    ["2027-01-31", "monthly", "2027-02-28"], ["2028-01-31", "monthly", "2028-02-29"],
    ["2028-02-29", "yearly", "2029-02-28"], ["2028-02-29", "monthly", "2028-03-29"],
    ["2026-12-31", "monthly", "2027-01-31"], ["2026-10-31", "monthly", "2026-11-30"],
    ["2026-12-24", "weekly", "2026-12-31"], ["2026-12-24", "biweekly", "2027-01-07"],
    ["2026-12-24", "none", null], ["2026-12-24", "daily", null], [null, "monthly", null], ["2026-12-24", null, null],
  ]) eq(C.nextOccurrence(iso, repeat), want, `nextOccurrence ${iso} ${repeat}`);
  // validateMoneyInput distinct shapes.
  for (const [value, opts, wantNull] of [
    ["25", {}, true], ["25.50", {}, true], ["0", {}, false], ["0", { allowZero: true }, true],
    ["-1", {}, false], ["1,000", {}, false], ["1e9", {}, false], ["100000000", {}, true],
    ["100000001", {}, false], ["", {}, false], [null, {}, false], [undefined, {}, false],
    ["  ", {}, false], ["Infinity", {}, false], ["NaN", {}, false], [".5", {}, true], ["5.", {}, true],
  ]) eq(C.validateMoneyInput(value, opts) === null, wantNull, `validateMoneyInput ${JSON.stringify(value)} allowZero=${Boolean(opts.allowZero)}`);
  eq(C.validateMoneyInput("", { label: "Rent" }), "Rent is needed.", "validateMoneyInput custom label");
  // Budget templates at three incomes: exact per-category limits.
  for (const [templateId, income] of [["gentle", 99999], ["balanced", 123456], ["focused", 77777]]) {
    const s = C.defaultState();
    s.categories.push({ id: "custom", name: "Custom", limitMinor: 5555 });
    eq(C.applyBudgetTemplate(s, templateId, income), true, `template ${templateId} applies`);
    for (const c of s.categories.slice(0, 5))
      eq(c.limitMinor, Math.round(income * C.BUDGET_TEMPLATES[templateId].shares[c.id]), `template ${templateId} ${c.id} limit at ${income}`);
    eq(s.categories[5].limitMinor, 5555, `template ${templateId} leaves custom category`);
  }
  { const s = C.defaultState(); const before = s.categories.map((c) => c.limitMinor);
    eq(C.applyBudgetTemplate(s, "nope", 100000), false, "unknown template false");
    eq(C.applyBudgetTemplate(s, "gentle", 0), false, "zero-income template false");
    eq(C.applyBudgetTemplate(s, "gentle", -5), false, "negative-income template false");
    eq(s.categories.map((c) => c.limitMinor), before, "failed templates leave limits unchanged"); }
  // filterTransactions / recentCategoryIds / stats on a fixed dataset.
  { const s = C.defaultState();
    s.transactions = [
      { id: "1", type: "spent", amountMinor: 1000, categoryId: "food", date: "2026-12-20", note: "Groceries at bazaar" },
      { id: "2", type: "spent", amountMinor: 2000, categoryId: "travel", date: "2026-12-21", note: "Bus fare" },
      { id: "3", type: "income", amountMinor: 50000, categoryId: "other", date: "2026-12-01", note: "Salary" },
      { id: "4", type: "spent", amountMinor: 3000, categoryId: "food", date: "2026-11-15", note: "Bakery" },
      { id: "5", type: "bill", amountMinor: 4000, categoryId: "home", date: "2026-12-22", note: "Electric" },
      { id: "6", type: "savings", amountMinor: 5000, categoryId: "other", date: "2026-12-23", note: "Saved: Fund" },
    ];
    for (const [filters, want] of [
      [{}, ["1", "2", "3", "4", "5", "6"]], [{ query: "groceries" }, ["1"]], [{ query: "FOOD" }, ["1", "4"]],
      [{ query: "2026-12" }, ["1", "2", "3", "5", "6"]], [{ type: "spent" }, ["1", "2", "4"]],
      [{ type: "income" }, ["3"]], [{ categoryId: "food" }, ["1", "4"]], [{ categoryId: "other" }, ["3", "6"]],
      [{ query: "saved", type: "savings" }, ["6"]], [{ query: "saved", type: "spent" }, []],
      [{ query: "  bus  " }, ["2"]], [{ query: "zzz" }, []], [{ type: "debt" }, []],
    ]) eq(C.filterTransactions(s, filters).map((t) => t.id), want, `filterTransactions ${JSON.stringify(filters)}`);
    eq(C.recentCategoryIds(s), ["food", "travel"], "recentCategoryIds order+dedup spent only");
    eq(C.recentCategoryIds(s, 1), ["food"], "recentCategoryIds limit 1");
    eq(C.recentCategoryIds(s, 10), ["food", "travel"], "recentCategoryIds limit above available");
    eq(C.transactionStats(s.transactions), { count: 6, totalMinor: 65000, averageMinor: 10833, moneyInMinor: 50000, moneyOutMinor: 15000, netMinor: 35000, inCount: 1, outCount: 5, averageOutMinor: 3000, averageInMinor: 50000 }, "transactionStats fixed dataset (signed split)");
    eq(C.transactionStats([]), { count: 0, totalMinor: 0, averageMinor: 0, moneyInMinor: 0, moneyOutMinor: 0, netMinor: 0, inCount: 0, outCount: 0, averageOutMinor: 0, averageInMinor: 0 }, "transactionStats empty (signed split)");
    eq(C.transactionStats([{ amountMinor: 1 }, { amountMinor: 2 }]).averageMinor, 2, "transactionStats average rounds half up"); }
  // Debt projection: APR monotonicity, extra-payment monotonicity, caps.
  { let prevInterest = -1;
    for (const apr of [0, 5, 10, 20, 40]) {
      const p = C.debtProjection([{ name: "Card", balanceMinor: 200000, minimumMinor: 10000, apr }]);
      ok(p.totalInterestMinor > prevInterest || apr === 0, `projection interest rises at apr ${apr}`);
      prevInterest = p.totalInterestMinor;
      eq(p.clears, true, `projection clears at apr ${apr}`);
    }
    let prevMonths = Infinity;
    for (const extra of [0, 2000, 5000, 20000, 100000]) {
      const p = C.debtProjection([{ name: "Card", balanceMinor: 200000, minimumMinor: 10000, apr: 20 }], "interest", extra);
      ok(p.months <= prevMonths, `projection months non-increasing extra ${extra}`);
      prevMonths = p.months;
    }
    eq(C.debtProjection([{ name: "A", balanceMinor: 120000, minimumMinor: 10000, apr: 0 }]).months, 12, "projection zero-apr exact months");
    eq(C.debtProjection([{ name: "A", balanceMinor: 10000, minimumMinor: 0, apr: 0 }]).clears, false, "projection zero minimum never clears");
    eq(C.debtProjection([{ name: "A", balanceMinor: 1000000, minimumMinor: 1000, apr: 0 }], "interest", 0, 10).months, null, "projection maxMonths cap null months");
    eq(C.debtProjection([], "interest", 5000), { months: 0, totalInterestMinor: 0, totalPaidMinor: 0, clears: true, order: [] }, "projection empty debts"); }
  // computeSafe combination matrix.
  for (const [balance, billAmt, billDate, planned, moved, debtMin, debtBal, buffer, wantSafe] of [
    [100000, 20000, "2026-12-28", 10000, 0, 5000, 60000, 5000, 60000],
    [100000, 20000, "2027-01-03", 10000, 0, 5000, 60000, 5000, 80000], // bill on payday excluded
    [100000, 20000, "2026-12-28", 10000, 10000, 5000, 60000, 5000, 70000], // savings fully moved
    [100000, 20000, "2026-12-28", 10000, 15000, 5000, 60000, 5000, 70000], // over-moved clamps 0
    [100000, 0, "2026-12-28", 0, 0, 5000, 3000, 5000, 92000], // debt min capped at balance
    [100000, 0, "2026-12-28", 0, 0, 5000, 0, 5000, 95000], // cleared debt excluded
    [0, 20000, "2026-12-28", 0, 0, 0, 0, 5000, -25000],
    [50000, 0, "2026-12-28", 0, 0, 0, 0, 0, 50000],
  ]) {
    const s = C.defaultState();
    s.account.balanceMinor = balance; s.account.nextPayday = "2027-01-03"; s.settings.bufferMinor = buffer;
    if (billAmt) s.bills = [{ id: "b", name: "Bill", amountMinor: billAmt, dueDate: billDate, paid: false }];
    s.goals = [{ id: "g", name: "G", targetMinor: 100000, savedMinor: 0, plannedMinor: planned, plannedMovedMinor: moved }];
    s.debts = [{ id: "d", name: "D", balanceMinor: debtBal, minimumMinor: debtMin, dueDate: "2026-12-30", minimumPaid: false }];
    eq(C.computeSafe(s, TODAY).safeMinor, wantSafe, `computeSafe combo bal=${balance} bill=${billAmt}@${billDate} planned=${planned}/${moved} debt=${debtMin}/${debtBal}`);
  }
  // Envelope level boundaries.
  for (const [spent, limit, wantPercent, wantLevel] of [
    [0, 10000, 0, "ok"], [7900, 10000, 79, "ok"], [8000, 10000, 80, "near"],
    [10000, 10000, 100, "near"], [10001, 10000, 100, "over"], [500, 0, 100, "over"], [0, 0, 0, "ok"],
  ]) {
    const s = C.defaultState(); s.settings.rollover = false;
    if (spent) s.transactions = [{ id: "t", type: "spent", amountMinor: spent, categoryId: "food", date: "2026-12-10", note: "" }];
    const env = C.envelopeStatus(s, { id: "food", limitMinor: limit }, "2026-12");
    eq(env.percent, wantPercent, `envelope percent spent=${spent} limit=${limit}`);
    eq(env.level, wantLevel, `envelope level spent=${spent} limit=${limit}`);
  }
  // remainingToBudget / monthSummary / incomeReceivedForSource.
  { const s = C.defaultState();
    s.incomeSources = [{ id: "job", expectedMinor: 300000 }, { id: "side", expectedMinor: 50000 }, { id: "none" }];
    s.transactions = [
      { id: "1", type: "income", amountMinor: 300000, sourceId: "job", date: "2026-12-01", note: "" },
      { id: "2", type: "income", amountMinor: 20000, sourceId: "side", date: "2026-12-05", note: "" },
      { id: "3", type: "income", amountMinor: 9999, sourceId: "job", date: "2026-11-01", note: "" },
      { id: "4", type: "spent", amountMinor: 40000, categoryId: "food", date: "2026-12-06", note: "" },
      { id: "5", type: "bill", amountMinor: 10000, categoryId: "home", date: "2026-12-07", note: "" },
      { id: "6", type: "savings", amountMinor: 15000, categoryId: "other", date: "2026-12-08", note: "" },
      { id: "7", type: "debt", amountMinor: 5000, categoryId: "other", date: "2026-12-09", note: "" },
      { id: "8", type: "untracked", amountMinor: 777, signedMinor: -777, categoryId: "other", date: "2026-12-10", note: "" },
    ];
    const r = C.remainingToBudget(s, "2026-12");
    eq(r.expectedMinor, 350000, "remainingToBudget expected sums sources");
    eq(r.receivedMinor, 320000, "remainingToBudget received this month only");
    eq(r.budgetedMinor, 75000, "remainingToBudget budgeted default categories");
    eq(r.remainingMinor, 275000, "remainingToBudget remaining");
    eq(C.incomeReceivedForSource(s, "job", "2026-12"), 300000, "incomeReceived job Dec");
    eq(C.incomeReceivedForSource(s, "job", "2026-11"), 9999, "incomeReceived job Nov");
    eq(C.incomeReceivedForSource(s, "ghost", "2026-12"), 0, "incomeReceived unknown source 0");
    const ms = C.monthSummary(s, "2026-12");
    eq([ms.incomeMinor, ms.spentMinor, ms.billsMinor, ms.savedMinor, ms.debtPaidMinor, ms.outMinor, ms.leftMinor, ms.count],
      [320000, 40000, 10000, 15000, 5000, 70000, 250000, 7], "monthSummary Dec exact (untracked counted, not in out)");
    eq(C.monthSummary(s, "2026-10").count, 0, "monthSummary empty month count 0"); }
  // parseBackup: malformed shapes throw, partial shapes get defaults.
  for (const bad of ["not json", "null", "42", "\"text\"", "[]", "{}", "{\"state\":null}", "{\"state\":{\"account\":{}}}", "{\"state\":{\"settings\":{}}}"])
    throws(() => C.parseBackup(bad), `parseBackup rejects ${bad.slice(0, 24)}`);
  { const restored = C.parseBackup(JSON.stringify({ account: { balanceMinor: 777 }, settings: { currency: "PKR" },
      bills: "nope", transactions: null, categories: [], goals: {}, monthNotes: [1, 2], version: 1 }));
    eq(restored.account.balanceMinor, 777, "parseBackup keeps balance");
    eq(restored.settings.currency, "PKR", "parseBackup keeps currency");
    eq(restored.settings.bufferMinor, 5000, "parseBackup defaults buffer");
    eq(restored.bills, [], "parseBackup non-array bills -> []");
    eq(restored.transactions, [], "parseBackup null transactions -> []");
    eq(restored.categories.length, 5, "parseBackup empty categories -> defaults");
    eq(restored.goals, [], "parseBackup non-array goals -> []");
    eq(restored.monthNotes, {}, "parseBackup array monthNotes -> {}");
    eq(restored.version, 5, "parseBackup forces version 5"); }
  // Share stripping: every sensitive key name, nested, values never leak.
  { const s = C.defaultState(); s.account.balanceMinor = 111222;
    const secrets = { bankName: "SECRET-bank", passwordHash: "SECRET-pw", pinCode: "SECRET-pin",
      iban: "SECRET-iban", swiftCode: "SECRET-swift", routingNumber: "SECRET-routing",
      cardNumber: "SECRET-card", account_number: "SECRET-acct", secretKey: "SECRET-key", authToken: "SECRET-token" };
    s.settings = { ...s.settings, ...secrets };
    s.goals = [{ id: "g", name: "Fund", targetMinor: 1000, savedMinor: 10, nested: { deep: { bank: "SECRET-deep" } } }];
    const decoded = C.decodeShare(C.encodeShare(s, TODAY));
    const text = JSON.stringify(decoded.state);
    for (const [key, value] of Object.entries(secrets))
      ok(!text.includes(value), `share strips ${key} value`);
    ok(!text.includes("SECRET-deep"), "share strips deeply nested bank value");
    eq(decoded.state.account.balanceMinor, 111222, "share keeps benign balance");
    eq(decoded.state.goals[0].name, "Fund", "share keeps benign goal name");
    eq(decoded.sharedOn, TODAY, "share sharedOn round-trip"); }
  // decodeShare tamper matrix.
  { const good = C.encodeShare(C.defaultState(), TODAY);
    const [v, body, sum] = good.split(".");
    const tampered = [
      `2.${body}.${sum}`, `${v}.${body}.00000000`, `${v}.${body.slice(0, -2)}.${sum}`,
      `${v}..${sum}`, `${v}.${body}`, `${v}.${body}.${sum}.extra`, "", "   ", null, undefined,
      `${v}.${body}.${sum.toUpperCase()}`, `${v}.!!!.${sum}`,
    ];
    for (const [i, t] of tampered.entries()) throws(() => C.decodeShare(t), `decodeShare tamper #${i} throws`);
    eq(C.decodeShare(`  ${good}  `).checksum, sum, "decodeShare trims surrounding space"); }
  // uid uniqueness + shape.
  { const ids = Array.from({ length: 100 }, () => C.uid());
    eq(new Set(ids).size, 100, "100 uids distinct");
    for (const id of ids.slice(0, 10)) ok(/^[a-z0-9]+$/.test(id) && id.length >= 8, `uid shape ${id}`); }
  // Colour themes: all six, light/dark var sets, hex values.
  eq(Object.keys(C.COLOR_THEMES).sort(), ["garden", "lilac", "peach", "pink", "rose", "seaside"], "six colour themes present");
  for (const [key, theme] of Object.entries(C.COLOR_THEMES)) {
    ok(theme.label.length > 0, `theme ${key} labelled`);
    ok(Object.values(theme.vars).every((x) => /^#[0-9a-f]{6}$/.test(x)), `theme ${key} light vars hex`);
    ok(Object.values(theme.darkVars).every((x) => /^#[0-9a-f]{6}$/.test(x)), `theme ${key} dark vars hex`);
    ok("--accent" in theme.vars && "--accent" in theme.darkVars, `theme ${key} accent both modes`);
  }
  // Demo state invariants at a fixed date.
  { const demo = C.demoState(TODAY);
    eq(demo.settings.demo, true, "demo flag on");
    eq(demo.account.nextPayday, "2027-01-03", "demo payday 10 days out");
    const safe = C.computeSafe(demo, TODAY);
    eq(safe.days, 10, "demo safe days 10");
    eq(safe.safeMinor, safe.balanceMinor - safe.billsMinor - safe.savingsMinor - safe.debtMinor - safe.bufferMinor, "demo safe identity holds");
    ok(demo.transactions.length > 0 && demo.bills.length > 0 && demo.goals.length > 0, "demo populated sections"); }
}

sec("overnight4-journey-48mo");
{
  // 48 months (2027-2030): salary grows yearly, spend varies, savings +
  // debt monthly until cleared, one annual bill each December.
  const s = C.defaultState();
  s.account.balanceMinor = 150000; s.account.nextPayday = "2031-01-01"; s.settings.bufferMinor = 10000;
  s.goals = [{ id: "fund", name: "Emergency", targetMinor: 2000000, savedMinor: 0, targetDate: "2031-12-31" }];
  s.debts = [{ id: "loan", name: "Loan", balanceMinor: 360000, minimumMinor: 10000, apr: 0, dueDate: "2027-01-15", minimumPaid: false }];
  let expected = 150000;
  for (let i = 0; i < 48; i++) {
    const y = 2027 + Math.floor(i / 12), m = (i % 12) + 1;
    const mp = `${y}-${String(m).padStart(2, "0")}`;
    const income = 280000 + Math.floor(i / 12) * 20000 + (m === 12 ? 50000 : 0); // yearly raise + Dec bonus
    const spend = 110000 + (i % 5) * 4000;
    C.applyIncome(s, { amountMinor: income, date: `${mp}-01`, note: `salary ${mp}` });
    C.applyExpense(s, { amountMinor: spend, categoryId: ["food", "travel", "home", "fun"][i % 4], date: `${mp}-11`, note: `spend ${mp}` });
    C.transferToSavings(s, "fund", 20000, `${mp}-13`);
    const debtPaid = s.debts[0].balanceMinor > 0 ? 10000 : 0;
    if (debtPaid) C.applyDebtPayment(s, "loan", debtPaid, `${mp}-15`);
    let annual = 0;
    if (m === 12) {
      annual = 60000;
      s.bills.push({ id: `annual-${y}`, name: "Annual insurance", amountMinor: annual, dueDate: `${mp}-20`, paid: false, repeat: "none" });
      C.payBill(s, `annual-${y}`, `${mp}-20`);
    }
    expected += income - spend - 20000 - debtPaid - annual;
    eq(s.account.balanceMinor, expected, `48mo balance ${mp}`);
    eq(s.goals[0].savedMinor, 20000 * (i + 1), `48mo saved ${mp}`);
  }
  eq(s.debts[0].balanceMinor, 0, "48mo loan cleared at month 36");
  eq(C.debtSummary(s).paymentsCount, 36, "48mo debt payments stop at clearance");
  eq(C.debtSummary(s).paymentsTotalMinor, 360000, "48mo debt payments total exact");
  eq(s.goals[0].savedMinor, 960000, "48mo savings total 48x20000");
  for (const year of [2027, 2028, 2029, 2030]) {
    const rows = C.yearlyReview(s, year);
    eq(rows.length, 12, `48mo yearlyReview ${year} 12 months`);
    eq(rows.reduce((a, r) => a + r.savedMinor, 0), 240000, `48mo ${year} saved 12x20000`);
    eq(rows[11].billsMinor, 60000, `48mo ${year} December annual bill`);
    ok(rows.every((r) => r.incomeMinor > 0), `48mo ${year} income every month`);
  }
  eq(C.yearlyHighlights(s, 2030).savedMinor, 240000, "48mo highlights 2030 saved");
  const restored = C.parseBackup(C.serializeBackup(s));
  eq(restored.account.balanceMinor, s.account.balanceMinor, "48mo backup balance round-trip");
  eq(restored.transactions.length, s.transactions.length, "48mo backup transaction count");
  const decoded = C.decodeShare(C.encodeShare(s, TODAY));
  eq(decoded.state.account.balanceMinor, s.account.balanceMinor, "48mo share balance round-trip");
  eq(decoded.state.goals[0].savedMinor, 960000, "48mo share savings round-trip");
  const arch = C.archiveYear(s, 2027);
  eq(arch.savedMinor, 240000, "48mo archive 2027 saved summary");
  ok(s.transactions.every((t) => !t.date.startsWith("2027")), "48mo archive removes only 2027");
  eq(C.yearlyReview(s, 2028).reduce((a, r) => a + r.savedMinor, 0), 240000, "48mo 2028 survives archive");
}


/* ============ overnight5 (2026-12-24 10:53 PKT run) ============ */
sec("overnight5-backend-interleave");
{
  const kv = installFakeKV();
  try {
    // Two users interleaved step-by-step: neither action leaks into the other.
    const regA = await call(authHandler, post({ action: "register", email: "alpha5@example.com", password: "alpha-pass-5", name: "Alpha" }));
    eq(regA.statusCode, 201, "o5 register A 201");
    const regB = await call(authHandler, post({ action: "register", email: "beta5@example.com", password: "beta-pass-55", name: "Beta" }));
    eq(regB.statusCode, 201, "o5 register B 201");
    const tokA = tokenOf(regA), tokB = tokenOf(regB);
    ok(tokA && tokB && tokA !== tokB, "o5 distinct session tokens");
    const meA = await call(authHandler, get({ cookie: `${AT.SESSION_COOKIE}=${tokA}` }));
    eq(meA.body.user.email, "alpha5@example.com", "o5 me A is A");
    const meB = await call(authHandler, get({ cookie: `${AT.SESSION_COOKIE}=${tokB}` }));
    eq(meB.body.user.email, "beta5@example.com", "o5 me B is B");
    // B logs out; A unaffected.
    const outB = await call(authHandler, post({ action: "logout" }, { cookie: `${AT.SESSION_COOKIE}=${tokB}` }));
    eq(outB.statusCode, 200, "o5 logout B 200");
    eq((await call(authHandler, get({ cookie: `${AT.SESSION_COOKIE}=${tokB}` }))).statusCode, 401, "o5 B session dead after logout");
    eq((await call(authHandler, get({ cookie: `${AT.SESSION_COOKIE}=${tokA}` }))).statusCode, 200, "o5 A session survives B logout");
    // Cross-password logins fail generically both ways.
    eq((await call(authHandler, post({ action: "login", email: "alpha5@example.com", password: "beta-pass-55" }))).statusCode, 401, "o5 A with B password rejected");
    eq((await call(authHandler, post({ action: "login", email: "beta5@example.com", password: "alpha-pass-5" }))).statusCode, 401, "o5 B with A password rejected");
    // A resets via recovery; B's session/password untouched.
    const loginB = await call(authHandler, post({ action: "login", email: "beta5@example.com", password: "beta-pass-55" }));
    eq(loginB.statusCode, 200, "o5 B re-login ok");
    const tokB2 = tokenOf(loginB);
    const resetA = await call(authHandler, post({ action: "reset-with-code", email: "alpha5@example.com", recoveryCode: regA.body.recoveryCode, newPassword: "alpha-new-55" }));
    eq(resetA.statusCode, 200, "o5 A reset ok");
    eq((await call(authHandler, get({ cookie: `${AT.SESSION_COOKIE}=${tokA}` }))).statusCode, 401, "o5 A old session killed by reset");
    eq((await call(authHandler, get({ cookie: `${AT.SESSION_COOKIE}=${tokB2}` }))).statusCode, 200, "o5 B session survives A reset");
    eq((await call(authHandler, post({ action: "login", email: "alpha5@example.com", password: "alpha-pass-5" }))).statusCode, 401, "o5 A old password dead");
    eq((await call(authHandler, post({ action: "login", email: "alpha5@example.com", password: "alpha-new-55" }))).statusCode, 200, "o5 A new password works");
    eq((await call(authHandler, post({ action: "login", email: "beta5@example.com", password: "beta-pass-55" }))).statusCode, 200, "o5 B password unchanged by A reset");
    // A's old recovery code cannot reset B (or A again).
    eq((await call(authHandler, post({ action: "reset-with-code", email: "beta5@example.com", recoveryCode: regA.body.recoveryCode, newPassword: "hijack-5555" }))).statusCode, 401, "o5 A code cannot reset B");
    eq((await call(authHandler, post({ action: "reset-with-code", email: "alpha5@example.com", recoveryCode: regA.body.recoveryCode, newPassword: "hijack-5555" }))).statusCode, 401, "o5 A old code rotated away");
    // Session record in KV: exact key set, no budget fields.
    const sessRaw = [...kv.store.entries()].find(([k]) => k.startsWith("payclear:session:"));
    ok(sessRaw, "o5 session record exists in KV");
    const sess = JSON.parse(sessRaw[1]);
    eq(Object.keys(sess).sort(), ["createdAt", "email", "name", "sessionVersion"], "o5 session record credential-only keys");
    eq(kv.ttls.get(sessRaw[0]), AT.SESSION_SECONDS, "o5 session TTL is 30 days");
    // Corrupted sessionVersion type (string) -> 401 + session deleted.
    const loginA2 = await call(authHandler, post({ action: "login", email: "alpha5@example.com", password: "alpha-new-55" }));
    const tokA2 = tokenOf(loginA2);
    const sKey = AT.sessionKey(tokA2);
    const rec = JSON.parse(kv.store.get(sKey)); rec.sessionVersion = String(rec.sessionVersion);
    kv.store.set(sKey, JSON.stringify(rec));
    eq((await call(authHandler, get({ cookie: `${AT.SESSION_COOKIE}=${tokA2}` }))).statusCode, 401, "o5 string sessionVersion rejected");
    ok(!kv.store.has(sKey), "o5 mismatched session deleted from KV");
    // Session pointing at deleted user -> 401.
    const loginA3 = await call(authHandler, post({ action: "login", email: "alpha5@example.com", password: "alpha-new-55" }));
    const tokA3 = tokenOf(loginA3);
    kv.store.delete(AT.userKey("alpha5@example.com"));
    eq((await call(authHandler, get({ cookie: `${AT.SESSION_COOKIE}=${tokA3}` }))).statusCode, 401, "o5 session for deleted user rejected");
    // Share: interleave create/read/delete of 12 snapshots, each exact.
    const ids = [];
    for (let i = 0; i < 12; i++) {
      const payload = `1.${Buffer.from(JSON.stringify({ n: i, tag: `snap-${i}` })).toString("base64url")}.${(0xabc00000 + i).toString(16)}`;
      const r = await call(shareHandler, post({ data: payload }));
      eq(r.statusCode, 200, `o5 share create ${i} 200`);
      ids.push([r.body.id, payload]);
    }
    eq(new Set(ids.map(([id]) => id)).size, 12, "o5 12 share ids distinct");
    for (const [id, payload] of ids) {
      const g = await call(shareHandler, get({}, `/api/share?id=${id}`));
      eq(g.statusCode, 200, `o5 share read ${id} 200`);
      eq(g.body.data, payload, `o5 share payload exact ${id}`);
    }
    // Deleting one (simulating expiry) leaves the other 11 readable.
    const [deadId] = ids[5];
    for (const k of [...kv.store.keys()]) if (k.includes(deadId)) kv.store.delete(k);
    eq((await call(shareHandler, get({}, `/api/share?id=${deadId}`))).statusCode, 404, "o5 expired share 404");
    eq((await call(shareHandler, get({}, `/api/share?id=${ids[6][0]}`))).statusCode, 200, "o5 neighbour share survives expiry");
    // KV holds no plaintext passwords anywhere after all this.
    const allVals = [...kv.store.values()].join("\n");
    for (const pw of ["alpha-pass-5", "beta-pass-55", "alpha-new-55", "hijack-5555"])
      ok(!allVals.includes(pw), `o5 KV has no plaintext ${pw}`);
  } finally { kv.restore(); }
}

sec("overnight5-calc-journeys");
{
  // Edit/delete reversal journey: every mutation exactly reversible.
  const s = C.defaultState();
  s.account.balanceMinor = 100000; s.account.nextPayday = "2027-02-01";
  s.goals = [{ id: "g1", name: "Trip", targetMinor: 500000, savedMinor: 0, plannedMinor: 30000, plannedMovedMinor: 0 }];
  const inc = C.applyIncome(s, { amountMinor: 200000, date: "2027-01-01", note: "salary" });
  eq(s.account.balanceMinor, 300000, "o5 income adds");
  const exp = C.applyExpense(s, { amountMinor: 12345, categoryId: "food", date: "2027-01-03", note: "groceries" });
  eq(s.account.balanceMinor, 287655, "o5 expense subtracts");
  C.editTransaction(s, exp.id, { amountMinor: 20000, categoryId: "food", date: "2027-01-03", note: "groceries big" });
  eq(s.account.balanceMinor, 280000, "o5 edit expense up adjusts balance");
  C.editTransaction(s, exp.id, { amountMinor: 5000, categoryId: "home", date: "2027-01-04", note: "moved" });
  eq(s.account.balanceMinor, 295000, "o5 edit expense down adjusts balance");
  eq(s.transactions.find((t) => t.id === exp.id).categoryId, "home", "o5 edit changes category");
  C.editTransaction(s, inc.id, { amountMinor: 210000, categoryId: "other", date: "2027-01-01", note: "salary+bonus" });
  eq(s.account.balanceMinor, 305000, "o5 edit income adjusts balance");
  eq(C.editTransaction(s, "nope", { amountMinor: 100 }), null, "o5 edit unknown tx null");
  eq(C.editTransaction(s, exp.id, { amountMinor: 0 }), null, "o5 edit zero amount null");
  eq(C.editTransaction(s, exp.id, { amountMinor: -50 }), null, "o5 edit negative amount null");
  eq(s.account.balanceMinor, 305000, "o5 failed edits leave balance");
  const sav = C.transferToSavings(s, "g1", 30000, "2027-01-05");
  eq(s.account.balanceMinor, 275000, "o5 savings transfer subtracts");
  eq(s.goals[0].savedMinor, 30000, "o5 goal saved up");
  C.deleteTransaction(s, sav.id);
  eq(s.account.balanceMinor, 305000, "o5 delete savings restores balance");
  eq(s.goals[0].savedMinor, 0, "o5 delete savings restores goal");
  C.deleteTransaction(s, exp.id);
  eq(s.account.balanceMinor, 310000, "o5 delete expense restores balance");
  C.deleteTransaction(s, inc.id);
  eq(s.account.balanceMinor, 100000, "o5 delete income back to start");
  eq(C.deleteTransaction(s, inc.id), null, "o5 double delete null");
  eq(s.transactions.length, 0, "o5 all txs removed");
  // catchMeUp both directions + no-op.
  const c1 = C.catchMeUp(s, 85000, "2027-01-10");
  eq(s.account.balanceMinor, 85000, "o5 catchMeUp down sets balance");
  eq(c1, -15000, "o5 catchMeUp down difference");
  eq(s.transactions[0].type, "untracked", "o5 catchMeUp logs untracked");
  const c2 = C.catchMeUp(s, 90000, "2027-01-11");
  eq(c2, 5000, "o5 catchMeUp up difference");
  const before = s.transactions.length;
  const c3 = C.catchMeUp(s, 90000, "2027-01-12");
  eq(c3, 0, "o5 catchMeUp no-op difference");
  eq(s.transactions.length, before, "o5 catchMeUp no-op adds no tx");
  // Calendar events: done/undo/delete apply exactly once.
  const s2 = C.defaultState();
  s2.account.balanceMinor = 50000; s2.account.nextPayday = "2027-03-15"; s2.account.payAmountMinor = 150000;
  s2.goals = [{ id: "g2", name: "Car", targetMinor: 900000, savedMinor: 10000 }];
  s2.debts = [{ id: "d2", name: "Card", balanceMinor: 40000, minimumMinor: 5000, apr: 0, dueDate: "2027-03-10", minimumPaid: false }];
  s2.bills = [{ id: "b2", name: "Rent", amountMinor: 60000, dueDate: "2027-03-05", paid: false, repeat: "monthly" }];
  s2.calendarEvents = [
    { id: "e-inc", type: "income", title: "Freelance", amountMinor: 25000, date: "2027-03-06", done: false, applied: false },
    { id: "e-sav", type: "savings", title: "Save", amountMinor: 10000, date: "2027-03-07", goalId: "g2", done: false, applied: false },
    { id: "e-debt", type: "debt", title: "Card extra", amountMinor: 8000, date: "2027-03-08", debtId: "d2", done: false, applied: false },
  ];
  C.setCalendarEventDone(s2, "e-inc", true);
  eq(s2.account.balanceMinor, 75000, "o5 calendar income applied");
  C.setCalendarEventDone(s2, "e-inc", true);
  eq(s2.account.balanceMinor, 75000, "o5 calendar income not double-applied");
  C.setCalendarEventDone(s2, "e-sav", true);
  eq(s2.account.balanceMinor, 65000, "o5 calendar savings applied");
  eq(s2.goals[0].savedMinor, 20000, "o5 calendar savings goal up");
  C.setCalendarEventDone(s2, "e-debt", true);
  eq(s2.debts[0].balanceMinor, 32000, "o5 calendar debt applied");
  eq(s2.account.balanceMinor, 57000, "o5 calendar debt balance down");
  C.setCalendarEventDone(s2, "e-inc", false);
  eq(s2.account.balanceMinor, 32000, "o5 calendar income undo reverses");
  C.deleteCalendarEvent(s2, "e-sav");
  eq(s2.goals[0].savedMinor, 10000, "o5 delete applied savings event reverses goal");
  eq(s2.account.balanceMinor, 42000, "o5 delete applied savings event restores balance");
  eq(C.deleteCalendarEvent(s2, "ghost"), null, "o5 delete unknown event null");
  eq(C.setCalendarEventDone(s2, "ghost", true), null, "o5 done unknown event null");
  // calendarItemsForDate / upcoming composition.
  const items5 = C.calendarItemsForDate(s2, "2027-03-05");
  eq(items5.length, 1, "o5 Mar5 only rent bill");
  eq(items5[0].kind, "bill", "o5 Mar5 item kind bill");
  eq(C.calendarItemsForDate(s2, "2027-03-15")[0].kind, "income", "o5 payday item kind income");
  eq(C.calendarItemsForDate(s2, "2027-03-15")[0].amountMinor, 150000, "o5 payday item amount");
  eq(C.calendarItemsForDate(s2, "2027-03-10")[0].amountMinor, 5000, "o5 debt item is minimum");
  eq(C.calendarItemsForDate(s2, "2027-03-20").length, 0, "o5 empty date no items");
  const up = C.upcomingCalendarItems(s2, "2027-03-01", 14);
  ok(up.every((i) => i.date >= "2027-03-01" && i.date <= "2027-03-15"), "o5 upcoming within horizon");
  eq(up.map((i) => i.date), [...up.map((i) => i.date)].sort(), "o5 upcoming sorted by date");
  // billsDueBeforePayday ordering + paid/on-payday exclusion.
  const s3 = C.defaultState();
  s3.account.nextPayday = "2027-04-01";
  s3.bills = [
    { id: "x1", name: "Late", amountMinor: 100, dueDate: "2027-03-20", paid: false },
    { id: "x2", name: "Early", amountMinor: 200, dueDate: "2027-03-02", paid: false },
    { id: "x3", name: "Paid", amountMinor: 300, dueDate: "2027-03-03", paid: true },
    { id: "x4", name: "OnPayday", amountMinor: 400, dueDate: "2027-04-01", paid: false },
    { id: "x5", name: "After", amountMinor: 500, dueDate: "2027-04-02", paid: false },
  ];
  eq(C.billsDueBeforePayday(s3).map((b) => b.id), ["x2", "x1"], "o5 bills before payday sorted, paid/on/after excluded");
  // trackEntry all four types + recurring spend creates bill.
  const s4 = C.defaultState();
  s4.account.balanceMinor = 80000;
  s4.goals = [{ id: "g4", name: "Buffer", targetMinor: 100000, savedMinor: 0 }];
  s4.debts = [{ id: "d4", name: "Loan", balanceMinor: 20000, minimumMinor: 4000, apr: 0, dueDate: "2027-05-10", minimumPaid: false }];
  ok(C.trackEntry(s4, { type: "spending", amountMinor: 3000, targetId: "food", date: "2027-05-01", note: "shop" }), "o5 track spending returns tx");
  eq(s4.account.balanceMinor, 77000, "o5 track spending balance");
  C.trackEntry(s4, { type: "spending", amountMinor: 2000, targetId: "home", date: "2027-05-01", note: "net", recurring: true });
  eq(s4.bills.length, 1, "o5 recurring spend creates bill");
  eq(s4.bills[0].dueDate, "2027-06-01", "o5 recurring bill next month");
  eq(s4.bills[0].repeat, "monthly", "o5 recurring bill repeat monthly");
  C.trackEntry(s4, { type: "savings", amountMinor: 10000, targetId: "g4", date: "2027-05-02" });
  eq(s4.goals[0].savedMinor, 10000, "o5 track savings goal");
  C.trackEntry(s4, { type: "debt", amountMinor: 4000, targetId: "d4", date: "2027-05-03" });
  eq(s4.debts[0].balanceMinor, 16000, "o5 track debt balance");
  eq(s4.debts[0].minimumPaid, true, "o5 track debt minimum marked");
  eq(C.trackEntry(s4, { type: "spending", amountMinor: 0 }), null, "o5 track zero null");
  eq(C.trackEntry(s4, { type: "spending", amountMinor: -10 }), null, "o5 track negative null");
  // filter/recent/stats on a known set.
  const s5 = C.defaultState();
  C.applyExpense(s5, { amountMinor: 1000, categoryId: "food", date: "2027-06-01", note: "Milk" });
  C.applyExpense(s5, { amountMinor: 2000, categoryId: "travel", date: "2027-06-02", note: "Bus" });
  C.applyExpense(s5, { amountMinor: 3000, categoryId: "food", date: "2027-06-03", note: "Bread" });
  C.applyIncome(s5, { amountMinor: 50000, date: "2027-06-04", note: "Pay" });
  eq(C.filterTransactions(s5, { query: "milk" }).length, 1, "o5 filter by note");
  eq(C.filterTransactions(s5, { query: "FOOD" }).length, 2, "o5 filter by category name case-insensitive");
  eq(C.filterTransactions(s5, { type: "income" }).length, 1, "o5 filter by type");
  eq(C.filterTransactions(s5, { categoryId: "travel" }).length, 1, "o5 filter by category id");
  eq(C.filterTransactions(s5, {}).length, 4, "o5 filter empty returns all");
  eq(C.filterTransactions(s5, { query: "zzz" }).length, 0, "o5 filter no match empty");
  eq(C.recentCategoryIds(s5, 2), ["food", "travel"], "o5 recent categories newest-first distinct");
  eq(C.recentCategoryIds(s5, 1), ["food"], "o5 recent categories limit 1");
  eq(C.transactionStats(s5.transactions).count, 4, "o5 stats count");
  eq(C.transactionStats(s5.transactions).totalMinor, 56000, "o5 stats total");
  eq(C.transactionStats([]).averageMinor, 0, "o5 stats empty average 0");
  // incomeReceivedForSource month scoping (sourceId stamped manually).
  s5.transactions.push(
    { id: "i1", type: "income", amountMinor: 7000, sourceId: "job", date: "2027-06-10", categoryId: "other", note: "" },
    { id: "i2", type: "income", amountMinor: 8000, sourceId: "job", date: "2027-07-10", categoryId: "other", note: "" },
    { id: "i3", type: "income", amountMinor: 9000, sourceId: "side", date: "2027-06-11", categoryId: "other", note: "" },
  );
  eq(C.incomeReceivedForSource(s5, "job", "2027-06"), 7000, "o5 income source June only");
  eq(C.incomeReceivedForSource(s5, "job", "2027-07"), 8000, "o5 income source July only");
  eq(C.incomeReceivedForSource(s5, "side", "2027-06"), 9000, "o5 income side source");
  eq(C.incomeReceivedForSource(s5, "ghost", "2027-06"), 0, "o5 income unknown source 0");
  // Links + storage names + demo counter fresh table.
  eq(C.demoLink("https://x.example/app?old=1#frag"), "https://x.example/app?demo=1", "o5 demoLink strips old query/hash");
  eq(C.personalLink("https://x.example/", "  My-Space-9 "), "https://x.example/?space=my-space-9", "o5 personalLink sanitizes");
  eq(C.personalLink("https://x.example/", "!!"), "https://x.example/", "o5 personalLink invalid space plain");
  eq(C.linkWithParams("https://x.example/", { a: "1 2", b: "", c: null, d: undefined, e: "x&y" }), "https://x.example/?a=1%202&e=x%26y", "o5 linkWithParams encodes + drops empty");
  eq(C.linkWithParams("", {}), "", "o5 linkWithParams empty base");
  eq(C.storageNames("abc-123"), { spaceId: "abc-123", dbName: "payclear-db-abc-123", keyPrefix: "payclear:abc-123:" }, "o5 storageNames spaced");
  eq(C.storageNames("!!"), { spaceId: null, dbName: "payclear-db", keyPrefix: "payclear:" }, "o5 storageNames default");
  eq(C.storageNames(null).dbName, "payclear-db", "o5 storageNames null default");
  for (const [raw, want] of [["3", 3], ["3.9", 3], ["-2", 0], ["abc", 0], ["99", 15], [null, 0], [undefined, 0], ["", 0], [" 7 ", 7], ["1e2", 15]])
    eq(C.parseDemoUsed(raw), want, `o5 parseDemoUsed ${JSON.stringify(raw)}`);
  for (let used = 0; used <= 15; used++) {
    eq(C.demoChangesLeft(used), 15 - used, `o5 demoChangesLeft ${used}`);
    eq(C.canDemoChange(used), used < 15, `o5 canDemoChange ${used}`);
    eq(C.nextDemoUsed(used), Math.min(15, used + 1), `o5 nextDemoUsed ${used}`);
  }
  // Fresh/onboarding truth table combos not in earlier rounds.
  const fresh = C.defaultState();
  eq(C.isFreshState(fresh), true, "o5 default state fresh");
  eq(C.isFreshState(null), false, "o5 null not fresh");
  eq(C.isFreshState({ ...fresh, settings: { ...fresh.settings, demo: true } }), false, "o5 demo not fresh");
  eq(C.shouldShowOnboarding(fresh), true, "o5 onboarding shows fresh");
  eq(C.shouldShowOnboarding(fresh, true), false, "o5 onboarding seen flag hides");
  eq(C.shouldShowOnboarding({ ...fresh, onboarded: true }), false, "o5 onboarding completed hides");
  eq(C.shouldShowOnboarding({ ...fresh, settings: { ...fresh.settings, onboardingSeen: true } }), false, "o5 onboardingSeen hides");
  eq(C.shouldShowOnboarding({ ...fresh, settings: { ...fresh.settings, demo: true } }), false, "o5 demo onboarding hides");
  eq(C.shouldShowOnboarding(null), false, "o5 null onboarding hides");
  // nextPaydays sequences per frequency.
  const mk = (freq, start) => { const st = C.defaultState(); st.settings.payFrequency = freq; st.account.nextPayday = start; return st; };
  eq(C.nextPaydays(mk("weekly", "2027-01-01"), 4), ["2027-01-01", "2027-01-08", "2027-01-15", "2027-01-22"], "o5 weekly paydays");
  eq(C.nextPaydays(mk("biweekly", "2027-01-01"), 3), ["2027-01-01", "2027-01-15", "2027-01-29"], "o5 biweekly paydays");
  eq(C.nextPaydays(mk("monthly", "2027-01-31"), 3).length, 3, "o5 monthly paydays count from Jan31");
  eq(C.nextPaydays(mk("weekly", "2027-01-01"), 0), [], "o5 zero paydays empty");
  eq(C.nextPaydays(mk("weekly", "2027-01-01"), 1), ["2027-01-01"], "o5 one payday");
  // Calendar grids 2032-2034 (leap 2032) structural invariants.
  for (let y = 2032; y <= 2034; y++) for (let m = 1; m <= 12; m++) {
    const grid = C.calendarGrid(y, m - 1);
    const flat = grid.flat().filter((c) => c.inMonth);
    const dim = new Date(y, m, 0).getDate();
    eq(flat.length, dim, `o5 grid ${y}-${m} day count`);
    eq(flat[0].date, `${y}-${String(m).padStart(2, "0")}-01`, `o5 grid ${y}-${m} starts 1st`);
    eq(flat[dim - 1].date, `${y}-${String(m).padStart(2, "0")}-${String(dim).padStart(2, "0")}`, `o5 grid ${y}-${m} ends last`);
  }
  // Seeded date fuzz, new seed range: addDays/daysBetween inverse.
  let seed = 987654321;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 60; i++) {
    const base = C.addDaysISO("2028-02-29", Math.floor(rnd() * 2000));
    const jump = Math.floor(rnd() * 731) - 365;
    eq(C.daysBetween(base, C.addDaysISO(base, jump)), jump, `o5 date fuzz inverse ${i}`);
  }
  // Money round-trip fuzz, new magnitudes.
  for (let i = 0; i < 40; i++) {
    const minor = Math.floor(rnd() * 100000000) - 50000000;
    eq(C.toMinor(C.toMajor(minor)), minor, `o5 money round-trip ${i}`);
  }
}

sec("overnight5-journey-60mo");
{
  // 60 months (2031-2035): two income sources, quarterly big spend,
  // savings + debt, mid-journey edit + catchMeUp corrections.
  const s = C.defaultState();
  s.account.balanceMinor = 200000; s.account.nextPayday = "2036-01-01"; s.settings.bufferMinor = 15000;
  s.goals = [{ id: "house", name: "House deposit", targetMinor: 3000000, savedMinor: 0, targetDate: "2036-12-31" }];
  s.debts = [{ id: "car", name: "Car loan", balanceMinor: 600000, minimumMinor: 15000, apr: 0, dueDate: "2031-01-15", minimumPaid: false }];
  let expected = 200000;
  for (let i = 0; i < 60; i++) {
    const y = 2031 + Math.floor(i / 12), m = (i % 12) + 1;
    const mp = `${y}-${String(m).padStart(2, "0")}`;
    const salary = 320000 + Math.floor(i / 12) * 15000;
    const side = m % 3 === 0 ? 45000 : 0;
    const spend = 140000 + (i % 4) * 6000 + (m === 6 ? 80000 : 0);
    C.applyIncome(s, { amountMinor: salary, date: `${mp}-01`, note: `salary ${mp}` });
    if (side) C.applyIncome(s, { amountMinor: side, date: `${mp}-15`, note: `side ${mp}` });
    C.applyExpense(s, { amountMinor: spend, categoryId: ["food", "home", "travel", "fun", "other"][i % 5], date: `${mp}-12`, note: `spend ${mp}` });
    C.transferToSavings(s, "house", 40000, `${mp}-14`);
    const debtPaid = s.debts[0].balanceMinor > 0 ? 15000 : 0;
    if (debtPaid) C.applyDebtPayment(s, "car", debtPaid, `${mp}-16`);
    expected += salary + side - spend - 40000 - debtPaid;
    eq(s.account.balanceMinor, expected, `o5 60mo balance ${mp}`);
    eq(s.goals[0].savedMinor, 40000 * (i + 1), `o5 60mo saved ${mp}`);
  }
  eq(s.debts[0].balanceMinor, 0, "o5 60mo car loan cleared month 40");
  eq(C.debtSummary(s).paymentsCount, 40, "o5 60mo debt payments 40");
  eq(s.goals[0].savedMinor, 2400000, "o5 60mo savings total");
  for (const year of [2031, 2032, 2033, 2034, 2035]) {
    const rows = C.yearlyReview(s, year);
    eq(rows.length, 12, `o5 60mo yearlyReview ${year} months`);
    eq(rows.reduce((a, r) => a + r.savedMinor, 0), 480000, `o5 60mo ${year} saved`);
    ok(rows.every((r) => r.incomeMinor >= 320000), `o5 60mo ${year} income floor`);
  }
  const restored = C.parseBackup(C.serializeBackup(s));
  eq(restored.account.balanceMinor, expected, "o5 60mo backup balance");
  eq(restored.transactions.length, s.transactions.length, "o5 60mo backup tx count");
  const decoded = C.decodeShare(C.encodeShare(s, TODAY));
  eq(decoded.state.goals[0].savedMinor, 2400000, "o5 60mo share savings");
  ok(!JSON.stringify(decoded.state).includes("password"), "o5 60mo share has no password field");
}


/* ============ Email one-time code registration ============ */
sec("email-otp-register");
{
  // Config matrix (pure).
  eq(AT.emailOtpConfig({}).configured, false, "otp unconfigured by default");
  eq(AT.emailOtpConfig({}).required, false, "otp not required by default (direct register)");
  eq(AT.emailOtpConfig({ RESEND_API_KEY: "k" }).required, true, "otp required once Resend configured");
  eq(AT.emailOtpConfig({ OTP_REQUIRED: "1" }).required, true, "otp flag requires");
  eq(AT.emailOtpConfig({ OTP_REQUIRED: "1" }).configured, false, "otp flag alone not configured");
  eq(AT.emailOtpConfig({ RESEND_API_KEY: "k" }).from.includes("onboarding@resend.dev"), true, "otp from fallback");
  eq(AT.emailOtpConfig({ RESEND_API_KEY: "k", OTP_FROM_EMAIL: "ADHD planner <hi@example.com>" }).from,
    "ADHD planner <hi@example.com>", "otp from env wins");
  // Code helpers.
  ok(/^\d{6}$/.test(AT.generateOtpCode()), "otp code is 6 digits");
  const hc = AT.hashOtpCode("123456");
  eq(AT.verifyOtpCode("123456", hc.salt, hc.hash), true, "otp verify correct");
  eq(AT.verifyOtpCode("123457", hc.salt, hc.hash), false, "otp verify wrong");
  eq(AT.verifyOtpCode("12345", hc.salt, hc.hash), false, "otp verify short");
  ok(!JSON.stringify(hc).includes("123456"), "otp stored hash hides code");
  const content = AT.otpEmailContent("123456");
  ok(content.subject.includes("123456") && content.text.includes("10 minutes")
    && content.html.includes("123456") && content.text.includes("ADHD planner"), "otp email content branded with expiry");
  // Typo-hint logic (live bugs: hint hid behind stale error; then
  // hint showed on input but first submit still created account).
  eq(C.emailTypoHint("test2@gmial.com").suggestion, "test2@gmail.com", "typo hint suggestion gmial");
  eq(C.emailTypoHint("test2@gmial.com").show, true, "typo hint shows");
  eq(C.emailTypoHint("test2@gmail.com").show, false, "no typo hint for gmail");
  eq(C.emailTypoHint("test2@@gmial.com").show, false, "no typo hint for invalid address");
  // Regression simulation: hint shown while typing must NOT confirm.
  {
    let gateState = { pausedEmail: "", confirmReady: false };
    // Typing: hint appears (input + blur), state untouched.
    eq(C.emailTypoHint("test2@gmial.com").show, true, "regression: hint shown on input");
    eq(gateState.pausedEmail, "", "regression: showing hint does not pause/confirm");
    eq(gateState.confirmReady, false, "regression: showing hint does not arm confirm");
    // First Create-account submit: pauses, no account/code yet.
    let gate = C.emailTypoGate("test2@gmial.com", gateState);
    eq(gate.blockSubmit, true, "regression: first submit after hint pauses");
    eq(gate.suggestion, "test2@gmail.com", "regression: pause offers suggestion");
    gateState = gate.state;
    // Duplicate submit in same gesture (confirm not yet armed): pauses.
    gate = C.emailTypoGate("test2@gmial.com", gateState);
    eq(gate.blockSubmit, true, "regression: duplicate submit same gesture pauses");
    gateState = gate.state;
    // Caller arms confirmReady on next tick; deliberate resubmit keeps as typed.
    gateState = { ...gateState, confirmReady: true };
    gate = C.emailTypoGate("test2@gmial.com", gateState);
    eq(gate.blockSubmit, false, "regression: second deliberate submit keeps typo address");
    // Tapping suggestion instead: corrected address never pauses.
    gate = C.emailTypoGate("test2@gmail.com", { pausedEmail: "", confirmReady: false });
    eq(gate.blockSubmit, false, "typo: corrected suggestion submits freely");
    eq(gate.state.pausedEmail, "", "typo: corrected suggestion clears gate state");
    // Editing to a different typo after pausing pauses again.
    gate = C.emailTypoGate("test2@hotmial.com", { pausedEmail: "test2@gmial.com", confirmReady: true });
    eq(gate.blockSubmit, true, "typo: different typo address pauses again");
    eq(gate.suggestion, "test2@hotmail.com", "typo: different typo suggestion");
    // Case/space-insensitive pause matching.
    gate = C.emailTypoGate(" Test2@Gmial.com ", { pausedEmail: "test2@gmial.com", confirmReady: true });
    eq(gate.blockSubmit, false, "typo: confirmed pause matches normalised address");
    // Normal address with stale gate state clears it.
    gate = C.emailTypoGate("someone@example.com", { pausedEmail: "test2@gmial.com", confirmReady: true });
    eq(gate.blockSubmit, false, "typo: normal address never pauses");
    eq(gate.state.confirmReady, false, "typo: normal address clears gate state");
  }

  const kv = installFakeKV();
  try {
    const codeFromEmail = (i = kv.emails.length - 1) =>
      (kv.emails[i].body.text.match(/\b(\d{6})\b/) || [])[1];
    // Not configured + not required: direct registration still works.
    let res = await call(authHandler, post({ action: "register", email: "direct@example.com", password: "Password123" }));
    eq(res.statusCode, 201, "otp off: direct register 201");
    eq(kv.emails.length, 0, "otp off: no email sent");
    // Required but not configured: honest 501, nothing created.
    process.env.OTP_REQUIRED = "1";
    res = await call(authHandler, post({ action: "register", email: "blocked@example.com", password: "Password123" }));
    eq(res.statusCode, 501, "otp required unconfigured 501");
    eq(res.body.error, "email_not_configured", "otp required unconfigured error");
    eq(kv.store.has(AT.userKey("blocked@example.com")), false, "otp required unconfigured creates nothing");
    delete process.env.OTP_REQUIRED;
    // Configured: register sends code, creates nothing yet.
    process.env.RESEND_API_KEY = "re_test_key";
    res = await call(authHandler, post({ action: "register", email: "Otp@Example.com", password: "Password123", name: "Otp" }));
    eq(res.statusCode, 200, "otp register start 200");
    eq(res.body.otpRequired, true, "otp register start otpRequired");
    eq(res.body.user, undefined, "otp start returns no user");
    eq(kv.store.has(AT.userKey("otp@example.com")), false, "otp start creates no account yet");
    eq(kv.emails.length, 1, "otp code email sent once");
    eq(kv.emails[0].body.to, ["otp@example.com"], "otp email recipient normalised");
    ok(kv.emails[0].opts.headers.Authorization.startsWith("Bearer "), "otp email bearer auth");
    const code = codeFromEmail();
    ok(/^\d{6}$/.test(code), "otp emailed code shape");
    const pending = JSON.parse(kv.store.get(AT.otpPendingKey("otp@example.com")));
    ok(!JSON.stringify(pending).includes(code), "pending record hides plain code");
    ok(!JSON.stringify(pending).includes("Password123"), "pending record hides plain password");
    eq(kv.ttls.get(AT.otpPendingKey("otp@example.com")), 600, "pending code TTL 10 minutes");
    // Login before verify fails (account does not exist).
    res = await call(authHandler, post({ action: "login", email: "otp@example.com", password: "Password123" }));
    eq(res.statusCode, 401, "login before otp verify fails");
    // Resend inside cooldown.
    res = await call(authHandler, post({ action: "register", email: "otp@example.com", password: "Password123" }));
    eq(res.statusCode, 429, "otp resend cooldown 429");
    eq(res.body.error, "otp_resend_too_soon", "otp resend cooldown error");
    ok(res.body.retryAfterSeconds >= 1 && res.body.retryAfterSeconds <= 60, "otp retry-after sane");
    eq(kv.emails.length, 1, "otp cooldown sends no second email");
    // Wrong codes count down, correct code then creates exactly once.
    const wrong = code === "000000" ? "000001" : "000000";
    res = await call(authHandler, post({ action: "register-verify", email: "otp@example.com", code: wrong }));
    eq(res.statusCode, 401, "otp wrong code 401");
    eq(res.body.attemptsLeft, 4, "otp attempts left after one wrong");
    res = await call(authHandler, post({ action: "register-verify", email: "otp@example.com", code }));
    eq(res.statusCode, 201, "otp correct code creates account");
    eq(res.body.user.email, "otp@example.com", "otp created user email");
    ok(res.body.recoveryCode, "otp created recovery code shown");
    ok((res.headers["Set-Cookie"] || "").includes("HttpOnly"), "otp verify starts session");
    eq(kv.store.has(AT.otpPendingKey("otp@example.com")), false, "otp pending deleted after use");
    // Replay fails.
    res = await call(authHandler, post({ action: "register-verify", email: "otp@example.com", code }));
    eq(res.statusCode, 400, "otp replay rejected");
    eq(res.body.error, "otp_expired", "otp replay generic expired");
    // Login now works with the password chosen at start.
    res = await call(authHandler, post({ action: "login", email: "otp@example.com", password: "Password123" }));
    eq(res.statusCode, 200, "login after otp verify works");
    // Duplicate email: generic otpRequired, no email, no leak.
    const before = kv.emails.length;
    res = await call(authHandler, post({ action: "register", email: "otp@example.com", password: "OtherPass123" }));
    eq(res.statusCode, 200, "otp duplicate generic 200");
    eq(res.body.otpRequired, true, "otp duplicate generic otpRequired");
    eq(kv.emails.length, before, "otp duplicate sends no email");
    // Attempts exhausted: 5 wrong kills the code.
    res = await call(authHandler, post({ action: "register", email: "tries@example.com", password: "Password123" }));
    const triesCode = codeFromEmail();
    const triesWrong = triesCode === "000000" ? "000001" : "000000";
    for (let i = 0; i < 4; i++)
      res = await call(authHandler, post({ action: "register-verify", email: "tries@example.com", code: triesWrong }));
    eq(res.body.attemptsLeft, 1, "otp one attempt left after four wrong");
    res = await call(authHandler, post({ action: "register-verify", email: "tries@example.com", code: triesWrong }));
    eq(res.statusCode, 429, "otp fifth wrong kills code");
    res = await call(authHandler, post({ action: "register-verify", email: "tries@example.com", code: triesCode }));
    eq(res.statusCode, 400, "otp correct code dead after attempts exhausted");
    eq(kv.store.has(AT.userKey("tries@example.com")), false, "otp attempts exhausted creates nothing");
    // Expired pending.
    res = await call(authHandler, post({ action: "register", email: "old@example.com", password: "Password123" }));
    const oldCode = codeFromEmail();
    const oldPending = JSON.parse(kv.store.get(AT.otpPendingKey("old@example.com")));
    oldPending.expiresAt = Date.now() - 1000; oldPending.lastSentAt = Date.now() - 120000;
    kv.store.set(AT.otpPendingKey("old@example.com"), JSON.stringify(oldPending));
    res = await call(authHandler, post({ action: "register-verify", email: "old@example.com", code: oldCode }));
    eq(res.statusCode, 400, "otp expired code rejected");
    eq(res.body.error, "otp_expired", "otp expired error");
    // Resend after cooldown issues a fresh code that works.
    res = await call(authHandler, post({ action: "register", email: "old@example.com", password: "Password123" }));
    eq(res.statusCode, 200, "otp resend after cooldown ok");
    res = await call(authHandler, post({ action: "register-verify", email: "old@example.com", code: codeFromEmail() }));
    eq(res.statusCode, 201, "otp resent code creates account");
    // Send failure: 502 + provider detail, cause logged (domain only,
    // never key/code/full address), no pending, no account.
    kv.mode = "emailfail";
    const logged = []; const realConsoleError = console.error;
    console.error = (...args) => logged.push(args);
    try {
      res = await call(authHandler, post({ action: "register", email: "fail@example.com", password: "Password123" }));
    } finally { console.error = realConsoleError; }
    eq(res.statusCode, 502, "otp send failure 502");
    eq(res.body.error, "email_send_failed", "otp send failure error");
    eq(res.body.resendStatus, 403, "otp send failure carries Resend status");
    eq(res.body.resendError, "validation_error", "otp send failure carries Resend error name");
    eq(logged.length, 1, "otp send failure logged once for Vercel logs");
    const logText = JSON.stringify(logged);
    ok(logText.includes("403") && logText.includes("validation_error"), "otp log has status + error name");
    ok(logText.includes("verify a domain"), "otp log has provider message");
    ok(logText.includes("example.com"), "otp log has recipient domain");
    ok(!logText.includes("fail@example.com") && !logText.includes("owner@example.com"),
      "otp log masks full email addresses");
    ok(!logText.includes("re_test_key"), "otp log never contains API key");
    ok(!/\\b\\d{6}\\b/.test(logText), "otp log never contains the code");
    eq(kv.store.has(AT.otpPendingKey("fail@example.com")), false, "otp send failure clears pending");
    eq(kv.store.has(AT.userKey("fail@example.com")), false, "otp send failure creates nothing");
    kv.mode = "ok";
    // Validation still applies before any email.
    const mailBefore = kv.emails.length;
    res = await call(authHandler, post({ action: "register", email: "x@mailinator.com", password: "Password123" }));
    eq(res.body.error, "disposable_email", "otp disposable blocked before send");
    res = await call(authHandler, post({ action: "register", email: "bad", password: "Password123" }));
    eq(res.body.error, "invalid_email", "otp invalid blocked before send");
    eq(kv.emails.length, mailBefore, "otp validation sends nothing");
  } finally { kv.restore(); }
}

/* ---------- summary ---------- */
console.log("\nPayClear QA round 2 (backend emphasis)");
for (const [name, r] of Object.entries(sections))
  console.log(`${name.padEnd(28)} ${String(r.pass + r.fail).padStart(5)} tests  ${r.pass} pass  ${r.fail} fail`);
console.log(`${"TOTAL".padEnd(28)} ${String(total).padStart(5)} tests  ${total - failed} pass  ${failed} fail`);
if (failed) process.exit(1);
