#!/usr/bin/env node
/**
 * Holds the two engines' calibration codecs to the same answers (DEV-1802).
 *
 * The calibration editor and the Configure tab's calibration blocks take six
 * codec functions: the web SDK's on `?engine=sdk`, and shimmer-host-core's,
 * through `common/host-core/calibration-codecs.js`, on the host-core engine.
 * This runs both sets in Node over the same inputs and reports every
 * difference:
 * - defaults: every family and group, at ranges 0-15 and 255;
 * - records: random 21-byte records read at sensitivity scales 1 and 100,
 *   plus the empty forms (all 0xFF, all zero, short, long);
 * - records built: each one read back, and values at the rounding and
 *   overflow edges;
 * - dumps: dumps built from random records, every truncation of some, zeros,
 *   and random bytes;
 * - dumps built: random records within the format's fields.
 *
 * Inputs outside the format's fields (a version number or sensor ID past its
 * bytes, a record over 255 bytes) are a category of their own: the web SDK
 * masks them and the library refuses them, and both are reported.
 *
 *   node common/dev/calibration-parity.mjs [--seed N] [--count N] [--json out.json]
 *
 * Exits 1 when any category other than the out-of-field one differs.
 */

import { readFile, writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}
const SEED = Number(arg("--seed", 1802));
const COUNT = Number(arg("--count", 2000));
const JSON_OUT = arg("--json", null);

const root = new URL("../../", import.meta.url);
const sdk = await import(new URL("vendor/shimmer-web-sdk.esm.js", root).href);
const ls = await import(new URL("vendor/host-core/logandstream.js", root).href);
const wasm = await import(new URL("vendor/host-core/wasm.js", root).href);
const { hostCoreCalibrationCodecs } = await import(
  new URL("common/host-core/calibration-codecs.js", root).href
);
const source = JSON.parse(
  await readFile(new URL("vendor/host-core/source.json", root), "utf8"),
);
const lib = await wasm.loadWasm(
  await readFile(new URL("vendor/host-core/shimmer_host_core.wasm", root)),
);
const core = hostCoreCalibrationCodecs({ lib, api: ls });

/* mulberry32: the same inputs on every run with the same seed. */
let state = SEED >>> 0;
function rand() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (n) => Math.floor(rand() * n);
const bytesOf = (n) => Uint8Array.from({ length: n }, () => int(256));

/** One category's tally. */
function category(name, note = "") {
  return {
    name,
    note,
    compared: 0,
    differ: 0,
    refusedByLibrary: 0,
    examples: [],
  };
}
const cats = {
  defaults: category("defaults", "getGroupDefaults and getDefaultCalibration"),
  recordRead: category("records read", "parseKinematicCalibBlock"),
  recordBuilt: category("records built", "generateKinematicCalibBlock"),
  dumpRead: category("dumps read", "parseCalibDump"),
  dumpBuilt: category(
    "dumps built",
    "generateCalibDump, within the format's fields",
  ),
  outOfField: category(
    "dumps built out of field",
    "generateCalibDump past a field: the web SDK masks, the library refuses",
  ),
};

const hex = (b) =>
  b
    ? Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")
    : String(b);

