/**
 * The ECG/EMG (ExG) block in Sensor Enables, on the Configuration tab
 * (DEV-1651): the ADS1292R front end on an ExG board, configured the way
 * Consensys's ECG/EMG tile and its advanced panel configure it.
 *
 * Consensys offers six modes (ECG, EMG, ExG Test, Custom, Respiration, the last
 * on the SR47 ExG-unified board only, and Three Unipolar Inputs), a gain for all
 * four channels, a resolution, and behind its (A) button the reference
 * electrode, lead-off detection and the respiration detection settings. It shows
 * what the sensor already holds. This module is that, drawn as a radio row of
 * mode tiles, two selects and an Advanced disclosure. Custom is shown only while
 * the sensor holds it (DEV-1683 left it so).
 *
 * Nothing here holds ExG state of its own. The two register banks and the
 * sensor bitmap in the page's working image ARE the ExG configuration, so
 * {@link readExgState} reads them, the panel draws what they say, and an edit
 * goes back to the page as an {@link ExgEdit} for it to turn into new bytes in
 * the image. The page then has one source of truth, and what Apply writes is
 * exactly what the panel showed.
 *
 *   import { createExgPanel, readExgState } from "./common/exg-panel.js";
 *   const panel = createExgPanel({ onEdit: (edit) => ... });
 *   host.prepend(panel.node);
 *   panel.sync({ state: readExgState(banks), enabled: true, ... });
 *
 * Java oracle (Shimmer-Java-Android-API, ShimmerDriver):
 *   - modes and their channel names : SensorEXG.ObjectClusterSensorName
 *   - gain for every channel       : ShimmerObject.setExGGainSetting(int)
 *   - resolution, bitmap only      : ShimmerObject.setExGResolution
 *   - options per mode             : the SensorDetailsRef lists in SensorEXG
 *     (gain and resolution only for the test signal)
 *   - respiration needs the SR47   : Configuration.Shimmer3.CompatibilityInfoForMaps
 *     .listOfCompatibleVersionInfoExgRespiration
 *   - the tile order               : Configuration.Shimmer3.mSensorGroupingMapRef,
 *     LABEL_SENSOR_TILE.EXG (ECG, EMG, test, custom, respiration, three unipolar)
 */

import * as sdk from "../vendor/shimmer-web-sdk.esm.js";
import { el } from "./ui-chrome.js";

/** The SR47 ExG-unified board, the only one with the respiration circuit. */
export const SR_EXG_UNIFIED = 47;

/**
 * The modes a user can pick, in Consensys's tile order, plus Off. The ids are
 * the SDK's preset names (`applyExgPreset`).
 *
 * @type {readonly {id: string, label: string, hint: string}[]}
 */
/* The test signal is CONFIG2's INT_TEST and TEST_FREQ bits: a 1 Hz square wave of
   ±(VREFP - VREFN) / 2400, about ±1 mV on the 2.42 V reference (TI ADS1292R datasheet,
   SBAS502C, section 8.6.1.3, Table 19). The Java driver and the web SDK label TEST_FREQ
   "1 kHz Square Wave", which is wrong. */
export const EXG_PANEL_MODES = Object.freeze([
  { id: "off", label: "Off", hint: "Chips not sampled" },
  { id: "ecg", label: "ECG", hint: "LL-RA, LA-RA, Vx-RL" },
  { id: "emg", label: "EMG", hint: "Two channels" },
  { id: "test-signal", label: "ExG Test", hint: "1 Hz square wave" },
  { id: "respiration", label: "Respiration", hint: "ECG leads + RESP" },
  {
    id: "three-unipolar",
    label: "Three Unipolar Inputs",
    hint: "Three channels, one reference",
  },
]);

