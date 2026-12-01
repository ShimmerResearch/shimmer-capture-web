/**
 * The page on a real Shimmer over Web Bluetooth, once on each engine (DEV-1602).
 *
 *     node common/dev/engine-hil.mjs --unit Shimmer3R-5307 [--seconds 60]
 *         [--rate-test 10] [--engines sdk,core] [--base http://localhost:8162/]
 *         [--json out.json] [--crc 0|1|2]
 *
 * Serve this folder first (`npx http-server . -p 8162 -c-1`), with
 * `vendor/logandstream/` synced (sync-host-core.ps1).
 *
 * Headless Chrome on Windows has Web Bluetooth and the PC's adapter. Web
 * Bluetooth connects only once a person picks the device in Chrome's chooser,
 * so the chooser is answered over the DevTools protocol, as shimmer-host-core's
 * web HIL does: `DeviceAccess.deviceRequestPrompted` lists what it found and
 * `DeviceAccess.selectPrompt` picks the unit named.
 *
 * For each engine it opens the page with ?engine=, connects the unit through
 * Connect BLE, and checks the device's answers (below). It then streams for
 * --seconds at the rate the unit is configured for, stops, runs the firmware's
 * data-rate test for --rate-test seconds, and disconnects. It reports what the
 * page shows (rate, loss, frames), the engine meter's figures
 * (common/engine-meter.js), the connect time, the throughput, and every error,
 * warning and host-core gap the page logged.
 *
 * The checks, which --no-checks skips:
 * - the commands the page wrote over GATT, and whether any was SET_RWC (0x8F);
 * - the device's clock against this PC's (getRtcTime);
 * - the calibration dump read fresh (readCalibDump), and its bytes' hash;
 * - a re-inquiry's channel IDs (inquiry);
 * - the factory test's report as it prints (runFactoryTest), then the same
 *   suite cancelled after 3 s and the wait until the device is idle again
 *   (whenFactoryTestIdle). --factory picks the suite, by its value; 0 skips it.
 *   The default is LEDS (1), which only lights the LEDs. MAIN and ICS also
 *   write and restore a test pattern in the expansion board's EEPROM.
 *
 * --crc sets the page's Link CRC before connecting (the page's own default
 * otherwise), and the report gives the SET_CRC writes and the mode the client
 * ended in.
 *
 * It writes no configuration and leaves the device's clock alone, on both
 * engines. The PC's Bluetooth adapter is shared with the other HILs: claim it
 * first.
 */

import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: opts } = parseArgs({
  options: {
    unit: { type: "string" },
    seconds: { type: "string", default: "60" },
    "rate-test": { type: "string", default: "10" },
    engines: { type: "string", default: "sdk,core" },
    base: { type: "string", default: "http://localhost:8162/" },
    cdp: { type: "string", default: "9336" },
    chrome: {
      type: "string",
      default: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    },
    json: { type: "string" },
    "chooser-s": { type: "string", default: "40" },
    "no-checks": { type: "boolean", default: false },
    factory: { type: "string", default: "1" },
    crc: { type: "string" },
    // The page's mock sensor instead of a unit, with its URL options, e.g.
    // --mock "rate=1024&sensors=0x0430E7": the same run with no hardware.
    mock: { type: "string" },
  },
});
if (!opts.unit && opts.mock === undefined) {
  console.error(
    "--unit <advertised name prefix> (e.g. Shimmer3R-5307) or --mock <options> is required",
  );
  process.exit(2);
}
const CDP = Number(opts.cdp);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = join(tmpdir(), `capture-engine-hil-${process.pid}`);
await mkdir(profile, { recursive: true });
const chrome = spawn(
  opts.chrome,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${CDP}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);
const stopChrome = () => {
  try {
    chrome.kill();
  } catch {}
};
process.on("exit", stopChrome);

