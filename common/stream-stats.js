/**
 * Live stream statistics strip: achieved rate, expected rate, packet loss, CRC
 * state, throughput, frame count, duration, and the share of packets the
 * library says arrived.
 *
 * The strip draws; the numbers come from a figures source, one per engine
 * (DEV-1803), as the calibration editors take their codecs:
 *
 * - {@link webSdkStreamFigures}, the default and `?engine=sdk`'s: the web SDK's
 *   `StreamStatsTracker`, fed one `recordPacket` per frame. It owns the hard
 *   parts: loss from gaps in the *device* clock rather than host receive time
 *   (host Bluetooth buffering bunches packets together and would otherwise
 *   invent gaps), and throughput over a sliding window of receive time.
 * - `hostCoreStreamFigures` (common/host-core/stream-figures.js), on the
 *   host-core engine: shimmer-host-core's `StreamFigures` and the library's
 *   CRC failure count.
 *
 * A source is `{ reset(rateHz, frameBytes), onFrame(oc, recvMillis),
 * read(nowMs) }`, and `read` gives `{ frames, rateHz, lossPct, crcChecked,
 * crcFails, throughputBps, durationMs, receivedPct }`, null for what it cannot
 * know.
 *
 *   import { createStreamStats } from "./common/stream-stats.js";
 *
 * No DOM access at import time.
 */

import { StreamStatsTracker } from "../vendor/shimmer-web-sdk.esm.js";
import { el, fmtDuration, fmtHz } from "./ui-chrome.js";

/**
 * Device clock: the Shimmer3/Shimmer3R stream timestamp counts 32.768 kHz
 * ticks, so one tick is 1/32.768 ms.
 */
const TICKS_PER_MS = 32.768;

/** The stream timestamp is 24-bit, so it wraps every 2^24 ticks (512 s). */
const TIMESTAMP_MODULO = 1 << 24;

/**
 * Half the modulo. A backwards step larger than this is a wrap; a smaller one
 * is an out-of-order or duplicated frame, which must NOT add 512 s to the
 * clock — that would read as a colossal gap and drive loss to 100%.
 */
const WRAP_THRESHOLD = TIMESTAMP_MODULO / 2;

/** Redraw cadence. Faster than this is unreadable and costs frame time. */
const RENDER_INTERVAL_MS = 500;

/**
 * The tracker keys sub-streams so a multi-FIFO sensor can be accounted for
 * separately. A Shimmer3 frame is one interleaved packet carrying exactly one
 * sample of everything, so there is a single sub-stream.
 */
const STREAM_KEY = "shimmer3";
const STREAM_LABEL = "Shimmer3";
const SENSOR_ID = 0;

const CELLS = [
  { key: "rate", label: "Rate" },
  { key: "expected", label: "Expected" },
  { key: "loss", label: "Loss" },
  { key: "crc", label: "CRC" },
  { key: "throughput", label: "Throughput" },
  { key: "frames", label: "Frames" },
  { key: "duration", label: "Duration" },
  { key: "received", label: "Received" },
];

/**
 * The web SDK's figures: its `StreamStatsTracker`, fed one `recordPacket` per
 * Shimmer3/Shimmer3R frame.
 *
 * @param {object} [opts]
 * @param {number} [opts.windowMillis=2000] sliding window for rate/throughput
 */
