import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_KEYS,
  MAX_PINS,
  SHORTLIST_HTML_ATTR,
  SHORTLIST_PREPAINT_SCRIPT,
  SHORTLIST_STORAGE_KEY,
  SHORTLIST_VIEW_PATH,
  addToShortlist,
  clearShortlist,
  getShortlistServerSnapshot,
  getShortlistSnapshot,
  mergeShortlistKeys,
  readShortlist,
  removeFromShortlist,
  replaceShortlistKeys,
  resetShortlistMemoryForTests,
  sameShortlistSet,
  shortlistHref,
  subscribeShortlist,
  toggleShortlistKey,
  writeShortlist,
} from "../shortlist-storage";
import { shortlistCountBucket } from "../shortlist-analytics";

class FakeStorage {
  map = new Map<string, string>();
  failGet = false;
  failSet = false;
  getItem(k: string) {
    if (this.failGet) throw new Error("SecurityError");
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.failSet) throw new Error("QuotaExceededError");
    this.map.set(k, v);
  }
  removeItem(k: string) {
    if (this.failSet) throw new Error("QuotaExceededError");
    this.map.delete(k);
  }
}

let store: FakeStorage;
let win: EventTarget & { localStorage: FakeStorage };

const DAY = 24 * 60 * 60 * 1000;
const keysOf = (n: number) => Array.from({ length: n }, (_, i) => `school-${i + 1}`);
const raw = () => store.map.get(SHORTLIST_STORAGE_KEY) ?? null;

beforeEach(() => {
  store = new FakeStorage();
  win = Object.assign(new EventTarget(), { localStorage: store });
  (globalThis as { window?: unknown }).window = win;
  resetShortlistMemoryForTests();
});

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe("shortlist storage schema", () => {
  it("writes { v: 1, keys, updatedAt } and nothing else", () => {
    writeShortlist(["duke", "unitid:123456"], Date.parse("2026-12-01T00:00:00Z"));
    expect(JSON.parse(raw()!)).toEqual({ v: 1, keys: ["duke", "unitid:123456"], updatedAt: "2026-12-01T00:00:00.000Z" });
  });

  it("clears storage when the list empties", () => {
    writeShortlist(["duke"]);
    writeShortlist([]);
    expect(raw()).toBeNull();
    writeShortlist(["duke"]);
    clearShortlist();
    expect(raw()).toBeNull();
    expect(readShortlist()).toEqual([]);
  });

  it("treats malformed JSON as empty and clears it", () => {
    store.map.set(SHORTLIST_STORAGE_KEY, "{not json");
    expect(readShortlist()).toEqual([]);
    expect(raw()).toBeNull();
    store.map.set(SHORTLIST_STORAGE_KEY, JSON.stringify({ v: 2, keys: ["duke"], updatedAt: new Date().toISOString() }));
    expect(readShortlist()).toEqual([]);
    store.map.set(SHORTLIST_STORAGE_KEY, JSON.stringify(["duke"]));
    expect(readShortlist()).toEqual([]);
  });

  it("drops invalid keys, dedupes in order and resolves retired aliases on read", () => {
    store.map.set(
      SHORTLIST_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        keys: ["unc", "georgia-institute-of-technology-main-campus", "georgia-tech", "Bad Slug", 7, "unitid:99", "unitid:x", "unc"],
        updatedAt: new Date().toISOString(),
      }),
    );
    expect(readShortlist()).toEqual(["unc", "georgia-tech", "unitid:99"]);
  });

  it("caps at 25 on read and on write", () => {
    expect(MAX_PINS).toBe(25);
    expect(writeShortlist(keysOf(30))).toHaveLength(25);
    store.map.set(SHORTLIST_STORAGE_KEY, JSON.stringify({ v: 1, keys: keysOf(40), updatedAt: new Date().toISOString() }));
    expect(readShortlist()).toEqual(keysOf(25));
  });

  it("expires after 180 days (and on an invalid date)", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    writeShortlist(["duke"], now - 179 * DAY);
    expect(readShortlist(now)).toEqual(["duke"]);
    writeShortlist(["duke"], now - 181 * DAY);
    expect(readShortlist(now)).toEqual([]);
    expect(raw()).toBeNull();
    store.map.set(SHORTLIST_STORAGE_KEY, JSON.stringify({ v: 1, keys: ["duke"], updatedAt: "yesterday" }));
    expect(readShortlist(now)).toEqual([]);
  });
});

