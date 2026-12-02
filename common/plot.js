/**
 * Live stream plotting for the webBLEDemos pages: one Chart.js line panel per
 * sensor group, fed from ring buffers, redrawn on an animation frame at a
 * self-limiting frame rate.
 *
 * Extracted and generalised from:
 *   - video-ppg/index.html — the Chart.js configuration that survives a live
 *     stream (`parsing:false`, `normalized:true`, `animation:false`, linear x,
 *     min-max decimation) at L462-486 and L527-537, and its ~30 fps rAF gate;
 *   - verisense-device-console/console.js — `SHIMMER_TRACE_PALETTE`
 *     (L1383-1394) and `padRange` (L4454).
 *
 * Chart.js is NOT imported. It is read off the global `Chart`, which the page
 * loads first:
 *
 *     <script src="./common/vendor/chart.umd.min.js"></script>
 *
 * The global is read lazily (inside `createStreamPlot`), so this module still
 * imports cleanly on a page that never loads the script.
 *
 * A panel with more than one trace has a toggle icon at its top right that
 * draws its traces on one shared y-axis or each on its own, in stacked lanes
 * (DEV-1669); see `PLOT_LAYOUTS`.
 *
 *   import { createStreamPlot, groupForField } from "./common/plot.js";
 */

import { onThemeChange } from "./theme.js";

/**
 * Standard Shimmer brand trace colours, ordered so the first few traces stay
 * easy to tell apart (orange / blue / grey lead, since the triaxial panels use
 * indices 0-2). A panel assigns these to its traces in order; any trace beyond
 * the list gets a random (but readable) colour. No sensor group has more than
 * six traces, so the random path is a safety net.
 *
 * Copied verbatim from console.js L1383-1394.
 */
export const SHIMMER_TRACE_PALETTE = Object.freeze([
  "#F15D22", // Shimmer orange  (241, 93, 34)
  "#0081C6", // Shimmer blue    (0, 129, 198)
  "#77787C", // Shimmer grey    (119, 120, 124)
  "#00994C", // green           (0, 153, 76)
  "#660000", // maroon          (102, 0, 0)
  "#6600CC", // purple          (102, 0, 204)
  "#009999", // cyan / aqua     (0, 153, 153)
  "#994C00", // brown           (153, 76, 0)
]);

/** Panel order and titles. `OTHER` collects anything unrecognised. */
export const PLOT_GROUPS = Object.freeze([
  { id: "LN_ACCEL", label: "Low-noise accelerometer" },
  { id: "WR_ACCEL", label: "Wide-range accelerometer" },
  { id: "HG_ACCEL", label: "High-g accelerometer" },
  { id: "GYRO", label: "Gyroscope" },
  { id: "MAG", label: "Magnetometer" },
  { id: "ALT_MAG", label: "Alternate magnetometer" },
  { id: "EXG", label: "ExG" },
  { id: "GSR", label: "GSR" },
  { id: "PPG", label: "PPG" },
  /* Battery, pressure, temperature, the ADC lines and the bridge amplifier
     used to share OTHER's single y axis. That was tolerable while they were all
     raw ADC counts; calibrated they are millivolts, kilopascals and degrees
     Celsius, and one axis cannot show three units. The ADC lines keep a panel
     between them because they really are the same scale: 0-3000 mV. */
  { id: "BATTERY", label: "Battery" },
  { id: "PRESSURE", label: "Pressure" },
  { id: "TEMPERATURE", label: "Temperature" },
  { id: "ADC", label: "ADC (expansion connector)" },
  { id: "BRIDGE_AMP", label: "Bridge amplifier" },
  /* A Shimmer3R's sound level (DEV-1413), in nominal dB(A): a unit no other
     channel shares, so a panel of its own rather than OTHER's axis. */
  { id: "SOUND_LEVEL", label: "Sound level" },
  { id: "OTHER", label: "Other channels" },
]);

/**
 * Fields that are never a trace. TIMESTAMP is the x axis — `push()` takes the
 * time as its own argument, so plotting it would draw a straight ramp across
 * whichever panel it landed in.
 */
const NOT_A_TRACE = new Set(["TIMESTAMP", "Timestamp_Unix"]);

/**
 * Recorded but not plotted.
 *
 * GSR's resistance is the reciprocal of its conductance and its range is a code
 * from 0 to 3; on the conductance panel's axis the first swamps the trace and
 * the second is a flat line at the bottom. Both go in the CSV, where an
 * analysis can use them.
 */
const CSV_ONLY = new Set(["GSR_RESISTANCE", "GSR_RANGE"]);

/** The SDK's name for "this value has no unit". Never an axis label. */
const NO_UNITS = "no_units";

/**
 * Prettier spellings for an axis, for display only.
 *
 * The recorded strings are the Java driver's, so a CSV from this page and one
 * from Consensys agree; an axis label has no such constraint and can use the
 * symbols a reader expects.
 */
const AXIS_UNIT_ALIASES = Object.freeze({
  "Degrees Celsius": "°C",
  "m/(s^2)": "m/s²",
});

const axisUnitLabel = (unit) => AXIS_UNIT_ALIASES[unit] ?? unit;

/** Hard ceiling on ring length, whatever the rate × window works out to. */
const MAX_RING = 65536;

/** Above this rate the window is capped (see `setWindow`). */
const HIGH_RATE_HZ = 512;
/** …to this many seconds. */
const HIGH_RATE_WINDOW_SEC = 10;

/** Redraw budget. A slower update than this halves the frame rate. */
const SLOW_UPDATE_MS = 25;
/** Floor for the self-limiting frame rate. */
const MIN_FPS = 5;

/** Fallback ring length when the caller does not say what rate to expect. */
const ASSUMED_RATE_HZ = 128;

