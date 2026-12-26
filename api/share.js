// ADHD planner 2027 short share links — Vercel serverless function.
//
// POST { data: "1.<compressed>.<checksum>" }  -> { id, expiresInDays }
// GET  ?id=AbCd1234                            -> { data }
//
// Storage is Vercel KV / Upstash Redis over its REST API, configured with
// environment variables (set automatically when a KV store is connected to
// the Vercel project):
//   KV_REST_API_URL + KV_REST_API_TOKEN          (Vercel KV)
//   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (Upstash directly)
// Without them this returns 501 { error: "storage_not_configured" } and the
// app falls back to the private long link (snapshot in the URL fragment,
// never sent to a server).
//
// Snapshots expire after 30 days. The payload is the same compressed,
// sensitive-fields-stripped snapshot the long link carries: budget numbers
// only, no bank details (ADHD planner 2027 never holds any).

const crypto = require("crypto");

const ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const ID_LENGTH = 8;
const ID_PATTERN = /^[A-Za-z0-9]{8}$/;
// Same shape the app produces: 1.<base64url>.<8 hex checksum>
const PAYLOAD_PATTERN = /^1\.[A-Za-z0-9_-]+\.[0-9a-f]{8}$/;
const MAX_DATA_CHARS = 200000; // demo snapshot is ~6k; this is generous headroom
const EXPIRY_SECONDS = 30 * 24 * 60 * 60; // 30 days
const KEY_PREFIX = "payclear:share:";

function storageConfig(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || "";
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || "";
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

function isValidId(id) {
  return typeof id === "string" && ID_PATTERN.test(id);
}

function isValidPayload(data) {
  return typeof data === "string" && data.length <= MAX_DATA_CHARS && PAYLOAD_PATTERN.test(data);
}

function makeId(randomBytes = crypto.randomBytes) {
  const bytes = randomBytes(ID_LENGTH);
  let id = "";
  for (let i = 0; i < ID_LENGTH; i++) id += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return id;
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

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_DATA_CHARS + 4096) throw new Error("too_large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function handler(req, res) {
  const config = storageConfig();
  if (!config) return send(res, 501, { error: "storage_not_configured" });

  try {
    if (req.method === "POST") {
      let body;
      try { body = await readJsonBody(req); }
      catch (e) {
        return send(res, e.message === "too_large" ? 413 : 400,
          { error: e.message === "too_large" ? "too_large" : "invalid_body" });
      }
      const data = body && body.data;
      if (typeof data === "string" && data.length > MAX_DATA_CHARS) {
        return send(res, 413, { error: "too_large" });
      }
      if (!isValidPayload(data)) return send(res, 400, { error: "invalid_data" });

      for (let attempt = 0; attempt < 5; attempt++) {
        const id = makeId();
        const result = await redis(config,
          ["SET", KEY_PREFIX + id, data, "EX", EXPIRY_SECONDS, "NX"]);
        if (result === "OK") {
          return send(res, 200, { id, expiresInDays: EXPIRY_SECONDS / 86400 });
        }
      }
      return send(res, 500, { error: "id_collision" });
    }

    if (req.method === "GET") {
      const url = new URL(req.url, "http://localhost");
      const id = url.searchParams.get("id") || "";
      if (!isValidId(id)) return send(res, 400, { error: "invalid_id" });
      const data = await redis(config, ["GET", KEY_PREFIX + id]);
      if (!data) return send(res, 404, { error: "not_found" });
      return send(res, 200, { data });
    }

    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "method_not_allowed" });
  } catch {
    return send(res, 502, { error: "storage_unavailable" });
  }
}

module.exports = handler;
module.exports._test = {
  storageConfig, isValidId, isValidPayload, makeId, redis,
  ID_PATTERN, MAX_DATA_CHARS, EXPIRY_SECONDS,
};
