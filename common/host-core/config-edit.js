/**
 * The Configure tab on shimmer-host-core's `Configuration` (DEV-1797).
 *
 * On the host-core engine the tab edits through the library's own rules: the
 * settings and their options, the sensor enables and what each one turns off
 * or on with it, the sampling rate and every sensor rate derived from it, the
 * ExG modes, and the firmware's checks before a write. `config-form.js` is
 * unchanged in what it is: its working document is the byte image, and it
 * takes its field list and codec by injection. This module makes both from
 * the library, so the form needs no second model of the configuration.
 *
 * What stays the web SDK's, with the reason, is listed in `NOT_ON_HOST_CORE`.
 * The page keeps its own labels, groups and descriptions: the library's are
 * the Java driver's ("<html>SD Log Recording<br>Only</html>", "Experiment ID"
 * for the trial ID), so a field takes the library's options and rules and the
 * page's words.
 *
 * Nothing here touches the DOM.
 */

/** The web SDK form's field keys (before any ".part" suffix) and the library's
 * setting for each. */
export const SETTING_FOR_FIELD = Object.freeze({
  lnAccelRange: "accel_ln_range",
  wrAccelRange: "wr_accel_range",
  wrAccelRate: "wr_accel_rate",
  wrAccelLpm: "wr_accel_low_power",
  gyroRange: "gyro_range",
  imuRate: "imu_rate",
  magRange: "mag_range",
  magRate: "mag_rate",
  altAccelRange: "alt_accel_range",
  altAccelRate: "alt_accel_rate",
  altMagRange: "alt_mag_range",
  altMagRate: "alt_mag_rate",
  pressureOversampling: "pressure_resolution",
  gsrRange: "gsr_range",
  expPower: "internal_exp_power",
  btBaudRate: "bluetooth_baud_rate",
  disableBluetooth: "bluetooth_disabled",
  buttonStart: "button_start",
  singleTouch: "single_touch",
  estimatedExpLength: "estimated_experiment_length",
  maxExpLength: "maximum_experiment_length",
  buttonMode: "button_mode",
  logTriggers: "log_triggers",
  ttlInput: "ttl_input",
  audioMode: "audio_mode",
  soundLevel: "sound_level",
  deviceName: "device_name",
  trialName: "trial_name",
  configTime: "configuration_time",
  trialId: "trial_id",
  numShimmers: "number_of_shimmers",
  /* In the web SDK's form since 0.5.47 (DEV-1799); before that the tab added
     them on this engine from HOST_CORE_ONLY_SETTINGS. */
  showErrorLedsRtc: "rtc_error_leds",
  showErrorLedsSd: "sd_error_leds",
  lowBatteryAutoStop: "low_power_autostop",
});

/** The sensor a setting belongs to, for the reason a board without it hides
 * the setting (`Configuration.sensorUnavailable`). */
const SENSOR_FOR_SETTING = Object.freeze({
  accel_ln_range: "accel_ln",
  wr_accel_range: "accel_wr",
  wr_accel_rate: "accel_wr",
  wr_accel_low_power: "accel_wr",
  gyro_range: "gyro",
  imu_rate: "gyro",
  mag_range: "mag",
  mag_rate: "mag",
  alt_accel_range: "alt_accel",
  alt_accel_rate: "alt_accel",
  alt_mag_range: "alt_mag",
  alt_mag_rate: "alt_mag",
  pressure_resolution: "pressure",
  gsr_range: "gsr",
});

/** The sensor grid's bitmap keys and the library's sensor names, joined by
 * bit. */
export const SENSOR_FOR_BIT_KEY = Object.freeze({
  SENSOR_A_ACCEL: "accel_ln",
  SENSOR_D_ACCEL: "accel_wr",
  SENSOR_ACCEL_ALT: "alt_accel",
  SENSOR_GYRO: "gyro",
  SENSOR_MAG: "mag",
  SENSOR_MAG_ALT: "alt_mag",
  SENSOR_PRESSURE: "pressure",
  SENSOR_VBATT: "battery",
  SENSOR_GSR: "gsr",
  SENSOR_BRIDGE_AMP: "bridge_amp",
  SENSOR_EXT_A0: "ext_exp_adc_a7",
  SENSOR_EXT_A1: "ext_exp_adc_a6",
  SENSOR_EXT_A2: "ext_exp_adc_a15",
  SENSOR_INT_A0: "int_exp_adc_a12",
  SENSOR_INT_A1: "int_exp_adc_a13",
  SENSOR_INT_A2: "int_exp_adc_a14",
  SENSOR_INT_A3: "int_exp_adc_a1",
});