/**
 * Which panel a signal belongs in.
 *
 * @param {string} name e.g. `"LN_ACCEL_X"`, `"Exg1_CH2_24Bit"`
 * @returns {string} one of the `PLOT_GROUPS` ids
 */
export function groupForField(name) {
  const n = String(name ?? "");
  if (n.startsWith("LN_ACCEL")) return "LN_ACCEL";
  if (n.startsWith("WR_ACCEL")) return "WR_ACCEL";
  if (n.startsWith("HG_ACCEL")) return "HG_ACCEL";
  if (n.startsWith("GYRO")) return "GYRO";
  /* Before MAG, and before the generic prefix tests: the second magnetometer
     is `ALT_MAG_*`, which `startsWith("MAG")` does not catch and `OTHER` was
     silently collecting. Its own panel rather than MAG's, because the two
     parts have different ranges and a Shimmer3R streams both. */
  if (n.startsWith("ALT_MAG")) return "ALT_MAG";
  if (n.startsWith("MAG")) return "MAG";
  if (n === "BATTERY") return "BATTERY";
  if (n === "PRESSURE") return "PRESSURE";
  if (n === "TEMPERATURE") return "TEMPERATURE";
  if (/^(EXT|INT)_(EXP_)?ADC/.test(n)) return "ADC";
  if (n.startsWith("BRIDGE_AMP")) return "BRIDGE_AMP";
  if (n === "SOUND_LEVEL") return "SOUND_LEVEL";
  // The ExG status byte is a register readback, not a signal, so it is not an
  // ExG trace — it falls through to OTHER with the rest of the odds and ends.
  if (
    (n.startsWith("Exg1_") || n.startsWith("Exg2_")) &&
    !n.endsWith("_Status")
  )
    return "EXG";
  if (n.startsWith("GSR")) return "GSR";
  if (n.startsWith("PPG")) return "PPG";
  return "OTHER";
}

/**
 * Widen a min/max pair by `factor` so a trace never rides the frame edge.
 * Source: console.js L4454.
 *
 * @param {number} minY
 * @param {number} maxY
 * @param {number} [factor=0.05]
 * @param {number} [minPad=0.1] used when the range is flat (min === max)
 * @returns {{minY: number, maxY: number}}
 */
export function padRange(minY, maxY, factor = 0.05, minPad = 0.1) {
  const pad = (maxY - minY) * factor || minPad;
  return { minY: minY - pad, maxY: maxY + pad };
}

/**
 * A panel's y-axis layout (DEV-1669). `overlay` draws every trace on one
 * shared y-axis; `split` gives each trace a lane of its own, stacked, each
 * autoscaled on its own y-axis, so a small signal is not a flat line beside a
 * large one. The first is the default. A panel with more than one trace
 * offers the choice from a toggle icon at its top right, and it is remembered
 * per panel in this browser. Verisense Device Console's plots do the same.
 */
export const PLOT_LAYOUTS = Object.freeze(["overlay", "split"]);

/** localStorage key holding `{ [panel id]: layout }`. */
const LAYOUT_STORAGE_KEY = "shimmerCapture.plotLayout";

/**
 * The layout toggle's tooltip and accessible name for a panel drawn in
 * `layout`: what a click does, as the header's theme toggle says.
 *
 * @param {string} layout
 * @returns {string}
 */
export function plotLayoutToggleLabel(layout) {
  return layout === "split"
    ? "Show all signals on one shared y-axis"
    : "Show each signal on its own y-axis";
}

/**
 * The toggle's icons. Each shows the layout a click gives, as the theme
 * toggle's glyph shows the theme a click gives: three traces on one axis, or
 * three traces each on an axis of its own.
 */
const LAYOUT_ICONS = Object.freeze({
  overlay:
    '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2 1.5v13h12.5"/>' +
    '<path d="M3.5 10.5 6 6l3 3.5L14 3"/><path d="M3.5 12.5 6.5 9l3.5 2.5L14 7"/></svg>',
  split:
    '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">' +
    '<path d="M2 1.5v3M2 6.5v3M2 11.5v3"/><path d="M3.5 4 6 2l3 2.5L14 2"/>' +
    '<path d="M3.5 9 6 7l3 2.5L14 7"/><path d="M3.5 14 6 12l3 2.5L14 12"/></svg>',
});

/** Tick labels on a split lane: a lane is too short for the overlay's six. */
const SPLIT_LANE_TICKS = 3;

/** The y scale a split panel's k-th lane is drawn on. The first is `y` itself. */
const laneScaleId = (k) => (k === 0 ? "y" : `y${k}`);

/** The stored layouts, keeping only known panel ids and known layouts. */
function loadLayouts() {
  const out = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "null");
    if (raw && typeof raw === "object") {
      for (const { id } of PLOT_GROUPS) {
        if (Object.hasOwn(raw, id) && PLOT_LAYOUTS.includes(raw[id]))
          out.set(id, raw[id]);
      }
    }
  } catch {
    /* Unreadable or no storage: every panel overlaid. */
  }
  return out;
}

function saveLayouts(layouts) {
  try {
    localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(layouts)),
    );
  } catch {
    /* No storage: the choice lasts until the page closes. */
  }
}

/** i-th trace colour: brand palette in order, then a random readable hue. */
function traceColor(i, palette) {
  const list = palette ?? SHIMMER_TRACE_PALETTE;
  if (i < list.length) return list[i];
  return `hsl(${Math.floor(Math.random() * 360)}, 70%, 45%)`;
}

