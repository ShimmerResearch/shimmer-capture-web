/**
 * The recording on the host-core engine (DEV-1803): shimmer-host-core's own
 * layout of this page's file, over the library's sample values.
 *
 * The library writes this page's file itself: `recordingLayout("capture-web",
 * …)` gives its columns and units in the order the web SDK's recorder wrote
 * them (`HostTime_ms`, `TIMESTAMP`, `TIMESTAMP_CAL`, `Timestamp_Unix_CAL`,
 * each channel's `_RAW`, then each `_CAL`, with the web SDK's names), and
 * `recordingHeader` and `recordingRow` write its lines. So on this engine the
 * rows come from the library's values directly, rather than through the frame
 * `frames.js` builds for the plot and the web SDK's `objectClusterColumns`.
 * `common/dev/recording-parity.mjs` holds the file to the web SDK engine's.
 *
 * The library also keeps the packet's order: given the inquiry's channel IDs
 * (`inquiryChannelIds`, carried on each frame), it puts the raw columns, and
 * the calibrated ones outside the fixed groups, where the packet has them, as
 * the web SDK's recorder did. It writes the GSR counts as `GSR_RAW`.
 *
 * What the page adds is what only it knows:
 * - `Timestamp_Unix_CAL`: the page's own stream timeline places each sample
 *   (`frames.js`, `createTimeline`), so the frame's `Timestamp_Unix` fills it.
 *   As with the web SDK, the column is there when the first frame was placed.
 * - A pressure or temperature the library cannot compensate (no
 *   coefficients) is NaN. The web SDK streams such a channel raw-only, so its
 *   file has no `_CAL` column for it, and nor does this one: the columns are
 *   left out when the first frame has no calibrated value for them.
 */

/** Calibrated channels the web SDK leaves out when they cannot be calibrated. */
const RAW_ONLY_WITHOUT_COEFFICIENTS = /^(PRESSURE|TEMPERATURE)_CAL$/;

/**
 * The host-core engine's table for `createCsvRecorder` (common/csv-recorder.js).
 *
 * @param {object} capture shimmer-host-core's `capture` module
 *   (`recordingLayout`, `recordingHeader`, `recordingRow`)
 * @param {object} first the first frame of the stream (frames.js `CoreFrame`):
 *   its `channels` (the library's channel list), `values`, `packetIds` (the
 *   packet's order) and `Timestamp_Unix` field
 * @param {"Shimmer3"|"Shimmer3R"} platform the ADC block's names differ
 * @param {object} [opts]
 * @param {Function|object} [opts.log]
 * @returns {import("../csv-recorder.js").CsvTable & {unmapped: string[]}|null}
 */
export function hostCoreRecordingTable(capture, first, platform, opts = {}) {
  const channels = first?.channels;
  if (!channels?.length) return null;
  const warn = (m) =>
    typeof opts.log === "function"
      ? opts.log(m)
      : (opts.log?.warn ?? opts.log?.log)?.(m);
  const unixOf = (frame) => frame.get?.("Timestamp_Unix", "cal")?.value;
  const withUnix = Number.isFinite(unixOf(first));
  const layout = capture.recordingLayout(
    "capture-web",
    channels,
    platform,
    withUnix,
    first.packetIds,
  );
  const r = {
    ...layout,
    columns: layout.columns.filter(
      (c) =>
        !(
          RAW_ONLY_WITHOUT_COEFFICIENTS.test(c.header) &&
          !Number.isFinite(first.values[c.i])
        ),
    ),
  };
  if (!r.columns.length) return null;
  let warned = false;
  return {
    columns: r.columns.map((c) => ({
      header: c.header,
      unit: c.units,
      kind: /_CAL$/.test(c.header)
        ? "cal"
        : /_RAW$/.test(c.header)
          ? "raw"
          : null,
    })),
    unmapped: layout.unmapped,
    head: capture.recordingHeader(r),
    line(hostMs, frame) {
      /* The channel list the file was opened for. Another one means the
         configuration changed mid-recording; its rows under the old header
         would misalign every column, so they are refused, with one warning,
         as the web SDK's recorder refuses a frame of another width. */
      if (frame?.channels !== channels) {
        if (!warned) {
          warned = true;
          warn(
            `CSV: the stream's channels changed (${frame?.channels?.length ?? 0}, the file was opened for ${channels.length}) — rows refused until the stream is restarted`,
          );
        }
        return null;
      }
      const unix = unixOf(frame);
      return capture.recordingRow(
        r,
        frame.values,
        Math.round(hostMs),
        Number.isFinite(unix) ? unix : undefined,
      );
    },
  };
}
