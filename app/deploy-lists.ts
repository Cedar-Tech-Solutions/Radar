// The lists that take the whole catalogue to work out, read once per deploy.
//
// Which cities have a guide, the deals each guide lists, the home page's figures, the offers similar
// to a deal: each is a few kilobytes that only a read of every live deal and its branches, or of a
// whole city's, can give, and none changes faster than staff publish deals. The pages that show them
// are baked at deploy (scripts/prerender-deals.mjs), but the same pages are rendered live for every
// in-app navigation and every reader arriving with something the baked copy cannot answer, and each
// of those renders read the catalogue again: 63,000 rows for a step back to the home page, 133,000
// for the guides index, where the account may read 5,000,000 in a day (docs/D1-BUDGET.md). Holding a
// list per isolate, as the pages did, saves only the renders that happen to share an isolate, and
// at Radar's traffic few do.
//
// So the deploy writes down each list it read while baking those pages, under
// dist/client/__baked/lists/, and a live render reads that file. It is the list the baked copy of
// the same page was made from, so the two agree; a deal published since is in both from the next
// deploy, which is at least daily, and its own page is live the moment it is published. Where there
// is no file (vinext dev, the tests, a deploy that skipped the prerender) the list is read from D1
// and held for ten minutes per isolate, as before.
//
// A new list that reads the whole catalogue belongs here. tests/d1-rows.test.mjs measures what a live
// page reads, and fails on one that does it itself.

/** Where the deploy keeps the lists: under /__baked/, which only the Worker can read (INTERNAL_CACHE_PATH in worker/index.ts). */
export const DEPLOY_LISTS_PATH = "/__baked/lists";

/** What a list is read from: the deploy's files, and D1 where there are none. */
export interface ListEnv {
  DB: D1Database;
  ASSETS?: Fetcher;
  /** Handed each list, or the entry `key` of one, as it is read from D1. Set only by scripts/prerender-deals.mjs, which writes them into the deploy. */
  BAKE_LIST?: (name: string, value: unknown, key?: string) => void;
}

const HELD_MS = 10 * 60_000;
// How long a read nobody has an answer to yet is shared. It belongs to the request that began it and
// is dropped with it, so without this a reader who left mid-read would leave every later render in
// the isolate waiting on a promise that never settles.
const IN_FLIGHT_MS = 10_000;
// A ceiling on the lists held at once, well above the number of guides, so a run of addresses
// cannot grow the map without bound.
const LISTS_HELD = 500;

interface Held { db: D1Database; until: number; value: Promise<unknown> }
const held = new Map<string, Held>();

function hold<T>(name: string, db: D1Database, now: number, load: (keep: (until: number) => void) => Promise<T>): Promise<T> {
  const found = held.get(name);
  if (found && found.db === db && now < found.until) return found.value as Promise<T>;
  if (!found && held.size >= LISTS_HELD) held.delete(held.keys().next().value as string);
  const entry: Held = { db, until: now + IN_FLIGHT_MS, value: Promise.resolve() };
  const value = load((until) => { entry.until = until; });
  entry.value = value;
  held.set(name, entry);
  // A failed read is not kept: the next render tries again rather than serving the failure for ten
  // minutes, which matters most on exactly the day D1 is refusing reads.
  value.catch(() => { if (held.get(name) === entry) held.delete(name); });
  return value;
}

/**
 * The list `name` as the deploy baked it, kept for the isolate's life (a deploy replaces every
 * isolate), or `read` from D1 and held for ten minutes when no file has it. The name is the file's,
 * so it is lower-case words, hyphens and slashes; the value must survive JSON.
 */
export function deployList<T>(env: ListEnv, name: string, read: (db: D1Database) => Promise<T>, now = Date.now()): Promise<T> {
  return hold(name, env.DB, now, async (keep) => {
    const baked = await bakedList<T>(env.ASSETS, name);
    if (baked !== null) {
      keep(Infinity);
      return baked;
    }
    const list = await read(env.DB);
    keep(now + HELD_MS);
    env.BAKE_LIST?.(name, list);
    return list;
  });
}

// A list with an entry for every deal is spread over this many files, so that a page parses a few
// dozen entries to find its own rather than thousands. Not a file per deal: a deploy may hold 20,000
// files in all on the Workers free plan (the baked pages themselves are packed for the same reason,
// app/deploy-packs.mjs).
const ENTRY_FILES = 64;

/** The file an entry is in. Any even spread will do, and only this module has to know it. */
function entryFile(list: string, key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (Math.imul(hash, 31) + key.charCodeAt(i)) >>> 0;
  return `${list}/${hash % ENTRY_FILES}`;
}

/**
 * One entry of a list that has one for every deal, such as the offers similar to it: as the deploy
 * baked it, or `read` from D1 and held for ten minutes for a deal published since.
 */
export async function deployEntry<T>(env: ListEnv, list: string, key: string, read: (db: D1Database) => Promise<T>, now = Date.now()): Promise<T> {
  const file = entryFile(list, key);
  const baked = await hold(file, env.DB, now, async (keep) => {
    const entries = await bakedList<Record<string, T>>(env.ASSETS, file);
    keep(entries ? Infinity : now + HELD_MS);
    return entries;
  });
  if (baked && Object.hasOwn(baked, key)) return baked[key];
  return hold(`${file}#${key}`, env.DB, now, async (keep) => {
    const entry = await read(env.DB);
    keep(now + HELD_MS);
    env.BAKE_LIST?.(file, entry, key);
    return entry;
  });
}

async function bakedList<T>(assets: Fetcher | undefined, name: string): Promise<T | null> {
  if (!assets) return null;
  try {
    // The asset binding reads the path alone; the host only has to be one.
    const file = await assets.fetch(new Request(`https://assets.local${DEPLOY_LISTS_PATH}/${name}.json`));
    if (file.status !== 200) {
      await file.body?.cancel();
      return null;
    }
    return JSON.parse(await file.text()) as T;
  } catch {
    // A missing or torn file is a miss, never an error the reader sees.
    return null;
  }
}