for (let i = 0; ; i++) {
  try {
    if ((await fetch(`http://127.0.0.1:${CDP}/json/version`)).ok) break;
  } catch {}
  if (i > 60) throw new Error("Chrome did not start");
  await sleep(250);
}
const target = await (
  await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: "PUT" })
).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
let nextId = 0;
const pending = new Map();
const listeners = new Set();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  } else for (const l of listeners) l(msg);
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
    replMode: false,
  });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error(d.exception?.description ?? d.text);
  }
  return r.result.value;
}
const pageErrors = [];
listeners.add((msg) => {
  if (msg.method === "Runtime.exceptionThrown") {
    pageErrors.push(
      msg.params.exceptionDetails.exception?.description ??
        msg.params.exceptionDetails.text,
    );
  }
});
await send("Page.enable");
await send("Runtime.enable");
await send("DeviceAccess.enable");
// Every GATT write the page makes, on either engine: its time, its length and
// its first bytes. The mock link writes none.
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `(() => {
    const log = (window.__gattTx = []);
    const P = globalThis.BluetoothRemoteGATTCharacteristic?.prototype;
    if (!P) return;
    for (const m of ["writeValue", "writeValueWithResponse", "writeValueWithoutResponse"]) {
      const orig = P[m];
      if (typeof orig !== "function") continue;
      P[m] = function (value) {
        const u8 = value instanceof ArrayBuffer ? new Uint8Array(value)
          : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        log.push({ t: Date.now(), n: u8.length, head: Array.from(u8.slice(0, 4)) });
        return orig.apply(this, arguments);
      };
    }
  })();`,
});

const logLines = () =>
  evaluate(
    `[...document.querySelectorAll('#log .log-line, #log > div')].map(l => l.textContent)`,
  );
const enabled = (id) =>
  evaluate(
    `!!document.getElementById(${JSON.stringify(id)}) && !document.getElementById(${JSON.stringify(id)}).disabled`,
  );
const click = (id) =>
  evaluate(`(() => { const b = document.getElementById(${JSON.stringify(id)});
    if (!b || b.disabled) throw new Error("${id} is not available"); b.click(); return true; })()`);
async function until(test, ms, what) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    if (await test().catch(() => false)) return;
  }
  const tail = (await logLines().catch(() => [])).slice(-4).join(" / ");
  // `what` may be a function, for a description that changes while waiting.
  const label = typeof what === "function" ? what() : what;
  throw new Error(
    `timed out after ${ms / 1000} s waiting for ${label}; the log: ${tail}`,
  );
}

/** The device's answers, on the live client, each caught on its own. */
async function deviceChecks() {
  const c = "window.__captureClient";
  const checks = {};
  const attempt = async (name, expression) => {
    checks[name] = await evaluate(expression).catch((e) => ({
      error: e.message,
    }));
  };
  await attempt(
    "clock",
    `(async () => { const t0 = Date.now(); const r = await ${c}.getRtcTime();
      const t1 = Date.now(); return { offsetMs: r.unixMs - (t0 + t1) / 2, rttMs: t1 - t0 }; })()`,
  );
  await attempt(
    "dump",
    `(async () => { const r = await ${c}.readCalibDump(); let h = 2166136261;
      for (const x of r.bytes) h = Math.imul(h ^ x, 16777619) >>> 0;
      return { length: r.bytes.length, fnv1a: h.toString(16), parsed: !!r.dump }; })()`,
  );
  await attempt(
    "inquiry",
    `(async () => { const r = await ${c}.inquiry();
      return { channelIds: Array.from(r.channelIds ?? []), bufferSize: r.bufferSize,
        samplingRateHz: r.samplingRateHz }; })()`,
  );
  const suite = Number(opts.factory);
  if (suite > 0) {
    await attempt(
      "factory",
      `(async () => { const t0 = performance.now(); let first = null; let chunks = 0;
        const text = await ${c}.runFactoryTest(${suite}, { timeoutMs: 120000,
          onChunk: () => { if (first === null) first = performance.now() - t0; chunks++; } });
        return { chunks, firstChunkMs: first, totalMs: performance.now() - t0,
          lines: text.split(/\\r?\\n/).filter(Boolean).length, text }; })()`,
    );
    await attempt(
      "factoryCancel",
      `(async () => { const ac = new AbortController(); const t0 = performance.now(); let chunks = 0;
        setTimeout(() => ac.abort(), 3000); let rejected = null;
        try { await ${c}.runFactoryTest(${suite}, { timeoutMs: 120000, signal: ac.signal,
          onChunk: () => chunks++ }); rejected = "resolved"; }
        catch (e) { rejected = e.name; }
        const rejectedMs = performance.now() - t0;
        await ${c}.whenFactoryTestIdle?.();
        return { rejected, rejectedMs, idleMs: performance.now() - t0, chunks }; })()`,
    );
  }
  return checks;
}

