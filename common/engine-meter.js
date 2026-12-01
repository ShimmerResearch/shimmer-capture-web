/**
 * How much of the main thread each engine costs, measured the same way for both
 * (DEV-1602).
 *
 * Both engines, the web SDK's client and shimmer-host-core's library, take the
 * bytes inside the transport's notify callback and decode them there, calling
 * the page's frame handler for each sample before the callback returns. So:
 *
 *   notify time  = everything done with a chunk, engine and page
 *   page time    = the page's own frame handler (plot, stats, recorder)
 *   engine time  = notify time - page time
 *
 * `wrapTransport` times the notify callback, `wrapFrameHandler` times the
 * page's handler, and `snapshot()` reports per second and in total. With the
 * host-core engine, the adapter's translation of each sample into the page's
 * frame shape is reported apart too (`frameMs`), because it is the adapter's
 * cost rather than the library's, and would go once the page reads the
 * library's samples directly.
 *
 * Nothing here touches `document`. `window.__engineMeter` is the live meter,
 * for a script driving the page over CDP.
 */

export function createEngineMeter(engine) {
  const zero = () => ({
    notifyMs: 0,
    pageMs: 0,
    frameMs: 0,
    chunks: 0,
    bytes: 0,
    samples: 0,
    maxNotifyMs: 0,
    longChunks: 0,
  });
  let total = zero();
  let win = zero();
  let since = performance.now();
  let winStart = since;
  let last = null;

  function add(field, v) {
    total[field] += v;
    win[field] += v;
  }

  const meter = {
    engine,
    /** A transport whose notify callbacks are timed. */
    wrapTransport(transport) {
      const onNotify = (cb) =>
        transport.onNotify((data) => {
          const t0 = performance.now();
          try {
            cb(data);
          } finally {
            const dt = performance.now() - t0;
            add("notifyMs", dt);
            add("chunks", 1);
            add("bytes", data?.length ?? 0);
            if (dt > total.maxNotifyMs) total.maxNotifyMs = dt;
            if (dt > win.maxNotifyMs) win.maxNotifyMs = dt;
            if (dt > 16) add("longChunks", 1);
          }
        });
      return new Proxy(transport, {
        get(target, prop) {
          if (prop === "onNotify") return onNotify;
          const v = Reflect.get(target, prop, target);
          return typeof v === "function" ? v.bind(target) : v;
        },
        has(target, prop) {
          return prop === "onNotify" || Reflect.has(target, prop);
        },
      });
    },
    /** The page's frame handler, timed. */
    wrapFrameHandler(fn) {
      return (frame) => {
        const t0 = performance.now();
        try {
          fn(frame);
        } finally {
          add("pageMs", performance.now() - t0);
          add("samples", 1);
        }
      };
    },
    /** The host-core adapter's translation of one sample, ms. */
    frameBuilt(ms) {
      add("frameMs", ms);
    },
    reset() {
      total = zero();
      win = zero();
      since = winStart = performance.now();
      last = null;
    },
    /**
     * The window since the last call (about a second when the stats strip
     * calls it) and the totals since the last reset.
     */
    snapshot() {
      const now = performance.now();
      const shape = (a, ms) => {
        const engineMs = Math.max(0, a.notifyMs - a.pageMs);
        return {
          wallMs: ms,
          samples: a.samples,
          chunks: a.chunks,
          bytes: a.bytes,
          engineMs,
          pageMs: a.pageMs,
          frameMs: a.frameMs,
          engineUsPerSample: a.samples ? (engineMs * 1000) / a.samples : NaN,
          libUsPerSample: a.samples
            ? ((engineMs - a.frameMs) * 1000) / a.samples
            : NaN,
          pageUsPerSample: a.samples ? (a.pageMs * 1000) / a.samples : NaN,
          enginePercent: ms > 0 ? (100 * engineMs) / ms : NaN,
          maxNotifyMs: a.maxNotifyMs,
          longChunks: a.longChunks,
        };
      };
      const out = {
        engine,
        window: shape(win, now - winStart),
        total: shape(total, now - since),
        heapMB: performance.memory
          ? performance.memory.usedJSHeapSize / 1048576
          : null,
      };
      win = zero();
      winStart = now;
      last = out;
      return out;
    },
    get last() {
      return last;
    },
  };
  globalThis.__engineMeter = meter;
  return meter;
}

/** One line for the log or the stats strip. */
export function formatEngineSnapshot(s) {
  const w = s.total;
  if (!w.samples) return `${s.engine}: no samples yet`;
  const f = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "-");
  return (
    `${s.engine}: engine ${f(w.engineUsPerSample)} µs/sample` +
    (w.frameMs > 0
      ? ` (library ${f(w.libUsPerSample)}, adapter ${f((w.frameMs * 1000) / w.samples)})`
      : "") +
    `, ${f(w.enginePercent, 2)} % of the main thread; page ${f(w.pageUsPerSample)} µs/sample; ` +
    `${w.samples} samples in ${w.chunks} chunks, worst chunk ${f(w.maxNotifyMs, 2)} ms` +
    (s.heapMB !== null ? `; JS heap ${f(s.heapMB)} MB` : "")
  );
}
