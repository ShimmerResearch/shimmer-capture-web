/**
 * The stats strip's figures on the host-core engine (DEV-1803), from
 * shimmer-host-core's `StreamFigures`, the library's own CRC count, and a
 * receive window kept here.
 *
 * From the library's `StreamFigures`, fed each sample's values as the library
 * gives them:
 * - **Loss** is the samples missing by the device's own timestamps, the
 *   library's calibrated `Timestamp`, already unwrapped across the 24-bit
 *   counter's 512 s wrap. A step longer than one and a half sample periods
 *   lacks `round(step / period) - 1` samples: the web SDK tracker's rule,
 *   without the page unwrapping the raw counter itself.
 * - **Received** is the library's packet reception rate for the stream
 *   (`Packet_Reception_Rate_Trial`), which the web SDK does not give.
 * - **Duration** runs from the first sample.
 *
 * **CRC.** The library drops a packet that fails the link CRC before the page
 * sees it, so the page cannot count failures from its frames, as the web SDK
 * tracker does. The cell shows the library's own count since the stream began.
 *
 * **Rate and throughput** keep the web SDK tracker's rules, which
 * `StreamFigures` does not have:
 * - Both use a window of the last two seconds of arrivals.
 * - The rate is measured over the samples' span on the device's clock, not
 *   this host's arrival time. So Bluetooth delivering packets in bursts
 *   neither raises nor lowers it. `StreamFigures.rateHz` counts arrivals over
 *   one second of host time, which wanders by a sample or two.
 * - Throughput is the bytes over the window's arrival span.
 * - A stream whose last packet is older than the window, or than three of its
 *   intervals, reads 0 for both.
 *
 * Same shape as the web SDK tracker's source in common/stream-stats.js.
 */

/** The tracker's default window. */
const WINDOW_MS = 2000;

/**
 * @param {object} capture shimmer-host-core's `capture` module (`StreamFigures`)
 * @param {object} opts
 * @param {() => {crcMode: number, crcFailures: number}|null} opts.link the
 *   link's CRC mode and the library's count of packets that failed it, now
 * @param {number} [opts.windowMillis=2000] the rate and throughput window
 */
export function hostCoreStreamFigures(capture, opts) {
  const windowMs = opts.windowMillis ?? WINDOW_MS;
  let figures = null;
  let channels = null;
  let expectedHz = null;
  let frameBytes = 0;
  let crcAtStart = 0;
  let frames = 0;
  /** The window: one `{t, dev}` per sample, arrival time and device time. */
  let ring = [];
  /** The link's last reading. A closed session refuses to be asked, and the
   * strip is painted once more after the link drops, with what it last said. */
  let lastLink = null;

  function link() {
    try {
      const now = opts.link();
      if (now) lastLink = now;
    } catch {
      /* the session has closed: keep the last reading */
    }
    return lastLink;
  }

  /** Drop what fell out of the window, keeping two to measure a stall by. */
  function prune(nowMs) {
    const cutoff = nowMs - windowMs;
    let i = 0;
    while (i < ring.length - 2 && ring[i].t < cutoff) i++;
    if (i > 0) ring = ring.slice(i);
  }

  /** No packet for longer than the window, or than three of its intervals. */
  function stalled(nowMs) {
    if (!ring.length) return true;
    const newest = ring[ring.length - 1].t;
    const avg =
      ring.length >= 2 ? (newest - ring[0].t) / (ring.length - 1) : windowMs;
    return nowMs - newest > Math.max(windowMs, 3 * avg);
  }

  /** Samples per second over their span on the device's clock. */
  function windowRateHz(nowMs) {
    if (stalled(nowMs)) return 0;
    let first = Infinity;
    let last = -Infinity;
    for (const e of ring) {
      if (!Number.isFinite(e.dev)) continue;
      if (e.dev < first) first = e.dev;
      if (e.dev > last) last = e.dev;
    }
    const span = last - first;
    return span > 0 && ring.length > 1 ? ((ring.length - 1) / span) * 1000 : 0;
  }

  /** Bytes per second over the window's arrival span, counted after its first. */
  function windowThroughputBps(nowMs) {
    if (ring.length < 2 || stalled(nowMs) || frameBytes <= 0) return 0;
    const span = ring[ring.length - 1].t - ring[0].t;
    return span > 0 ? ((ring.length - 1) * frameBytes * 1000) / span : 0;
  }

  return {
    engine: "host-core",
    reset(rateHz, bytes) {
      figures = null;
      channels = null;
      expectedHz = rateHz;
      frameBytes = bytes;
      frames = 0;
      ring = [];
      lastLink = null;
      crcAtStart = link()?.crcFailures ?? 0;
    },
    onFrame(oc, recvMillis) {
      /* One StreamFigures per channel list: a configuration change mid-stream
         starts the counts again, as a new stream does. */
      if (!figures || oc?.channels !== channels) {
        channels = oc?.channels ?? null;
        if (!channels) return;
        figures = new capture.StreamFigures(
          channels,
          expectedHz ?? NaN,
          recvMillis,
        );
        ring = [];
      }
      figures.sample(oc.values, recvMillis);
      const dev = figures.deviceAt >= 0 ? oc.values[figures.deviceAt] : NaN;
      ring.push({ t: recvMillis, dev });
      prune(recvMillis);
      frames++;
    },
    read(nowMs) {
      const now = link();
      // As the web SDK source: "off" until a frame has come over a checked link.
      const crcChecked = frames > 0 && (now?.crcMode ?? 0) > 0;
      const crcFails = Math.max(0, (now?.crcFailures ?? 0) - crcAtStart);
      if (!figures) {
        return {
          frames,
          rateHz: null,
          lossPct: null,
          crcChecked,
          crcFails,
          throughputBps: null,
          durationMs: null,
          receivedPct: null,
        };
      }
      prune(nowMs);
      const total = figures.samples + figures.missing;
      return {
        frames,
        rateHz: windowRateHz(nowMs),
        // No expected rate means loss is unknowable, not zero.
        lossPct:
          expectedHz !== null && figures.samples > 1
            ? (total > 0 ? figures.missing / total : 0) * 100
            : null,
        crcChecked,
        crcFails,
        throughputBps: windowThroughputBps(nowMs) || null,
        durationMs: nowMs - figures.startedMs,
        receivedPct: Number.isFinite(figures.received)
          ? figures.received
          : null,
      };
    },
  };
}