/** Read a CSS custom property off an element, with a fallback. */
function cssVar(node, name, fallback) {
  try {
    const v = getComputedStyle(node).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Create a stream plot inside `host`.
 *
 * @param {HTMLElement} host container; a `.plot-panels` grid is appended to it
 * @param {object} [opts]
 * @param {number} [opts.windowSec=10] visible span, in seconds
 * @param {number} [opts.maxFps=30] redraw ceiling; lowered automatically when
 *   a redraw costs more than 25 ms
 * @param {string[]} [opts.palette] trace colours, defaults to
 *   {@link SHIMMER_TRACE_PALETTE}
 * @param {number} [opts.rateHz] expected sample rate, used to size the rings.
 *   `setSchema(fields, rateHz)` overrides it once the real rate is known.
 * @param {(name: string) => string|null} [opts.traceLabel] the legend name for
 *   a signal, asked once per `setSchema`, or null to leave the signal out of
 *   the plot. The ExG channels use it to carry their mode's names (ECG LL-RA
 *   rather than Exg1_CH1_24Bit). Only the legend changes: a recording keeps the
 *   signal's own name.
 * @returns {{
 *   setSchema: (fields: unknown[], rateHz?: number) => void,
 *   push: (oc: {fields: {name: string, value: number, kind: string|null}[]}, tSec: number) => void,
 *   setWindow: (sec: number) => number,
 *   setKind: (kind: "raw"|"cal") => void,
 *   pause: () => void,
 *   resume: () => void,
 *   clear: () => void,
 *   pushEvent: (tSec: number, label: string, kind?: "button"|"ttl"|"other") => void,
 *   destroy: () => void,
 *   panels: Record<string, {id: string, label: string, wrap: HTMLElement, canvas: HTMLCanvasElement, chart: unknown, toggle: HTMLButtonElement|null}>,
 * }}
 */
export function createStreamPlot(host, opts = {}) {
  const ChartCtor = globalThis.Chart;
  if (!ChartCtor) {
    throw new Error(
      'Chart.js is not loaded — add <script src="./common/vendor/chart.umd.min.js"></script> before importing common/plot.js',
    );
  }

  const palette = opts.palette ?? SHIMMER_TRACE_PALETTE;
  const maxFpsRequested = opts.maxFps ?? 30;
  let maxFps = maxFpsRequested;
  let windowSec = opts.windowSec ?? 10;
  let rateHz = opts.rateHz ?? ASSUMED_RATE_HZ;
  let preferredKind = "cal";
  /** "clock" = local time of day; "elapsed" = seconds since the first sample. */
  let timeAxis = "clock";
  /** The first sample's x value, for the elapsed axis. */
  let originSec = null;
  /** Whether the x values are unix seconds — set by `push`, per stream. */
  let xIsUnix = false;
  let paused = false;
  let destroyed = false;
  /** Each panel's layout by group id, kept across schemas (DEV-1669). */
  const layouts = loadLayouts();
  const layoutOf = (id) => layouts.get(id) ?? PLOT_LAYOUTS[0];

  /** The legend name for a signal, or null to leave it out (opts.traceLabel). */
  function traceLabelFor(name) {
    if (typeof opts.traceLabel !== "function") return name;
    try {
      const label = opts.traceLabel(name);
      return label === undefined ? name : label;
    } catch {
      return name;
    }
  }

  const grid = document.createElement("div");
  grid.className = "plot-panels";
  host.appendChild(grid);

  /** @type {Record<string, object>} */
  const panels = {};
  /**
   * One entry per plotted signal name.
   * @type {{name: string, group: string, unit: string, kinds: Set<string|null>,
   *         kind: string|null, buf: Float32Array, pool: {x: number, y: number}[],
   *         dataset: object}[]}
   */
  let series = [];
  /** `name|kind` → series index, rebuilt whenever the schema or kind changes. */
  let routeByKey = new Map();

  // Shared time ring: every series is sampled from the same frame, so one
  // clock ring serves them all.
  let maxPoints = ringLength();
  let times = new Float64Array(maxPoints);
  let write = 0;
  let count = 0;

  let rafId = 0;
  let lastDrawMs = 0;
  let dirty = false;

  /**
   * Event markers - the sensor's button and TTL records - on the same x as the
   * samples. Drawn by {@link markerPlugin} over every panel, and kept out of
   * the datasets on purpose: they are instants, not a signal, and a dataset
   * would put them in the legend, the decimation and the y range.
   * @type {{x: number, label: string, kind: string}[]}
   */
  let markers = [];
  /** The most markers kept; older ones go first. */
  const MAX_MARKERS = 500;
  const MARKER_COLORS = {
    button: palette[0],
    ttl: palette[1],
    other: palette[2],
  };

  /**
   * Draws each marker in the visible window as a dashed vertical line with its
   * label at the top. A plain Chart.js plugin, so no annotation plugin is
   * needed in the vendored build.
   */
  const markerPlugin = {
    id: "shimmerEventMarkers",
    afterDatasetsDraw(chart) {
      if (!markers.length) return;
      const x = chart.scales?.x;
      const area = chart.chartArea;
      if (!x || !area) return;
      const ctx = chart.ctx;
      const ink = themeColors().ink;
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        area.left,
        area.top,
        area.right - area.left,
        area.bottom - area.top,
      );
      ctx.clip();
      ctx.lineWidth = 1;
      ctx.font = "10px sans-serif";
      ctx.textBaseline = "top";
      let lastLabelPx = -Infinity;
      for (const m of markers) {
        if (m.x < x.min || m.x > x.max) continue;
        const px = Math.round(x.getPixelForValue(m.x)) + 0.5;
        ctx.strokeStyle = MARKER_COLORS[m.kind] ?? MARKER_COLORS.other;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(px, area.top);
        ctx.lineTo(px, area.bottom);
        ctx.stroke();
        // Labels only where they will not pile on top of the one before.
        if (px - lastLabelPx > 40) {
          ctx.setLineDash([]);
          ctx.fillStyle = ink;
          ctx.fillText(m.label, px + 3, area.top + 2);
          lastLabelPx = px;
        }
      }
      ctx.restore();
    },
  };

  /**
   * A split panel's lanes (DEV-1669): a divider above each lane after the
   * first, and each lane's trace named at its top left in the trace's colour,
   * as the Device Console's split plots do. Draws nothing on an overlaid panel.
   */
  const lanePlugin = {
    id: "shimmerPlotLanes",
    afterDatasetsDraw(chart) {
      const area = chart.chartArea;
      if (!area || !chart.options.scales?.y?.stack) return;
      const ctx = chart.ctx;
      const colors = themeColors();
      ctx.save();
      ctx.font = "bold 11px sans-serif";
      ctx.textBaseline = "top";
      ctx.lineWidth = 1;
      chart.data.datasets.forEach((ds, i) => {
        if (!chart.isDatasetVisible(i)) return;
        const scale = chart.scales[ds.yAxisID ?? "y"];
        if (!scale) return;
        if (scale.top > area.top + 1) {
          const yPx = Math.round(scale.top) + 0.5;
          ctx.strokeStyle = colors.tick;
          ctx.beginPath();
          ctx.moveTo(area.left, yPx);
          ctx.lineTo(area.right, yPx);
          ctx.stroke();
        }
        const text = ds.laneLabel ?? ds.label ?? "";
        const x = area.left + 5;
        const y = scale.top + 4;
        ctx.lineWidth = 3;
        ctx.strokeStyle = colors.card;
        ctx.strokeText(text, x, y);
        ctx.lineWidth = 1;
        ctx.fillStyle = ds.borderColor;
        ctx.fillText(text, x, y);
      });
      ctx.restore();
    },
  };

  function ringLength() {
    return Math.max(
      64,
      Math.min(MAX_RING, Math.ceil((rateHz || ASSUMED_RATE_HZ) * windowSec)),
    );
  }

  // -------------------------------------------------------------------------
  // Panels
  // -------------------------------------------------------------------------

  function themeColors() {
    return {
      grid: cssVar(host, "--line", "#e2e8eb"),
      tick: cssVar(host, "--muted", "#64747e"),
      ink: cssVar(host, "--ink", "#17232a"),
      card: cssVar(host, "--card", "#ffffff"),
    };
  }

  /** Two decimals of a second, when the visible span is short enough to need it. */
  const subSecond = () => windowSec <= 10;

  /**
   * One x tick label.
   *
   * `clock` shows the local time of day, because that is what a wall-clock axis
   * is for — the date goes in the axis title, once, rather than on every tick.
   * `elapsed` shows seconds since this stream's first sample.
   */
  function formatXTick(value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return "";
    if (timeAxis === "clock" && xIsUnix) {
      const d = new Date(v * 1000);
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      const ss = String(d.getSeconds()).padStart(2, "0");
      if (!subSecond()) return `${hh}:${mm}:${ss}`;
      return `${hh}:${mm}:${ss}.${String(d.getMilliseconds()).padStart(3, "0").slice(0, 2)}`;
    }
    const base = originSec ?? 0;
    const elapsed = v - base;
    return subSecond() ? elapsed.toFixed(2) : elapsed.toFixed(1);
  }

  /**
   * The axis title.
   *
   * On a clock axis it carries the date, since the tick labels do not — a
   * recording that crosses midnight would otherwise be unreadable.
   */
  function xAxisTitle() {
    if (timeAxis !== "clock" || !xIsUnix) return "Time since start (s)";
    const at = originSec ?? Date.now() / 1000;
    const d = new Date(at * 1000);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate(),
    ).padStart(2, "0")}`;
    return `Time — ${iso}, local`;
  }

  function applyXAxisTitle() {
    const colors = themeColors();
    for (const panel of Object.values(panels)) {
      panel.chart.options.scales.x.title = {
        display: true,
        text: xAxisTitle(),
        color: colors.tick,
      };
    }
  }

  /**
   * One panel: a card holding a chart, and, when it has more than one trace,
   * the layout toggle at its top right (DEV-1669).
   *
   * @param {{id: string, label: string}} def
   * @param {number} traceCount
   */
  function makePanel(def, traceCount) {
    const colors = themeColors();
    const wrap = document.createElement("div");
    wrap.className = "plot-panel";
    const canvas = document.createElement("canvas");
    // A canvas needs a role and a name to be anything but noise to a screen
    // reader; the live numbers live in the stats strip, not here.
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", def.label + " plot");
    wrap.appendChild(canvas);
    let toggle = null;
    if (traceCount > 1) {
      toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "plot-layout-toggle";
      toggle.dataset.panel = def.id;
      toggle.addEventListener("click", () => {
        layouts.set(def.id, layoutOf(def.id) === "split" ? "overlay" : "split");
        saveLayouts(layouts);
        if (panels[def.id]) applyLayout(panels[def.id]);
      });
      wrap.appendChild(toggle);
    }
    grid.appendChild(wrap);

    /* Chart.js's own legend click shows and hides a trace. Re-lay the panel
       after it: a hidden trace leaves the autoscale, and a split panel's lanes
       are the visible traces. */
    const legendClick = ChartCtor.defaults?.plugins?.legend?.onClick;

    const chart = new ChartCtor(canvas.getContext("2d"), {
      type: "line",
      data: { datasets: [] },
      plugins: [markerPlugin, lanePlugin],
      options: {
        // The fast path: no parsing (points are already {x,y}), no
        // normalisation pass (they are sorted ascending), no animation. All
        // three matter at 512 Hz — with animation on, Chart.js re-tweens the
        // whole window on every frame.
        parsing: false,
        normalized: true,
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        spanGaps: false,
        elements: {
          point: { radius: 0 },
          line: { borderWidth: 1.4, tension: 0 },
        },
        scales: {
          x: {
            /* Still a linear scale, deliberately. The vendored Chart.js build
               carries no date adapter (there is no build step here to add one),
               and the min-max decimation that makes a 512 Hz stream affordable
               only applies to a linear x axis. So the values stay numeric and
               only the tick LABELS are formatted — see `formatXTick`. */
            type: "linear",
            title: { display: true, text: "Time", color: colors.tick },
            grid: { color: colors.grid },
            ticks: {
              color: colors.tick,
              maxTicksLimit: 8,
              callback: (value) => formatXTick(value),
            },
          },
          y: {
            grid: { color: colors.grid },
            ticks: { color: colors.tick, maxTicksLimit: 6 },
          },
        },
        plugins: {
          // min-max keeps the visible extremes of a decimated window, so a
          // spike survives the reduction instead of being averaged away.
          decimation: {
            enabled: true,
            algorithm: "min-max",
            samples: Math.max(64, canvas.width || 512),
          },
          legend: {
            display: true,
            position: "top",
            labels: { color: colors.ink, boxWidth: 10, boxHeight: 10 },
            onClick(e, item, legend) {
              legendClick?.call(this, e, item, legend);
              if (panels[def.id]) applyLayout(panels[def.id]);
            },
          },
          tooltip: { enabled: false },
          title: { display: true, text: def.label, color: colors.ink },
        },
      },
    });

    return {
      id: def.id,
      label: def.label,
      wrap,
      canvas,
      chart,
      toggle,
      /** This panel's traces, in dataset order. */
      series: [],
      /** The unit every trace shares, or "" — the overlaid axis's title. */
      unit: "",
    };
  }

  /** A trace's unit for the kind it plots, or "". */
  const unitOf = (s) => s.units?.get(s.kind ?? null) ?? "";

  function yTitle(unit, colors) {
    return unit
      ? { display: true, text: axisUnitLabel(unit), color: colors.tick }
      : { display: false };
  }

  /** Whether `panel` draws split: chosen, and more than one trace to split. */
  const isSplit = (panel) =>
    panel.series.length > 1 && layoutOf(panel.id) === "split";

  /**
   * Lay `panel` out as its layout says (DEV-1669): every trace on the `y`
   * scale, or each visible trace on a lane of its own. A lane is a y scale in
   * Chart.js's stack "lanes", so the lanes share the plot's height, top to
   * bottom in legend order. A hidden trace gets no lane. Then pin the ranges
   * and redraw, which works while paused too.
   */
  function applyLayout(panel) {
    const chart = panel.chart;
    const scales = chart.options.scales;
    const colors = themeColors();
    const split = isSplit(panel);
    let lanes = [];
    if (split) {
      lanes = panel.series.filter((s, i) => chart.isDatasetVisible(i));
      if (!lanes.length) lanes = panel.series.slice(0, 1);
    }
    // Drop the lanes the last layout made; `y` stays, as lane one or the axis.
    for (const id of Object.keys(scales)) {
      if (/^y\d+$/.test(id)) delete scales[id];
    }
    for (const s of panel.series) s.dataset.yAxisID = "y";
    const y = scales.y;
    if (!split) {
      delete y.stack;
      delete y.stackWeight;
      y.ticks.maxTicksLimit = 6;
      y.title = yTitle(panel.unit, colors);
    } else {
      /* Chart.js stacks a stack's scales from the bottom up in the order they
         were declared, so the last trace takes `y` and the first the top lane:
         the lanes read top to bottom in legend order. */
      for (let k = 0; k < lanes.length; k++) {
        const s = lanes[lanes.length - 1 - k];
        const id = laneScaleId(k);
        if (k > 0) {
          scales[id] = {
            type: "linear",
            position: "left",
            grid: { color: colors.grid },
            ticks: { color: colors.tick },
          };
        }
        const lane = scales[id];
        lane.stack = "lanes";
        lane.stackWeight = 1;
        lane.ticks.maxTicksLimit = SPLIT_LANE_TICKS;
        lane.title = yTitle(unitOf(s), colors);
        s.dataset.yAxisID = id;
      }
    }
    // The panel grows a lane at a time; theme.css says by how much.
    if (lanes.length > 1)
      panel.wrap.style.setProperty(
        "--plot-extra-lanes",
        String(lanes.length - 1),
      );
    else panel.wrap.style.removeProperty("--plot-extra-lanes");
    panel.wrap.dataset.layout = split ? "split" : "overlay";
    syncToggle(panel);
    applyRanges(panel);
    chart.update("none");
  }

  /** The toggle's icon, tooltip and accessible name, for the panel's layout. */
  function syncToggle(panel) {
    const btn = panel.toggle;
    if (!btn) return;
    const layout = layoutOf(panel.id);
    if (btn.dataset.layout === layout) return;
    const label = plotLayoutToggleLabel(layout);
    btn.innerHTML = LAYOUT_ICONS[layout === "split" ? "overlay" : "split"];
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.dataset.layout = layout;
  }

  /**
   * Pin each y scale to the traces it draws: the overlaid axis to every
   * visible trace, a lane to its own. From the extents `draw` took of the
   * window, so a layout change or a legend click needs no refill.
   */
  function applyRanges(panel) {
    const chart = panel.chart;
    const scales = chart.options.scales;
    const pin = (scale, minY, maxY) => {
      if (!scale) return;
      if (Number.isFinite(minY) && Number.isFinite(maxY)) {
        const padded = padRange(minY, maxY);
        scale.min = padded.minY;
        scale.max = padded.maxY;
      } else {
        // Nothing in the window but NaN — let Chart.js pick, rather than
        // pinning the axis to a stale range.
        delete scale.min;
        delete scale.max;
      }
    };
    if (isSplit(panel)) {
      panel.series.forEach((s, i) => {
        if (chart.isDatasetVisible(i))
          pin(scales[s.dataset.yAxisID], s.minY, s.maxY);
      });
      return;
    }
    let minY = Infinity;
    let maxY = -Infinity;
    panel.series.forEach((s, i) => {
      if (!chart.isDatasetVisible(i)) return;
      if (s.minY < minY) minY = s.minY;
      if (s.maxY > maxY) maxY = s.maxY;
    });
    pin(scales.y, minY, maxY);
  }

  function applyTheme() {
    const colors = themeColors();
    for (const panel of Object.values(panels)) {
      const o = panel.chart.options;
      o.scales.x.grid.color = colors.grid;
      o.scales.x.ticks.color = colors.tick;
      o.scales.x.title.color = colors.tick;
      // `y`, and a split panel's other lanes, `y1`, `y2`, ...
      for (const id of Object.keys(o.scales)) {
        if (!/^y\d*$/.test(id)) continue;
        const y = o.scales[id];
        y.grid.color = colors.grid;
        y.ticks.color = colors.tick;
        if (y.title?.display) y.title.color = colors.tick;
      }
      o.plugins.legend.labels.color = colors.ink;
      o.plugins.title.color = colors.ink;
      panel.chart.update("none");
    }
  }

  const detachTheme = onThemeChange(() => {
    if (!destroyed) applyTheme();
  });

  // -------------------------------------------------------------------------
  // Schema
  // -------------------------------------------------------------------------

  /**
   * Resolve which kind to plot for a name: the preferred kind when the device
   * offers it, else whatever it does offer. A raw-only channel (an ADC count
   * with no calibration) must still draw, and a page that asked for raw
   * should not lose a cal-only derived channel.
   */
  function resolveKind(kinds) {
    if (kinds.has(preferredKind)) return preferredKind;
    if (kinds.has("cal")) return "cal";
    if (kinds.has("raw")) return "raw";
    return kinds.values().next().value ?? null;
  }

  function rebuildRoutes() {
    routeByKey = new Map();
    series.forEach((s, i) => {
      s.kind = resolveKind(s.kinds);
      routeByKey.set(`${s.name}|${s.kind ?? ""}`, i);
      const unit = s.units?.get(s.kind ?? null) ?? "";
      /* The unit belongs in the legend as well as on the axis: a panel can
         hold two traces the device reports in different units, and then the
         axis has to stay blank. */
      const name = s.label ?? s.name;
      s.dataset.label = s.kind
        ? `${name} (${s.kind}${unit ? `, ${axisUnitLabel(unit)}` : ""})`
        : name;
      // A split lane's caption: the name alone, its unit is on the lane's axis.
      s.dataset.laneLabel = name;
    });

    /* One axis title per panel, and only when every trace on it agrees — which
       is why this lives here rather than in setSchema: the answer changes when
       `setKind` switches between raw counts and calibrated units. A split
       panel titles each lane with its own trace's unit instead. */
    for (const panel of Object.values(panels)) {
      const units = new Set(panel.series.map(unitOf));
      panel.unit = units.size === 1 ? [...units][0] : "";
      applyLayout(panel);
    }
  }

  /**
   * Declare the signals to plot. Call once per stream, typically from the
   * first frame: `plot.setSchema(oc.fields, rateHz)`.
   *
   * `fields` may be field objects (`{name, unit, kind}` — an ObjectCluster's
   * `fields` array) or plain names. Duplicated names with different kinds
   * collapse into one trace whose kind `setKind()` selects.
   *
   * @param {unknown[]} fields
   * @param {number} [nextRateHz] expected sample rate, used to size the rings
   */
  function setSchema(fields, nextRateHz) {
    // Charts are rebuilt from scratch, so tear the old traces down first.
    for (const panel of Object.values(panels)) {
      panel.chart.destroy();
      panel.wrap.remove();
      delete panels[panel.id];
    }
    series = [];

    if (Number.isFinite(nextRateHz) && nextRateHz > 0) rateHz = nextRateHz;
    // Re-apply the high-rate cap now that the real rate is known.
    setWindow(windowSec);

    /** @type {Map<string, {units: Map<string|null, string>, kinds: Set<string|null>}>} */
    const byName = new Map();
    for (const f of fields ?? []) {
      const name = typeof f === "string" ? f : f?.name;
      if (!name || NOT_A_TRACE.has(name) || CSV_ONLY.has(name)) continue;
      if (traceLabelFor(name) === null) continue;
      const kind = typeof f === "string" ? null : (f?.kind ?? null);
      const entry = byName.get(name) ?? { units: new Map(), kinds: new Set() };
      /* Per KIND, because they differ: a raw field is counts and a calibrated
         one is millivolts, and the axis has to follow whichever `setKind`
         resolved. `no_units` is a unit name meaning "there isn't one", so it
         must not become an axis label. */
      const unit = typeof f === "string" ? "" : (f?.unit ?? "");
      if (unit && unit !== NO_UNITS) entry.units.set(kind, unit);
      entry.kinds.add(kind);
      byName.set(name, entry);
    }

    // Group first, so the panels appear in PLOT_GROUPS order regardless of
    // the order the device reported its channels in.
    /** @type {Map<string, string[]>} */
    const namesByGroup = new Map();
    for (const name of byName.keys()) {
      const g = groupForField(name);
      if (!namesByGroup.has(g)) namesByGroup.set(g, []);
      namesByGroup.get(g).push(name);
    }

    times = new Float64Array(maxPoints);
    write = 0;
    count = 0;

    for (const def of PLOT_GROUPS) {
      const names = namesByGroup.get(def.id);
      if (!names?.length) continue;
      const panel = makePanel(def, names.length);
      panels[def.id] = panel;
      names.forEach((name, i) => {
        const entry = byName.get(name);
        const pool = new Array(maxPoints);
        for (let k = 0; k < maxPoints; k++) pool[k] = { x: 0, y: 0 };
        const color = traceColor(i, palette);
        const dataset = {
          label: name,
          data: [],
          borderColor: color,
          backgroundColor: color,
          borderWidth: 1.4,
          pointRadius: 0,
          tension: 0,
        };
        panel.chart.data.datasets.push(dataset);
        const s = {
          name,
          label: traceLabelFor(name) ?? name,
          group: def.id,
          units: entry.units,
          kinds: entry.kinds,
          kind: null,
          buf: new Float32Array(maxPoints),
          pool,
          dataset,
          // The trace's extent in the window `draw` last filled, for the axes.
          minY: Infinity,
          maxY: -Infinity,
        };
        series.push(s);
        panel.series.push(s);
      });
    }

    rebuildRoutes();
  }

  // -------------------------------------------------------------------------
  // Data in
  // -------------------------------------------------------------------------

  /**
   * Append one decoded frame.
   *
   * @param {{fields: {name: string, value: number, kind: string|null}[]}} oc
   * @param {number} tSec frame time in seconds (device clock, unwrapped)
   */
  function push(oc, tSec, opts) {
    if (destroyed || !series.length) return;
    /* Whether these x values are unix seconds is a property of the stream, not
       of one sample, and only the caller knows it — it depends on whether the
       client's timeline found an anchor. */
    if (opts && typeof opts.unix === "boolean" && opts.unix !== xIsUnix) {
      xIsUnix = opts.unix;
      applyXAxisTitle();
    }
    if (originSec === null) {
      originSec = tSec;
      applyXAxisTitle();
    }
    const w = write;
    times[w] = tSec;
    // A channel absent from this frame reads NaN, which breaks the line
    // rather than drawing a straight segment across the gap (spanGaps:false).
    for (const s of series) s.buf[w] = NaN;
    const fields = oc?.fields;
    if (fields) {
      for (const f of fields) {
        const idx = routeByKey.get(`${f.name}|${f.kind ?? ""}`);
        if (idx === undefined) continue;
        series[idx].buf[w] = f.value;
      }
    }
    write = (w + 1) % maxPoints;
    if (count < maxPoints) count++;
    dirty = true;
    if (!paused) schedule();
  }

  // -------------------------------------------------------------------------
  // Redraw
  // -------------------------------------------------------------------------

  function schedule() {
    if (rafId || destroyed) return;
    rafId = requestAnimationFrame(draw);
  }

  function draw() {
    rafId = 0;
    if (destroyed || paused || !dirty) return;
    const now = performance.now();
    const minGap = 1000 / maxFps;
    if (now - lastDrawMs < minGap) {
      // Too soon: come back next frame rather than dropping the update.
      schedule();
      return;
    }
    lastDrawMs = now;
    dirty = false;

    const tLast = times[(write - 1 + maxPoints) % maxPoints];
    const tMin = tLast - windowSec;
    if (markers.length && markers[0].x < tMin) {
      markers = markers.filter((m) => m.x >= tMin);
    }
    /* While the buffer holds less than a full window, the axis starts at the
     * oldest sample instead of tLast - windowSec. Otherwise the first seconds
     * of a stream draw a trace squeezed against the right edge of a mostly
     * empty frame, with negative seconds on the axis where the device clock
     * had not started yet. */
    const tOldest = times[(write - count + maxPoints) % maxPoints];
    const xMin = Math.max(tMin, tOldest);

    // One pass per panel: fill each of its series' point arrays from the ring
    // and take each one's y extent as we go; `applyRanges` turns those into
    // the panel's axis, or its lanes' (DEV-1669).
    for (const panel of Object.values(panels)) {
      let points = 0;
      for (const s of panel.series) {
        let minY = Infinity;
        let maxY = -Infinity;
        const pool = s.pool;
        const data = s.dataset.data;
        let k = 0;
        for (let i = 0; i < count; i++) {
          const idx = (write - count + i + maxPoints) % maxPoints;
          const t = times[idx];
          if (t < tMin) continue;
          const v = s.buf[idx];
          const p = pool[k];
          p.x = t;
          p.y = v;
          if (data[k] !== p) data[k] = p;
          k++;
          if (v < minY) minY = v;
          if (v > maxY) maxY = v;
        }
        if (data.length !== k) data.length = k;
        s.minY = minY;
        s.maxY = maxY;
        points = Math.max(points, k);
      }
      applyRanges(panel);
      const x = panel.chart.options.scales.x;
      if (points > 1) {
        x.min = xMin;
        x.max = tLast;
      }
      // Decimate to roughly one sample per device pixel; the canvas size is
      // only known after layout, and changes when the pane is resized.
      panel.chart.options.plugins.decimation.samples = Math.max(
        64,
        panel.canvas.width || 512,
      );
      panel.chart.update("none");
    }

    /* Self-limiting frame rate: on a slow host (or a very wide window) a
     * redraw can cost more than the frame it is drawn in, at which point the
     * page stops responding to clicks. Halving the target rate trades plot
     * smoothness — which nobody is measuring — for a UI that still works. */
    const cost = performance.now() - now;
    if (cost > SLOW_UPDATE_MS && maxFps > MIN_FPS) {
      maxFps = Math.max(MIN_FPS, Math.floor(maxFps / 2));
    }
    if (dirty) schedule();
  }

  // -------------------------------------------------------------------------
  // Controls
  // -------------------------------------------------------------------------

  /**
   * Set the visible span.
   *
   * Capped at 10 s above 512 Hz: a 60 s window at 1024 Hz is 61k points per
   * trace, which no amount of decimation makes affordable to refill 30 times
   * a second, and which nobody can read anyway.
   *
   * @param {number} sec
   * @returns {number} the span actually applied
   */
  function setWindow(sec) {
    let next = Number(sec);
    if (!Number.isFinite(next) || next <= 0) return windowSec;
    if (rateHz > HIGH_RATE_HZ) next = Math.min(next, HIGH_RATE_WINDOW_SEC);
    if (next === windowSec && maxPoints === ringLength()) return windowSec;
    windowSec = next;
    resizeRings(ringLength());
    return windowSec;
  }

  /** Re-allocate the rings, keeping the newest `min(count, next)` samples. */
  function resizeRings(next) {
    if (next === maxPoints) return;
    const keep = Math.min(count, next);
    const newTimes = new Float64Array(next);
    for (let i = 0; i < keep; i++) {
      newTimes[i] = times[(write - keep + i + maxPoints) % maxPoints];
    }
    for (const s of series) {
      const buf = new Float32Array(next);
      for (let i = 0; i < keep; i++) {
        buf[i] = s.buf[(write - keep + i + maxPoints) % maxPoints];
      }
      s.buf = buf;
      const pool = new Array(next);
      for (let k = 0; k < next; k++) pool[k] = s.pool[k] ?? { x: 0, y: 0 };
      s.pool = pool;
      s.dataset.data.length = 0;
    }
    times = newTimes;
    maxPoints = next;
    count = keep;
    write = keep % next;
    dirty = true;
  }

  /**
   * Choose what the x axis reads.
   *
   * @param {"clock"|"elapsed"} mode `clock` = local time of day, which needs
   *   the frames to carry wall-clock time (the client's stream timeline has to
   *   have found an anchor); `elapsed` = seconds since this stream's first
   *   sample, which always works.
   * @returns {string} the mode actually applied
   */
  function setTimeAxis(mode) {
    const next = mode === "elapsed" ? "elapsed" : "clock";
    if (next === timeAxis) return timeAxis;
    timeAxis = next;
    // Only the labels change, so the buffered history stays valid — unlike a
    // units change, which `setKind` has to clear for.
    applyXAxisTitle();
    for (const panel of Object.values(panels)) panel.chart.update("none");
    return timeAxis;
  }

  /** Which x axis is in use. */
  function getTimeAxis() {
    return timeAxis;
  }

  /**
   * Choose raw or calibrated traces. Falls back per name to whatever the
   * device actually offers.
   *
   * @param {"raw"|"cal"} kind
   */
  function setKind(kind) {
    const next = kind === "raw" ? "raw" : "cal";
    if (next === preferredKind) return;
    preferredKind = next;
    // The buffered history is in the old units, so it cannot be re-labelled —
    // start the window again rather than splicing two scales into one trace.
    // The stream itself has not restarted, so the elapsed axis keeps its zero.
    clear({ keepOrigin: true });
    rebuildRoutes();
  }

  /** Stop redrawing. Frames still buffer, so resume() shows the interval. */
  function pause() {
    paused = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  /** Resume redrawing, and restore the requested frame rate. */
  function resume() {
    paused = false;
    maxFps = maxFpsRequested;
    if (dirty) schedule();
  }

  /**
   * Drop all buffered samples and empty the panels.
   *
   * @param {{keepOrigin?: boolean}} [opts] `keepOrigin` leaves the elapsed
   *   axis's zero where it is. Set it whenever the STREAM has not restarted —
   *   switching raw/cal clears the buffers because their units changed, and
   *   re-basing the axis there made a five-minute-old recording restart at
   *   0.00 s on screen while the CSV kept counting from the real start.
   */
  function clear(opts = {}) {
    write = 0;
    count = 0;
    markers = [];
    // A new stream has its own first sample, so the elapsed axis re-bases.
    if (!opts.keepOrigin) originSec = null;
    times.fill(0);
    for (const s of series) {
      s.buf.fill(NaN);
      s.dataset.data.length = 0;
      s.minY = Infinity;
      s.maxY = -Infinity;
    }
    for (const panel of Object.values(panels)) {
      // `y`, and a split panel's other lanes.
      for (const id of Object.keys(panel.chart.scales)) {
        const y = /^y\d*$/.test(id) ? panel.chart.options.scales[id] : null;
        if (!y) continue;
        delete y.min;
        delete y.max;
      }
      /* The x range too. `draw` pins it whenever it has more than one point,
         and dropping only the y range left the axis showing the time window of
         the samples just discarded — so switching raw/cal, which clears,
         painted an empty plot against the old window until enough new samples
         arrived to re-pin it. */
      delete panel.chart.options.scales.x.min;
      delete panel.chart.options.scales.x.max;
      panel.chart.update("none");
    }
    dirty = false;
  }

  /**
   * Mark an instant on every panel: a button or TTL record from the sensor.
   *
   * @param {number} tSec on the same x as the samples `push` was given
   * @param {string} label shown beside the line
   * @param {"button"|"ttl"|"other"} [kind] picks the colour
   */
  function pushEvent(tSec, label, kind = "other") {
    if (destroyed || !Number.isFinite(tSec)) return;
    markers.push({ x: tSec, label, kind });
    // Records can arrive after later samples, so keep them in time order.
    if (markers.length > 1 && markers[markers.length - 2].x > tSec) {
      markers.sort((a, b) => a.x - b.x);
    }
    if (markers.length > MAX_MARKERS)
      markers.splice(0, markers.length - MAX_MARKERS);
    dirty = true;
    if (!paused) schedule();
  }

  /** Tear down the charts, the DOM and the theme subscription. */
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    detachTheme();
    for (const panel of Object.values(panels)) {
      panel.chart.destroy();
      delete panels[panel.id];
    }
    series = [];
    routeByKey = new Map();
    grid.remove();
  }

  return {
    setSchema,
    push,
    setWindow,
    setKind,
    setTimeAxis,
    getTimeAxis,
    pause,
    resume,
    clear,
    pushEvent,
    destroy,
    panels,
  };
}
