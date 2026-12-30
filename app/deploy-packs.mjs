// The pages and share cards a deploy bakes for every deal and every city guide, kept many to a file.
//
// A deploy may hold 20,000 files on the Workers free plan (docs/COSTS.md). Each live deal used to
// take four of them - its page in three languages and its share card - and each city guide page two,
// so the catalogue ran into that ceiling a little past 4,000 deals, long before any other limit.
// Nothing about a baked page needs a file of its own: every one is routed to the Worker first
// (run_worker_first in wrangler.jsonc), which asked the asset binding for the file and handed it
// back. So the deploy now writes them into packs, each about PACK_BYTES, and the Worker reads the
// one entry it was asked for out of its pack. The number of files follows the bytes baked, a few
// hundred at 3,500 deals, and one more for every dozen or two deals after that.
//
// A pack is `<4-byte header length><header JSON><entries, end to end>`, at
// /__baked/packs/<kind>/<n>.bin. The header maps each key to [offset, length, tag]: where the entry
// is after the header, and a short hash of what it holds (the page's ETag). Which pack a key is in
// is a hash of the key over the kind's pack count, which /__baked/packs/index.json records for
// every kind, since the count follows the catalogue and only the deploy knows it.
//
// Plain JavaScript, not TypeScript, because the deploy's script (scripts/prerender-deals.mjs) writes
// with the very functions the Worker reads with, and that script runs in whatever Node the build
// machine has. Pages are gzipped by the script before they are packed (a fifth of their size, in the
// deploy and in what a request reads); this module only moves bytes.

/** Where the deploy keeps the packs: under /__baked/, which only the Worker can read (INTERNAL_CACHE_PATH in worker/index.ts). */
export const PACKS_PATH = "/__baked/packs";

/** About how large a pack is. A request reads its pack up to the end of its own entry, so this is also the most one reads. */
export const PACK_BYTES = 512 * 1024;

/** A kind's name is part of a file path. */
const KIND = /^[a-z0-9-]+$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * The pack `key` is in, of `files`. FNV-1a, so that slugs sharing a long prefix (a chain's forty
 * branches) still spread evenly.
 * @param {string} key
 * @param {number} files
 */
export function packIndex(key, files) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % files;
}

/** @param {string} kind @param {number} index */
export const packPath = (kind, index) => `${PACKS_PATH}/${kind}/${index}.bin`;

/** The file that says how many packs each kind has. */
export const PACK_INDEX_PATH = `${PACKS_PATH}/index.json`;

/**
 * The packs for one kind, ready to write: `files[n]` is the bytes of pack n.
 * Entries are laid out in key order, so the same pages make the same files and a deploy uploads only
 * the packs whose pages changed.
 * @param {Map<string, { bytes: Uint8Array, tag: string }>} entries
 * @param {number} [packBytes]
 * @returns {Uint8Array[]}
 */
export function buildPacks(entries, packBytes = PACK_BYTES) {
  let total = 0;
  for (const { bytes } of entries.values()) total += bytes.length;
  const count = Math.max(1, Math.ceil(total / packBytes));
  /** @type {Array<Array<[string, { bytes: Uint8Array, tag: string }]>>} */
  const groups = Array.from({ length: count }, () => []);
  for (const entry of entries) groups[packIndex(entry[0], count)].push(entry);
  return groups.map((group) => {
    group.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    /** @type {Record<string, [number, number, string]>} */
    const header = {};
    let offset = 0;
    for (const [key, { bytes, tag }] of group) {
      header[key] = [offset, bytes.length, tag];
      offset += bytes.length;
    }
    const head = encoder.encode(JSON.stringify(header));
    const pack = new Uint8Array(4 + head.length + offset);
    new DataView(pack.buffer).setUint32(0, head.length);
    pack.set(head, 4);
    let at = 4 + head.length;
    for (const [, { bytes }] of group) {
      pack.set(bytes, at);
      at += bytes.length;
    }
    return pack;
  });
}

/**
 * Reads a stream a piece at a time without holding more of it than was asked for.
 * @param {ReadableStreamDefaultReader<Uint8Array>} reader
 */