async function runEngine(engine) {
  const result = { engine, unit: opts.unit, errors: [] };
  const url = new URL(opts.base);
  if (opts.mock !== undefined) {
    url.search = new URLSearchParams(`mock=1&${opts.mock}`).toString();
  }
  url.searchParams.set("engine", engine);
  await send("Page.navigate", { url: url.href });
  await until(
    () =>
      evaluate(
        `window.__engine !== undefined && !document.getElementById("btnBle").disabled`,
      ),
    20000,
    "the page",
  );
  result.pageEngine = await evaluate(`window.__engine`);
  if (opts.crc !== undefined) {
    await evaluate(
      `(() => { const s = document.getElementById("crcMode"); s.value = ${JSON.stringify(opts.crc)}; s.dispatchEvent(new Event("change")); return s.value; })()`,
    );
  }
  const logFrom = (await logLines()).length;

  // Connect BLE, answering the chooser.
  let chosen = null;
  let listed = [];
  const onPrompt = async (msg) => {
    if (msg.method !== "DeviceAccess.deviceRequestPrompted" || chosen) return;
    listed = msg.params.devices.map((d) => d.name);
    const device = msg.params.devices.find((d) =>
      (d.name ?? "").startsWith(opts.unit),
    );
    if (!device) return;
    chosen = { name: device.name, at: Date.now() };
    await send("DeviceAccess.selectPrompt", {
      id: msg.params.id,
      deviceId: device.id,
    });
  };
  listeners.add(onPrompt);
  const clicked = Date.now();
  try {
    if (opts.mock !== undefined) {
      await click("btnMock");
      chosen = { name: "mock", at: Date.now() };
    } else {
      await click("btnBle");
      await until(
        async () => chosen !== null,
        Number(opts["chooser-s"]) * 1000,
        () => `${opts.unit} in the chooser (listed ${JSON.stringify(listed)})`,
      );
    }
  } finally {
    listeners.delete(onPrompt);
  }
  result.device = chosen.name;
  result.chooserMs = chosen.at - clicked;
  // The connect sequence has finished when streaming is offered.
  await until(() => enabled("btnStreamStart"), 90000, "the connect sequence");
  result.connectMs = Date.now() - chosen.at;
  result.identity = await evaluate(
    `["idName","idHw","idFw","idBtModule","idMac"].map(i => document.getElementById(i)?.textContent?.trim()).join(" | ")`,
  );
  result.handshakeMs = await evaluate(
    `window.__captureClient?.handshakeMs ?? null`,
  );
  result.connectTx = await evaluate(
    `(window.__gattTx ?? []).map((w) => w.head[0])`,
  );
  result.crc = await evaluate(
    `({ asked: document.getElementById("crcMode").value, pill: document.getElementById("crcPill")?.textContent, mode: window.__captureClient?.crcMode ?? null, failures: window.__captureClient?.crcFailures ?? null, sent: (window.__gattTx ?? []).filter((w) => w.head[0] === 0x8b).map((w) => w.head.slice(0, 2)) })`,
  );
  if (!opts["no-checks"]) result.checks = await deviceChecks();

  // Stream.
  await click("btnStreamStart");
  await until(() => enabled("btnStreamStop"), 20000, "the stream to start");
  const s0 = Date.now();
  const perSecond = [];
  while (Date.now() - s0 < Number(opts.seconds) * 1000) {
    await sleep(5000);
    perSecond.push(
      await evaluate(`window.__engineMeter?.last?.window ?? null`),
    );
  }
  result.meter = await evaluate(`window.__engineMeter.snapshot()`);
  result.stats = await evaluate(
    `document.getElementById("stats").innerText.replace(/\\n+/g, " ")`,
  );
  await click("btnStreamStop");
  await until(() => enabled("btnStreamStart"), 20000, "the stream to stop");
  result.windows = perSecond;

  // The firmware's data-rate test, on the live client.
  if (Number(opts["rate-test"]) > 0) {
    await sleep(1500);
    const ms = Number(opts["rate-test"]) * 1000;
    result.dataRate = await evaluate(
      `(async () => { const c = window.__captureClient; const t0 = performance.now();
        const r = await c.runDataRateTest(${ms}); return { ...r, wallMs: performance.now() - t0 }; })()`,
    ).catch((e) => ({ error: e.message }));
  }

  result.tx = await evaluate(`(window.__gattTx ?? []).map((w) => w.head[0])`);
  await click("btnDisconnect").catch(() => {});
  await sleep(2500);
  const lines = (await logLines()).slice(logFrom);
  result.log = lines;
  result.warnings = lines.filter((l) =>
    /warn|error|fail|gap|not covered|refused|could not/i.test(l),
  );
  result.gaps = await evaluate(`window.__hostCoreGaps?.() ?? []`);
  result.pageErrors = pageErrors.splice(0);
  return result;
}