/** What each mode streams, for the line under the tiles. */
const MODE_STREAMS = Object.freeze({
  off: "The ExG chips are not sampled. Their registers are kept as stored.",
  ecg: "Streams ECG LL-RA and LA-RA from chip 1 and Vx-RL from chip 2.",
  emg: "Streams EMG CH1 and CH2 from chip 1. Chip 2 is powered down.",
  "test-signal":
    "Streams the chips' internal test signal on all four channels, a 1 Hz square wave of about ±1 mV, to check the signal path without electrodes.",
  respiration:
    "Streams ECG LL-RA and LA-RA from chip 1, and Vx-RL and the respiration signal from chip 2.",
  custom:
    "The registers match no preset. Pick a mode to replace them with that mode's defaults, or edit the raw banks in the ExG group.",
  "three-unipolar":
    "Streams three unipolar inputs against one reference: ExG1 CH1 and CH2 from chip 1, and ExG2 CH2 from chip 2. Chip 2's CH1 is shorted and not streamed.",
});

/** The four per-channel gain knobs, which the one Gain control sets together. */
const GAIN_KNOBS = Object.freeze([
  "exg1Ch1Gain",
  "exg1Ch2Gain",
  "exg2Ch1Gain",
  "exg2Ch2Gain",
]);

/** The Advanced settings each mode offers, in Consensys's order. */
const LEAD_OFF_KNOBS = Object.freeze([
  "leadOffDetection",
  "leadOffCurrent",
  "leadOffComparatorThreshold",
]);
const ADVANCED_BY_MODE = Object.freeze({
  ecg: ["referenceElectrode", ...LEAD_OFF_KNOBS],
  emg: ["referenceElectrode", ...LEAD_OFF_KNOBS],
  respiration: [
    "referenceElectrode",
    ...LEAD_OFF_KNOBS,
    "respirationFrequency",
    "respirationPhase",
  ],
  custom: ["referenceElectrode", ...LEAD_OFF_KNOBS],
  /* Lead-off as the Java driver sets it here: chip 1's CH1 negative input, which
     is RLDIN, is left unsensed (the web SDK from 0.5.42, DEV-1654, and
     shimmer-host-core's set_lead_off_detection). */
  "three-unipolar": ["referenceElectrode", ...LEAD_OFF_KNOBS],
  "test-signal": [],
  off: [],
});

/** The Advanced settings' labels, short enough for the card's rows. */
const ADVANCED_LABELS = Object.freeze({
  referenceElectrode: "Reference",
  leadOffDetection: "Lead-off",
  leadOffCurrent: "Lead-off current",
  leadOffComparatorThreshold: "Lead-off threshold",
  respirationFrequency: "Resp. frequency",
  respirationPhase: "Resp. phase",
});

/** The sensor-bitmap width flags (SensorBitmapShimmer3). */
const BIT = Object.freeze({
  exg1_24: 0x000010,
  exg2_24: 0x000008,
  exg1_16: 0x100000,
  exg2_16: 0x080000,
});

/**
 * The gain choices in ascending order, as `{value, label}` with `value` the
 * REG4/REG5 setting (0 = gain 6). The SDK lists them in register order
 * (6, 1, 2, 3, 4, 8, 12), which is also how Consensys lists them.
 *
 * @returns {{value: number, label: string}[]}
 */
export function gainOptionsAscending() {
  return [...(sdk.GAIN_OPTIONS ?? [])].sort(
    (a, b) => Number(a.label) - Number(b.label),
  );
}

/**
 * @typedef {object} ExgState
 * @property {string} preset  `off`, a mode id, `custom` or `three-unipolar`
 * @property {"16bit"|"24bit"|null} resolution  null when no chip is enabled
 * @property {number|null} gain  the gain setting all four channels share, or
 *   chip 1 CH1's when they differ (what Consensys shows)
 * @property {boolean} gainsEqual
 * @property {Record<string, number>} knobs  `readExgKnobs`
 * @property {{exg1: Uint8Array, exg2: Uint8Array}} banks
 * @property {number} enabledSensors
 */

