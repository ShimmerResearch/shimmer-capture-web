/**
 * Which engine runs the page, and loading shimmer-host-core's when it is that one.
 *
 * Two engines can run under the same UI: shimmer-host-core's library (its
 * TypeScript binding over the core built as WebAssembly, DEV-1602) and the
 * vendored shimmer-web-sdk's own protocol code. `DEFAULT_ENGINE` says which
 * one a page opened with no choice gets (DEV-1647); `?engine=sdk` or
 * `?engine=core` overrides it.
 *
 * The library is loaded on demand, so a page on the web SDK never fetches it.
 * Its build lives in `vendor/logandstream/`, which `sync-host-core.ps1` fills
 * from a shimmer-host-core checkout. A library that won't load leaves the page
 * on the web SDK, saying so.
 */

const VENDOR = new URL("../../vendor/logandstream/", import.meta.url);

/** The engine a page gets when neither the URL nor a standing choice names
 * one: "core" (shimmer-host-core) or "sdk" (the web SDK).
 *
 * The web SDK for now. The library's build (`vendor/logandstream/`) is
 * git-ignored while shimmer-host-core is private, so the published page has
 * no host-core to run. This becomes "core" in the commit that adds that build
 * (DEV-1647), together with verify.mjs's default-engine check. */
export const DEFAULT_ENGINE = "sdk";

/** The developer's standing choice, for a harness that builds its own URLs
 * (verify.mjs): `localStorage["shimmerCapture.engine"] = "core"`. */
export const ENGINE_STORAGE_KEY = "shimmerCapture.engine";

/** An engine's name as the URL or a standing choice may spell it, or null. */
function parseEngine(v) {
  const s = String(v ?? "")
    .trim()
    .toLowerCase();
  if (s === "core" || s === "host-core" || s === "hostcore") return "core";
  if (s === "sdk" || s === "web-sdk" || s === "websdk") return "sdk";
  return null;
}

/**
 * The engine to run, and where the choice came from.
 *
 * The URL's `engine` wins, then the standing choice in localStorage, then
 * `DEFAULT_ENGINE`. A value that names no engine is ignored, and reported as
 * `ignored` so the page can say so.
 *
 * @returns {{engine: "core"|"sdk", from: "url"|"stored"|"default", ignored: string|null}}
 */
export function chooseEngine(search = globalThis.location?.search ?? "") {
  const raw = new URLSearchParams(search).get("engine");
  const fromUrl = parseEngine(raw);
  if (fromUrl) return { engine: fromUrl, from: "url", ignored: null };
  let stored = null;
  try {
    stored = globalThis.localStorage?.getItem(ENGINE_STORAGE_KEY) ?? null;
  } catch {
    stored = null;
  }
  const fromStore = parseEngine(stored);
  const ignored =
    raw !== null ? raw : stored !== null && !fromStore ? stored : null;
  if (fromStore) return { engine: fromStore, from: "stored", ignored };
  return { engine: DEFAULT_ENGINE, from: "default", ignored };
}

/** "core" or "sdk": `chooseEngine()`'s engine alone. */
export function engineFromUrl(search = globalThis.location?.search ?? "") {
  return chooseEngine(search).engine;
}

/**
 * This page's URL with the engine set to `engine`, everything else kept.
 * Where the URL needn't name it (the default, with no standing choice saying
 * otherwise) it leaves `engine` out, so the URL stays as a first visit's.
 */
export function urlForEngine(engine, href = globalThis.location?.href ?? "") {
  const url = new URL(href);
  url.searchParams.delete("engine");
  if (chooseEngine(url.search).engine !== engine) {
    url.searchParams.set("engine", engine);
  }
  return url.href;
}

/**
 * Which shimmer-host-core build is running, from the library itself and the
 * stamp `sync-host-core.ps1` writes beside it.
 *
 * The library's own version and ABI version are what the core reports, so
 * they can't drift from the build. The commit, branch and sync time come
 * from the stamp; the crate's version is rarely bumped, so the commit is
 * what tells two builds apart.
 *
 * @param {{lib: object, source: object|null, wasmBytes: number}} hostCore what `loadHostCore` resolved with
 * @returns {{version: string|null, abi: number|null, commit: string|null, short: string|null,
 *            branch: string|null, dirty: boolean, synced: string|null, wasmKiB: number,
 *            label: string, detail: string}}
 */
export function hostCoreVersion(hostCore) {
  const read = (f) => {
    try {
      return f() ?? null;
    } catch {
      return null;
    }
  };
  const src = hostCore?.source ?? {};
  /* The library's word first; the stamp's for a library too old to say. */
  const version =
    read(() => hostCore?.lib?.version) ??
    (typeof src.version === "string" ? src.version : null);
  const abi =
    read(() => hostCore?.lib?.abiVersion) ??
    (Number.isInteger(src.abi) ? src.abi : null);
  const commit = typeof src.commit === "string" ? src.commit : null;
  const short = commit ? commit.slice(0, 7) : null;
  const dirty = src.dirty === true;
  const wasmKiB = Math.round((hostCore?.wasmBytes ?? 0) / 1024);
  const label =
    `host-core ${version ?? "?"}` +
    (abi !== null ? ` · ABI ${abi}` : "") +
    (short ? ` · ${short}${dirty ? "+" : ""}` : "");
  const detail = [
    `shimmer-host-core ${version ?? "(version unknown)"}`,
    abi !== null ? `ABI ${abi}` : null,
    commit
      ? `commit ${short}${src.branch ? ` (${src.branch})` : ""}${dirty ? ", built with uncommitted changes" : ""}`
      : "commit unknown (no source.json)",
    src.synced ? `synced ${src.synced}` : null,
    wasmKiB ? `${wasmKiB} KiB of WebAssembly` : null,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    version,
    abi,
    commit,
    short,
    branch: src.branch ?? null,
    dirty,
    synced: src.synced ?? null,
    wasmKiB,
    label,
    detail,
  };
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
