/**
 * The two engines on the same bytes, in Node (DEV-1602).
 *
 *     node common/dev/engine-bench.mjs [--frames 60000] [--json out.json]
 *
 * Needs `vendor/host-core/` (sync-host-core.ps1). Each engine connects to
 * the page's own mock sensor (common/dev/mock-shimmer3r.js) the way the page
 * connects it, the mock's own stream timer is held, and then the same data
 * packets are delivered to both through the transport's notify path, the path
 * a real link takes:
 *
 *  - one packet per chunk, as the mock sends them, and
 *  - eleven packets per chunk, as a full BLE notification carries them.
 *
 * It reports, for each configuration and chunking:
 *  - the engine's time per sample (decode, calibration, the frame the page
 *    reads), and with host-core the library's and the adapter's shares;
 *  - the heap the run left behind;
 *  - how many round trips each engine's connect took, and how long against
 *    the mock;
 *  - where the two engines' calibrated values differ on the same packet.
 *
 * Nothing here is a browser: the numbers are V8's in Node, which runs the
 * same JIT and the same WebAssembly engine as Chrome. The page's own meter
 * (common/engine-meter.js) measures the same split live in the browser.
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
const FRAMES = Number(arg("frames", 60000));
const JSON_OUT = arg("json", null);
const QUIET = (...a) => {};

globalThis.location ??= { search: "" };
const origLog = console.log;
// The SDK's own debug lines.
console.debug = QUIET;

const sdk = await import(pathUrl("vendor/shimmer-web-sdk.esm.js"));
const { createMockShimmer3RTransport } = await import(
  pathUrl("common/dev/mock-shimmer3r.js")
);
const { HostCoreShimmerClient } = await import(
  pathUrl("common/host-core/client.js")
);
const { createEngineMeter } = await import(pathUrl("common/engine-meter.js"));
/* The library has a module per product family (DEV-1737): the root, the
   Shimmer3/3R family (ShimmerSession) and the Bluetooth module's, merged as
   common/host-core/load.js merges them for the page. */
const api = {
  ...(await import(pathUrl("vendor/host-core/index.js"))),
  ...(await import(pathUrl("vendor/host-core/logandstream.js"))),
  ...(await import(pathUrl("vendor/host-core/if820.js"))),
};
const { loadWasm } = await import(pathUrl("vendor/host-core/wasm.js"));
const wasmBytes = await readFile(
  path.join(root, "vendor/host-core/shimmer_host_core.wasm"),
);
const t0 = performance.now();
const lib = await loadWasm(wasmBytes);
const wasmLoadMs = performance.now() - t0;
let source = null;
try {
  source = JSON.parse(
    await readFile(path.join(root, "vendor/host-core/source.json"), "utf8"),
  );
} catch {}
const core = { lib, api };

function pathUrl(rel) {
  return new URL(`file:///${path.join(root, rel).replace(/\\/g, "/")}`).href;
}

/* The mock paces its stream with setInterval; held while a bench run feeds
   its own packets, so the two do not mix. */
const realSetInterval = globalThis.setInterval;
let holdStreamTimer = false;
globalThis.setInterval = (fn, ms, ...rest) => {
  if (holdStreamTimer && String(fn).includes("replyStream")) return 0;
  return realSetInterval(fn, ms, ...rest);
};

/**
 * The reads the page makes on a radio link, in its order (afterConnectSequence),
 * with the link CRC it applies after the version reads. The two engines start
 * from different CRC modes: the web SDK's from none, shimmer-host-core's
 * handshake turns a 1-byte CRC on as the Java driver does. So the mode is set
 * explicitly on both, including off.
 */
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
  /* As the calibration tab does at connect (calibration-editor.js,
     pushDumpToClient): the dump read off the link is adopted, so the stream
     is calibrated with the sensor's own numbers. shimmer-host-core's handshake
     reads and applies it itself, so there applyCalibDump changes nothing. */
  const dump = await client.readCalibDump?.().catch(() => null);
  if (dump?.dump) client.applyCalibDump?.(dump.dump);
  await client.readPressureCalibration?.().catch(() => null);
}

async function connectEngine(kind, mockOpts, meter, crc) {
  const transport = createMockShimmer3RTransport(mockOpts);
  const tapped = meter ? meter.wrapTransport(transport) : transport;
  const client =
    kind === "core"
      ? new HostCoreShimmerClient({
          transport: tapped,
          core,
          sdk,
          meter,
          description: "Mock",
        })
      : new sdk.Shimmer3RClient({ debug: false, transport: tapped });
  client.onStatus = QUIET;
  const c0 = performance.now();
  await client.connect();
  await pageConnectSequence(client, crc);
  const connectMs = performance.now() - c0;
  if (client.crcMode !== crc)
    throw new Error(`${kind}: CRC mode ${client.crcMode}, wanted ${crc}`);
  return {
    transport,
    client,
    connectMs,
    connectWrites: transport.writes.length,
  };
}