/**
 * What a pair of register banks and a sensor bitmap say about the ExG front
 * end. Pure.
 *
 * @param {{exg1: Uint8Array, exg2: Uint8Array, enabledSensors: number}} input
 * @returns {ExgState}
 */
export function readExgState({ exg1, exg2, enabledSensors }) {
  const banks = { exg1: Uint8Array.from(exg1), exg2: Uint8Array.from(exg2) };
  const mask = enabledSensors >>> 0;
  // Three unipolar inputs are a preset of their own from SDK 0.5.43.
  const preset = sdk.detectExgPreset(banks.exg1, banks.exg2, mask);
  const knobs = sdk.readExgKnobs(banks);
  const gains = GAIN_KNOBS.map((k) => knobs[k]);
  return {
    preset,
    resolution: sdk.exgResolutionFromSensors(mask),
    gain: gains[0] ?? null,
    gainsEqual: gains.every((g) => g === gains[0]),
    knobs,
    banks,
    enabledSensors: mask,
  };
}

/**
 * The bitmap with every enabled ExG chip moved to `resolution`, as
 * `ShimmerObject.setExGResolution` does: the registers do not change, only
 * which width flag each chip's enable bit is.
 *
 * @param {number} enabledSensors
 * @param {"16bit"|"24bit"} resolution
 * @returns {number}
 */
export function setExgResolution(enabledSensors, resolution) {
  let mask = enabledSensors >>> 0;
  const chip1 = (mask & (BIT.exg1_16 | BIT.exg1_24)) !== 0;
  const chip2 = (mask & (BIT.exg2_16 | BIT.exg2_24)) !== 0;
  mask &= ~(BIT.exg1_16 | BIT.exg1_24 | BIT.exg2_16 | BIT.exg2_24);
  const wide = resolution === "24bit";
  if (chip1) mask |= wide ? BIT.exg1_24 : BIT.exg1_16;
  if (chip2) mask |= wide ? BIT.exg2_24 : BIT.exg2_16;
  return mask >>> 0;
}

/**
 * The gain a setting stands for, as text, or a note for one no gain list
 * holds (setting 7, which the Java driver reads as -1).
 *
 * @param {number|null} setting
 */
export function gainLabel(setting) {
  const option = (sdk.GAIN_OPTIONS ?? []).find((o) => o.value === setting);
  return option ? option.label : `invalid (setting ${setting})`;
}

/**
 * One line for the confirm dialog and the log: "ECG, 24-bit, gain 4".
 *
 * @param {ExgState} state
 */
export function describeExgState(state) {
  if (!state) return "unknown";
  const mode = modeLabel(state.preset);
  if (state.preset === "off") return mode;
  const res =
    state.resolution === "24bit"
      ? "24-bit"
      : state.resolution === "16bit"
        ? "16-bit"
        : "no resolution";
  const gain = state.gainsEqual
    ? `gain ${gainLabel(state.gain)}`
    : `gains differ by channel`;
  return `${mode}, ${res}, ${gain}`;
}

/** @param {string} preset */
export function modeLabel(preset) {
  if (preset === "custom") return "Custom registers";
  return EXG_PANEL_MODES.find((m) => m.id === preset)?.label ?? preset;
}

/**
 * What each mode calls its four channels, as the Java driver names them
 * (SensorEXG.ObjectClusterSensorName; shimmer-host-core's `exg_channel_names`
 * agrees). `null` is a channel that mode does not decode: in ECG and with three
 * unipolar inputs, chip 2's first channel carries nothing, and neither
 * Consensys nor the library plots it.
 * A channel absent from a mode's table keeps the SDK's own name.
 */