/** The ExG panel's modes and the library's sensor for each
 * (`Configuration.exgModes`). */
export const EXG_MODE_SENSOR = Object.freeze({
  ecg: "ecg",
  emg: "emg",
  "test-signal": "exg_test",
  respiration: "exg_respiration",
  "three-unipolar": "exg_three_unipolar",
  custom: "exg_custom",
});

/** The library's sensors that are ExG modes, which the ExG panel shows, not
 * the grid. */
const EXG_SENSORS = new Set(Object.values(EXG_MODE_SENSOR));

/** The raw register bank fields, each set through the library as its bank. */
const EXG_BANK_FIELD = Object.freeze({ exg1: "exg1", exg2: "exg2" });

/** The ExG panel's Advanced settings and the library's setting for each. The
 * values are the same register codes in both. */
export const EXG_KNOB_SETTING = Object.freeze({
  referenceElectrode: "exg_reference_electrode",
  leadOffDetection: "exg_lead_off_detection",
  leadOffCurrent: "exg_lead_off_current",
  leadOffComparatorThreshold: "exg_lead_off_comparator",
  respirationFrequency: "exg_respiration_detect_freq",
  respirationPhase: "exg_respiration_detect_phase",
});

/**
 * Sensors only the library offers, which the page's grid has no box for: the
 * page's label and the grid group each goes in. PPG shares internal ADC A13's
 * bit and adds a derived-sensor flag; the bridge-amp board's resistance amp and
 * skin temperature probe share the bridge amp's input. Any other sensor the
 * library adds is shown under its own name in the Biophysical card.
 */
export const HOST_CORE_ONLY_SENSORS = Object.freeze({
  ppg: { label: "PPG (internal ADC)", group: "bio" },
  resistance_amp: { label: "Resistance amplifier", group: "bio" },
  skin_temperature_probe: { label: "Skin temperature probe", group: "bio" },
});

/**
 * Settings only the library offered (DEV-1797 comment 71040, item 8): both
 * firmwares honour all three. Placed with the page's groups and given its
 * wording; their bytes are found from the library itself (`locate`).
 *
 * The web SDK's form has all three since 0.5.47, and `SETTING_FOR_FIELD` maps
 * them, so each is added only where the vendored SDK's form has no field for
 * its setting: never twice.
 */
export const HOST_CORE_ONLY_SETTINGS = Object.freeze([
  {
    hcKey: "rtc_error_leds",
    key: "hc.rtcErrorLeds",
    label: "RTC Error LEDs",
    group: "sdLogging",
    desc: "Flash the LEDs when the real-time clock has not been set.",
  },
  {
    hcKey: "sd_error_leds",
    key: "hc.sdErrorLeds",
    label: "SD Error LEDs",
    group: "sdLogging",
    desc: "Flash the LEDs when the SD card cannot be written.",
  },
  {
    hcKey: "low_power_autostop",
    key: "hc.lowPowerAutostop",
    label: "Stop Logging On Low Battery",
    group: "sdLogging.duration",
    desc: "Stop logging, and close the file, when the battery runs low.",
  },
]);

/**
 * What the tab keeps from the web SDK on this engine, and why. Read by the
 * page for the fields' tooltips and by nobody else: the point of the list is
 * that nothing the web SDK's form offers goes without a stated reason.
 */
export const NOT_ON_HOST_CORE = Object.freeze({
  samplingRate:
    "The divider itself. A change is made through the library's setSamplingRate, which re-derives every sensor's own rate.",
  wrAccelHrm:
    "Set by Low-Power Mode, as the Java driver sets it: low power off is high performance (high resolution on a Shimmer3). DEV-1797 decision A.",
  exg1: "The raw register bank, parsed from hex as before and set through the library's setExgRegisters (C ABI 47). The ECG/EMG card in Sensor Enables edits it through the library's named ExG settings.",
  exg2: "As exg1, for the second chip.",
  calib:
    "The library's calibration is a separate API; a range change rewrites the block through the library.",
  sync: "Multi-Shimmer Sync is Consensys PRO's (decided 16 Dec 2026): the library leaves it out, and the bytes are written back unchanged.",
  syncWhenLogging: "As sync.",
  masterShimmer: "As sync.",
  btInterval: "As sync.",
  syncNodes: "As sync.",
});

