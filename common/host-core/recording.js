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
 * Where the library's layout and the page's file part, the page keeps its
 * file, and says so here so the library can take the rule over:
 * - **Column order.** The layout sorts raw columns by channel ID, and the
 *   ADC-block and ExG calibrated columns by ID too. The web SDK's file, and
 *   this engine's before it, carry them in the order the packet does, which
 *   is the order the firmware's `ShimSens_configureChannels` lists them in
 *   the inquiry: on a Shimmer3R, the magnetometer ahead of the gyro and the
 *   low-noise accel. So raw columns are put in packet order, and the
 *   calibrated columns outside the fixed groups (inertial, GSR, pressure)
 *   in packet order within the places the layout gives them.
 * - **`GSR_RAW`.** The layout has none. The web SDK's file has the GSR
 *   counts there, and so does this engine's frame, from the library's raw GSR
 *   channel (`frames.js`); the recording keeps the column, in its packet
 *   place.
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

/** Calibrated columns in a fixed group order, whatever the packet's: the
 * inertial sensors, GSR, pressure. The layout's order stands for these. */
const FIXED_CAL_GROUP =
  /^(LN_ACCEL|WR_ACCEL|GYRO|MAG|HG_ACCEL|ALT_MAG|GSR|PRESSURE|TEMPERATURE)(_|$)/;

const baseOf = (header) => header.replace(/_(RAW|CAL)$/, "");

/**
 * The layout's columns, in the page's file order (see the module comment).
 *
 * @param {{i: number, header: string, units: string}[]} columns the layout's
 * @param {{i: number, name: string, unit: string, kind: string}[]|null} plan
 *   the frame builder's fields, raw ones in packet order
 * @param {readonly {name: string}[]} channels the library's channel list
 */
function inPacketOrder(columns, plan, channels) {
  if (!plan?.length) return columns;
  /* A column's place is its library channel's: the layout and the frame name
     some channels differently (a Shimmer3R's PPG), the library does not. */
  const at = new Map();
  for (const p of plan) {
    const name = channels[p.i]?.name;
    if (p.kind === "raw" && name !== undefined && !at.has(name))
      at.set(name, at.size);
  }
  const place = (c) => at.get(channels[c.i]?.name) ?? Infinity;
  /* The device and wall-clock times lead, as the layout has them. */
  const isHead = (c) => c.i < 0 || c.header === "TIMESTAMP_CAL";
  const head = columns.filter(isHead);
  const raws = columns.filter((c) => !isHead(c) && /_RAW$/.test(c.header));
  const cals = columns.filter((c) => !isHead(c) && !/_RAW$/.test(c.header));

  /* GSR counts: the frame's raw GSR field, where the layout has no column. */
  const gsr = plan.find((p) => p.kind === "raw" && p.name === "GSR");
  if (gsr && !raws.some((c) => c.header === "GSR_RAW")) {
    raws.push({ i: gsr.i, header: "GSR_RAW", units: gsr.unit });
  }
  raws.sort((a, b) => place(a) - place(b));

  /* The calibrated columns outside the fixed groups trade places among
     themselves, into packet order; the fixed groups stay where they are. */
  const slots = [];
  cals.forEach((c, k) => {
    if (!FIXED_CAL_GROUP.test(baseOf(c.header)) && place(c) !== Infinity)
      slots.push(k);
  });
  const moved = slots.map((k) => cals[k]).sort((a, b) => place(a) - place(b));
  slots.forEach((k, n) => {
    cals[k] = moved[n];
  });
  return [...head, ...raws, ...cals];
}

/**
 * The host-core engine's table for `createCsvRecorder` (common/csv-recorder.js).
 *
 * @param {object} capture shimmer-host-core's `capture` module
 *   (`recordingLayout`, `recordingHeader`, `recordingRow`)
 * @param {object} first the first frame of the stream (frames.js `CoreFrame`):
 *   its `channels` (the library's channel list), `values`, `plan` (the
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
  );
  const r = {
    ...layout,
    columns: inPacketOrder(layout.columns, first.plan, channels).filter(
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