const EXG_TRACE_NAMES = Object.freeze({
  ecg: {
    Exg1_CH1: "ECG LL-RA",
    Exg1_CH2: "ECG LA-RA",
    Exg2_CH1: null,
    Exg2_CH2: "ECG Vx-RL",
  },
  respiration: {
    Exg1_CH1: "ECG LL-RA",
    Exg1_CH2: "ECG LA-RA",
    Exg2_CH1: "Respiration",
    Exg2_CH2: "ECG Vx-RL",
  },
  emg: { Exg1_CH1: "EMG CH1", Exg1_CH2: "EMG CH2" },
  "three-unipolar": {
    Exg1_CH1: "ExG1 CH1",
    Exg1_CH2: "ExG1 CH2",
    Exg2_CH1: null,
    Exg2_CH2: "ExG2 CH2",
  },
  "test-signal": {
    Exg1_CH1: "Test chip 1 CH1",
    Exg1_CH2: "Test chip 1 CH2",
    Exg2_CH1: "Test chip 2 CH1",
    Exg2_CH2: "Test chip 2 CH2",
  },
});

/**
 * The plot label for a streamed signal while the sensor is in `preset`: the
 * mode's name for an ExG channel, `null` for one the mode does not use, and
 * the name itself for everything else. Only the plot uses this — a recording
 * keeps the SDK's column names, so a file from this page reads the same
 * whatever mode it was taken in.
 *
 * @param {string|null|undefined} preset
 * @param {string} name e.g. `Exg1_CH1_24Bit`
 * @returns {string|null}
 */
export function exgTraceLabel(preset, name) {
  const m = /^(Exg[12]_CH[12])_(?:16|24)Bit$/.exec(String(name ?? ""));
  if (!m) return name;
  const table = EXG_TRACE_NAMES[preset ?? ""];
  if (!table || !(m[1] in table)) return name;
  return table[m[1]];
}

/**
 * @typedef {{kind: "mode", preset: string}
 *   | {kind: "resolution", resolution: "16bit"|"24bit"}
 *   | {kind: "gain", setting: number}
 *   | {kind: "knob", field: string, value: number}} ExgEdit
 */

/**
 * Turn a gain choice into the knob edits that set all four channels, as
 * `ShimmerObject.setExGGainSetting(int)` does.
 *
 * @param {number} setting
 */
export function gainEdits(setting) {
  return GAIN_KNOBS.map((field) => ({ field, value: setting }));
}

/**
 * @typedef {object} ExgPanelView
 * @property {ExgState|null} state  what the working image holds, or null
 *   before a configuration has been read
 * @property {boolean} enabled  false while the form is locked (no
 *   configuration, streaming, busy)
 * @property {{blocked: boolean, reason: string}} [gate]  the board cannot
 *   carry ExG at all
 * @property {{available: boolean, reason: string}} [respiration]
 * @property {"16bit"|"24bit"} pendingResolution  the width a mode turned on
 *   from Off will use
 */

/**
 * Build the block. It is inert until {@link sync} is called.
 *
 * @param {{onEdit: (edit: ExgEdit) => void}} opts
 */
