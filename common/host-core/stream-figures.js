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
 * **Rate and throughput** are the library's window figures, which keep the
 * web SDK tracker's rules:
 * - Both use a window of the last two seconds of arrivals.
 * - The rate (`deviceRateHz`) is measured over the samples' span on the
 *   device's clock, not this host's arrival time. So Bluetooth delivering
 *   packets in bursts neither raises nor lowers it, as `rateHz`'s count of
 *   arrivals over one second does.
 * - Throughput (`throughputBps`) is the bytes over the window's arrival span.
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
 * @param {number} [opts.windowMillis=2000] the rate and throughput window,
 *   passed to the library's `StreamFigures`
 */
export function hostCoreStreamFigures(capture, opts) {
  const windowMs = opts.windowMillis ?? WINDOW_MS;
  let figures = null;
  let channels = null;
  let expectedHz = null;
  let frameBytes = 0;
  let crcAtStart = 0;
  let frames = 0;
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

  return {
    engine: "host-core",
    reset(rateHz, bytes) {
      figures = null;
      channels = null;
      expectedHz = rateHz;
      frameBytes = bytes;
      frames = 0;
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
          { packetBytes: frameBytes, windowMs },
        );
      }
      figures.sample(oc.values, recvMillis);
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
      const total = figures.samples + figures.missing;
      return {
        frames,
        rateHz: figures.deviceRateHz(nowMs),
        // No expected rate means loss is unknowable, not zero.
        lossPct:
          expectedHz !== null && figures.samples > 1
            ? (total > 0 ? figures.missing / total : 0) * 100
            : null,
        crcChecked,
        crcFails,
        throughputBps: figures.throughputBps(nowMs) || null,
        durationMs: nowMs - figures.startedMs,
        receivedPct: Number.isFinite(figures.received)
          ? figures.received
          : null,
      };
    },
  };
}
