// DEV-1797: the Configure tab on the host-core engine, held to the library's own
// bytes. For each of eight device shapes it seeds the mock with a realistic
// image, then makes every edit the tab offers through the page's own controls
// (each sensor box, each common rate, each option of each field, the button,
// marker, microphone and ExG controls) and compares the image the page ends
// with against what shimmer-host-core's Configuration gives for the same edit
// on the same starting bytes. A difference means the page did more, or less,
// than the library: a wrong field-to-setting join, a page rule layered on the
// library's, or a refusal the library would not make.
//
//   node common/dev/config-parity.mjs <cdpPort> [--out report.json] [shape ...]
//
// Serve the repo (npx http-server . -p 8129 -c-1) and start a Chrome with
// --remote-debugging-port=<cdpPort>; VERIFY_BASE says where the page is
// served. Exits 1 if any edit differs or the page throws. Takes a few minutes.
import { writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
const PORT = args.find((a) => /^\d+$/.test(a)) ?? "9333";
const outAt = args.indexOf("--out");
const OUT = outAt >= 0 ? args[outAt + 1] : null;
const ONLY = args.filter(
  (a, i) => a !== PORT && a !== "--out" && (outAt < 0 || i !== outAt + 1),
);
const BASE = process.env.VERIFY_BASE ?? "http://localhost:8129/";

const FW = { major: 1, minor: 1, patch: 12 };
const FW_AUDIO = { major: 1, minor: 1, patch: 25 };
/* The shapes: each board family on both platforms, with the event channel and
   audio where a firmware has them. `q` is the mock's query string. */
const SHAPES = [
  { name: "S3R SR48-3", q: "", hw: 10, fw: FW, events: false, audio: false },
  {
    name: "S3R SR48-3 WR accel+pressure on",
    q: "sensors=0x0411E0",
    hw: 10,
    fw: FW,
    events: false,
    audio: false,
  },
  {
    name: "S3R SR48-7 alt parts, events, audio",
    q: "srBoard=48-7-0&events=1&audio=1&soundlevel=1",
    hw: 10,
    fw: FW_AUDIO,
    events: true,
    audio: true,
  },
  {
    name: "S3R SR47-7 ExG, events, audio",
    q: "srBoard=47-7-0&events=1&audio=1",
    hw: 10,
    fw: FW_AUDIO,
    events: true,
    audio: true,
  },
  {
    name: "S3R SR49-4 bridge amp",
    q: "srBoard=49-4-0",
    hw: 10,
    fw: FW,
    events: false,
    audio: false,
  },
  {
    name: "S3 SR47-4 ExG, events",
    q: "hw=3&srBoard=47-4-0&events=1",
    hw: 3,
    fw: FW,
    events: true,
    audio: false,
  },
  {
    name: "S3 SR48-3 GSR",
    q: "hw=3&srBoard=48-3-0",
    hw: 3,
    fw: FW,
    events: false,
    audio: false,
  },
  {
    name: "S3 SR49-4 bridge amp",
    q: "hw=3&srBoard=49-4-0",
    hw: 3,
    fw: FW,
    events: false,
    audio: false,
  },
].filter((s) => !ONLY.length || ONLY.some((o) => s.name.includes(o)));

/* Values to try in a field with no options, by the key before any ".part". */
const PLAIN = {
  estimatedExpLength: 3600,
  maxExpLength: 60,
  trialId: 7,
  numShimmers: 3,
  configTime: 1800000000,
  btInterval: 5,
  deviceName: "Parity_1",
  trialName: "Trial_2",
};

/* The form's field keys (before any ".part") and the library's setting names,
   and the grid's sensor boxes and the library's sensor names: written out here
   rather than read from the page's own join (config-edit.js), so a wrong join
   there shows up as a difference. */
const SETTING = {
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
  "hc.rtcErrorLeds": "rtc_error_leds",
  "hc.sdErrorLeds": "sd_error_leds",
  "hc.lowPowerAutostop": "low_power_autostop",
};
const TEXT_SETTINGS = ["device_name", "trial_name"];
const SENSOR = {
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
};

/* The page's own controls, and the library settings each one ends in: the
   reference sets those to what the page left, and the rest of the bytes say
   whether the page changed anything else. */
const OWN = {
  buttonLogging: ["button_mode", "button_start"],
  markerButton: ["button_mode", "button_start"],
  markerTtl: ["ttl_input"],
  micFingerprint: ["audio_mode"],
  micRaw: ["audio_mode"],
  micSoundLevel: ["audio_mode", "sound_level"],
  exgGain: ["exg_gain"],
  exgResolution: ["exg_resolution"],
};

// ---- CDP ------------------------------------------------------------------------------
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let seq = 0;
const pending = new Map();
const pageErrors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
  } else if (m.method === "Runtime.exceptionThrown") {
    pageErrors.push(
      m.params.exceptionDetails.exception?.description ??
        m.params.exceptionDetails.text,
    );
  }
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function evaluate(body) {
  const r = await send("Runtime.evaluate", {
    expression: `(async () => { ${body} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error(
      "page threw: " +
        (r.exceptionDetails.exception?.description ??
          JSON.stringify(r.exceptionDetails)),
    );
  }
  return r.result.value;
}
async function goto(url) {
  await send("Page.navigate", { url });
  for (let i = 0; i < 150; i++) {
    await sleep(100);
    const r = await send("Runtime.evaluate", {
      expression: "document.documentElement.dataset.booted === 'true'",
      returnByValue: true,
    });
    if (r.result.value) return;
  }
  throw new Error(`page did not boot: ${url}`);
}
await send("Page.enable");
await send("Runtime.enable");
// The engine under test, through the page's own standing-choice key.
await send("Runtime.evaluate", {
  expression: `localStorage.setItem("shimmerCapture.engine", "core")`,
});

// ---- In the page ----------------------------------------------------------------------
const SETUP = (shape) => `
  window.confirm = () => true;
  {
    /* The link CRC off: this compares configuration bytes, not the link. */
    const sel = document.getElementById('crcMode');
    if (sel && !sel.disabled) { sel.value = '0'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
  }
  document.getElementById('btnMock').click();
  for (let i = 0; i < 150 && !/^connected via/.test(document.getElementById('connPill').textContent); i++)
    await new Promise(r => setTimeout(r, 100));
  for (let i = 0; i < 100 && !document.getElementById('rateHelper'); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 800));
  if (window.__engine !== 'core') throw new Error('the page is on the ' + window.__engine + ' engine, not host-core');
  const sdk = await import('./vendor/shimmer-web-sdk.esm.js');
  const ls = await import('./vendor/host-core/logandstream.js');
  const S = ${JSON.stringify(shape)};
  const OWN = ${JSON.stringify(OWN)};
  const SETTING = ${JSON.stringify(SETTING)};
  const TEXT_SETTINGS = ${JSON.stringify(TEXT_SETTINGS)};
  const SENSOR = ${JSON.stringify(SENSOR)};
  const PLAIN = ${JSON.stringify(PLAIN)};
  const protocol = () => window.mockClient.session.protocol;
  const img = () => Uint8Array.from([...document.querySelectorAll('#hexview .hexview-byte:not(.blank)')].map(s => parseInt(s.textContent, 16)));
  const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 80)));
  const hex = (u8) => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
  const same = (a, b) => a.length <= b.length && a.every((v, i) => v === b[i]);
  /* The library's Configuration for these bytes, prepared as the page's
     editor prepares it: the connected device's own when the bytes are its
     configuration (so a range change writes the sensor's calibration for the
     new range), and the event channel and audio as the device has them. */
  const libConfig = (bytes) => {
    let c = protocol().editConfiguration();
    if (!c || !same(bytes, c.bytes)) {
      c?.close();
      c = ls.Configuration.fromBytes(window.__hcLib, bytes, protocol().deviceIdentity);
    }
    try { c.setEventChannel(!!S.events); } catch {}
    try { c.setAudio(!!S.audio); } catch {}
    return c;
  };
  window.__hcLib ??= await (await import('./vendor/host-core/wasm.js')).loadWasm(
    await (await fetch('./vendor/host-core/shimmer_host_core.wasm')).arrayBuffer());
  const ctx = { hardwareVersion: S.hw, firmwareId: 3, firmwareVersion: { major: S.fw.major, minor: S.fw.minor, internal: S.fw.patch } };
  const layout = sdk.resolveInfoMemLayout(ctx);
  const sdkFields = sdk.infoMemFieldsFor(sdk.inferShimmer3Generation(ctx, {}), layout);
  const fieldOf = (key) => sdkFields.find(f => f.key === key) ?? null;
  const discard = async () => { document.getElementById('btnDiscard').click(); await frame(); };
  const control = (key) => document.querySelector('.field[data-field-key="' + key + '"]')?.querySelector('select, input');

  /* Seed the mock with a realistic image, as a unit from the factory has
     it: the calibration blocks for the ranges it holds and the Java driver's
     default ExG registers, written through the page's own load-and-Apply. The
     mock's own image has both blank, and a blank bank or block is rewritten
     by the library at the first edit, which would hide every other change. */
  {
    const c0 = libConfig(img());
    for (const k of ['accel_ln_range', 'gyro_range', 'wr_accel_range', 'mag_range', 'alt_mag_range', 'alt_accel_range']) {
      try { if (c0.settings.some(x => x.key === k && !x.readOnly)) c0.set(k, c0.get(k)); } catch {}
    }
    const seeded = c0.bytes.slice(0, 384); c0.close();
    const EXG_DEFAULT = [0x00, 0x80, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x01];
    for (const key of ['exg1', 'exg2']) {
      const f = fieldOf(key);
      if (f) seeded.set(EXG_DEFAULT, sdk.resolveFieldIndex(f, layout));
    }
    const input = document.getElementById('imFile');
    const dt = new DataTransfer(); dt.items.add(new File([seeded], 'seed.bin')); input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 400));
    document.getElementById('btnApply').click();
    for (let i = 0; i < 150; i++) {
      await new Promise(r => setTimeout(r, 100));
      if (hex(img()) === hex(seeded) && !document.querySelector('#hexview .hexview-byte.changed')) break;
    }
    await new Promise(r => setTimeout(r, 600));
    window.__seeded = hex(img()) === hex(seeded);
  }

  /* Every edit the tab offers, read off the page. */
  window.__edits = () => {
    const edits = [];
    for (const b of document.querySelectorAll('input[data-sensor-key]')) {
      edits.push({ type: 'sensor', key: b.dataset.sensorKey });
    }
    for (const o of document.querySelectorAll('#rateHelper option')) {
      if (Number(o.value)) edits.push({ type: 'rate', hz: Number(o.value) });
    }
    for (const wrap of document.querySelectorAll('#configForm .field[data-field-key]')) {
      const key = wrap.dataset.fieldKey;
      if (key === 'samplingRate') continue; // the rates above
      const ctl = wrap.querySelector('select, input');
      if (!ctl || wrap.querySelector('.field-editor')) continue; // the register banks and calibration blocks
      if (ctl.tagName === 'SELECT') {
        for (const o of ctl.options) edits.push({ type: 'field', key, value: o.value });
      } else if (ctl.type === 'checkbox') {
        edits.push({ type: 'field', key, value: 'toggle' });
      } else if (PLAIN[key.split('.')[0]] !== undefined) {
        edits.push({ type: 'field', key, value: String(PLAIN[key.split('.')[0]]) });
      }
    }
    for (const id of Object.keys(OWN)) {
      const x = document.getElementById(id);
      if (!x) continue;
      if (x.tagName === 'SELECT') for (const o of x.options) edits.push({ type: 'own', id, value: o.value });
      else edits.push({ type: 'own', id, value: 'toggle' });
    }
    for (const r of document.querySelectorAll('#exgModes input[name=exgMode]')) {
      if (r.value !== 'custom' && !r.closest('label').hidden) edits.push({ type: 'exgMode', id: r.id, mode: r.value });
    }
    return edits;
  };

  /* One edit through the page, and the library's answer from the same bytes. */
  window.__edit = async (e) => {
    await discard();
    const base = img();
    const r = { edit: e, page: {}, lib: {} };
    let ctl = null;
    if (e.type === 'sensor') ctl = document.querySelector('input[data-sensor-key="' + e.key + '"]');
    else if (e.type === 'rate') ctl = document.getElementById('rateHelper');
    else if (e.type === 'field') ctl = control(e.key);
    else if (e.type === 'own') ctl = document.getElementById(e.id);
    else if (e.type === 'exgMode') ctl = document.getElementById(e.id);
    r.page.refused = !ctl || ctl.disabled;
    const wasOn = ctl?.checked;
    try {
      if (!r.page.refused) {
        if (e.type === 'rate') ctl.value = String(e.hz);
        else if (ctl.type === 'checkbox') ctl.checked = !ctl.checked;
        else if (ctl.type === 'radio') ctl.checked = true;
        else ctl.value = e.value;
        ctl.dispatchEvent(new Event('input', { bubbles: true }));
        ctl.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } catch (err) { r.page.error = String(err.message ?? err); }
    await frame(); await frame();
    const after = img();

    const c = libConfig(base);
    try {
      if (r.page.refused) {
        /* The page refused it, so the library must refuse it too: a box
           greyed, a field locked or a mode hidden that the library offers
           is a difference, though no byte moved. */
        if (e.type === 'sensor') {
          const name = e.key.startsWith('hc:') ? e.key.slice(3) : SENSOR[e.key];
          r.lib.offered = !!name && c.sensors.includes(name) && !c.sensorUnavailable(name);
        } else if (e.type === 'field') {
          const base = e.key.startsWith('hc.') ? e.key : e.key.split('.')[0];
          const hcKey = base === 'wrAccelHrm' ? null : SETTING[base];
          const s = hcKey ? c.settings.find(x => x.key === hcKey) : null;
          let gated = null;
          try { gated = s ? c.settingGate(hcKey) : null; } catch {}
          r.lib.offered = !!s && !s.readOnly && !gated;
        } else if (e.type === 'exgMode') {
          const sensor = { ecg: 'ecg', emg: 'emg', 'test-signal': 'exg_test', respiration: 'exg_respiration', 'three-unipolar': 'exg_three_unipolar' }[e.mode];
          r.lib.offered = e.mode !== 'off' && c.exgModes.some(m => m.sensor === sensor);
        }
      } else if (e.type === 'sensor') {
        /* The box's sensor by the join above (a library-only box names
           its own), so a box joined to the wrong sensor moves other bits. */
        const name = e.key.startsWith('hc:') ? e.key.slice(3) : SENSOR[e.key];
        if (!name || !c.sensors.includes(name)) r.lib.absent = true;
        else r.lib.notes = c.setSensorEnabled(name, !wasOn);
      } else if (e.type === 'rate') {
        c.setSamplingRate(e.hz);
      } else if (e.type === 'field') {
        const base = e.key.startsWith('hc.') ? e.key : e.key.split('.')[0];
        /* High-Performance Mode is the library's Low-Power Mode, read-only
           in the tab: a page that let it be edited differs here. */
        const hcKey = base === 'wrAccelHrm' ? null : SETTING[base];
        if (hcKey) {
          if (TEXT_SETTINGS.includes(hcKey)) c.setText(hcKey, e.value);
          else c.set(hcKey, e.value === 'toggle' ? (c.get(hcKey) ? 0 : 1) : Number(e.value));
        } else {
          /* A field the tab keeps from the web SDK: written as the web SDK writes it. */
          const sf = fieldOf(e.key);
          const bytes = c.bytes.slice(0, 384);
          const now = sdk.readInfoMemFieldValue(bytes, sf, layout);
          const v = e.value === 'toggle' ? (now ? 0 : 1) : (sf.kind?.startsWith('ascii') ? e.value : Number(e.value));
          sdk.writeInfoMemFieldValue(bytes, sf, layout, v);
          c.close();
          r.lib.web = true;
          return finish(r, base, after, bytes);
        }
      } else if (e.type === 'own') {
        const read = libConfig(after);
        for (const k of OWN[e.id]) {
          if (!c.settings.some(x => x.key === k)) continue;
          const v = read.get(k);
          if (c.get(k) !== v) c.set(k, v);
        }
        read.close();
      } else if (e.type === 'exgMode') {
        const read = libConfig(after);
        const sensor = { ecg: 'ecg', emg: 'emg', 'test-signal': 'exg_test', respiration: 'exg_respiration', 'three-unipolar': 'exg_three_unipolar' }[e.mode];
        const i = e.mode === 'off' ? -1 : c.exgModes.findIndex(m => m.sensor === sensor);
        r.lib.notes = c.setExgMode(i);
        /* The width the page carries over is the page's: set as it left it. */
        if (i >= 0 && c.get('exg_resolution') !== read.get('exg_resolution')) c.set('exg_resolution', read.get('exg_resolution'));
        read.close();
      }
    } catch (err) { r.lib.error = String(err.message ?? err); }
    const want = c.bytes.slice(0, 384);
    c.close();
    return finish(r, base, after, want);
  };

  function finish(r, base, after, want) {
    const offsets = [];
    for (let i = 0; i < 384; i++) if (after[i] !== want[i]) offsets.push(i);
    r.moved = [...base].map((v, i) => (v === after[i] ? null : i)).filter(i => i !== null);
    r.same = offsets.length === 0 && !r.lib.offered;
    if (!r.same) {
      r.offsets = offsets;
      if (r.lib.offered) r.page.error = 'refused by the page, though the library offers it';
      r.fields = sdkFields
        .filter(f => { try { const a = sdk.readInfoMemFieldValue(after, f, layout), b = sdk.readInfoMemFieldValue(want, f, layout); return String(a) !== String(b); } catch { return false; } })
        .map(f => [f.key, String(sdk.readInfoMemFieldValue(after, f, layout)), String(sdk.readInfoMemFieldValue(want, f, layout))]);
    }
    return r;
  }
  return { seeded: window.__seeded, hw: document.getElementById('idHw').textContent };
`;

const report = { base: BASE, shapes: [] };
let differ = 0;
for (const shape of SHAPES) {
  const url = `${BASE}?mock=1&engine=core${shape.q ? "&" + shape.q : ""}`;
  await goto(url);
  const setup = await evaluate(SETUP(shape));
  const edits = await evaluate("return window.__edits()");
  const results = [];
  for (const e of edits) {
    results.push(await evaluate(`return await window.__edit(${JSON.stringify(e)})`));
  }
  const bad = results.filter((r) => !r.same);
  differ += bad.length;
  const refused = results.filter((r) => r.page.refused).length;
  console.log(
    `${shape.name} (${setup.hw}${setup.seeded ? "" : ", NOT SEEDED"}): ${results.length} edits, ` +
      `${results.length - bad.length} as the library makes them (${refused} refused by both), ${bad.length} differ`,
  );
  for (const r of bad) {
    const e = r.edit;
    const what =
      e.type === "sensor"
        ? `sensor ${e.key}`
        : e.type === "rate"
          ? `rate ${e.hz}`
          : e.type === "field"
            ? `${e.key}=${e.value}`
            : e.type === "own"
              ? `${e.id}=${e.value}`
              : `ExG ${e.mode}`;
    console.log(
      `  DIFFER ${what}${r.page.refused ? " (refused by the page)" : ""}: bytes ${r.offsets.join(",")}` +
        (r.fields.length
          ? ` | ${r.fields.map(([k, a, b]) => `${k} page ${a} / library ${b}`).join("; ")}`
          : "") +
        (r.lib.error ? ` | library: ${r.lib.error}` : "") +
        (r.page.error ? ` | page: ${r.page.error}` : ""),
    );
  }
  if (!setup.seeded) differ++;
  report.shapes.push({ shape, url, setup, results });
}
report.pageErrors = pageErrors;
if (OUT) await writeFile(OUT, JSON.stringify(report, null, 1));
console.log(
  `\n${differ ? `${differ} edit(s) differ` : "every edit is the library's"}; page errors: ${pageErrors.length}` +
    (OUT ? `; report ${OUT}` : ""),
);
for (const e of pageErrors) console.log(`  ${e}`);
ws.close();
process.exit(differ || pageErrors.length ? 1 : 0);
