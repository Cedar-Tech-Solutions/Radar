// What a deploy's packs would hold for a test's baked pages and share cards, as files for a stand-in
// asset binding: `{ "/en/deals/x": html }` becomes the pack that page is in and the index beside it,
// built by the function the deploy builds them with (app/deploy-packs.mjs), with pages gzipped and
// tagged the way scripts/prerender-deals.mjs does it. Addresses that are files in a deploy (the home
// page, the static pages) are left out, for the test to serve as it serves any file.
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { PACK_INDEX_PATH, buildPacks, packPath } from "../app/deploy-packs.mjs";

/** The kind and key the Worker asks for at `pathname`, or null when the address is a file of its own. */
export function packedAddress(pathname) {
  const deal = /^\/(en|fr|es)\/deals\/([^/]+)$/.exec(pathname);
  if (deal) return { kind: `deals-${deal[1]}`, key: deal[2], page: true };
  if (/^\/en\/cities(\/[^/]+){0,2}$/.test(pathname)) return { kind: "guides", key: pathname.slice("/en/".length), page: true };
  const card = /^\/og\/(deals|cities)\/(.+)\.png$/.exec(pathname);
  if (card) return { kind: `og-${card[1]}`, key: card[2], page: false };
  return null;
}

export const tagOf = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/** `{ path: Uint8Array }` for every pack file the pages and cards in `baked` make, index included; empty when it holds none. */
export function packFiles(baked, packBytes) {
  const kinds = new Map();
  for (const [pathname, body] of Object.entries(baked)) {
    const address = packedAddress(pathname);
    if (!address) continue;
    const raw = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);
    if (!kinds.has(address.kind)) kinds.set(address.kind, new Map());
    kinds.get(address.kind).set(address.key, { bytes: address.page ? gzipSync(raw) : raw, tag: tagOf(raw) });
  }
  const files = {};
  if (!kinds.size) return files;
  const index = {};
  for (const [kind, entries] of kinds) {
    const packs = buildPacks(entries, packBytes);
    index[kind] = packs.length;
    packs.forEach((pack, number) => { files[packPath(kind, number)] = pack; });
  }
  files[PACK_INDEX_PATH] = Buffer.from(JSON.stringify(index));
  return files;
}

/** `baked` as a deploy would hold it: the packed pages and cards replaced by their pack files, everything else as it was. */
export function asDeployed(baked, packBytes) {
  const files = { ...packFiles(baked, packBytes) };
  for (const [pathname, body] of Object.entries(baked)) if (!packedAddress(pathname)) files[pathname] = body;
  return files;
}
