/**
 * Which engine runs the page, and loading shimmer-host-core's when it is that one.
 *
 * Two engines can run under the same UI: shimmer-host-core's library (its
 * TypeScript binding over the core built as WebAssembly, DEV-1602) and the
 * vendored shimmer-web-sdk's own protocol code. `DEFAULT_ENGINE` says which
 * one a page opened with no choice gets (DEV-1647); `?engine=sdk` or
 * `?engine=core` overrides it, and so does `?engine-sdk` or `?engine-core`.
 *
 * The library is loaded on demand, so a page on the web SDK never fetches it.
 * Its build is committed in `vendor/host-core/`, which `sync-host-core.ps1`
 * fills from shimmer-host-core's main branch. A library that won't load leaves
 * the page on the web SDK, saying so, and a build that isn't on the server at
 * all (`HostCoreMissingError`) is told apart from one that failed.
 */

const VENDOR = new URL("../../vendor/host-core/", import.meta.url);

/** The engine a page gets when neither the URL nor a standing choice names
 * one: "core" (shimmer-host-core) or "sdk" (the web SDK).
 *
 * shimmer-host-core, since its build was committed beside the page
 * (DEV-1647). verify.mjs's default-engine check pins it, so a change here is
 * made on purpose. */
export const DEFAULT_ENGINE = "core";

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

/** A parameter that names an engine in its key, as people type it:
 * `?engine-core`, `?engine-sdk` (or with `_`). */
const ENGINE_KEY = /^engine[-_](.+)$/i;

/**
 * The engine the URL asks for, and the parameter as written, or null when it
 * asks for none. `?engine=core` first, then a key that names one
 * (`?engine-core`), so either spelling works.
 */
function engineInUrl(search) {
  const params = new URLSearchParams(search);
  const value = params.get("engine");
  if (value !== null) {
    return { engine: parseEngine(value), param: `engine=${value}`, raw: value };
  }
  for (const key of params.keys()) {
    const m = ENGINE_KEY.exec(key);
    if (m) return { engine: parseEngine(m[1]), param: key, raw: key };
  }
  return null;
}

/**
 * The engine to run, and where the choice came from.
 *
 * The URL wins (`?engine=core` or `?engine-core`), then the standing choice
 * in localStorage, then `DEFAULT_ENGINE`. A value that names no engine is
 * ignored, and reported as `ignored` so the page can say so. `param` is the
 * URL's parameter as written, when the URL decided.
 *
 * @returns {{engine: "core"|"sdk", from: "url"|"stored"|"default", ignored: string|null, param: string|null}}
 */
export function chooseEngine(search = globalThis.location?.search ?? "") {
  const asked = engineInUrl(search);
  if (asked?.engine) {
    return {
      engine: asked.engine,
      from: "url",
      ignored: null,
      param: asked.param,
    };
  }
  let stored = null;
  try {
    stored = globalThis.localStorage?.getItem(ENGINE_STORAGE_KEY) ?? null;
  } catch {
    stored = null;
  }
  const fromStore = parseEngine(stored);
  const ignored = asked
    ? asked.raw
    : stored !== null && !fromStore
      ? stored
      : null;
  if (fromStore) {
    return { engine: fromStore, from: "stored", ignored, param: null };
  }
  return { engine: DEFAULT_ENGINE, from: "default", ignored, param: null };
}

/** "core" or "sdk": `chooseEngine()`'s engine alone. */
export function engineFromUrl(search = globalThis.location?.search ?? "") {
  return chooseEngine(search).engine;
}

/**
 * This page's URL with the engine set to `engine`, everything else kept.
 * Every engine parameter goes first, either spelling, so none is left behind
 * to contradict the new one. Where the URL needn't name it (the default, with
 * no standing choice saying otherwise) it leaves `engine` out, so the URL
 * stays as a first visit's.
 */