function pieces(reader) {
  /** @type {Uint8Array | null} */
  let chunk = null;
  let at = 0;
  const more = async () => {
    const { done, value } = await reader.read();
    if (done) return false;
    chunk = value;
    at = 0;
    return true;
  };
  return {
    /** The next `length` bytes, or null when the stream ends first. @param {number} length */
    async take(length) {
      const out = new Uint8Array(length);
      let filled = 0;
      while (filled < length) {
        if ((!chunk || at >= chunk.length) && !(await more())) return null;
        const part = /** @type {Uint8Array} */ (chunk).subarray(at, at + (length - filled));
        out.set(part, filled);
        filled += part.length;
        at += part.length;
      }
      return out;
    },
    /** Passes over `length` bytes; false when the stream ends first. @param {number} length */
    async skip(length) {
      let left = length;
      while (left > 0) {
        if ((!chunk || at >= chunk.length) && !(await more())) return false;
        const step = Math.min(left, /** @type {Uint8Array} */ (chunk).length - at);
        at += step;
        left -= step;
      }
      return true;
    },
  };
}

// How many packs each kind has, per asset binding (a deploy replaces every isolate, so for the
// isolate's life). A deploy that baked no packs (vinext dev, the tests, one that skipped the
// prerender) has no index; that is asked again after a while rather than on every page.
const NO_INDEX_MS = 60_000;
/** @type {WeakMap<object, { until: number, counts: Promise<Record<string, number> | null> }>} */
const indexes = new WeakMap();

/** @param {{ fetch(request: Request): Promise<Response> }} assets @param {number} now */
function packCounts(assets, now) {
  const held = indexes.get(assets);
  if (held && now < held.until) return held.counts;
  const entry = { until: Infinity, counts: /** @type {Promise<Record<string, number> | null>} */ (Promise.resolve(null)) };
  entry.counts = (async () => {
    try {
      const file = await assets.fetch(new Request(`https://assets.local${PACK_INDEX_PATH}`));
      if (file.status !== 200) {
        await file.body?.cancel();
        entry.until = now + NO_INDEX_MS;
        return null;
      }
      return /** @type {Record<string, number>} */ (JSON.parse(await file.text()));
    } catch {
      entry.until = now + NO_INDEX_MS;
      return null;
    }
  })();
  indexes.set(assets, entry);
  return entry.counts;
}

/**
 * The entry `key` of `kind` as the deploy packed it, or null when it packed none: a deal published
 * since, a deploy without packs, a file that could not be read. Never throws; a miss is left to
 * whatever the caller does without a baked copy.
 * @param {{ fetch(request: Request): Promise<Response> } | undefined} assets
 * @param {string} kind
 * @param {string} key
 * @param {number} [now]
 * @returns {Promise<{ bytes: Uint8Array, tag: string } | null>}
 */
export async function packedEntry(assets, kind, key, now = Date.now()) {
  if (!assets || !KIND.test(kind)) return null;
  /** @type {ReadableStreamDefaultReader<Uint8Array> | null} */
  let reader = null;
  try {
    const counts = await packCounts(assets, now);
    const files = counts && Object.hasOwn(counts, kind) ? counts[kind] : 0;
    if (!Number.isInteger(files) || files < 1) return null;
    const file = await assets.fetch(new Request(`https://assets.local${packPath(kind, packIndex(key, files))}`));
    if (file.status !== 200 || !file.body) {
      await file.body?.cancel();
      return null;
    }
    reader = file.body.getReader();
    const stream = pieces(reader);
    const size = await stream.take(4);
    if (!size) return null;
    const head = await stream.take(new DataView(size.buffer).getUint32(0));
    if (!head) return null;
    const header = JSON.parse(decoder.decode(head));
    if (!Object.hasOwn(header, key)) return null;
    const [offset, length, tag] = header[key];
    if (!(await stream.skip(offset))) return null;
    const bytes = await stream.take(length);
    return bytes ? { bytes, tag: String(tag) } : null;
  } catch {
    return null;
  } finally {
    // The rest of the pack is other pages; it is not read.
    await reader?.cancel().catch(() => {});
  }
}
