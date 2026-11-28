/**
 * The page on a real Shimmer over Web Bluetooth, once on each engine (DEV-1602).
 *
 *     node common/dev/engine-hil.mjs --unit Shimmer3R-5307 [--seconds 60]
 *         [--rate-test 10] [--engines sdk,core] [--base http://localhost:8162/]
 *         [--json out.json]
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
 * Connect BLE, streams for --seconds at the rate the unit is configured for,
 * stops, runs the firmware's data-rate test for --rate-test seconds, and
 * disconnects. It reports what the page shows (rate, loss, frames), the engine
 * meter's figures (common/engine-meter.js), the connect time, the throughput,
 * and every error, warning and host-core gap the page logged.
 *
 * It writes no configuration. On the host-core engine the library's handshake
 * sets the device's clock from this PC, as the Java driver's does, unless the
 * device is logging; on the web SDK it is left alone. The PC's Bluetooth
 * adapter is shared with the other HILs: claim it first.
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
  throw new Error(
    `timed out after ${ms / 1000} s waiting for ${what}; the log: ${tail}`,
  );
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
        `${opts.unit} in the chooser (listed ${JSON.stringify(listed)})`,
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
