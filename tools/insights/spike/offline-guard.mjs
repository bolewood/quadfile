// Preloaded by `npm test`: any network or subprocess call from a test throws,
// so the suite proves it needs no Supabase, API key or `claude` CLI.
import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const blocked = (what) => () => { throw new Error(`offline-guard: ${what} called during tests`); };

globalThis.fetch = blocked("fetch");
const cp = require("node:child_process");
for (const k of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) cp[k] = blocked(`child_process.${k}`);
for (const mod of ["node:net", "node:tls"]) {
  const m = require(mod);
  m.connect = blocked(`${mod}.connect`);
  m.createConnection = blocked(`${mod}.createConnection`);
}
for (const mod of ["node:http", "node:https"]) {
  const m = require(mod);
  m.request = blocked(`${mod}.request`);
  m.get = blocked(`${mod}.get`);
}
syncBuiltinESMExports();
