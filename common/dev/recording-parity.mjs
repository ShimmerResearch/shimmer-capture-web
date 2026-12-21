/**
 * The recording on the two engines, in Node (DEV-1803).
 *
 *     node common/dev/recording-parity.mjs [--packets 600] [--json out.json] [shape ...]
 *
 * Needs `vendor/host-core/` (sync-host-core.ps1). For each device shape the
 * page's mock offers (common/dev/mock-shimmer3r.js), at the link CRC off and
 * on, the mock's packets are captured once and the same packets played to
 * both engines through the transport's notify path, the path a real link
 * takes. Each engine's frames are recorded to a CSV the way the page records
 * them, every frame given the same `HostTime_ms`, and the files compared:
 *
 *  - **web SDK, its own recorder** against **web SDK, this page's recorder**
 *    (common/csv-recorder.js with objectClusterTable): the bytes must be the
 *    same, or the page's copy of the writer has drifted from the web SDK's.
 *  - **web SDK** against **host-core** (common/host-core/recording.js, over
 *    shimmer-host-core's `recordingLayout`): the header and units lines must
 *    be the same, and each column's values, apart from those that depend on
 *    when this host received a sample (`Timestamp_Unix_CAL`, and
 *    `TIMESTAMP_CAL`, whose zero each engine takes from its own first sample).
 *    A value that differs is reported with its largest difference.
 *  - **web SDK** against **host-core before** (the web SDK's recorder over
 *    the frames common/host-core/frames.js builds), and **host-core before**
 *    against **host-core**: not a pass or fail, but what the move changes for
 *    a host-core engine user.
 *
 * A shape may name a difference the engines already had (`known`), which is
 * not the recording's to fix: it is reported, and does not fail, while it
 * stays within its bound.
 *
 * Exits 1 when the first or second comparison finds a difference.
 */

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const PACKETS = Number(arg("packets", 600));
const JSON_OUT = arg("json", null);
const ONLY = args.filter(
  (a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"),
);
const QUIET = () => {};
const say = console.log;

globalThis.location ??= { search: "" };
console.debug = QUIET;

function pathUrl(rel) {
  return new URL(`file:///${path.join(root, rel).replace(/\\/g, "/")}`).href;
}

const sdk = await import(pathUrl("vendor/shimmer-web-sdk.esm.js"));
const { createMockShimmer3RTransport } = await import(
  pathUrl("common/dev/mock-shimmer3r.js")
);
const { HostCoreShimmerClient } = await import(
  pathUrl("common/host-core/client.js")
);
const { createCsvRecorder, objectClusterTable } = await import(
  pathUrl("common/csv-recorder.js")
);
const { hostCoreRecordingTable } = await import(
  pathUrl("common/host-core/recording.js")
);
const api = {
  ...(await import(pathUrl("vendor/host-core/index.js"))),
  ...(await import(pathUrl("vendor/host-core/logandstream.js"))),
  ...(await import(pathUrl("vendor/host-core/if820.js"))),
};
const capture = await import(pathUrl("vendor/host-core/capture.js"));
const { loadWasm } = await import(pathUrl("vendor/host-core/wasm.js"));
const lib = await loadWasm(
  await readFile(path.join(root, "vendor/host-core/shimmer_host_core.wasm")),
);
let source = null;
try {
  source = JSON.parse(
    await readFile(path.join(root, "vendor/host-core/source.json"), "utf8"),
  );
} catch {}
const core = { lib, api, capture };

/* The mock paces its stream with setInterval; held while packets are played,
   so the two do not mix. */
const realSetInterval = globalThis.setInterval;
let holdStreamTimer = false;
globalThis.setInterval = (fn, ms, ...rest) => {
  if (holdStreamTimer && String(fn).includes("replyStream")) return 0;
  return realSetInterval(fn, ms, ...rest);
};

/** The reads the page makes at connect, in its order (engine-bench.mjs). */
async function pageConnectSequence(client, crc) {
  await client.readFwVersion();
  await client.readDeviceVersion();
  if (crc > 0 || client.crcMode !== 0) await client.setCrcMode(crc);
  await client.getMacAddress();
  await client.readSrBoard?.().catch(() => null);
  await client.readBtModuleVersion?.().catch(() => null);
  await client.inquiry();
  await client.getBattery?.().catch(() => null);
  await client.getStatus().catch(() => null);
  await client.readInfoMemBytes();
  const dump = await client.readCalibDump?.().catch(() => null);
  if (dump?.dump) client.applyCalibDump?.(dump.dump);
  await client.readPressureCalibration?.().catch(() => null);
}

async function connectEngine(kind, mockOpts, crc) {
  const transport = createMockShimmer3RTransport(mockOpts);
  const client =
    kind === "core"
      ? new HostCoreShimmerClient({
          transport,
          core,
          sdk,
          description: "Mock",
        })
      : new sdk.Shimmer3RClient({ debug: false, transport });
  client.onStatus = QUIET;
  await client.connect();
  await pageConnectSequence(client, crc);
  if (client.crcMode !== crc)
    throw new Error(`${kind}: CRC mode ${client.crcMode}, wanted ${crc}`);
  return { transport, client };
}

/** The mock's own data packets, to play to both engines. */
async function capturePackets(mockOpts, crc) {
  const { transport, client } = await connectEngine("sdk", mockOpts, crc);
  const packets = [];
  const notify = transport.notify.bind(transport);
  let capturing = false;
  transport.notify = (data) => {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (capturing && u8[0] === 0x00) packets.push(u8.slice());
    notify(u8);
  };
  client.onStreamFrame = () => {};
  await client.startStreaming();
  capturing = true;
  const until = Date.now() + 10000;
  while (packets.length < PACKETS && Date.now() < until)
    await new Promise((r) => setTimeout(r, 50));
  capturing = false;
  await client.stopStreaming();
  await client.disconnect();
  if (!packets.length) throw new Error("the mock sent no packets");
  return packets.slice(0, PACKETS);
}

/** A recorder that keeps its file in memory, for `stop()` to hand back. */
function memoryRecorder(create) {
  let text = null;
  const rec = create({
    preferFileSystemAccess: false,
    fileNameFn: () => "parity.csv",
    log: QUIET,
    download: (_name, blob) => {
      text = blob.text();
    },
  });
  return {
    rec,
    async finish() {
      await rec.stop();
      return (await text) ?? "";
    },
  };
}

/** Each engine's files for the same packets. */
async function recordEngine(kind, mockOpts, packets, crc) {
  const { transport, client } = await connectEngine(kind, mockOpts, crc);
  const platform = mockOpts.hardwareVersion === 3 ? "Shimmer3" : "Shimmer3R";
  const files = {};
  const recorders = [];
  let n = 0;
  let unmapped = [];
  /* Without a save picker (none in Node) a recorder opens its file before
     `start()` first awaits, so the first frame's row is pushed into it. */
  const open = (name, create, table) => {
    const m = memoryRecorder(create);
    recorders.push([name, m]);
    m.rec.start(table);
    if (!m.rec.active) throw new Error(`${kind}: ${name} would not start`);
  };
  client.onStreamFrame = (oc) => {
    if (n === 0) {
      const cols = sdk.objectClusterColumns(oc);
      if (kind === "sdk") {
        open("sdkRecorder", sdk.createCsvRecorder, cols);
        open("page", createCsvRecorder, objectClusterTable(cols));
      } else {
        const table = hostCoreRecordingTable(capture, oc, platform);
        unmapped = table?.unmapped ?? [];
        open("before", sdk.createCsvRecorder, cols);
        open("page", createCsvRecorder, table);
      }
    }
    const hostMs = 1_000_000 + n * 1.25;
    for (const [, m] of recorders) m.rec.push(hostMs, oc);
    n++;
  };
  holdStreamTimer = true;
  await client.startStreaming();
  await new Promise((r) => setTimeout(r, 50));
  for (const p of packets) transport.notify(p);
  for (const [name, m] of recorders) files[name] = await m.finish();
  holdStreamTimer = false;
  await client.stopStreaming().catch(() => {});
  await client.disconnect().catch(() => {});
  return { files, frames: n, unmapped };
}

const lines = (text) =>
  text.split("\r\n").filter((l, i, a) => l || i < a.length - 1);
const cellsOf = (line) => line.split(",");

/** Values closer than this, relatively, are the same number computed in
 * another order (a calibration's multiplications, say), not a difference. */
const SAME = 1e-9;

/**
 * The two files' columns, units and values, matched by header.
 *
 * @param {RegExp} skip columns not compared at all
 * @param {{columns: RegExp, maxRel: number, why: string}} [known] a difference
 *   the engines already had before this check, which is not this page's to
 *   fix: reported, and not failed, while it stays within `maxRel`
 */
function compareFiles(a, b, skip, known) {
  const la = lines(a ?? "");
  const lb = lines(b ?? "");
  const ha = cellsOf(la[0] ?? "");
  const hb = cellsOf(lb[0] ?? "");
  const ua = cellsOf(la[1] ?? "");
  const ub = cellsOf(lb[1] ?? "");
  const out = {
    header: la[0] === lb[0],
    units: la[1] === lb[1],
    headerA: la[0],
    headerB: lb[0],
    rowsA: la.length - 2,
    rowsB: lb.length - 2,
    onlyA: ha.filter((h) => !hb.includes(h)),
    onlyB: hb.filter((h) => !ha.includes(h)),
    /** Same columns, another order: the first place they part. */
    order: null,
    unitDiffs: [],
    differing: [],
    known: [],
    compared: 0,
  };
  const common = ha.filter((h) => hb.includes(h));
  const commonB = hb.filter((h) => ha.includes(h));
  const at = common.findIndex((h, k) => commonB[k] !== h);
  if (at >= 0)
    out.order = {
      a: common.slice(Math.max(0, at - 1), at + 4).join(","),
      b: commonB.slice(Math.max(0, at - 1), at + 4).join(","),
    };
  for (const h of common) {
    const x = ua[ha.indexOf(h)];
    const y = ub[hb.indexOf(h)];
    if (x !== y) out.unitDiffs.push(`${h}: "${x}" vs "${y}"`);
  }
  const rows = Math.min(la.length, lb.length);
  for (const h of common) {
    if (skip.test(h)) continue;
    const ia = ha.indexOf(h);
    const ib = hb.indexOf(h);
    let worst = null;
    for (let r = 2; r < rows; r++) {
      const va = cellsOf(la[r])[ia];
      const vb = cellsOf(lb[r])[ib];
      out.compared++;
      if (va === vb) continue;
      const na = Number(va);
      const nb = Number(vb);
      const rel =
        va === "" || vb === "" || !Number.isFinite(na) || !Number.isFinite(nb)
          ? Infinity
          : Math.abs(na - nb) / Math.max(Math.abs(na), Math.abs(nb), 1e-12);
      if (rel <= SAME) continue;
      if (!worst || rel > worst.rel)
        worst = { column: h, row: r - 1, a: va, b: vb, rel };
    }
    if (!worst) continue;
    if (known?.columns.test(h) && worst.rel <= known.maxRel)
      out.known.push(worst);
    else out.differing.push(worst);
  }
  out.same =
    out.header &&
    out.units &&
    !out.differing.length &&
    /* The web SDK hands a frame on when the next one confirms it; at the end
       of a played stream with the link CRC on, host-core, which has the CRC
       to confirm it, hands on the last one too. */
    Math.abs(out.rowsA - out.rowsB) <= 1;
  return out;
}

/** What a comparison found, a line each. */
function report(cmp, nameA, nameB) {
  const out = [];
  if (cmp.onlyA.length) out.push(`only ${nameA}: ${cmp.onlyA.join(", ")}`);
  if (cmp.onlyB.length) out.push(`only ${nameB}: ${cmp.onlyB.join(", ")}`);
  if (cmp.order)
    out.push(`order: ${nameA} ${cmp.order.a} | ${nameB} ${cmp.order.b}`);
  for (const u of cmp.unitDiffs) out.push(`units: ${u}`);
  for (const d of cmp.differing)
    out.push(
      `${d.column}: row ${d.row}, ${d.a || "(empty)"} vs ${d.b || "(empty)"}` +
        (Number.isFinite(d.rel) ? ` (${(d.rel * 100).toPrecision(3)} %)` : ""),
    );
  if (Math.abs(cmp.rowsA - cmp.rowsB) > 1)
    out.push(`rows: ${cmp.rowsA} vs ${cmp.rowsB}`);
  return out;
}

const FW = { major: 1, minor: 1, patch: 12 };
const SHAPES = [
  { name: "S3R IMU 512 Hz", mock: { rateHz: 512 } },
  {
    name: "S3R IMU, WR accel, battery, 2 ADCs, GSR, pressure",
    mock: { rateHz: 512, sensors: 0x0430e7 },
  },
  {
    name: "S3R pressure without coefficients (raw-only)",
    mock: { rateHz: 512, sensors: 0x0400e0, pressure: "nack" },
  },
  {
    name: "S3R every ADC",
    mock: { rateHz: 256, sensors: 0x800f03 | 0x2000 },
  },
  {
    name: "S3R SR47 ExG 24-bit",
    mock: { rateHz: 512, srBoard: "47-7-0", sensors: 0x0000f8 },
  },
  {
    name: "S3R SR47 ExG 16-bit",
    mock: { rateHz: 512, srBoard: "47-7-0", sensors: 0x1800e0 },
  },
  {
    name: "S3R SR49 bridge amplifier",
    mock: { rateHz: 512, srBoard: "49-4-0", sensors: 0x8000e0 & 0xffffff },
  },
  {
    name: "S3R sound level",
    mock: {
      rateHz: 512,
      audio: true,
      soundLevel: true,
      firmware: { ...FW, patch: 25 },
    },
  },
  { name: "S3 IMU", mock: { rateHz: 512, hardwareVersion: 3 } },
  {
    /* An SR48-2 GSR+, the old IMU and so a BMP180, which is the pressure
       fixture the mock has for a Shimmer3. The mock's default SR48-3 is a
       new-IMU board, which carries a BMP280: the library, as the Java driver
       does, takes the part from the board and refuses BMP180 coefficients
       there. */
    name: "S3 IMU, WR accel, battery, 2 ADCs, GSR, pressure (SR48-2)",
    known: {
      columns: /^MAG_[XYZ]_CAL$/,
      maxRel: 0.01,
      /* The mock's configuration gives an old-IMU Shimmer3 mag range 0, which
         is not a LSM303DLHC range. The library, as the Java driver does,
         decodes that magnetometer with range 1's calibration whatever the
         range, so it takes the mock's range-1 dump record (1104, 1098, 981);
         the web SDK looks the dump up at range 0, finds nothing, and falls
         back to range 1's default (1100, 1100, 980). The web SDK is the one
         that is wrong here. */
      why: "an old-IMU Shimmer3's magnetometer at mag range 0: the library decodes it with the unit's range-1 calibration record, as the Java driver does, and the web SDK with range 1's default, under 1 % apart; a web SDK defect, there before this change",
    },
    mock: {
      rateHz: 512,
      hardwareVersion: 3,
      srBoard: "48-2-0",
      sensors: 0x0430e7,
    },
  },
  {
    name: "S3 every ADC",
    mock: { rateHz: 256, hardwareVersion: 3, sensors: 0x800f03 | 0x2000 },
  },
];

/** Columns whose values depend on when this host received a sample. */
const HOST_TIMED = /^(Timestamp_Unix_CAL|TIMESTAMP_CAL)$/;

const results = { source, packets: PACKETS, shapes: [] };
let failed = 0;
say(
  `host-core ${source?.commit?.slice(0, 7) ?? "?"}; web SDK ${sdk.SDK_VERSION ?? sdk.VERSION ?? "?"}; ${PACKETS} packets per run\n`,
);
for (const shape of SHAPES) {
  if (ONLY.length && !ONLY.some((o) => shape.name.includes(o))) continue;
  for (const crc of [0, 2]) {
    const label = `${shape.name}, link CRC ${crc ? "on" : "off"}`;
    let packets;
    try {
      packets = await capturePackets(shape.mock, crc);
    } catch (e) {
      say(`${label}: no packets (${e.message})`);
      failed++;
      continue;
    }
    let s;
    let c;
    try {
      s = await recordEngine("sdk", shape.mock, packets, crc);
      c = await recordEngine("core", shape.mock, packets, crc);
    } catch (e) {
      say(`${label}: ${e.message}`);
      failed++;
      continue;
    }
    const port = s.files.sdkRecorder === s.files.page;
    const engines = compareFiles(
      s.files.page,
      c.files.page,
      HOST_TIMED,
      shape.known,
    );
    const before = compareFiles(c.files.before, c.files.page, HOST_TIMED);
    const today = compareFiles(
      s.files.page,
      c.files.before,
      HOST_TIMED,
      shape.known,
    );
    if (!port || !engines.same) failed++;
    results.shapes.push({
      shape: shape.name,
      crc,
      frames: { sdk: s.frames, core: c.frames },
      unmapped: c.unmapped,
      port,
      engines,
      before,
      today,
    });
    say(
      `${label}: ${engines.rowsA}/${engines.rowsB} rows, ${cellsOf(lines(s.files.page ?? "")[0] ?? "").length}/${cellsOf(lines(c.files.page ?? "")[0] ?? "").length} columns, ${engines.compared} values compared`,
    );
    say(
      `  the page's writer against the web SDK's: ${port ? "same bytes" : "DIFFERENT"}`,
    );
    const e = report(engines, "web SDK", "host-core");
    say(`  web SDK engine against host-core: ${e.length ? "" : "the same"}`);
    for (const l of e) say(`    ${l}`);
    if (engines.known.length) {
      say(`    known, and not this page's: ${shape.known.why}`);
      for (const d of engines.known)
        say(
          `      ${d.column}: row ${d.row}, ${d.a} vs ${d.b} (${(d.rel * 100).toPrecision(3)} %)`,
        );
    }
    if (c.unmapped.length)
      say(`    channels the layout has no name for: ${c.unmapped.join(", ")}`);
    const t = report(today, "web SDK", "host-core before");
    say(
      `  web SDK engine against host-core before this change: ${t.length ? "" : "the same"}`,
    );
    for (const l of t) say(`    ${l}`);
    const b = report(before, "before", "now");
    say(
      `  host-core engine, before against now: ${b.length ? "" : "no change"}`,
    );
    for (const l of b) say(`    ${l}`);
  }
}
if (JSON_OUT) await writeFile(JSON_OUT, JSON.stringify(results, null, 2));
say(failed ? `\n${failed} runs differ` : "\nevery run agrees");
process.exit(failed ? 1 : 0);