/** `wrAccelHrm.lis2dw12` and `wrAccelHrm` are the one setting. */
function baseKey(key) {
  return String(key).split(".")[0];
}

/** The numbers in a label, for telling apart two labels that name different
 * values ("1.6Hz" and "12.5Hz") from two that word the same one differently
 * ("Ultra Low" and "Lowest Power", "On" and "Enabled"). */
function numbersIn(label) {
  return (String(label).match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
}

function sameNumbers(a, b) {
  const x = numbersIn(a);
  const y = numbersIn(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** A library label as text: one is Swing HTML. */
export function plainLabel(label) {
  return String(label ?? "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The options a field offers on this engine: the library's values, which
 * follow the part fitted and the mode it is in, each with the page's label
 * where the page has one that names the same value. Where the page's label
 * gives a different figure (a low-power rate code, whose rate depends on the
 * mode), the library's label is the true one and is used.
 *
 * @param {readonly [number, string][]|null|undefined} pageOptions
 * @param {readonly {value: number, label: string}[]} hcOptions
 * @returns {[number, string][]}
 */
export function mergeOptions(pageOptions, hcOptions) {
  const page = new Map((pageOptions ?? []).map(([v, l]) => [Number(v), l]));
  return hcOptions.map(({ value, label }) => {
    const mine = page.get(Number(value));
    const theirs = plainLabel(label);
    return [
      value,
      mine !== undefined && sameNumbers(mine, theirs) ? mine : theirs,
    ];
  });
}

function equalBytes(a, b) {
  if (!a || !b) return false;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A short key for an image's content, for the read cache. */
function contentKey(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 4096) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
  }
  return s;
}

/** The calibration block field keys and the library's range setting each
 * block belongs to. */
const BLOCK_RANGE = Object.freeze({
  "calib.lnAccel": "accel_ln_range",
  "calib.gyro": "gyro_range",
  "calib.mag": "mag_range",
  "calib.wrAccel": "wr_accel_range",
  "calib.altAccel": "alt_accel_range",
  "calib.altMag": "alt_mag_range",
});

/**
 * The editor: one library `Configuration` per state of the working image.
 *
 * The library edits a configuration that holds the device's calibrations as
 * its handshake read them (its calibration dump as well as the blocks), and
 * the sensor parts its replies named (the pressure sensor). Only the
 * configuration the session gives (`editConfiguration`) has those; one made
 * from bytes alone (`Configuration.fromBytes`) has the blocks the bytes hold
 * and the defaults. So an edit is made on the session's configuration, and
 * the next on the same one, for as long as the working image is what the
 * last edit left: every edit made through this editor keeps the chain, a
 * raw ExG register bank included (`setExgBanks`). An image changed some other
 * way (a calibration block, a loaded file) is edited from its bytes, and a block such an edit rewrites
 * for a new range is taken from the session's configuration making the same
 * edit, when that one lands on the same range: the unit's own calibration for
 * it, not a default (DEV-1797 comment 71040, item 1).
 *
 * @param {object} o
 * @param {object} o.lib the library (`loadHostCore().lib`)
 * @param {object} o.api its names (`loadHostCore().api`)
 * @param {object|null} o.session the client's ShimmerSession or DockSession
 * @param {object} o.identity hardware, firmware and expansion board
 *   (`protocol.deviceIdentity`)
 * @param {() => {eventChannel: boolean, audio: boolean}} o.features what the
 *   device said it has, as the page's form shows it
 * @param {{start: number, length: number, key: string}[]} [o.blocks] the
 *   calibration blocks, from the page's layout
 * @param {(line: string) => void} [o.note] where to say what an edit did
 */
export function createHostCoreConfigEditor(o) {
  const { lib, api, session, identity } = o;
  const blocks = o.blocks ?? [];
  const note = o.note ?? (() => {});
  /** The configuration the last edit was made on, and the bytes it left. */
  let chain = null;
  let chainBytes = null;
  let chainFromDevice = false;
  /** Read-only configurations by content, for the form's reads of images
   * that are not the chain's (its baseline). */
  const cache = new Map();

  function prepare(c) {
    const f = o.features();
    try {
      c.setEventChannel(!!f.eventChannel);
    } catch {
      /* A configuration too short for byte 232 keeps it out. */
    }
    try {
      c.setAudio(!!f.audio);
    } catch {
      /* As above, for byte 233. */
    }
    return c;
  }

  function fromSession() {
    const c = session?.editConfiguration?.() ?? null;
    return c ? prepare(c) : null;
  }

  function fromBytes(bytes) {
    return prepare(api.Configuration.fromBytes(lib, bytes, identity));
  }

  function dropChain() {
    chain?.close();
    chain = null;
    chainBytes = null;
    chainFromDevice = false;
  }

  function clearCache() {
    for (const c of cache.values()) c.close();
    cache.clear();
  }

  /**
   * A configuration to READ the image through. The chain's, when the image
   * is what the last edit left (its options follow the device's parts);
   * otherwise one made from the bytes, kept for the next read of the same
   * bytes. Never close what this returns.
   */
  function view(image) {
    if (chain && equalBytes(chainBytes, image)) return chain;
    const key = contentKey(image);
    let c = cache.get(key);
    if (!c) {
      const d = fromSession();
      if (d && equalBytes(d.bytes, image)) {
        c = d;
      } else {
        d?.close();
        c = fromBytes(image);
      }
      cache.set(key, c);
      // A few images are in play at once: the working one and the baseline.
      while (cache.size > 4) {
        const [oldest, old] = cache.entries().next().value;
        cache.delete(oldest);
        old.close();
      }
    } else {
      // Most recently used last.
      cache.delete(key);
      cache.set(key, c);
    }
    return c;
  }

  /**
   * Make one edit on the image, in place, through the library: `fn` gets the
   * configuration and returns what it returns (the notes, for a sensor or an
   * ExG mode). A refusal throws a RangeError with the library's reason and
   * leaves the image as it was.
   */
  function edit(image, fn) {
    let c;
    if (chain && equalBytes(chainBytes, image)) {
      c = chain;
    } else {
      const d = fromSession();
      if (d && equalBytes(d.bytes, image)) {
        c = d;
        chainFromDevice = true;
      } else {
        d?.close();
        c = fromBytes(image);
        chainFromDevice = false;
      }
      chain?.close();
      chain = c;
    }
    const before = image.slice();
    let result;
    try {
      result = fn(c);
    } catch (e) {
      // The library changes nothing on a refusal; the chain still holds.
      chainBytes = c.bytes;
      throw e;
    }
    const after = c.bytes;
    image.set(after.subarray(0, Math.min(after.length, image.length)));
    chainBytes = image.slice();
    if (!chainFromDevice) takeOwnCalibration(before, image, c, fn);
    return result;
  }

  /** The block rewrite from the session's configuration, for an edit made
   * from bytes alone (see the editor's description). */
  function takeOwnCalibration(before, image, c, fn) {
    const rewritten = blocks.filter((b) => {
      for (let i = b.start; i < b.start + b.length; i++) {
        if (before[i] !== image[i]) return true;
      }
      return false;
    });
    if (!rewritten.length) return;
    const d = fromSession();
    if (!d) {
      note(
        "calibration: the library wrote its default for the new range; this link gives no unit's own set to take instead",
      );
      return;
    }
    try {
      fn(d);
      const dBytes = d.bytes;
      const settingKeys = new Set(c.settings.map((s) => s.key));
      for (const b of rewritten) {
        const rangeKey = BLOCK_RANGE[b.key];
        const agree =
          !rangeKey ||
          !settingKeys.has(rangeKey) ||
          c.get(rangeKey) === d.get(rangeKey);
        if (!agree) {
          note(
            `calibration: ${b.key} holds the library's default for the new range; the unit's own could not be taken for this edit`,
          );
          continue;
        }
        image.set(dBytes.subarray(b.start, b.start + b.length), b.start);
        note(
          `calibration: ${b.key} for the new range is the unit's own, as its session holds it`,
        );
      }
      chainBytes = null; // the chain's bytes are no longer the image's
      chain?.close();
      chain = null;
    } catch {
      note(
        "calibration: the library wrote its default for the new range; the unit's session refused the same edit",
      );
    } finally {
      d.close();
    }
  }

  /**
   * ExG chips' register banks set in the image through the library
   * (`Configuration.setExgRegisters`, C ABI 47), as one edit. A bank written
   * as bytes would leave an image no edit made, so the next edit would make
   * the configuration again from the bytes. That loses the device's
   * calibrations for the ranges not in use, and the button mode it was read
   * in. `banks` is `{exg1, exg2}`, ten bytes each; a bank left out stays as it
   * is.
   */
  function setExgBanks(image, banks) {
    edit(image, (c) => {
      if (banks.exg1) c.setExgRegisters(0, banks.exg1);
      if (banks.exg2) c.setExgRegisters(1, banks.exg2);
    });
  }

  return {
    view,
    edit,
    setExgBanks,
    /** Whether the last edit was made on the session's configuration. */
    get fromDevice() {
      return chainFromDevice;
    },
    /** A scratch configuration of the image, to try something on and close.
     * Not the chain. */
    scratch(image) {
      const d = fromSession();
      if (d && equalBytes(d.bytes, image)) return d;
      d?.close();
      return fromBytes(image);
    },
    /** The image was read from the device, or replaced: start again. */
    reset() {
      dropChain();
      clearCache();
    },
    close() {
      dropChain();
      clearCache();
    },
  };
}

/**
 * Where a setting lives in the bytes, found from the library: the byte and
 * bits that change when it is set to another of its options. For a field's
 * tooltip and its place in the form, never for reading or writing it.
 *
 * @returns {{index: number, shift: number, width: number}|null}
 */
export function locate(editor, image, hcKey) {
  const c = editor.scratch(image);
  try {
    const s = c.settings.find((x) => x.key === hcKey);
    if (!s || s.readOnly || s.isText || s.options.length < 2) return null;
    const from = c.get(hcKey);
    const before = c.bytes;
    const to = s.options.find((x) => x.value !== from)?.value;
    if (to === undefined) return null;
    c.set(hcKey, to);
    const after = c.bytes;
    for (let i = 0; i < before.length; i++) {
      const diff = before[i] ^ after[i];
      if (!diff) continue;
      const shift = Math.log2(diff & -diff);
      const width = Math.floor(Math.log2(diff)) - shift + 1;
      return { index: i, shift, width };
    }
    return null;
  } catch {
    return null;
  } finally {
    c.close();
  }
}

/**
 * The form's fields on this engine, from the web SDK's field list for the
 * page's labels, groups, descriptions and byte positions.
 *
 * - A field the library has a setting for takes the library's options and
 *   read-only reason, and is read and written through it (`hcKey`).
 * - A field whose setting the library hides on this device (a part the board
 *   lacks, the event channel before the device said it has one) stays, marked
 *   unsupported with the library's reason (`hcMissing`), so the page can grey
 *   it out with that reason rather than lose it.
 * - A field the library has no setting for stays the web SDK's
 *   (`NOT_ON_HOST_CORE` says why), except High-Performance Mode, which the
 *   library folds into Low-Power Mode and is shown read-only.
 * - The library's settings the page has no field for are added, in the
 *   page's groups (`HOST_CORE_ONLY_SETTINGS`), unless a web SDK field
 *   already maps to that setting.
 *
 * @param {readonly object[]} sdkFields `infoMemFieldsFor(...)`
 * @param {object} editor `createHostCoreConfigEditor`
 * @param {Uint8Array} image the image the options are read from
 */
export function hostCoreFieldsFor(sdkFields, editor, image) {
  const c = editor.view(image);
  const settings = new Map(c.settings.map((s) => [s.key, s]));
  const out = [];
  for (const f of sdkFields) {
    const base = baseKey(f.key);
    const hcKey = SETTING_FOR_FIELD[base];
    if (base === "samplingRate") {
      out.push({ ...f, hcWrite: "samplingRate" });
      continue;
    }
    if (base === "wrAccelHrm") {
      out.push({
        ...f,
        readOnly: true,
        readOnlyReason:
          "Set by Low-Power Mode, as the Java driver sets it: low power off is high performance.",
      });
      continue;
    }
    if (!hcKey) {
      out.push(f);
      continue;
    }
    const s = settings.get(hcKey);
    if (!s) {
      out.push({ ...f, hcKey, hcMissing: missingReason(c, hcKey) });
      continue;
    }
    const field = { ...f, hcKey, hcText: !!s.isText, pageOptions: f.options };
    if (s.options.length) field.options = mergeOptions(f.options, s.options);
    if (s.readOnly) {
      field.readOnly = true;
      field.readOnlyReason = capitalise(s.readOnly);
    }
    out.push(field);
  }
  const mapped = new Set(out.map((f) => f.hcKey).filter(Boolean));
  for (const extra of HOST_CORE_ONLY_SETTINGS) {
    if (mapped.has(extra.hcKey)) continue;
    const s = settings.get(extra.hcKey);
    if (!s) continue;
    const at = locate(editor, image, extra.hcKey);
    if (!at) continue;
    out.push({
      key: extra.key,
      label: extra.label,
      group: extra.group,
      desc: extra.desc,
      kind: "bit",
      shift: at.shift,
      width: at.width,
      hcIndex: at.index,
      hcKey: extra.hcKey,
      configKey: extra.key,
      options: mergeOptions(
        [
          [0, "Disabled"],
          [1, "Enabled"],
        ],
        s.options,
      ),
    });
  }
  return out;
}

function capitalise(s) {
  const t = String(s ?? "");
  return t
    ? t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".")
    : t;
}

/** Why the library offers no such setting on this device. */
export function missingReason(c, hcKey) {
  const gate = c.settingGate(hcKey);
  if (gate) return capitalise(gate);
  const sensor = SENSOR_FOR_SETTING[hcKey];
  if (sensor) {
    const why = c.sensorUnavailable(sensor);
    if (why) return capitalise(why);
  }
  return "Not on this device: shimmer-host-core has no such setting for it.";
}

/**
 * The form's codec on this engine: a field the library has is read and written
 * through it; every other field through the web SDK's codec, as before.
 *
 * @param {object} sdk the web SDK's namespace (its three field accessors)
 * @param {object} editor `createHostCoreConfigEditor`
 */
export function hostCoreCodec(sdk, editor) {
  const viaLibrary = (field) => !!field.hcKey && !field.hcMissing;
  return {
    resolveFieldIndex(field, layout) {
      return typeof field.hcIndex === "number"
        ? field.hcIndex
        : sdk.resolveFieldIndex(field, layout);
    },
    readInfoMemFieldValue(bytes, field, layout) {
      if (!viaLibrary(field)) {
        return sdk.readInfoMemFieldValue(bytes, field, layout);
      }
      const c = editor.view(bytes);
      return field.hcText ? c.getText(field.hcKey) : c.get(field.hcKey);
    },
    writeInfoMemFieldValue(bytes, field, layout, value) {
      if (field.hcWrite === "samplingRate") {
        const divider = Number(value);
        editor.edit(bytes, (c) => c.setSamplingRate(32768 / divider));
        return;
      }
      const bank = EXG_BANK_FIELD[baseKey(field.key)];
      if (bank) {
        /* A bank typed in its raw field: parsed by the web SDK's codec into a
           copy, then set through the library, so the edit chain holds
           (`setExgBanks`). */
        const typed = bytes.slice();
        sdk.writeInfoMemFieldValue(typed, field, layout, value);
        const at = sdk.resolveFieldIndex(field, layout);
        editor.setExgBanks(bytes, { [bank]: typed.subarray(at, at + 10) });
        return;
      }
      if (!viaLibrary(field)) {
        sdk.writeInfoMemFieldValue(bytes, field, layout, value);
        return;
      }
      editor.edit(bytes, (c) =>
        field.hcText
          ? c.setText(field.hcKey, String(value))
          : c.set(field.hcKey, Number(value)),
      );
    },
  };
}

/** The library's sensors the grid has no box for, ExG modes aside, in its
 * order. */
export function extraSensors(c) {
  const known = new Set(Object.values(SENSOR_FOR_BIT_KEY));
  return c.sensors.filter((k) => !known.has(k) && !EXG_SENSORS.has(k));
}

/** The grid's label for a library-only sensor. */
export function extraSensorLabel(key) {
  return (
    HOST_CORE_ONLY_SENSORS[key]?.label ??
    key.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase())
  );
}
