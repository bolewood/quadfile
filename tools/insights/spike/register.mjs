// Lets plain Node (>= 23.6, type stripping) import web/src/lib/*.ts unchanged:
// extensionless relative imports resolve to .ts, "@/" maps to web/src/, and
// JSON imports without an import attribute load as a default export.
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve as resolvePath } from "node:path";

const WEB_SRC = resolvePath(dirname(fileURLToPath(import.meta.url)), "../../../web/src");

registerHooks({
  resolve(specifier, context, nextResolve) {
    let spec = specifier;
    if (spec.startsWith("@/")) spec = pathToFileURL(resolvePath(WEB_SRC, spec.slice(2))).href;
    if ((spec.startsWith(".") || spec.startsWith("file:")) && context.parentURL) {
      const url = new URL(spec, context.parentURL);
      const path = fileURLToPath(url);
      if (!existsSync(path) && existsSync(`${path}.ts`)) return nextResolve(pathToFileURL(`${path}.ts`).href, context);
    }
    return nextResolve(spec, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) {
      return { format: "module", source: `export default ${readFileSync(fileURLToPath(url), "utf8")};`, shortCircuit: true };
    }
    if (url.endsWith(".ts")) return nextLoad(url, { ...context, format: "module-typescript" });
    return nextLoad(url, context);
  },
});