export function webSdkStreamFigures(opts = {}) {
  const tracker = new StreamStatsTracker({
    windowMillis: opts.windowMillis ?? 2000,
  });

  /** Configured rate, for the tracker's loss maths. */
  let expectedHz = null;
  /** Fallback frame size when a frame does not carry its own bytes. */
  let defaultFrameBytes = 0;

  // Device-clock unwrapping state.
  let lastTicks = null;
  let wrapOffsetTicks = 0;

  let frames = 0;
  /** Last frame's CRC verdict; null means the link carries no CRC. */
  let lastCrcOk = null;

  /**
   * Device time for this frame, in milliseconds on a monotonic clock.
   *
   * @param {number|undefined} ticks raw 24-bit TIMESTAMP value
   * @returns {number|null} null when the frame carries no timestamp
   */
  function deviceMillis(ticks) {
    if (!Number.isFinite(ticks)) return null;
    const raw = ticks % TIMESTAMP_MODULO;
    if (lastTicks !== null && raw < lastTicks - WRAP_THRESHOLD) {
      wrapOffsetTicks += TIMESTAMP_MODULO;
    }
    lastTicks = raw;
    return (wrapOffsetTicks + raw) / TICKS_PER_MS;
  }

  return {
    engine: "sdk",
    reset(rateHz, frameBytes) {
      tracker.reset();
      expectedHz = rateHz;
      defaultFrameBytes = frameBytes;
      lastTicks = null;
      wrapOffsetTicks = 0;
      frames = 0;
      lastCrcOk = null;
    },
    /**
     * @param {{
     *   fields: {name: string, value: number}[],
     *   raw?: Uint8Array|null,
     *   crcOk?: boolean|null,
     * }} oc `crcOk` is the frame's link-CRC verdict: true verified, false
     *   failed, and null or absent means the link carries no CRC — which is
     *   not the same as a pass and is rendered differently.
     * @param {number} recv host receive time
     */
    onFrame(oc, recv) {
      let ticks;
      for (const f of oc?.fields ?? []) {
        if (f.name === "TIMESTAMP") {
          ticks = f.value;
          break;
        }
      }
      const tsMillis = deviceMillis(ticks);
      const byteLength = oc?.raw?.byteLength ?? defaultFrameBytes;

      tracker.recordPacket({
        sensorId: SENSOR_ID,
        byteLength,
        // The sensor appends a CRC only after SET_CRC_COMMAND, so this is
        // null on an unchecked link — null, not false, which would report
        // every frame as a CRC failure.
        crcOk: oc?.crcOk ?? null,
        recvMillis: recv,
        contributions: [
          {
            key: STREAM_KEY,
            label: STREAM_LABEL,
            samplingRateHz: expectedHz,
            // One interleaved sample of every enabled channel per frame.
            sampleCount: 1,
            firstSampleMillis: tsMillis,
            lastSampleMillis: tsMillis,
          },
        ],
      });
      frames++;
      lastCrcOk = oc?.crcOk ?? null;
      /* The tracker counts CRC failures through recordCrcFail, NOT from the
         `crcOk` passed to recordPacket above - that field is carried for the
         per-packet record and does not feed the counter (StreamStats.ts:203).
         Without this call `totalCrcFails` stays 0 and the CRC cell reads "ok"
         however many frames failed, which is the one thing the cell exists to
         report. */
      if (oc?.crcOk === false) tracker.recordCrcFail(SENSOR_ID);
    },
    read(nowMs) {
      const snap = tracker.snapshot(nowMs);
      const stream = snap.perSensor?.[SENSOR_ID]?.streams?.[0];
      return {
        frames,
        rateHz: stream?.windowSampleRateHz ?? null,
        // No expected rate means loss is unknowable, not zero — the tracker
        // reports 0 in that case, which would be a lie on screen.
        lossPct:
          expectedHz !== null && snap.totalPackets > 1 ? snap.lossPct : null,
        crcChecked: frames > 0 && lastCrcOk !== null,
        crcFails: snap.totalCrcFails,
        throughputBps: snap.throughputBps || null,
        durationMs: frames ? snap.durationMillis : null,
        // The library's packet reception rate: the web SDK has no such figure.
        receivedPct: null,
      };
    },
  };
}

/**
 * Create the stats strip.
 *
 * @param {HTMLElement} container a `.stats` element; its cells are built here
 * @param {object} [opts]
 * @param {number} [opts.windowMillis=2000] the web SDK tracker's sliding window
 * @param {ReturnType<typeof webSdkStreamFigures>} [opts.figures] where the
 *   numbers come from; the web SDK's tracker when absent
 * @returns {{
 *   reset: (rateHz?: number|null, frameBytes?: number) => void,
 *   onFrame: (oc: object, recvMillis?: number) => void,
 *   render: () => void,
 *   read: () => object,
 *   engine: string,
 * }}
 */