/** Plain values for comparing: typed arrays as hex, -0 as 0. */
function plain(v) {
  if (v instanceof Uint8Array) return hex(v);
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === "number") return Object.is(v, -0) ? 0 : v;
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v).sort()) if (k !== "m") o[k] = plain(v[k]);
    return o;
  }
  return v;
}
const same = (a, b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

/** Run one comparison: each side may throw, which is an answer too. */
function compare(cat, input, sdkFn, coreFn) {
  cat.compared++;
  let a,
    b,
    aErr = null,
    bErr = null;
  try {
    a = sdkFn();
  } catch (e) {
    aErr = e?.message ?? String(e);
  }
  try {
    b = coreFn();
  } catch (e) {
    bErr = e?.message ?? String(e);
  }
  if (bErr && !aErr) cat.refusedByLibrary++;
  const ok = aErr || bErr ? !!aErr && !!bErr : same(a, b);
  if (ok) return;
  cat.differ++;
  if (cat.examples.length < 8) {
    cat.examples.push({
      input,
      webSdk: aErr ? { threw: aErr } : plain(a),
      hostCore: bErr ? { threw: bErr } : plain(b),
    });
  }
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const FAMILIES = ["shimmer3-old", "shimmer3-new", "shimmer3r"];
const GROUPS = ["lnAccel", "wrAccel", "gyro", "mag", "altAccel", "altMag"];
const RANGES = [...Array.from({ length: 16 }, (_, i) => i), 255];
for (const fam of FAMILIES) {
  for (const group of GROUPS) {
    compare(
      cats.defaults,
      { fn: "getGroupDefaults", fam, group },
      () => sdk.getGroupDefaults(fam, group),
      () => core.getGroupDefaults(fam, group),
    );
    for (const range of RANGES) {
      compare(
        cats.defaults,
        { fn: "getDefaultCalibration", fam, group, range },
        () => sdk.getDefaultCalibration(fam, group, range),
        () => core.getDefaultCalibration(fam, group, range),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

const SCALES = [1, 100];
const records = [];
for (let i = 0; i < COUNT; i++) records.push(bytesOf(21));
/* Every default, so the commonest real records are in. */
for (const fam of FAMILIES) {
  for (const group of GROUPS) {
    const g = sdk.getGroupDefaults(fam, group);
    if (!g) continue;
    for (const c of Object.values(g.byRange)) {
      records.push(
        sdk.generateKinematicCalibBlock(c.offset, c.sensitivity, c.alignment, {
          sensitivityScale: g.sensitivityScale,
        }),
      );
    }
  }
}
const ff = new Uint8Array(21).fill(0xff);
const oneOff = new Uint8Array(21).fill(0xff);
oneOff[20] = 0xfe;
const specials = [
  ff,
  new Uint8Array(21),
  oneOff,
  Uint8Array.of(...new Uint8Array(20).fill(1)),
  new Uint8Array(0),
  Uint8Array.of(...bytesOf(21), 7),
];
for (const scale of SCALES) {
  for (const r of [...records, ...specials]) {
    compare(
      cats.recordRead,
      { bytes: hex(r), scale },
      () => sdk.parseKinematicCalibBlock(r, { sensitivityScale: scale }),
      () => core.parseKinematicCalibBlock(r, { sensitivityScale: scale }),
    );
  }
}

/* Built: every record read back, then values at the edges. */
function build(cat, offset, sensitivity, alignment, scale) {
  compare(
    cat,
    { offset, sensitivity, alignment, scale },
    () =>
      sdk.generateKinematicCalibBlock(offset, sensitivity, alignment, {
        sensitivityScale: scale,
      }),
    () =>
      core.generateKinematicCalibBlock(offset, sensitivity, alignment, {
        sensitivityScale: scale,
      }),
  );
}
for (const scale of SCALES) {
  for (const r of records) {
    const v = sdk.parseKinematicCalibBlock(r, { sensitivityScale: scale });
    if (v) build(cats.recordBuilt, v.offset, v.sensitivity, v.alignment, scale);
  }
}
const OFFSETS = [
  0, 0.5, -0.5, 1.5, -1.5, 2.7, -2.7, 2253, 32767, 32768, -32768, -32769, 70000,
  -70000,
];
const SENSITIVITIES = [
  0, 0.005, -0.005, 0.5, -0.5, 1.5, -1.5, 92, 131.005, -2.5, 655.355, 32767,
  32768, 99999,
];
const ALIGNMENTS = [
  0, 1, -1, 0.005, -0.005, 0.015, -0.015, 0.5, 1.27, 1.28, -1.28, -1.29, 2.555,
];
for (const scale of SCALES) {
  for (const o of OFFSETS)
    build(
      cats.recordBuilt,
      [o, -o, o],
      [1, 1, 1],
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      scale,
    );
  for (const s of SENSITIVITIES)
    build(
      cats.recordBuilt,
      [0, 0, 0],
      [s, -s, s],
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      scale,
    );
  for (const a of ALIGNMENTS)
    build(
      cats.recordBuilt,
      [0, 0, 0],
      [1, 1, 1],
      [a, -a, a, 0, a, 0, -a, 0, a],
      scale,
    );
}

// ---------------------------------------------------------------------------
// Dumps
// ---------------------------------------------------------------------------

function randomRecord() {
  const zeroTime = rand() < 0.3;
  const len = rand() < 0.7 ? 21 : int(31);
  return {
    sensorId: [2, 30, 31, 32, 36, 37, 38, 39, 40, 41, 42, 43, int(65536)][
      int(13)
    ],
    range: int(8),
    calibLen: len,
    timestampTicks: zeroTime ? new Uint8Array(8) : bytesOf(8),
    calibBytes: bytesOf(len),
    isDefault: zeroTime,
  };
}
function randomVersion() {
  return {
    hardwareId: [3, 10, int(65536)][int(3)],
    firmwareId: [3, int(65536)][int(2)],
    firmwareMajor: int(65536),
    firmwareMinor: int(256),
    firmwareInternal: int(256),
  };
}
const dumps = [];
for (let i = 0; i < Math.max(50, COUNT / 10); i++) {
  const version = randomVersion();
  const recs = Array.from({ length: int(9) }, randomRecord);
  compare(
    cats.dumpBuilt,
    {
      version,
      records: recs.map((r) => ({
        ...r,
        timestampTicks: hex(r.timestampTicks),
        calibBytes: hex(r.calibBytes),
      })),
    },
    () => sdk.generateCalibDump(version, recs),
    () => core.generateCalibDump(version, recs),
  );
  dumps.push(sdk.generateCalibDump(version, recs));
}
function readDump(bytes) {
  compare(
    cats.dumpRead,
    { bytes: hex(bytes) },
    () => sdk.parseCalibDump(bytes),
    () => core.parseCalibDump(bytes),
  );
}
for (const d of dumps) readDump(d);
for (const d of dumps.slice(0, 5))
  for (let n = 0; n <= d.length; n++) readDump(d.subarray(0, n));
for (let n = 0; n <= 40; n++) readDump(new Uint8Array(n));
for (let i = 0; i < 200; i++) readDump(bytesOf(int(65)));

/* Out of field: what each does with a value past its bytes. */
const v0 = {
  hardwareId: 10,
  firmwareId: 3,
  firmwareMajor: 1,
  firmwareMinor: 1,
  firmwareInternal: 30,
};
const r0 = {
  sensorId: 37,
  range: 0,
  calibLen: 21,
  timestampTicks: new Uint8Array(8),
  calibBytes: new Uint8Array(21),
  isDefault: true,
};
const outOfField = [
  {
    what: "hardware ID 65536",
    version: { ...v0, hardwareId: 65536 },
    records: [r0],
  },
  {
    what: "firmware minor 256",
    version: { ...v0, firmwareMinor: 256 },
    records: [r0],
  },
  {
    what: "sensor ID 65536",
    version: v0,
    records: [{ ...r0, sensorId: 65536 }],
  },
  { what: "range 256", version: v0, records: [{ ...r0, range: 256 }] },
  {
    what: "a 256-byte record",
    version: v0,
    records: [{ ...r0, calibBytes: new Uint8Array(256), calibLen: 256 }],
  },
  {
    what: "a 4-byte time",
    version: v0,
    records: [{ ...r0, timestampTicks: new Uint8Array(4) }],
  },
];
for (const c of outOfField) {
  compare(
    cats.outOfField,
    { what: c.what },
    () => sdk.generateCalibDump(c.version, c.records),
    () => core.generateCalibDump(c.version, c.records),
  );
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const sdkVersion = sdk.SDK_VERSION ?? "?";
console.log(
  `calibration codecs, web SDK ${sdkVersion} against shimmer-host-core ${String(source.commit).slice(0, 7)} (C ABI ${source.abi}), seed ${SEED}`,
);
let failed = false;
for (const c of Object.values(cats)) {
  const extra = c.refusedByLibrary
    ? `, ${c.refusedByLibrary} refused by the library`
    : "";
  console.log(
    `  ${c.name}: ${c.compared} compared, ${c.differ} differ${extra}  (${c.note})`,
  );
  for (const e of c.examples.slice(0, 3))
    console.log(`    ${JSON.stringify(e)}`);
  if (c !== cats.outOfField && c.differ > 0) failed = true;
}
if (JSON_OUT) {
  await writeFile(
    JSON_OUT,
    JSON.stringify(
      {
        seed: SEED,
        count: COUNT,
        webSdk: sdkVersion,
        hostCore: source,
        categories: cats,
      },
      null,
      2,
    ),
  );
}
process.exit(failed ? 1 : 0);