export function urlForEngine(engine, href = globalThis.location?.href ?? "") {
  const url = new URL(href);
  url.searchParams.delete("engine");
  for (const key of [...url.searchParams.keys()]) {
    if (ENGINE_KEY.test(key)) url.searchParams.delete(key);
  }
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
 *            name: string, facts: string, detail: string}}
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
  /* The name the header shows, and the facts that tell two builds of one
     version apart, for its tooltip and the log (DEV-1782). */
  const name = `shimmer-host-core ${version ?? "(version unknown)"}`;
  const facts = [
    abi !== null ? `ABI ${abi}` : null,
    commit
      ? `commit ${short}${src.branch ? ` (${src.branch})` : ""}${dirty ? ", built with uncommitted changes" : ""}`
      : "commit unknown (no source.json)",
    src.synced ? `synced ${src.synced}` : null,
    wasmKiB ? `${wasmKiB} KiB of WebAssembly` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const detail = `${name}, ${facts}`;
  return {
    version,
    abi,
    commit,
    short,
    branch: src.branch ?? null,
    dirty,
    synced: src.synced ?? null,
    wasmKiB,
    name,
    facts,
    detail,
  };
}

/**
 * The library's build isn't on this server: `vendor/host-core/` answers
 * 404. Not a fault in the library: a copy of the page served without its
 * `vendor/` folder, or a branch from before the build was committed.
 */
export class HostCoreMissingError extends Error {
  constructor() {
    super("shimmer-host-core's build isn't on this server (vendor/host-core/)");
    this.name = "HostCoreMissingError";
  }
}

let present = null;

/**
 * Whether this server has the library's build: one HEAD request for its
 * entry module, made once. False only on a 404; any other answer, or none,
 * leaves the import to say what's wrong.
 *
 * @returns {Promise<boolean>}
 */
export function hostCoreAvailable() {
  present ??= fetch(new URL("index.js", VENDOR), {
    method: "HEAD",
    cache: "no-store",
  }).then(
    (res) => res.status !== 404,
    () => true,
  );
  return present;
}

let loading = null;

/**
 * shimmer-host-core's library and its binding's classes, loaded once.
 * Rejects with `HostCoreMissingError` when the build isn't on this server.
 *
 * @returns {Promise<{lib: object, api: object, web: object, capture: object, source: object|null, loadMs: number, wasmBytes: number}>}
 */
export function loadHostCore() {
  loading ??= (async () => {
    const t0 = performance.now();
    /* Asked first, so a missing build is told apart from a broken one,
       and the imports below aren't five failed requests. */
    if (!(await hostCoreAvailable())) throw new HostCoreMissingError();
    /* The library has a module per product family. The page drives two: the
       Shimmer3 and Shimmer3R (logandstream.js: ShimmerSession, DockSession and
       the decoders for their events) and the Bluetooth module's update
       (if820.js: its GATT service). The adapters read every name from `api`,
       the root's and those two families' together. `web` is the binding's
       browser links: the Bluetooth module update runs over its BleLink's
       update channel (client.js). `capture` is the library's own help for a
       capture app: the recording's layout and lines, and the stream's
       figures, which the recorder and the stats strip use on this engine
       (DEV-1803). */
    const [root, logandstream, if820, wasm, web, capture] = await Promise.all([
      import(new URL("index.js", VENDOR).href),
      import(new URL("logandstream.js", VENDOR).href),
      import(new URL("if820.js", VENDOR).href),
      import(new URL("wasm.js", VENDOR).href),
      import(new URL("web.js", VENDOR).href),
      import(new URL("capture.js", VENDOR).href),
    ]);
    const api = { ...root, ...logandstream, ...if820 };
    const res = await fetch(new URL("shimmer_host_core.wasm", VENDOR));
    if (!res.ok) {
      throw new Error(
        `vendor/host-core/shimmer_host_core.wasm: HTTP ${res.status} — run sync-host-core.ps1 first`,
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
      capture,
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