export function createStreamStats(container, opts = {}) {
  const figures =
    opts.figures ?? webSdkStreamFigures({ windowMillis: opts.windowMillis });

  /** Configured rate, for the "Expected" cell. */
  let expectedHz = null;
  let lastRenderMs = 0;

  container.classList.add("stats");
  /** @type {Record<string, HTMLElement>} */
  const values = {};
  container.replaceChildren(
    ...CELLS.map((c) => {
      const value = el("div", { class: "stat-value", text: "–" });
      values[c.key] = value;
      return el(
        "div",
        null,
        el("div", { class: "stat-label", text: c.label }),
        value,
      );
    }),
  );

  /**
   * Clear all counters. Call whenever streaming (re)starts.
   *
   * @param {number|null} [rateHz] the configured rate; loss is measured
   *   against it, so without it the loss cell reads "–"
   * @param {number} [frameBytes] the schema's frame size, used when a frame
   *   arrives without its raw bytes attached
   */
  function reset(rateHz = null, frameBytes = 0) {
    expectedHz = Number.isFinite(rateHz) && rateHz > 0 ? rateHz : null;
    figures.reset(expectedHz, Number.isFinite(frameBytes) ? frameBytes : 0);
    lastRenderMs = 0;
    render();
  }

  /**
   * Account for one decoded frame.
   *
   * @param {object} oc the frame
   * @param {number} [recvMillis] host receive time; defaults to `performance.now()`
   */
  function onFrame(oc, recvMillis) {
    const recv = Number.isFinite(recvMillis) ? recvMillis : performance.now();
    figures.onFrame(oc, recv);
    if (recv - lastRenderMs >= RENDER_INTERVAL_MS) render();
  }

  /** The figures now. */
  function read() {
    return figures.read(performance.now());
  }

  /**
   * Paint the strip now. `onFrame` calls this at most every 500 ms; a page
   * should call it once more after stopping, so the final numbers are shown
   * rather than whatever the last throttled frame left behind.
   */
  function render() {
    lastRenderMs = performance.now();
    const f = read();

    values.rate.textContent = fmtHz(f.rateHz);
    values.expected.textContent = fmtHz(expectedHz);

    const lossKnown = f.lossPct !== null;
    values.loss.textContent = lossKnown ? `${f.lossPct.toFixed(1)} %` : "–";
    values.loss.classList.toggle("bad", lossKnown && f.lossPct >= 5);
    values.loss.classList.toggle(
      "warn",
      lossKnown && f.lossPct >= 1 && f.lossPct < 5,
    );

    // Distinguishes "no CRC on this link" from "CRC on and every frame good",
    // which is the whole reason for turning it on.
    values.crc.textContent = !f.crcChecked
      ? "off"
      : f.crcFails
        ? `${f.crcFails} bad`
        : "ok";
    values.crc.classList.toggle("bad", f.crcChecked && f.crcFails > 0);

    values.throughput.textContent = f.throughputBps
      ? `${(f.throughputBps / 1024).toFixed(1)} kB/s`
      : "–";
    values.frames.textContent = f.frames.toLocaleString();
    values.duration.textContent =
      f.frames && f.durationMs !== null ? fmtDuration(f.durationMs) : "–";

    /* The library's packet reception rate for the stream: the share of the
       packets the device sent that arrived. The web SDK engine has no such
       figure, and says so. */
    values.received.textContent =
      f.receivedPct === null ? "–" : `${f.receivedPct.toFixed(1)} %`;
    values.received.classList.toggle(
      "warn",
      f.receivedPct !== null && f.receivedPct < 99,
    );
  }

  return {
    reset,
    onFrame,
    render,
    read,
    /** Whose figures these are now: "sdk" or "host-core". */
    get engine() {
      return figures.engine;
    },
  };
}