/** A few seconds of the mock's own packets, to replay. */
async function capturePackets(mockOpts, crc) {
  const { transport, client } = await connectEngine("sdk", mockOpts, null, crc);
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
  await new Promise((r) => setTimeout(r, 1500));
  capturing = false;
  await client.stopStreaming();
  await client.disconnect();
  if (!packets.length) throw new Error("the mock sent no packets to capture");
  return packets;
}

/**
 * `count` packets cycled from `base`, their timestamps made to run on, and
 * each one's CRC made again over its new bytes.
 */
function makeStream(base, count, ticksPerSample, crc) {
  const size = base[0].length;
  const out = new Uint8Array(size * count);
  let ts = (base[0][1] | (base[0][2] << 8) | (base[0][3] << 16)) >>> 0;
  for (let i = 0; i < count; i++) {
    const p = base[i % base.length];
    const at = i * size;
    out.set(p, at);
    const t = Math.round(ts) & 0xffffff;
    out[at + 1] = t & 0xff;
    out[at + 2] = (t >> 8) & 0xff;
    out[at + 3] = (t >> 16) & 0xff;
    if (crc > 0) {
      const body = out.subarray(at, at + size - crc);
      const framed = sdk.appendCrc(body, crc);
      out.set(framed.subarray(size - crc), at + size - crc);
    }
    ts += ticksPerSample;
  }
  return { bytes: out, size };
}

async function benchEngine(
  kind,
  mockOpts,
  stream,
  perChunk,
  compareFrames,
  crc,
) {
  const meter = createEngineMeter(kind);
  const { transport, client, connectMs, connectWrites } = await connectEngine(
    kind,
    mockOpts,
    meter,
    crc,
  );
  const sampled = [];
  let n = 0;
  client.onStreamFrame = meter.wrapFrameHandler((oc) => {
    if (n < compareFrames)
      sampled.push(oc.fields.map((f) => [f.name, f.kind, f.value]));
    n++;
  });
  holdStreamTimer = true;
  await client.startStreaming();
  await new Promise((r) => setTimeout(r, 50));
  meter.reset();
  n = 0;
  sampled.length = 0;
  global.gc?.();
  const heap0 = process.memoryUsage().heapUsed;
  const chunkBytes = stream.size * perChunk;
  const w0 = performance.now();
  for (let off = 0; off < stream.bytes.length; off += chunkBytes) {
    transport.notify(stream.bytes.subarray(off, off + chunkBytes));
  }
  const wallMs = performance.now() - w0;
  const heap1 = process.memoryUsage().heapUsed;
  const snap = meter.snapshot().total;
  holdStreamTimer = false;
  await client.stopStreaming().catch(() => {});
  await client.disconnect().catch(() => {});
  return {
    kind,
    perChunk,
    connectMs,
    connectWrites,
    received: n,
    wallMs,
    usPerSample: (snap.engineMs * 1000) / n,
    libUsPerSample:
      snap.frameMs > 0 ? ((snap.engineMs - snap.frameMs) * 1000) / n : null,
    adapterUsPerSample: snap.frameMs > 0 ? (snap.frameMs * 1000) / n : null,
    samplesPerSecond: n / ((snap.engineMs || wallMs) / 1000),
    heapGrowthMB: (heap1 - heap0) / 1048576,
    sampled,
  };
}

function compare(a, b) {
  const key = (r) => `${r[0]}|${r[1]}`;
  const out = new Map();
  const onlyA = new Set();
  const onlyB = new Set();
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const ma = new Map(a[i].map((r) => [key(r), r[2]]));
    const mb = new Map(b[i].map((r) => [key(r), r[2]]));
    for (const [k, va] of ma) {
      if (!mb.has(k)) {
        onlyA.add(k);
        continue;
      }
      const vb = mb.get(k);
      if (k.startsWith("Timestamp_Unix") || k.startsWith("TIMESTAMP|cal"))
        continue;
      const d = Math.abs(va - vb);
      const rel = d / Math.max(Math.abs(va), Math.abs(vb), 1e-12);
      const cur = out.get(k) ?? { maxAbs: 0, maxRel: 0, sdk: va, core: vb };
      if (d > cur.maxAbs) Object.assign(cur, { maxAbs: d, sdk: va, core: vb });
      cur.maxRel = Math.max(cur.maxRel, rel);
      out.set(k, cur);
    }
    for (const k of mb.keys()) if (!ma.has(k)) onlyB.add(k);
  }
  return {
    differing: [...out.entries()]
      .filter(([, v]) => v.maxRel > 1e-9)
      .map(([k, v]) => ({ field: k, ...v })),
    identical: [...out.entries()]
      .filter(([, v]) => v.maxRel <= 1e-9)
      .map(([k]) => k),
    onlySdk: [...onlyA],
    onlyCore: [...onlyB],
  };
}

