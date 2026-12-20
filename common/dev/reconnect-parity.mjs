#!/usr/bin/env node
/**
 * The automatic reconnect on both engines, held to each other (DEV-1804).
 *
 *   node common/dev/reconnect-parity.mjs [--verbose]
 *
 * The page's reconnect (index.html, DEV-1483) runs on the web SDK's
 * `startAutoReconnect` and `planStreamResume`, or on the host-core engine on
 * shimmer-host-core's own through common/host-core/reconnect.js. This runs
 * both loops on one fake clock over scripted tries (connects, refusals, tries
 * that hang, that unwind or not when given up on, that connect late, a
 * Cancel, a policy that gives up, handlers that throw) and compares what each
 * engine does and when: every try started, abandoned and failed, and how the
 * reconnect ended. Then it compares the two resume rules over every state
 * before the drop and every status after it.
 *
 * A difference listed in KNOWN is reported and does not fail the run: the page
 * does not read it, and its comment says why. Any other fails it.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const pathUrl = (p) => pathToFileURL(path.join(root, p)).href;
const verbose = process.argv.includes("--verbose");

const sdk = await import(pathUrl("vendor/shimmer-web-sdk.esm.js"));
const { hostCoreReconnect } = await import(
  pathUrl("common/host-core/reconnect.js")
);
const api = {
  ...(await import(pathUrl("vendor/host-core/index.js"))),
  ...(await import(pathUrl("vendor/host-core/logandstream.js"))),
};
const { loadWasm } = await import(pathUrl("vendor/host-core/wasm.js"));
const lib = await loadWasm(
  await readFile(path.join(root, "vendor/host-core/shimmer_host_core.wasm")),
);
const core = hostCoreReconnect({ api, lib });
const web = {
  engine: "sdk",
  start: ({ policy, ...options }) =>
    sdk.startAutoReconnect({ ...options, ...(policy ?? {}) }),
  planStreamResume: (before, status) => sdk.planStreamResume(before, status),
};

// ---------------------------------------------------------------------------
// A fake clock: whole milliseconds, timers run in time order
// ---------------------------------------------------------------------------

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { at: now + Math.max(0, Math.round(ms)), fn, seq: id });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    /** Runs every timer due up to `untilMs`, in order, settling between. */
    async runUntil(untilMs) {
      for (;;) {
        await settle();
        let next = null;
        for (const [id, t] of timers) {
          if (
            !next ||
            t.at < next.t.at ||
            (t.at === next.t.at && t.seq < next.t.seq)
          )
            next = { id, t };
        }
        if (!next || next.t.at > untilMs) break;
        timers.delete(next.id);
        now = next.t.at;
        next.t.fn();
      }
      now = Math.max(now, untilMs);
      await settle();
    },
  };
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

/**
 * Each try's behaviour, by try number (the last repeats):
 * - `{ok: ms}` connects `ms` after it starts;
 * - `{fail: ms}` is refused `ms` after it starts;
 * - `{hang: true, unwinds: bool, connectsAt?: ms}` never answers by itself;
 *   given up on, it is refused at once if it `unwinds` (a BLE connect that
 *   `gatt.disconnect()` ends), else not; with `connectsAt`, it connects at
 *   that time on the clock whatever happened meanwhile.
 * `cancelAt` cancels the reconnect at that time. `policy` is passed to both.
 * `throws` makes the page's `abandon` and `onAttemptFailed` throw.
 */
const SCENARIOS = [
  { name: "the first try connects", tries: [{ ok: 500 }] },
  {
    name: "three refused tries, then one connects",
    tries: [{ fail: 100 }, { fail: 100 }, { fail: 100 }, { ok: 300 }],
  },
  {
    name: "a try that hangs is given up on at 30 s, unwinds, and the next connects",
    tries: [{ hang: true, unwinds: true }, { ok: 400 }],
  },
  {
    name: "a try that hangs and never unwinds: the next comes after the settle time",
    tries: [{ hang: true, unwinds: false }, { ok: 400 }],
  },
  {
    name: "a try given up on connects late, while the reconnect still runs",
    tries: [{ hang: true, unwinds: false, connectsAt: 33000 }, { ok: 400 }],
  },
  {
    name: "Cancel during the first wait",
    tries: [{ ok: 500 }],
    cancelAt: 500,
  },
  {
    name: "Cancel during a try that then connects",
    tries: [{ hang: true, unwinds: false, connectsAt: 8000 }],
    cancelAt: 5000,
  },
  {
    name: "a policy of three tries gives up",
    tries: [{ fail: 200 }],
    policy: { maxAttempts: 3 },
  },
  {
    name: "a policy of 20 s gives up when the next try would start after it",
    tries: [{ fail: 200 }],
    policy: { maxDurationMs: 20000 },
  },
  {
    name: "the page's handlers throw, and the reconnect goes on",
    tries: [{ fail: 100 }, { hang: true, unwinds: true }, { ok: 300 }],
    throws: true,
  },
  {
    name: "a try given up on connects after another reconnected",
    tries: [{ hang: true, unwinds: false, connectsAt: 60000 }, { ok: 400 }],
  },
];