describe("fail closed", () => {
  it("falls back to memory when localStorage throws on every call (private mode)", () => {
    store.failGet = true;
    store.failSet = true;
    expect(() => addToShortlist("duke")).not.toThrow();
    expect(addToShortlist("emory").keys).toEqual(["duke", "emory"]);
    expect(readShortlist()).toEqual(["duke", "emory"]);
    expect(getShortlistSnapshot()).toEqual(["duke", "emory"]);
  });

  it("switches to memory after a failed write, so a stale stored value never wins (quota)", () => {
    writeShortlist(["duke"]);
    store.failSet = true;
    expect(addToShortlist("emory").keys).toEqual(["duke", "emory"]);
    expect(readShortlist()).toEqual(["duke", "emory"]);
    expect(getShortlistSnapshot()).toEqual(["duke", "emory"]);
  });

  it("works with no window at all (server render)", () => {
    delete (globalThis as { window?: unknown }).window;
    expect(readShortlist()).toEqual([]);
    expect(getShortlistServerSnapshot()).toBe(EMPTY_KEYS);
    expect(() => subscribeShortlist(() => {})()).not.toThrow();
  });
});

describe("mutations", () => {
  it("adds, refuses duplicates, and reports full at the cap", () => {
    expect(addToShortlist("duke")).toEqual({ added: true, full: false, keys: ["duke"] });
    expect(addToShortlist("duke")).toEqual({ added: false, full: false, keys: ["duke"] });
    writeShortlist(keysOf(25));
    expect(addToShortlist("duke")).toMatchObject({ added: false, full: true });
    expect(readShortlist()).toHaveLength(25);
  });

  it("toggles and removes by canonical key", () => {
    expect(toggleShortlistKey("georgia-institute-of-technology-main-campus")).toEqual({ action: "pin", keys: ["georgia-tech"] });
    expect(toggleShortlistKey("georgia-tech")).toEqual({ action: "unpin", keys: [] });
    writeShortlist(["duke", "unc"]);
    expect(removeFromShortlist("duke")).toEqual(["unc"]);
    writeShortlist(keysOf(25));
    expect(toggleShortlistKey("duke").action).toBe("full");
  });

  it("merge keeps the saved order, appends new keys and reports what didn't fit", () => {
    writeShortlist(["duke", "emory"]);
    expect(mergeShortlistKeys(["harvard", "duke", "yale"])).toEqual({ keys: ["duke", "emory", "harvard", "yale"], dropped: 0 });
    writeShortlist(keysOf(24));
    const res = mergeShortlistKeys(["harvard", "yale", "school-1"]);
    expect(res.keys).toEqual([...keysOf(24), "harvard"]);
    expect(res.dropped).toBe(1);
  });

  it("replace swaps the whole list", () => {
    writeShortlist(["duke"]);
    expect(replaceShortlistKeys(["harvard", "yale"])).toEqual(["harvard", "yale"]);
    expect(readShortlist()).toEqual(["harvard", "yale"]);
  });
});

describe("shared-link protection", () => {
  it("matches the same schools with a page in any order, ignoring saved unitid keys", () => {
    expect(sameShortlistSet(["duke", "unc"], ["unc", "duke", "unitid:5"])).toBe(true);
    expect(sameShortlistSet(["georgia-institute-of-technology-main-campus"], ["georgia-tech"])).toBe(true);
    expect(sameShortlistSet(["harvard", "yale"], ["duke", "unc"])).toBe(false);
    expect(sameShortlistSet(["duke"], ["duke", "unc"])).toBe(false);
    expect(sameShortlistSet(["duke"], [])).toBe(false);
    expect(sameShortlistSet([], [])).toBe(false);
  });

  it("a shared list never touches storage until it is adopted", () => {
    writeShortlist(["duke", "unc"]);
    const before = raw();
    // Viewing ?schools=harvard,yale reads but never writes.
    expect(sameShortlistSet(["harvard", "yale"], readShortlist())).toBe(false);
    expect(raw()).toBe(before);
  });

  it("links one school to Discover and two or more to the briefing", () => {
    expect(shortlistHref(0)).toBe("/browse");
    expect(shortlistHref(1)).toBe("/browse");
    expect(shortlistHref(2)).toBe(SHORTLIST_VIEW_PATH);
  });
});

