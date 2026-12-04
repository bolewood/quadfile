// Lets plain Node (22.15+; Node 23.6+ strips TypeScript types by default)
// import the web app's TypeScript modules directly, so the trend builder
// runs the same gate code the site runs (PRD 041: one implementation).
//
// Node's ESM resolver needs three things the web code does not provide:
//   - extensionless relative imports ("./c1-hub-gate")  -> try .ts, .tsx, /index.ts
//   - the "@/..." alias from web/tsconfig.json          -> web/src/...
//   - bare JSON imports without `with { type: "json" }` -> served as an ES module
//
// Usage: node --import ./tools/trends/register-ts.mjs tools/trends/build_school_trend_years.ts
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const WEB_SRC = join(ROOT, "web", "src");
const EXTENSIONS = [".ts", ".tsx", "/index.ts"];

function withExtension(path) {
  if (existsSync(path) && !path.endsWith("/")) {
    // A directory or a file with its extension already present.
    if (/\.(m?[jt]sx?|json)$/.test(path)) return path;
  }
  for (const ext of EXTENSIONS) {
    if (existsSync(path + ext)) return path + ext;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    let target = null;
    if (specifier.startsWith("@/")) {
      target = withExtension(join(WEB_SRC, specifier.slice(2)));
    } else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const parent = dirname(fileURLToPath(context.parentURL));
      const candidate = join(parent, specifier);
      if (!/\.(m?[jt]sx?|json)$/.test(specifier)) target = withExtension(candidate);
    }
    if (target) return nextResolve(pathToFileURL(target).href, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".json")) {
      const text = readFileSync(fileURLToPath(url), "utf8");
      return { format: "module", source: `export default ${text};`, shortCircuit: true };
    }
    if (url.startsWith("file:") && /\.tsx?$/.test(url)) {
      // web/package.json has no "type"; say these are ES modules so Node
      // does not try CommonJS first and warn.
      return nextLoad(url, { ...context, format: "module-typescript" });
    }
    return nextLoad(url, context);
  },
});
