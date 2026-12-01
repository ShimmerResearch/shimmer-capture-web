/**
 * Which engine runs the page, and loading shimmer-host-core's when it is that one.
 *
 * The page runs on the vendored shimmer-web-sdk unless it is opened with
 * `?engine=core`, which puts shimmer-host-core's library (its TypeScript
 * binding over the core built as WebAssembly) under the same UI instead
 * (DEV-1602). The web SDK stays the default: this is the start of the move,
 * not the move.
 *
 * The library is loaded on demand, so a page on the web SDK never fetches it.
 * Its build lives in `vendor/logandstream/`, which `sync-host-core.ps1` fills
 * from a shimmer-host-core checkout and git ignores: shimmer-host-core is
 * private and this repository is public, so its build must not enter this
 * repository's history.
 */

const VENDOR = new URL("../../vendor/logandstream/", import.meta.url);

/** The developer's standing choice, for a harness that builds its own URLs
 * (verify.mjs): `localStorage["shimmerCapture.engine"] = "core"`. */
export const ENGINE_STORAGE_KEY = "shimmerCapture.engine";

/**
 * "core" when the page was opened with ?engine=core, else "sdk". With no
 * engine in the URL, the developer's standing choice in localStorage, if any;
 * the URL wins, so ?engine=sdk always gets the web SDK.
 */
export function engineFromUrl(search = globalThis.location?.search ?? "") {
  let v = new URLSearchParams(search).get("engine");
  if (v === null) {
    try {
      v = globalThis.localStorage?.getItem(ENGINE_STORAGE_KEY) ?? null;
    } catch {
      v = null;
    }
  }
  return v === "core" || v === "host-core" ? "core" : "sdk";
}

let loading = null;

/**
 * shimmer-host-core's library and its binding's classes, loaded once.
 *
 * @returns {Promise<{lib: object, api: object, web: object, source: object|null, loadMs: number, wasmBytes: number}>}
 */
export function loadHostCore() {
  loading ??= (async () => {
    const t0 = performance.now();
    /* `web` is the binding's browser links: the Bluetooth module update runs
       over its BleLink's update channel (client.js). */
    const [api, wasm, web] = await Promise.all([
      import(new URL("index.js", VENDOR).href),
      import(new URL("wasm.js", VENDOR).href),
      import(new URL("web.js", VENDOR).href),
    ]);
    const res = await fetch(new URL("shimmer_logandstream.wasm", VENDOR));
    if (!res.ok) {
      throw new Error(
        `vendor/logandstream/shimmer_logandstream.wasm: HTTP ${res.status} — run sync-host-core.ps1 first`,
      );
    }
    const bytes = await res.arrayBuffer();
    const lib = await wasm.loadWasm(bytes);
    let source = null;
    try {
      const s = await fetch(new URL("source.json", VENDOR));
      if (s.ok) source = await s.json();
    } catch {
      /* the stamp is informational */
    }
    return {
      lib,
      api,
      web,
      source,
      loadMs: performance.now() - t0,
      wasmBytes: bytes.byteLength,
    };
  })();
  loading.catch(() => {
    loading = null;
  });
  return loading;
}