describe("external store", () => {
  it("returns the same array reference until the stored string changes", () => {
    writeShortlist(["duke"]);
    const a = getShortlistSnapshot();
    expect(getShortlistSnapshot()).toBe(a);
    writeShortlist(["duke", "unc"]);
    const b = getShortlistSnapshot();
    expect(b).not.toBe(a);
    expect(b).toEqual(["duke", "unc"]);
    expect(getShortlistSnapshot()).toBe(b);
    clearShortlist();
    expect(getShortlistSnapshot()).toBe(EMPTY_KEYS);
  });

  it("notifies on same-tab writes and on another tab's storage event for this key only", () => {
    let calls = 0;
    const off = subscribeShortlist(() => calls++);
    addToShortlist("duke");
    expect(calls).toBe(1);

    // Another tab: localStorage changes underneath, then a storage event fires.
    store.map.set(SHORTLIST_STORAGE_KEY, JSON.stringify({ v: 1, keys: ["duke", "emory"], updatedAt: new Date().toISOString() }));
    const ev = new Event("storage") as Event & { key?: string | null };
    Object.defineProperty(ev, "key", { value: SHORTLIST_STORAGE_KEY });
    win.dispatchEvent(ev);
    expect(calls).toBe(2);
    expect(getShortlistSnapshot()).toEqual(["duke", "emory"]);

    const other = new Event("storage");
    Object.defineProperty(other, "key", { value: "cdfyi.matchProfile.v1" });
    win.dispatchEvent(other);
    expect(calls).toBe(2);

    off();
    addToShortlist("unc");
    expect(calls).toBe(2);
  });
});

describe("/browse pre-paint script", () => {
  it("hides Discover for ?view=shortlist on the layout's verdict, not its own storage read", () => {
    const page = readFileSync(join(process.cwd(), "src/app/browse/page.tsx"), "utf8");
    expect(page).toContain("hasAttribute(${JSON.stringify(SHORTLIST_HTML_ATTR)})");
    expect(page).not.toContain("localStorage");
    expect(page).toContain("view=shortlist");
  });
});

describe("layout pre-paint script", () => {
  type Doc = { attrs: Record<string, string>; vars: Record<string, string> };
  function run(raw: string | null, now = Date.parse("2026-12-10T00:00:00Z")): Doc {
    const doc: Doc = { attrs: {}, vars: {} };
    const documentElement = {
      setAttribute: (k: string, v: string) => {
        doc.attrs[k] = v;
      },
      style: {
        setProperty: (k: string, v: string) => {
          doc.vars[k] = v;
        },
      },
    };
    const fakeDate = { now: () => now, parse: Date.parse };
    new Function("localStorage", "document", "Date", SHORTLIST_PREPAINT_SCRIPT)(
      { getItem: (k: string) => (k === SHORTLIST_STORAGE_KEY ? raw : null) },
      { documentElement },
      fakeDate,
    );
    return doc;
  }
  const fresh = "2026-12-01T00:00:00Z";

  it("marks <html> and sets the count text for a valid saved list", () => {
    const doc = run(JSON.stringify({ v: 1, keys: ["duke", "emory"], updatedAt: fresh }));
    expect(doc.attrs).toEqual({ [SHORTLIST_HTML_ATTR]: "" });
    expect(doc.vars).toEqual({ "--shortlist-n": '"(2)"' });
  });

  it("does nothing for an expired, malformed, empty or missing entry", () => {
    for (const raw of [
      JSON.stringify({ v: 1, keys: ["duke"], updatedAt: "2026-01-01T00:00:00Z" }),
      JSON.stringify({ v: 1, keys: "duke", updatedAt: fresh }),
      JSON.stringify({ v: 2, keys: ["duke"], updatedAt: fresh }),
      JSON.stringify({ v: 1, keys: [], updatedAt: fresh }),
      "{not json",
      null,
    ]) {
      expect(run(raw)).toEqual({ attrs: {}, vars: {} });
    }
  });
});

describe("count buckets", () => {
  it("buckets list sizes coarsely", () => {
    expect([0, 1, 2, 3, 5, 6, 25].map(shortlistCountBucket)).toEqual(["0", "1", "2", "3-5", "3-5", "6+", "6+"]);
  });
});