const CONFIGS = [
  { name: "IMU, 9 channels, 1024 Hz", mock: { rateHz: 1024, framed: true } },
  {
    name: "18 channels (IMU, WR accel, battery, 2 ADCs, GSR, pressure), 1024 Hz",
    mock: { rateHz: 1024, framed: true, sensors: 0x0430e7 },
  },
];

const results = {
  source,
  wasmLoadMs,
  wasmKiB: wasmBytes.length / 1024,
  frames: FRAMES,
  runs: [],
};
origLog(
  `host-core ${source?.commit?.slice(0, 7) ?? "?"}, WebAssembly ${(wasmBytes.length / 1024).toFixed(0)} KiB compiled in ${wasmLoadMs.toFixed(0)} ms; ${FRAMES} packets per run\n`,
);
for (const cfg of CONFIGS)
  for (const crc of [0, 2]) {
    const base = await capturePackets(cfg.mock, crc);
    const tps = 32768 / cfg.mock.rateHz;
    const stream = makeStream(base, FRAMES, tps, crc);
    origLog(
      `${cfg.name}, link CRC ${crc ? `${crc} bytes` : "off"}: ${stream.size}-byte packets`,
    );
    for (const perChunk of [1, 11]) {
      // Warm both up first: the first run pays the JIT.
      await benchEngine(
        "sdk",
        cfg.mock,
        makeStream(base, 5000, tps, crc),
        perChunk,
        0,
        crc,
      );
      await benchEngine(
        "core",
        cfg.mock,
        makeStream(base, 5000, tps, crc),
        perChunk,
        0,
        crc,
      );
      const s = await benchEngine("sdk", cfg.mock, stream, perChunk, 300, crc);
      const c = await benchEngine("core", cfg.mock, stream, perChunk, 300, crc);
      const cmp = compare(s.sampled, c.sampled);
      delete s.sampled;
      delete c.sampled;
      results.runs.push({
        config: cfg.name,
        crc,
        packetBytes: stream.size,
        perChunk,
        sdk: s,
        core: c,
        compare: cmp,
      });
      const f = (v, d = 1) =>
        v == null || !Number.isFinite(v) ? "-" : v.toFixed(d);
      origLog(
        `  ${perChunk} packet(s)/chunk: web SDK ${f(s.usPerSample, 2)} µs/sample (${(s.samplesPerSecond / 1000).toFixed(0)} k/s), ` +
          `host-core ${f(c.usPerSample, 2)} µs/sample (library ${f(c.libUsPerSample, 2)} + adapter ${f(c.adapterUsPerSample, 2)}; ${(c.samplesPerSecond / 1000).toFixed(0)} k/s); ` +
          `received ${s.received}/${c.received}; heap +${f(s.heapGrowthMB)}/+${f(c.heapGrowthMB)} MB`,
      );
      if (perChunk === 1) {
        origLog(
          `  connect + the page's reads, against the mock: web SDK ${s.connectWrites} writes, ${f(s.connectMs, 0)} ms; host-core ${c.connectWrites} writes, ${f(c.connectMs, 0)} ms`,
        );
        origLog(
          `  values: ${cmp.identical.length} fields identical, ${cmp.differing.length} differ` +
            (cmp.differing.length
              ? `: ${cmp.differing.map((d) => `${d.field} (${(d.maxRel * 100).toFixed(2)} %, ${f(d.sdk, 4)} vs ${f(d.core, 4)})`).join("; ")}`
              : "") +
            (cmp.onlySdk.length
              ? `; only the web SDK: ${cmp.onlySdk.join(", ")}`
              : "") +
            (cmp.onlyCore.length
              ? `; only host-core: ${cmp.onlyCore.join(", ")}`
              : ""),
        );
      }
    }
    origLog("");
  }
if (JSON_OUT) await writeFile(JSON_OUT, JSON.stringify(results, null, 2));
process.exit(0);