const runs = [];
for (const engine of opts.engines.split(",")) {
  try {
    runs.push(await runEngine(engine.trim()));
  } catch (e) {
    runs.push({ engine, failed: e.message, pageErrors: pageErrors.splice(0) });
    await click("btnDisconnect").catch(() => {});
  }
  // A rest between links, so the second does not meet the first's teardown.
  await sleep(8000);
}

const f = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "-");
const hex = (b) => b.toString(16).padStart(2, "0");
function describeChecks(r) {
  const out = [];
  const setRwc = (r.tx ?? []).filter((b) => b === 0x8f).length;
  out.push(
    `GATT writes: ${r.connectTx?.length ?? 0} to connect (${(r.connectTx ?? []).map(hex).join(" ")}), ` +
      `${r.tx?.length ?? 0} in all; SET_RWC (8f) ${setRwc}×`,
  );
  if (r.crc) {
    out.push(
      `link CRC: asked ${r.crc.asked}, SET_CRC sent ${r.crc.sent.length}× (${r.crc.sent.map((w) => w.map(hex).join("")).join(" ") || "none"}), ` +
        `client mode ${r.crc.mode}, pill "${r.crc.pill}", failures at connect ${r.crc.failures}`,
    );
  }
  const c = r.checks;
  if (c) {
    const e = (x) => x?.error && `error: ${x.error}`;
    out.push(
      `clock: ${e(c.clock) || `device ${f(c.clock.offsetMs, 0)} ms from this PC (read in ${c.clock.rttMs} ms)`}`,
    );
    out.push(
      `dump: ${e(c.dump) || `${c.dump.length} bytes, fnv1a ${c.dump.fnv1a}${c.dump.parsed ? "" : ", not parsed"}`}`,
    );
    out.push(
      `inquiry: ${e(c.inquiry) || `${c.inquiry.samplingRateHz} Hz, buffer ${c.inquiry.bufferSize}, ids ${c.inquiry.channelIds.map(hex).join(" ")}`}`,
    );
    if (c.factory) {
      out.push(
        `factory: ${e(c.factory) || `${c.factory.chunks} pieces, the first at ${f(c.factory.firstChunkMs / 1000)} s, ${c.factory.lines} lines in ${f(c.factory.totalMs / 1000)} s`}`,
      );
    }
    if (c.factoryCancel) {
      const x = c.factoryCancel;
      out.push(
        `factory cancelled at 3 s: ${e(x) || `${x.rejected} at ${f(x.rejectedMs / 1000)} s after ${x.chunks} pieces, idle at ${f(x.idleMs / 1000)} s`}`,
      );
    }
  }
  return out.map((l) => `\n  ${l}`).join("");
}
for (const r of runs) {
  if (r.failed) {
    console.log(`${r.engine}: FAILED — ${r.failed}`);
    continue;
  }
  const t = r.meter.total;
  console.log(
    `${r.engine}: ${r.device}; connect ${r.connectMs} ms after the chooser` +
      (r.handshakeMs ? ` (library handshake ${f(r.handshakeMs, 0)} ms)` : "") +
      `\n  ${r.identity}\n  stream: ${r.stats}` +
      `\n  engine ${f(t.engineUsPerSample)} µs/sample` +
      (t.frameMs > 0
        ? ` (library ${f(t.libUsPerSample)}, adapter ${f((t.frameMs * 1000) / t.samples)})`
        : "") +
      `, ${f(t.enginePercent, 3)} % of the main thread, page ${f(t.pageUsPerSample)} µs/sample, ` +
      `${t.samples} samples in ${t.chunks} chunks (${f(t.samples / t.chunks, 2)}/chunk), worst chunk ${f(t.maxNotifyMs, 2)} ms` +
      (r.dataRate
        ? `\n  data-rate test: ${r.dataRate.error ?? `${f(r.dataRate.kBps)} KiB/s over ${f(r.dataRate.durationMs / 1000)} s`}`
        : "") +
      describeChecks(r) +
      (r.gaps?.length
        ? `\n  gaps: ${r.gaps.map((g) => `${g.member} ×${g.count}`).join(", ")}`
        : "") +
      (r.warnings.length
        ? `\n  warnings: ${r.warnings.slice(0, 8).join(" | ")}`
        : "") +
      (r.pageErrors.length
        ? `\n  page errors: ${r.pageErrors.join(" | ")}`
        : ""),
  );
}
if (opts.json) await writeFile(opts.json, JSON.stringify(runs, null, 2));
ws.close();
stopChrome();
process.exit(runs.some((r) => r.failed) ? 1 : 0);
