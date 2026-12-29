import { waitUntil } from "cloudflare:workers";

// Figures the staff workspace shows that take a pass over the whole catalogue, or over months of
// events, to work out: the review queue, the drink rules applied to every live deal, the events a
// day behind the activity chart, the cities with the most deals.
//
// D1 counts every row a query reads, not every row it answers with, and on the free plan it stops
// answering for the day at five million (docs/D1-BUDGET.md). An isolate keeping its own copy is not
// enough to stay under that: isolates come and go, several serve one person's afternoon, and each
// new one read all of these again. They are also the same for everyone allowed to see them. So one
// copy is kept per data centre, in a cache, and the isolate that has read it keeps it in memory.
//
// The cache is one of its own (caches.open), not the one the site's pages and deals are kept in. A
// request from outside is only ever answered from caches.default, so nothing here can be asked for
// by its address, and the path is refused besides (INTERNAL_CACHE_PATH in worker/index.ts).
//
// Only counts, and words the site already publishes, may be kept here. Internal notes, addresses and
// anything about a person stay in the isolate that read them (workspaceParts in
// app/api/admin/route.ts), and who may see a figure is decided per request, after it is found.

/** A figure and when it was worked out, so a reader can decide how old is too old. */
interface Kept<T> { at: number; value: T }

const inMemory = new Map<string, Kept<unknown>>();

const figureKey = (origin: string, name: string) => new URL(`/__staff-figures/${encodeURIComponent(name)}`, origin).toString();

// Its absence is a miss, never an error: the render tests and local Node have no `caches` at all.
async function figureCache(): Promise<Cache | null> {
  try {
    const storage = (globalThis as unknown as { caches?: CacheStorage }).caches;
    return storage?.open ? await storage.open("staff-figures") : null;
  } catch {
    return null;
  }
}

/** The kept figure, or null when there is none younger than `maxAgeMs`. */
export async function keptFigure<T>(origin: string, name: string, maxAgeMs: number, now = Date.now()): Promise<T | null> {
  const key = figureKey(origin, name);
  const mine = inMemory.get(key) as Kept<T> | undefined;
  if (mine && now - mine.at < maxAgeMs) return mine.value;
  try {
    const hit = await (await figureCache())?.match(key);
    if (!hit) return null;
    const kept = (await hit.json()) as Kept<T>;
    if (!kept || typeof kept.at !== "number" || now - kept.at >= maxAgeMs) return null;
    inMemory.set(key, kept);
    return kept.value;
  } catch {
    // A torn entry, or a cache that would not answer: work the figure out again.
    return null;
  }
}

/**
 * Keeps a figure for this isolate and its data centre, for `maxAgeMs` from `at`. Bringing a kept
 * figure up to date passes the time the figure itself dates from, so that its corrections never
 * put off the day it is worked out afresh.
 */
export function keepFigure(origin: string, name: string, value: unknown, maxAgeMs: number, at = Date.now()): void {
  const key = figureKey(origin, name);
  inMemory.set(key, { at, value });
  const seconds = Math.floor((at + maxAgeMs - Date.now()) / 1000);
  if (seconds < 1) return;
  // Serialised now, not when the cache is ready for it: the value may be changed by then.
  const body = JSON.stringify({ at, value });
  const put = figureCache()
    .then((cache) => cache?.put(key, new Response(body, { headers: { "content-type": "application/json", "cache-control": `max-age=${seconds}` } })))
    .catch(() => {});
  // Never awaited: the reader is owed the figure, not the bookkeeping.
  try { waitUntil(put); } catch { /* no request context; the write is already running */ }
}

/** Forgets what this isolate holds. For tests, which stand in for several isolates in one process. */
export function forgetFigures(): void {
  inMemory.clear();
}
