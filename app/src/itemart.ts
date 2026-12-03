// Item art for the inventory: loaded on demand from RePoE (only for items actually shown) and kept in
// the webview's persistent Cache Storage, so each image is downloaded once. Which file shows which
// base/unique comes from /item-art/map.json (tools/item-art/map.mjs).

type ArtMap = { source: string; bases: Record<string, string>; uniques: Record<string, string> };

const CACHE = "item-art-v1"; // bump to drop all cached images (e.g. after RePoE re-exports art)
let artMap: Promise<ArtMap | undefined> | undefined;
const loaded = new Map<string, Promise<string | undefined>>(); // art path -> object URL, per session

function loadMap() {
  artMap ??= fetch("/item-art/map.json")
    .then((r) => (r.ok ? (r.json() as Promise<ArtMap>) : undefined))
    .catch(() => undefined); // no map generated: tiles keep their text
  return artMap;
}

/** Image URL for an item (unique art by name, else its base's art), or undefined if there is none. */
export async function itemArtUrl(name: string, base: string | undefined, unique: boolean): Promise<string | undefined> {
  const map = await loadMap();
  const path = map && ((unique && map.uniques[name]) || (base && map.bases[base]));
  if (!map || !path) return undefined;
  let url = loaded.get(path);
  if (!url) {
    url = cachedImage(`${map.source}${path}.webp`);
    loaded.set(path, url);
    url.then((u) => u || loaded.delete(path)); // a failed download is retried next time
  }
  return url;
}

async function cachedImage(url: string): Promise<string | undefined> {
  try {
    const cache = await caches.open(CACHE);
    let res = await cache.match(url);
    if (!res) {
      res = await fetch(url);
      if (!res.ok) return undefined;
      await cache.put(url, res.clone());
    }
    return URL.createObjectURL(await res.blob());
  } catch {
    return navigator.onLine ? url : undefined; // no Cache Storage: let the <img> load it directly
  }
}
