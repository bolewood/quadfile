import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import store from "../data/search-nicknames.json";

const YAML = fileURLToPath(new URL("../../../data/search_nicknames.yaml", import.meta.url));

/** The yaml is a flat list of "- school_id: x" / "aliases: [a, b]" pairs. */
function parseNicknameYaml(text: string): Array<{ school_id: string; aliases: string[] }> {
  const out: Array<{ school_id: string; aliases: string[] }> = [];
  for (const line of text.split("\n")) {
    const id = /^\s*-\s*school_id:\s*(\S+)\s*$/.exec(line);
    if (id) out.push({ school_id: id[1], aliases: [] });
    const aliases = /^\s*aliases:\s*\[(.*)\]\s*$/.exec(line);
    if (aliases) out[out.length - 1].aliases = aliases[1].split(",").map((alias) => alias.trim()).filter(Boolean);
  }
  return out;
}

describe("search nicknames", () => {
  it("keeps web/src/data/search-nicknames.json in step with data/search_nicknames.yaml", () => {
    expect(store.nicknames).toEqual(parseNicknameYaml(readFileSync(YAML, "utf8")));
  });
});