export function createExgPanel(opts) {
  const onEdit = opts?.onEdit ?? (() => {});

  /* The modes as radio rows, drawn like the checkbox rows of the other
     sensor cards beside this one. */
  const tiles = new Map();
  const tileRow = el("div", {
    class: "exg-modes",
    role: "radiogroup",
    "aria-label": "ExG mode",
    id: "exgModes",
  });
  for (const mode of EXG_PANEL_MODES) {
    const input = el("input", {
      type: "radio",
      name: "exgMode",
      value: mode.id,
      id: `exgMode-${mode.id}`,
      onchange: () => onEdit({ kind: "mode", preset: mode.id }),
    });
    const tile = el(
      "label",
      { class: "exg-mode", for: input.id, dataset: { exgMode: mode.id } },
      input,
      el("span", { class: "exg-mode-name" }, mode.label),
      el("span", { class: "exg-mode-hint" }, mode.hint),
    );
    tiles.set(mode.id, { tile, input });
    tileRow.appendChild(tile);
  }
  /* Shown only while the sensor holds registers no mode stands for. Checked
     and disabled: it says what is there, and there is nothing to pick. */
  const customInput = el("input", {
    type: "radio",
    name: "exgMode",
    value: "custom",
    id: "exgMode-custom",
    disabled: true,
  });
  const customName = el("span", { class: "exg-mode-name" }, "Custom");
  const customTile = el(
    "label",
    { class: "exg-mode", for: customInput.id, hidden: true },
    customInput,
    customName,
    el("span", { class: "exg-mode-hint" }, "As the sensor holds"),
  );
  tileRow.appendChild(customTile);

  const gainSelect = el(
    "select",
    {
      id: "exgGain",
      title:
        "Every channel's programmable gain. Picking a mode resets it to that mode's default.",
      onchange: () =>
        onEdit({ kind: "gain", setting: Number(gainSelect.value) }),
    },
    gainOptionsAscending().map((o) =>
      el("option", { value: String(o.value) }, o.label),
    ),
  );
  /* For a bank whose channels disagree, or hold a setting no list has. Never
     selectable: choosing a gain always sets all four. */
  const gainOther = el("option", { value: "", disabled: true }, "");
  gainSelect.appendChild(gainOther);

  const resolutionSelect = el(
    "select",
    {
      id: "exgResolution",
      title:
        "16-bit halves the ExG share of each packet; 24-bit keeps the chips' full resolution.",
      onchange: () =>
        onEdit({ kind: "resolution", resolution: resolutionSelect.value }),
    },
    el("option", { value: "24bit" }, "24-bit"),
    el("option", { value: "16bit" }, "16-bit"),
  );

  const streamsLine = el("div", { class: "field-hint", id: "exgStreams" });
  const stateLine = el("div", { class: "field-hint", id: "exgState" });
  const gateLine = el("div", {
    class: "field-hint warn-text",
    id: "exgGate",
    hidden: true,
  });

  /** A label and its select on one line, as the card's settings are drawn. */
  const settingRow = (labelText, select, attrs = {}) =>
    el(
      "div",
      { class: "exg-setting", ...attrs },
      el("label", { for: select.id }, labelText),
      select,
    );

  /** One select per Advanced knob, built once and shown by mode. */
  const knobControls = new Map();
  const advancedRows = el("div", { class: "exg-settings" });
  const advancedNone = el("div", {
    class: "field-hint",
    id: "exgAdvancedNone",
  });
  for (const field of [
    "referenceElectrode",
    ...LEAD_OFF_KNOBS,
    "respirationFrequency",
    "respirationPhase",
  ]) {
    const select = el("select", {
      id: `exgKnob-${field}`,
      onchange: () =>
        onEdit({ kind: "knob", field, value: Number(select.value) }),
    });
    const wrap = settingRow(
      ADVANCED_LABELS[field] ?? sdk.EXG_KNOBS?.[field]?.label ?? field,
      select,
      // The full name, as Consensys labels it, on hover.
      { dataset: { exgKnob: field }, title: sdk.EXG_KNOBS?.[field]?.label },
    );
    knobControls.set(field, { wrap, select });
    advancedRows.appendChild(wrap);
  }
  const advanced = el(
    "details",
    { class: "exg-advanced", id: "exgAdvanced" },
    el("summary", {}, "Advanced settings"),
    advancedNone,
    advancedRows,
  );

  const node = el(
    "div",
    { class: "exg-panel", id: "exgPanel" },
    tileRow,
    gateLine,
    el(
      "div",
      { class: "exg-settings" },
      settingRow("Gain", gainSelect),
      settingRow("Resolution", resolutionSelect),
    ),
    streamsLine,
    stateLine,
    advanced,
  );

  /**
   * Draw what the working image holds.
   *
   * @param {ExgPanelView} view
   */
  function sync(view) {
    const state = view?.state ?? null;
    const enabled = !!view?.enabled && !!state;
    const gate = view?.gate ?? { blocked: false, reason: "" };
    const resp = view?.respiration ?? { available: true, reason: "" };
    const preset = state?.preset ?? "off";
    const known = tiles.has(preset);
    const exgOn = !!state && preset !== "off";

    for (const [id, { tile, input }] of tiles) {
      input.checked = known && id === preset;
      let disabled = !enabled;
      let title = "";
      if (id !== "off" && gate.blocked && !exgOn) {
        disabled = true;
        title = gate.reason;
      }
      if (id === "respiration" && !resp.available) {
        disabled = disabled || preset !== "respiration";
        title = resp.reason;
      }
      input.disabled = disabled;
      tile.title = title;
      tile.classList.toggle("selected", input.checked);
      tile.classList.toggle("disabled", disabled);
    }
    customTile.hidden = known || !state;
    customInput.checked = !known && !!state;
    customName.textContent = modeLabel(preset);
    customTile.classList.toggle("selected", !known && !!state);

    gateLine.hidden = !(gate.blocked && enabled);
    gateLine.textContent = gate.blocked ? gate.reason : "";

    streamsLine.textContent = state ? (MODE_STREAMS[preset] ?? "") : "";

    // Gain: meaningful only while a mode is on. Picking one resets it.
    gainSelect.disabled = !enabled || !exgOn;
    if (state && exgOn && state.gainsEqual && gainLabelKnown(state.gain)) {
      gainSelect.value = String(state.gain);
      gainOther.textContent = "";
    } else if (state && exgOn) {
      gainOther.textContent = state.gainsEqual
        ? gainLabel(state.gain)
        : "Differs by channel";
      gainSelect.value = "";
    } else {
      gainOther.textContent = "–";
      gainSelect.value = "";
    }

    /* Resolution: the chips' while a mode is on, and while it is off the width
       the next mode will be turned on at (24-bit unless changed, as Consensys
       shows it). */
    resolutionSelect.disabled = !enabled;
    resolutionSelect.value =
      exgOn && state.resolution
        ? state.resolution
        : (view?.pendingResolution ?? "24bit");

    stateLine.textContent = state
      ? exgOn
        ? `The working configuration: ${describeExgState(state)}.`
        : ""
      : "Read the configuration to see the sensor's ExG settings.";

    // Advanced: the mode's own list, each select seeded from the banks.
    const wanted = new Set(ADVANCED_BY_MODE[preset] ?? []);
    for (const [field, { wrap, select }] of knobControls) {
      const show = !!state && wanted.has(field);
      wrap.hidden = !show;
      if (!show) continue;
      const options = knobOptions(field, state);
      select.replaceChildren(
        ...options.map((o) =>
          el("option", { value: String(o.value) }, o.label),
        ),
      );
      const value = state.knobs[field];
      if (!options.some((o) => o.value === value)) {
        select.appendChild(
          el(
            "option",
            { value: String(value), disabled: true },
            `as stored (${value})`,
          ),
        );
      }
      select.value = String(value);
      select.disabled = !enabled || options.length < 2;
    }
    advancedNone.hidden = wanted.size > 0;
    advancedNone.textContent = !state
      ? ""
      : preset === "off"
        ? "Pick a mode to see its settings."
        : "The test signal has no settings beyond gain and resolution.";
  }

  return { node, sync };
}

function gainLabelKnown(setting) {
  return (sdk.GAIN_OPTIONS ?? []).some((o) => o.value === setting);
}

/** A knob's options for the banks: the reference electrodes follow the mode. */
function knobOptions(field, state) {
  if (
    field === "referenceElectrode" &&
    typeof sdk.exgReferenceElectrodeOptions === "function"
  ) {
    return sdk.exgReferenceElectrodeOptions(state.banks, state.enabledSensors);
  }
  try {
    return sdk.exgKnobOptions(field, state.banks);
  } catch {
    return [];
  }
}