/** Differences the page does not read, with why. */
const KNOWN = {
  "a try given up on connects after another reconnected": {
    why:
      "a try that connects after the reconnect ended is abandoned 'cancelled' by " +
      "shimmer-host-core and with the reason it was given up for ('timeout') by " +
      "the web SDK; the page closes such a link only after its own Cancel",
    allow: (a, b) =>
      JSON.stringify(a.map(stripLateReason)) ===
      JSON.stringify(b.map(stripLateReason)),
  },
};

function stripLateReason(e) {
  return e[1] === "abandon" && e[4] === true
    ? [e[0], e[1], e[2], "?", e[4]]
    : e;
}

async function run(engine, sc) {
  const clock = fakeClock();
  const events = [];
  const pending = new Map();
  const behaviour = (n) => sc.tries[Math.min(n, sc.tries.length) - 1];
  const handle = engine.start({
    timers: clock,
    ...(sc.policy ? { policy: sc.policy } : {}),
    attempt: ({ attempt }) => {
      events.push([clock.now(), "start", attempt]);
      const b = behaviour(attempt);
      return new Promise((resolve, reject) => {
        pending.set(attempt, { resolve, reject, b });
        if (b.ok !== undefined) clock.setTimeout(resolve, b.ok);
        else if (b.fail !== undefined)
          clock.setTimeout(
            () => reject(new Error(`refused ${attempt}`)),
            b.fail,
          );
        else if (b.connectsAt !== undefined)
          clock.setTimeout(resolve, b.connectsAt - clock.now());
      });
    },
    abandon: ({ attempt, reason, late }) => {
      events.push([clock.now(), "abandon", attempt, reason, late]);
      const p = pending.get(attempt);
      if (!late && p?.b.unwinds) p.reject(new Error(`released ${attempt}`));
      if (sc.throws) throw new Error("the page's abandon threw");
    },
    onAttemptFailed: ({ attempt, timedOut, nextDelayMs }) => {
      events.push([clock.now(), "failed", attempt, timedOut, nextDelayMs]);
      if (sc.throws) throw new Error("the page's onAttemptFailed threw");
    },
  });
  let result = null;
  void handle.done.then((r) => {
    result = r;
    events.push([clock.now(), "done", r.outcome, r.attempts]);
  });
  if (sc.cancelAt !== undefined) {
    await clock.runUntil(sc.cancelAt);
    handle.cancel();
  }
  await clock.runUntil(120000);
  return { events, result };
}

let failures = 0;
const fmt = (events) => events.map((e) => JSON.stringify(e)).join("\n      ");

for (const sc of SCENARIOS) {
  const a = await run(web, sc);
  const b = await run(core, sc);
  const same = JSON.stringify(a.events) === JSON.stringify(b.events);
  const known = KNOWN[sc.name];
  const ended = a.result && b.result;
  let verdict;
  if (!ended) {
    verdict = "NEVER ENDED";
    failures++;
  } else if (same) verdict = "agree";
  else if (known?.allow(a.events, b.events)) verdict = "differ (known)";
  else {
    verdict = "DIFFER";
    failures++;
  }
  console.log(`${verdict.padEnd(14)} ${sc.name}`);
  if (verbose || verdict !== "agree") {
    console.log(`    web SDK:\n      ${fmt(a.events)}`);
    console.log(`    host-core:\n      ${fmt(b.events)}`);
    if (known && verdict === "differ (known)") console.log(`    ${known.why}`);
  }
}

// ---------------------------------------------------------------------------
// The resume rule
// ---------------------------------------------------------------------------

const VALUES = [true, false, null];
let rows = 0;
let resumeDiffs = 0;
for (const streaming of [true, false]) {
  for (const sdLogging of [true, false]) {
    const before = { streaming, sdLogging };
    const afters = [null];
    for (const s of VALUES)
      for (const l of VALUES) afters.push({ streaming: s, sdLogging: l });
    for (const after of afters) {
      rows++;
      const x = web.planStreamResume(before, after);
      const y = core.planStreamResume(before, after);
      if (x !== y) {
        resumeDiffs++;
        console.log(
          `DIFFER         resume ${JSON.stringify(before)} then ${JSON.stringify(after)}: web SDK ${x}, host-core ${y}`,
        );
      }
    }
  }
}
console.log(
  `${(resumeDiffs ? "DIFFER" : "agree").padEnd(14)} the resume rule, ${rows} states before and after`,
);
failures += resumeDiffs;

console.log(
  failures
    ? `\n${failures} difference(s) the page would see`
    : "\nevery scenario agrees, but for the known difference the page does not read",
);
process.exit(failures ? 1 : 0);
