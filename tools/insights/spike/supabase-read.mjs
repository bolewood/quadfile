// Read-only PostgREST client for the spike. GET only, anon key only, every
// response cached on disk under scratch/prd041-spike/cache so a rerun makes
// no database reads. Throttled: the production database is small (a burst of
// artifact reads once caused an outage), so calls are spaced and artifact
// reads get a longer gap.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "../../..");
export const SCRATCH = join(ROOT, "scratch", "prd041-spike");
const CACHE = join(SCRATCH, "cache");
// The repo's .env, or QUADFILE_ENV_FILE (a worktree can point at the main checkout's file).
export const ENV_FILE = process.env.QUADFILE_ENV_FILE ?? join(ROOT, ".env");

function loadEnv() {
  const env = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_ANON_KEY };
  if ((!env.url || !env.key) && existsSync(ENV_FILE)) {
    for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
      const m = /^(SUPABASE_URL|SUPABASE_ANON_KEY)=(.*)$/.exec(line.trim());
      if (!m) continue;
      const value = m[2].replace(/^['"]|['"]$/g, "");
      if (m[1] === "SUPABASE_URL" && !env.url) env.url = value;
      if (m[1] === "SUPABASE_ANON_KEY" && !env.key) env.key = value;
    }
  }
  if (!env.url || !env.key) throw new Error("SUPABASE_URL / SUPABASE_ANON_KEY not set (read-only anon key required)");
  return env;
}

let env = null;
let lastCall = 0;
export const stats = { network: 0, cached: 0, artifactNetwork: 0 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * GET /rest/v1/{path}. `gapMs` is the minimum spacing since the previous
 * network call. Returns parsed JSON. Never sends a body or a non-GET verb.
 */
export async function get(path, { gapMs = 700, artifact = false } = {}) {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `${createHash("sha256").update(path).digest("hex").slice(0, 32)}.json`);
  if (existsSync(file)) {
    stats.cached += 1;
    return JSON.parse(readFileSync(file, "utf8"));
  }
  env ??= loadEnv();
  const wait = lastCall + gapMs - Date.now();
  if (wait > 0) await sleep(wait);
  for (let attempt = 0; ; attempt++) {
    lastCall = Date.now();
    let res;
    try {
      res = await fetch(`${env.url}/rest/v1/${path}`, {
        method: "GET",
        headers: { apikey: env.key, Authorization: `Bearer ${env.key}` },
      });
    } catch (error) {
      if (attempt >= 2) throw error;
      await sleep(10000 * (attempt + 1));
      continue;
    }
    if (res.ok) {
      const body = await res.json();
      writeFileSync(file, JSON.stringify(body));
      stats.network += 1;
      if (artifact) stats.artifactNetwork += 1;
      return body;
    }
    const text = (await res.text()).slice(0, 300);
    if (attempt >= 2 || (res.status < 500 && res.status !== 429)) {
      throw new Error(`GET ${path.slice(0, 120)} -> HTTP ${res.status}: ${text}`);
    }
    await sleep(5000 * (attempt + 1));
  }
}

/** Page through a PostgREST select with limit/offset. */
export async function getAll(path, { page = 1000, gapMs = 700 } = {}) {
  const rows = [];
  for (let offset = 0; ; offset += page) {
    const sep = path.includes("?") ? "&" : "?";
    const batch = await get(`${path}${sep}limit=${page}&offset=${offset}`, { gapMs });
    rows.push(...batch);
    if (batch.length < page) return rows;
  }
}

export const inList = (values) => `(${values.map((v) => `"${String(v).replace(/"/g, "")}"`).join(",")})`;
