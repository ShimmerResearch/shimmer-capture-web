/**
 * common/dev/verify.mjs — the full verification pass for ShimmerCapture,
 * driven over CDP against the ?mock=1 transport. Zero dependencies (Node 24's
 * built-in WebSocket), and it writes nothing to disk: the report is stdout,
 * and the "filesystem" the SD checks download into lives inside the page.
 *
 * It lives in the repo rather than beside it because a good half of what it
 * asserts is repo policy — that every module reaches the SDK through the one
 * vendored bundle, and which busy flag every panel's refusal text has to be
 * able to name — and policy has to be able to change in the same commit as
 * the code it polices.
 *
 * To run it, from the repo root:
 *
 *   npx http-server . -p 8129 -c-1
 *   chrome --headless=new --remote-debugging-port=9333 \
 *          --user-data-dir=<a scratch dir> --no-first-run --disable-gpu about:blank
 *   node common/dev/verify.mjs [port]       # port defaults to 9333
 *
 * Set VERIFY_BASE if the server is somewhere else; it must end in a slash,
 * because the SDK-copy checks resolve the repo's files against it.
 *
 * If a check ever does need a screenshot or a dump to look at afterwards, it
 * goes in os.tmpdir() — never in the working tree, which this pass has to be
 * able to run against without dirtying.
 */
import { readFile, writeFile } from "node:fs/promises";

const PORT = process.argv.find((a) => /^\d+$/.test(a)) ?? "9333";
const BASE = process.env.VERIFY_BASE ?? "http://localhost:8129/";

const targets = await (
  await fetch(`http://127.0.0.1:${PORT}/json/list`)
).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});

let seq = 0;
const pending = new Map();
const consoleErrors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
    return;
  }
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error") {
    consoleErrors.push(m.params.entry.text + " " + (m.params.entry.url ?? ""));
  }
  if (m.method === "Runtime.exceptionThrown") {
    consoleErrors.push(
      "EXCEPTION " +
        (m.params.exceptionDetails.exception?.description ??
          m.params.exceptionDetails.text),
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

async function evaluate(expression) {
  const r = await send("Runtime.evaluate", {
    expression: `(async () => { ${expression} })()`,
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

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", {
  width: 1440,
  height: 1000,
  deviceScaleFactor: 1,
  mobile: false,
});

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`,
  );
};
/* A check that cannot run on this engine (DEV-1647): reported as skipped,
   with why, rather than passed. Only for a difference the engines have by
   design; anything else is a failure. */
const skipped = [];
const skipCheck = (name, why) => {
  skipped.push({ name, why });
  console.log(`SKIP  ${name}  — ${why}`);
};

async function goto(url) {
  await send("Page.navigate", { url });
  // Poll for the page's own module script having run rather than sleeping a
  // fixed time: the module graph grew when the SD panel joined it, and a
  // fixed 1.4 s stopped being enough. The probe used to be "does #sdPanel
  // have children", which aged every time a panel was added ahead of it; the
  // page now sets data-booted as the very last statement of startup for this,
  // so the probe means "everything is up" no matter what joins the graph next.
  for (let i = 0; i < 120; i++) {
    await sleep(100);
    const r = await send("Runtime.evaluate", {
      expression: "document.documentElement.dataset.booted === 'true'",
      returnByValue: true,
    });
    if (r.result.value) return;
  }
  throw new Error(`page did not finish booting: ${url}`);
}

/* The link CRC the pass connects with. The page defaults to 2 bytes and every
   check below runs that way; `VERIFY_CRC=0` runs the whole pass with it off,
   which is how a failure that only happens with the CRC on is separated from
   one that happens either way. Worth having as a switch rather than a one-off
   probe: eighteen checks were failing here, and the CRC-off run coming back
   clean said they were defects of the CRC path rather than flaky tests --
   three separate causes, none of them reachable with the CRC off. CI runs both
   variants, the CRC-off one non-blocking. */
const CRC_MODE = process.env.VERIFY_CRC ?? "2";

/* The engine the pass runs the page on (DEV-1647): "sdk", the vendored web
   SDK, or "core", shimmer-host-core's library. Chosen here, never left to the
   page's default, so that changing the default doesn't silently change what
   this pass tests. It goes in through the page's own standing-choice key, so
   every goto below gets it without each URL carrying it; and the pass checks
   the page is really on that engine, because the page falls back to the web
   SDK when the library won't load, and a fallback must not pass as host-core.
   "core" needs vendor/host-core/ (sync-host-core.ps1). */
const ENGINE = process.env.VERIFY_ENGINE ?? "sdk";
if (ENGINE !== "sdk" && ENGINE !== "core") {
  throw new Error(`VERIFY_ENGINE must be "sdk" or "core", not "${ENGINE}"`);
}
console.log(`engine under test: ${ENGINE}`);

/* The ExG card (DEV-1651) in Sensor Enables draws its settings as rows, not
   .field boxes, where the ExG mode select it replaced was one. The form-size
   checks below count .field boxes. */
const EXG_BLOCK_EXTRA_FIELDS = -1;

/* On host-core the tab edits through the library's Configuration (DEV-1797),
   so where the library's rules are not the web SDK's, a check holds the page
   to the library's. `CORE` marks those places. */
const CORE = ENGINE === "core";
/* Three settings the web SDK's schema lacked until 0.5.47 (the RTC and SD
   error LEDs and Stop Logging On Low Battery). The tab showed them on
   host-core only; since 0.5.47 both engines show them, once each. */
const HC_EXTRA_FIELDS = 3;
/** A hex-view cell's byte number, from its title ("byte 6 (0x6)"). */
const byteNo = (title) => Number(String(title).split(" ")[1]);
/** Bytes in [from, to]. */
const inBytes = (from, to) => (title) =>
  byteNo(title) >= from && byteNo(title) <= to;

/**
 * How far down a 700px laptop viewport the tab strip may end.
 *
 * Two checks share it. Platform-dependent to within about 13px, because the
 * system font stack resolves to different metrics on Linux and on Windows, so
 * the budget carries room for the taller of the two rather than being
 * calibrated on whichever machine last measured it.
 */
const TAB_STRIP_BUDGET_PX = 480;

const CONNECT = `
  delete window.showSaveFilePicker;
  {
    const sel = document.getElementById('crcMode');
    if (sel && !sel.disabled) {
      sel.value = '${CRC_MODE}';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  window.__blobs = [];
  const realCOU = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { window.__blobs.push(b); return realCOU(b); };
  window.confirm = (t) => { window.__confirm = t; return true; };
  document.getElementById('btnMock').click();
  for (let i = 0; i < 80 && !document.getElementById('rateHelper'); i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 400));
  return document.getElementById('connPill').textContent;
`;

/* CONNECT, then wait for the link itself rather than a fixed delay. After a
   disconnect the form, and #rateHelper with it, is still on the page, so
   CONNECT's own wait ends at once, and host-core's handshake can take longer
   than the 400 ms after it. */
const CONNECT_AND_WAIT = CONNECT.replace(
  "return document.getElementById('connPill').textContent;",
  `for (let i = 0; i < 100 && !/^connected via/.test(document.getElementById('connPill').textContent); i++)
    await new Promise(r => setTimeout(r, 100));
  return document.getElementById('connPill').textContent;`,
);

/**
 * Connect to the mock opened with `hw=none`, a sensor that NACKs
 * GET_DEVICE_VERSION and so never says which hardware it is. Resolves true
 * when connected, so the caller goes on to what an unidentified sensor gets.
 *
 * host-core needs the version and hardware to connect, so it refuses such a
 * sensor (by design, DEV-1602): there the check is that the page isn't left
 * connected and says why, and this resolves false.
 */
const UNIDENTIFIED_ON_CORE =
  "host-core needs the sensor's version and hardware to connect, and this one won't say";
async function connectUnidentified(name) {
  if (ENGINE !== "core") {
    const connected = (await evaluate(CONNECT)) === "connected via mock";
    check(name, connected);
    return connected;
  }
  const r = await evaluate(`
    ${CONNECT.replace("return document.getElementById('connPill').textContent;", "")}
    for (let i = 0; i < 80 && /connecting/.test(document.getElementById('connPill').textContent); i++)
      await new Promise(r => setTimeout(r, 100));
    return { pill: document.getElementById('connPill').textContent,
      said: [...document.querySelectorAll('#log .log-line, .toast')].some(n =>
        /GET_SHIMMER_VERSION|GET_DEVICE_VERSION|hardware/i.test(n.textContent)) };
  `);
  check(
    `${name}: not connected on host-core, and told why`,
    r.pill === "disconnected" && r.said,
    JSON.stringify(r),
  );
  return false;
}

/* The Test tab's two panels, reached the way the page itself labels them:
   by data-role rather than by id, because both are shared modules that render
   into a host element and nothing outside them should depend on their
   internal ids. `opCount` counts what actually went out on the wire. */
const TEST = `
  const P = () => document.getElementById('selfTestPanel');
  const role = (r) => P().querySelector('[data-test-role="' + r + '"]');
  const D = () => document.getElementById('driftPanel');
  const drole = (r) => D().querySelector('[data-drift-role="' + r + '"]');
  const dstat = (r) => D().querySelector('[data-drift-stat="' + r + '"]')?.textContent;
  const opCount = (op) => (window.mockTransport?.writes ?? []).filter(w => (w.bytes ?? w.data)[0] === op).length;
`;

// ===========================================================================
console.log("\n--- framed (BLE-like) ---");
/* The engine is in this first URL too, before the standing choice below can
   be set: a first load on the page's default would try host-core where the
   library isn't there, as in CI, and log its 404s as console errors. */
await goto(`${BASE}?mock=1&engine=${ENGINE}`);
/* One localStorage key survives between runs and changes what the page looks
   like: whether the log drawer is open. A previous run (or a hand probe) that
   left it open makes the plot-width check below measure the wrong thing, so
   the pass starts from the state a first visit is in. */
await evaluate(
  `try { localStorage.removeItem('shimmerCaptureLogDrawer'); } catch {}
   /* The automatic reconnect is on by default; off, every dropped-link check
      below sees the session end as it did before it existed. Its own section
      near the end turns it back on. */
   try { localStorage.setItem('shimmerCaptureAutoReconnect', 'off'); } catch {}
   /* The battery auto-refresh (DEV-1512) is on by default, every minute. Off,
      no check below can find a GET_VBATT in a write count it did not expect,
      or a button held for the read. Its own section near the end turns it
      back on, at a test interval. */
   try { localStorage.setItem('shimmerCaptureBatteryRefresh', 'off'); } catch {}
   /* Every plot panel on one shared y-axis, as a first visit has them: a
      panel left split by a previous run has no single axis title to check
      (DEV-1669). */
   try { localStorage.removeItem('shimmerCapture.plotLayout'); } catch {}
   try { localStorage.setItem('shimmerCapture.engine', '${ENGINE}'); } catch {}
   return 1;`,
);
await goto(`${BASE}?mock=1`);
{
  const running = await evaluate(`return window.__engine ?? null`);
  check(
    `the page runs on the engine under test (${ENGINE})`,
    running === ENGINE,
    `window.__engine is ${JSON.stringify(running)}`,
  );
  if (running !== ENGINE) {
    console.log(
      `\nThe page is not on the ${ENGINE} engine, so nothing below would test it.` +
        (ENGINE === "core"
          ? " Is vendor/host-core/ there (sync-host-core.ps1)?"
          : ""),
    );
    ws.close();
    process.exit(1);
  }
}

/* The engine indicator (DEV-1647, DEV-1782): it says "Engine:" and names
   the engine that runs, with that engine's own version. On host-core its
   tooltip gives the library's ABI version and the commit it was built from,
   so a report can say which build ran, and the web SDK build that supplies
   the links. The web SDK has no header pill of its own. Beside it, a switch
   that says where it goes links to the same page on the other engine. The
   startup log line names the engine, its version and why it runs. And the
   rules that pick the engine: the URL, then the standing choice, then
   DEFAULT_ENGINE.

   EXPECTED_DEFAULT is the policy, pinned here so that the default changes
   only on purpose: host-core, since its build was committed beside the page
   (DEV-1647; the web SDK before). */
const EXPECTED_DEFAULT = "core";
{
  const pill = await evaluate(`
    /* The log draws its lines on the next frame. */
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 60)));
    const p = document.getElementById('enginePill');
    const s = document.getElementById('engineSwitch');
    const m = await import(new URL('vendor/shimmer-web-sdk.esm.js', document.baseURI).href);
    return { tag: p.tagName, text: p.textContent.trim(), title: p.title,
             warn: p.classList.contains('warn'), sdk: m.SDK_VERSION,
             sdkPill: document.getElementById('sdkPill') !== null,
             log: [...document.querySelectorAll('#log .log-line')]
               .map(l => l.textContent).filter(t => /engine: /.test(t)),
             sw: { tag: s.tagName, text: s.textContent.trim(), hidden: s.hidden,
                   href: s.getAttribute('href') ?? '', title: s.title } };
  `);
  const other = ENGINE === "core" ? "sdk" : "core";
  const notDefault = EXPECTED_DEFAULT === "core" ? "sdk" : "core";
  check(
    "the engine indicator names the running engine and its version in words, and the web SDK has no header pill of its own",
    pill.tag === "SPAN" &&
      !pill.warn &&
      !pill.sdkPill &&
      (ENGINE === "core"
        ? /^Engine: shimmer-host-core \d+\.\d+\.\d+$/.test(pill.text) &&
          /shimmer-host-core \d+\.\d+\.\d+, ABI \d+, commit [0-9a-f]{7}/.test(
            pill.title,
          ) &&
          pill.title.includes(`web SDK ${pill.sdk} supplies`)
        : pill.text === `Engine: web SDK ${pill.sdk}`),
    JSON.stringify(pill),
  );
  check(
    `the engine switch says where it goes and links to this page on the other engine (${other})`,
    pill.sw.tag === "A" &&
      !pill.sw.hidden &&
      pill.sw.text ===
        (other === "sdk" ? "Switch to web SDK" : "Switch to host-core") &&
      new URL(pill.sw.href, BASE).searchParams.get("engine") === other &&
      new URL(pill.sw.href, BASE).searchParams.get("mock") === "1",
    JSON.stringify(pill.sw),
  );
  /* This pass picks its engine by the standing choice, so the line says
     so, and on the web SDK that the default is host-core. */
  check(
    "the startup log line names the engine, its version and why it runs",
    pill.log.length === 1 &&
      (ENGINE === "core"
        ? /: engine: shimmer-host-core \d+\.\d+\.\d+, chosen by this browser's saved setting \(shimmerCapture\.engine in local storage\)\. ABI \d+, commit [0-9a-f]{7}.*; loaded in \d+ ms\. web SDK \S+ supplies /.test(
            pill.log[0],
          )
        : pill.log[0].endsWith(
            `: engine: web SDK ${pill.sdk}, chosen by this browser's saved setting (shimmerCapture.engine in local storage)` +
              (EXPECTED_DEFAULT === "core"
                ? "; the default is shimmer-host-core"
                : ""),
          )),
    JSON.stringify(pill.log),
  );
  const rules = await evaluate(`
    const m = await import(new URL('common/host-core/load.js', document.baseURI).href);
    const key = m.ENGINE_STORAGE_KEY;
    const saved = localStorage.getItem(key);
    const out = {
      def: m.DEFAULT_ENGINE,
      url: [m.chooseEngine('?engine=sdk'), m.chooseEngine('?engine=core'),
            m.chooseEngine('?engine=host-core')],
      bogusStored: m.chooseEngine('?engine=bogus'),
    };
    localStorage.removeItem(key);
    try {
      out.none = m.chooseEngine('?mock=1');
      out.bogusNone = m.chooseEngine('?engine=bogus');
      /* The engine in the parameter's key, as people type it. */
      out.keyed = [m.chooseEngine('?engine-core'), m.chooseEngine('?mock=1&engine-sdk'),
                   m.chooseEngine('?engine_host-core')];
      out.keyedBogus = m.chooseEngine('?engine-bogus');
      out.keyedToOther = m.urlForEngine('${notDefault}', 'http://h/?engine-${EXPECTED_DEFAULT}&mock=1');
      out.keyedToDefault = m.urlForEngine('${EXPECTED_DEFAULT}', 'http://h/?engine-${notDefault}&mock=1&engine=${notDefault}');
      out.toDefault = m.urlForEngine('${EXPECTED_DEFAULT}', 'http://h/?engine=${notDefault}&mock=1');
      out.toOther = m.urlForEngine('${notDefault}', 'http://h/?mock=1');
      localStorage.setItem(key, '${notDefault}');
      /* The standing choice is the other engine, so the default has to be
         named in the URL, or the page would stay put. */
      out.defaultOverStored = m.urlForEngine('${EXPECTED_DEFAULT}', 'http://h/?mock=1');
    } finally {
      if (saved === null) localStorage.removeItem(key);
      else localStorage.setItem(key, saved);
    }
    return out;
  `);
  check(
    `the default engine is ${EXPECTED_DEFAULT === "core" ? "host-core" : "the web SDK"}; the URL wins, then the standing choice`,
    rules.def === EXPECTED_DEFAULT &&
      rules.none.engine === EXPECTED_DEFAULT &&
      rules.none.from === "default" &&
      rules.url[0].engine === "sdk" &&
      rules.url[1].engine === "core" &&
      rules.url[2].engine === "core" &&
      rules.url.every((c) => c.from === "url") &&
      rules.bogusStored.engine === ENGINE &&
      rules.bogusStored.from === "stored" &&
      rules.bogusStored.ignored === "bogus" &&
      rules.bogusNone.engine === EXPECTED_DEFAULT &&
      rules.bogusNone.ignored === "bogus",
    JSON.stringify(rules),
  );
  check(
    "a link to the default engine drops ?engine, unless a standing choice would override it",
    rules.toDefault === "http://h/?mock=1" &&
      new URL(rules.toOther).searchParams.get("engine") === notDefault &&
      new URL(rules.defaultOverStored).searchParams.get("engine") ===
        EXPECTED_DEFAULT,
    JSON.stringify([rules.toDefault, rules.toOther, rules.defaultOverStored]),
  );
  /* ?engine-core and ?engine-sdk, the spelling people reach for: both pick
     the engine, and a switch link replaces them rather than leaving one
     behind (it used to give ?engine-sdk=&engine=core). */
  check(
    "?engine-core and ?engine-sdk pick the engine too, and a switch link drops them",
    rules.keyed[0].engine === "core" &&
      rules.keyed[0].param === "engine-core" &&
      rules.keyed[1].engine === "sdk" &&
      rules.keyed[2].engine === "core" &&
      rules.keyed.every((c) => c.from === "url") &&
      rules.keyedBogus.from === "default" &&
      rules.keyedBogus.ignored === "engine-bogus" &&
      rules.keyedToOther === `http://h/?mock=1&engine=${notDefault}` &&
      rules.keyedToDefault === "http://h/?mock=1",
    JSON.stringify([
      rules.keyed,
      rules.keyedBogus,
      rules.keyedToOther,
      rules.keyedToDefault,
    ]),
  );
}

/* Where host-core's build isn't on the server, as on a copy of the page
   served without vendor/ (DEV-1647). A script that runs before
   the page answers 404 for vendor/host-core/, so this holds wherever the
   pass runs, CI included, and no real 404 reaches the console check. */
{
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const real = window.fetch;
      window.fetch = function (input, init) {
        const url = String(input && input.url ? input.url : input);
        if (url.includes('/vendor/host-core/'))
          return Promise.resolve(new Response(null, { status: 404 }));
        return real.apply(this, arguments);
      };
    })();`,
  });
  try {
    await goto(`${BASE}?mock=1&engine-core`);
    const missing = await evaluate(`
      /* The log draws its lines on the next frame. */
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 60)));
      const p = document.getElementById('enginePill');
      const m = await import(new URL('vendor/shimmer-web-sdk.esm.js', document.baseURI).href);
      return { engine: window.__engine, text: p.textContent.trim(),
        warn: p.classList.contains('warn'), title: p.title, sdk: m.SDK_VERSION,
        switchHidden: document.getElementById('engineSwitch').hidden,
        said: [...document.querySelectorAll('#log .log-line')].some(l =>
          /shimmer-host-core isn't available here/.test(l.textContent)),
        failed: [...document.querySelectorAll('#log .log-line')].some(l =>
          /did not load/.test(l.textContent)) };
    `);
    /* Nothing to switch to, so the switch is hidden. */
    check(
      "?engine-core where host-core's build isn't on the server: the web SDK runs, the indicator and log say host-core isn't here, not that it failed, and there is no switch",
      missing.engine === "sdk" &&
        missing.text ===
          `Engine: web SDK ${missing.sdk} · host-core not available` &&
        missing.warn &&
        missing.switchHidden &&
        missing.said &&
        !missing.failed,
      JSON.stringify(missing),
    );

    /* On the web SDK, the switch asks the server before going to
       host-core, and stays put with a toast when the build isn't there. */
    await goto(`${BASE}?mock=1&engine=sdk`);
    const asked = await evaluate(`
      const before = location.href;
      document.getElementById('engineSwitch').click();
      for (let i = 0; i < 40 && !document.querySelector('.toast'); i++)
        await new Promise(r => setTimeout(r, 50));
      await new Promise(r => setTimeout(r, 300));
      return { stayed: location.href === before, engine: window.__engine,
        toasts: [...document.querySelectorAll('.toast')].map(t => t.textContent) };
    `);
    check(
      "the switch checks for host-core's build before switching, and stays on the web SDK with a toast when it isn't there",
      asked.stayed &&
        asked.engine === "sdk" &&
        asked.toasts.some((t) => /isn't available here/.test(t)),
      JSON.stringify(asked),
    );
  } finally {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
  await goto(`${BASE}?mock=1`);
}
check(
  "mock button offered under ?mock=1",
  await evaluate(`return !document.getElementById('btnMock').hidden`),
);

// --- 1. connect button order: the two Bluetooth links sit together ---------
const linkOrder = await evaluate(`
  const row = document.getElementById('btnBle').parentElement;
  const kids = [...row.children];
  return {
    ids: kids.filter(n => n.tagName === 'BUTTON').map(n => n.id),
    sepAfterBt: kids[kids.indexOf(document.getElementById('btnBt')) + 1]
      ?.className,
  };
`);
check(
  "connect buttons read BLE, Classic Bluetooth, then the wired link",
  linkOrder.ids.slice(0, 3).join(",") === "btnBle,btnBt,btnUsb" &&
    linkOrder.ids[3] === "btnMock" &&
    linkOrder.sepAfterBt === "link-sep",
  linkOrder.ids.join(" → "),
);

// --- DEV-1520: one connect / disconnect / status design with the Verisense
// console. At rest no connect button outweighs another; once a link is in use
// its button alone is marked, the pill says the state and the link in words,
// and Disconnect is Cancel while a connect is in progress. The controller is
// driven directly with a client whose connect() waits to be told, because the
// mock link connects without going through it and a real one needs a picker.
const linkRest = await evaluate(`
  const ids = ['btnBle', 'btnBt', 'btnUsb'];
  const els = ids.map((id) => document.getElementById(id));
  const pill = document.getElementById('connPill');
  return {
    classes: els.map((b) => b.className),
    primary: els.filter((b) => b.classList.contains('primary')).map((b) => b.id),
    marked: els.filter((b) => b.dataset.linkState).map((b) => b.id),
    disconnectClass: document.getElementById('btnDisconnect').className,
    pill: pill.textContent, pillState: pill.dataset.linkState,
    pillOn: pill.classList.contains('on'), role: pill.getAttribute('role'),
  };
`);
check(
  "at rest every connect button carries the same weight and none is marked",
  linkRest.classes.every((c) => c === "link-btn") &&
    linkRest.primary.length === 0 &&
    linkRest.marked.length === 0 &&
    linkRest.disconnectClass === "" &&
    linkRest.pill === "disconnected" &&
    linkRest.pillState === "disconnected" &&
    !linkRest.pillOn &&
    linkRest.role === "status",
  JSON.stringify(linkRest),
);

const linkCtl = await evaluate(`
  const { createConnectController } = await import('/common/connect-ui.js');
  const mk = (tag, text) => { const e = document.createElement(tag); e.textContent = text ?? ''; return e; };
  const make = (support) => {
    const els = { ble: mk('button', 'Connect BLE'), bt: mk('button', 'Connect Classic Bluetooth'),
      usb: mk('button', 'Connect USB'), disconnect: mk('button', 'Disconnect'), pill: mk('span') };
    const lines = [];
    const events = { connected: [], dropped: 0 };
    const clients = [];
    const fake = () => {
      const c = { onStatus: null, onDisconnect: null, closed: 0,
        device: { gatt: { released: 0, disconnect() { this.released++; } } },
        connect() { return new Promise((res, rej) => { c.finish = res; c.fail = rej; }); },
        async disconnect() { c.closed++; } };
      clients.push(c);
      return c;
    };
    const ctl = createConnectController({
      els, log: (m) => lines.push(String(m)), announceStartup: false,
      sdkNs: { describePlatformSupport: () => support },
      makeClients: { ble: fake, bt: fake, usb: fake },
      onConnected: (label) => events.connected.push(label),
      onDisconnected: () => { events.dropped++; },
    });
    return { els, ctl, lines, events, clients };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const view = (h) => ({
    pill: h.els.pill.textContent, pillState: h.els.pill.dataset.linkState,
    pillOn: h.els.pill.classList.contains('on'), pillWarn: h.els.pill.classList.contains('warn'),
    marks: ['ble', 'bt', 'usb'].map((k) => h.els[k].dataset.linkState ?? null),
    current: ['ble', 'bt', 'usb'].map((k) => h.els[k].getAttribute('aria-current')),
    connectOff: ['ble', 'bt', 'usb'].map((k) => h.els[k].disabled),
    disc: h.els.disconnect.textContent, discOff: h.els.disconnect.disabled,
  });
  const all = { webBluetooth: true, webSerial: true };

  // Connect over Classic Bluetooth, and see it marked while it connects and once up.
  const a = make(all);
  const going = a.ctl.connectVia('rfcomm');
  await tick();
  const connecting = { ...view(a), flag: a.ctl.connecting };
  a.clients[0].finish();
  const ok = await going;
  const connected = { ...view(a), ok, toastLabels: [...a.events.connected] };
  await a.ctl.disconnect();
  const after = view(a);

  // Cancel a BLE connect that never answers.
  const b = make(all);
  const stuck = b.ctl.connectVia('ble');
  await tick();
  const cancelled = await b.ctl.cancelConnect();
  const result = await stuck;
  const cancel = { ...view(b), cancelled, result, flag: b.ctl.connecting,
    released: b.clients[0].device.gatt.released, closed: b.clients[0].closed,
    logged: b.lines.some((l) => /connect over BLE cancelled/.test(l)),
    failLine: b.lines.some((l) => /Connect failed/.test(l)),
    dropped: b.events.dropped, again: await b.ctl.cancelConnect() };

  // An automatic reconnect: "reconnecting" between tries, the link's button
  // marked and Disconnect reading Cancel throughout, even through the page's
  // lock, and no connect toast.
  const c = make(all);
  c.ctl.setLocked('Reconnecting to the sensor — Cancel stops it');
  c.ctl.setReconnecting('BLE', 'ble');
  const waiting = view(c);
  const retry = c.ctl.connectVia('ble');
  await tick();
  const trying = view(c);
  c.clients[0].finish();
  await retry;
  const back = { ...view(c), toasts: c.events.connected.length };
  c.ctl.setReconnecting(null);
  c.ctl.setLocked(null);

  // A browser with no Web Bluetooth: that button stays off, and says why.
  const d = make({ webBluetooth: false, webSerial: true });
  const noBle = { off: d.els.ble.disabled, title: d.els.ble.title,
    btOff: d.els.bt.disabled };

  return { connecting, connected, after, cancel, waiting, trying, back, noBle };
`);
check(
  "a connect in progress marks its own button, reads 'connecting via', and offers Cancel",
  linkCtl.connecting.flag &&
    linkCtl.connecting.pill === "connecting via Classic Bluetooth…" &&
    linkCtl.connecting.pillWarn &&
    !linkCtl.connecting.pillOn &&
    linkCtl.connecting.marks.join() === ",connecting," &&
    linkCtl.connecting.connectOff.every(Boolean) &&
    linkCtl.connecting.disc === "Cancel" &&
    !linkCtl.connecting.discOff,
  JSON.stringify(linkCtl.connecting),
);
check(
  "once connected only the link in use is marked, the pill names it, and the connect is announced",
  linkCtl.connected.ok &&
    linkCtl.connected.pill === "connected via Classic Bluetooth" &&
    linkCtl.connected.pillOn &&
    linkCtl.connected.pillState === "connected" &&
    linkCtl.connected.marks.join() === ",connected," &&
    linkCtl.connected.current.join() === ",true," &&
    linkCtl.connected.disc === "Disconnect" &&
    !linkCtl.connected.discOff &&
    linkCtl.connected.toastLabels.join() === "Classic Bluetooth",
  JSON.stringify(linkCtl.connected),
);
check(
  "after Disconnect no button is marked and the pill reads disconnected",
  linkCtl.after.pill === "disconnected" &&
    linkCtl.after.marks.every((m) => m === null) &&
    linkCtl.after.connectOff.every((off) => !off) &&
    linkCtl.after.discOff,
  JSON.stringify(linkCtl.after),
);
check(
  "Cancel ends a connect that never answers, releases the BLE link, and is not reported as a drop",
  linkCtl.cancel.cancelled &&
    linkCtl.cancel.result === false &&
    !linkCtl.cancel.flag &&
    linkCtl.cancel.released === 1 &&
    linkCtl.cancel.closed >= 1 &&
    linkCtl.cancel.logged &&
    !linkCtl.cancel.failLine &&
    linkCtl.cancel.dropped === 0 &&
    linkCtl.cancel.again === false &&
    linkCtl.cancel.pill === "disconnected" &&
    linkCtl.cancel.marks.every((m) => m === null) &&
    linkCtl.cancel.disc === "Disconnect",
  JSON.stringify(linkCtl.cancel),
);
check(
  "an automatic reconnect reads 'reconnecting via', keeps its link marked and offers Cancel between and during tries, and its connect is not toasted",
  linkCtl.waiting.pill === "reconnecting via BLE…" &&
    linkCtl.waiting.pillWarn &&
    linkCtl.waiting.marks.join() === "connecting,," &&
    linkCtl.waiting.disc === "Cancel" &&
    !linkCtl.waiting.discOff &&
    linkCtl.trying.pill === "reconnecting via BLE…" &&
    linkCtl.trying.marks.join() === "connecting,," &&
    linkCtl.trying.disc === "Cancel" &&
    !linkCtl.trying.discOff &&
    linkCtl.back.pill === "connected via BLE" &&
    linkCtl.back.marks.join() === "connected,," &&
    linkCtl.back.toasts === 0,
  JSON.stringify({ waiting: linkCtl.waiting, trying: linkCtl.trying, back: linkCtl.back }),
);
check(
  "a connect button this browser cannot use stays disabled and its tooltip says why",
  linkCtl.noBle.off && linkCtl.noBle.title.length > 0 && !linkCtl.noBle.btOff,
  JSON.stringify(linkCtl.noBle),
);

// --- 4. the throughput button's new home, before anything is connected ----
const linkIdle = await evaluate(`
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  const btn = document.getElementById('btnLinkTest');
  const wired = new sdk.WiredShimmerClient({ transport: new sdk.LoopbackTransport() });
  const radio = new sdk.Shimmer3RClient({ debug: false });
  return {
    inTestTab: btn.closest('#tabTest') !== null,
    notInLinkCard: btn.closest('.card') !== document.getElementById('btnBle').closest('.card'),
    notInSdPanel: !document.getElementById('sdPanel').contains(btn) &&
      document.querySelector('#sdPanel [data-sd-role="linkTest"]') === null,
    disabled: btn.disabled,
    note: document.getElementById('linkTestNote').textContent,
    pill: document.getElementById('linkSpeedPill').textContent,
    cap: btn.dataset.cap, requires: btn.dataset.requires,
    // Why the button is Bluetooth-only: the dock command set has no
    // data-rate test, so the wired client does not carry the method.
    dockHasTest: typeof wired.runDataRateTest === 'function',
    radioHasTest: typeof radio.runDataRateTest === 'function',
  };
`);
check(
  /* Twice moved: out of the SD panel, then out of the connect column. It is a
     test that takes the link exclusively, which is what the Test tab is for,
     and its result is still read by the SD panel's own estimates. */
  "the throughput button lives in the Test tab, not the SD panel or the connect column",
  linkIdle.inTestTab &&
    linkIdle.notInLinkCard &&
    linkIdle.notInSdPanel &&
    linkIdle.cap === "linkTest" &&
    linkIdle.requires === "idle" &&
    linkIdle.pill === "not measured",
  `data-requires=${linkIdle.requires} data-cap=${linkIdle.cap}`,
);
check(
  /* The note names Bluetooth without promising BLE: the RN42 Shimmer3 fleet has
     no BLE radio at all (see platformSupport.ts in the SDK), so "connect over
     BLE" is advice that cannot be followed on a classic-only sensor. It must
     still give the dock's reason, which is the part a user cannot guess. */
  "disconnected it is refused with a reason, and the dock link genuinely cannot run it",
  linkIdle.disabled &&
    /Connect over Bluetooth/.test(linkIdle.note) &&
    /whichever radio this sensor carries/.test(linkIdle.note) &&
    /no data-rate test/.test(linkIdle.note) &&
    linkIdle.dockHasTest === false &&
    linkIdle.radioHasTest === true,
  linkIdle.note,
);

// --- 2a. the TX/RX filter and the tap that feeds it -----------------------
// The filter selects what is SHOWN; the tap decides what is PRODUCED. Every
// combination that yields an empty log has to say which control to reach for.
const tapNote = await evaluate(`
  const sev = document.getElementById('logSeverity');
  const chk = document.getElementById('chkRawBytes');
  const data = document.getElementById('chkRawData');
  const note = () => document.getElementById('tapNote').textContent;
  const set = (el, v) => { el.value !== undefined && el.type !== 'checkbox'
    ? (el.value = v) : (el.checked = v); el.dispatchEvent(new Event('change')); };
  const out = {};
  out.quietAtRest = note();
  out.dataDisabledAtRest = data.disabled;
  set(sev, 'txrx');
  out.filterNoProducer = note();
  set(chk, true);
  out.dataEnabled = !data.disabled;
  out.producerNoDevice = note();
  set(sev, 'err');
  out.producerHiddenByFilter = note();
  set(sev, 'all');
  out.quietWhenAgreed = note();
  set(chk, false);
  set(sev, 'all');
  out.restored = note() === '' && !chk.checked && !data.checked && data.disabled;
  return out;
`);
check(
  "the TX/RX filter explains itself when the tap that feeds it is off",
  tapNote.quietAtRest === "" &&
    tapNote.dataDisabledAtRest &&
    /Raw TX\/RX logging is off/.test(tapNote.filterNoProducer) &&
    /Log raw TX\/RX bytes/.test(tapNote.filterNoProducer),
  tapNote.filterNoProducer,
);
check(
  "and says the other three things that can leave that filter empty",
  tapNote.dataEnabled &&
    /Nothing is connected yet/.test(tapNote.producerNoDevice) &&
    /this filter hides them/.test(tapNote.producerHiddenByFilter) &&
    tapNote.quietWhenAgreed === "" &&
    tapNote.restored,
  `${tapNote.producerNoDevice} || ${tapNote.producerHiddenByFilter}`,
);

// --- 2b. the BLE transport the page now builds itself ----------------------
// Field for field against the one Shimmer3RClient builds when it is left to
// its own devices — that is the whole risk of taking the job off it.
const bleT = await evaluate(`
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  const { createTransportTap } = await import('/common/transport-tap.js');
  const client = new sdk.Shimmer3RClient({ debug: false });
  const reference = client._makeWebTransport();
  const mine = window.makeBleTransport();
  const tapped = createTransportTap(mine, { log: () => {} });
  const keys = Object.keys(reference).filter(k => k.startsWith('_'));
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return {
    keys,
    differing: keys.filter(k => !same(reference[k], mine[k])),
    service: mine._serviceUUID,
    writeChar: mine._writeCharUUID,
    notifyChar: mine._notifyCharUUID,
    withResponse: mine._defaultWriteWithResponse,
    fromSdkDefaults:
      mine._serviceUUID === sdk.SHIMMER3R_DEFAULTS.SERVICE_UUID &&
      mine._writeCharUUID === sdk.SHIMMER3R_DEFAULTS.CHAR_RX_UUID &&
      mine._notifyCharUUID === sdk.SHIMMER3R_DEFAULTS.CHAR_TX_UUID,
    // The client does \`if (t instanceof WebBluetoothTransport) this.device =
    // t.device\`, so a wrapper that broke instanceof would quietly cost the
    // client its device handle.
    tapKeepsInstanceof: tapped instanceof sdk.WebBluetoothTransport,
    tapForwardsGetters:
      tapped.kind === mine.kind &&
      tapped._serviceUUID === mine._serviceUUID &&
      tapped.capabilities.framed === mine.capabilities.framed &&
      tapped.device === null,
    tapOverridesTwo:
      tapped.write !== mine.write && tapped.onNotify !== mine.onNotify &&
      typeof tapped.tap.setEnabled === 'function',
  };
`);
check(
  "the page's own BLE transport matches the one the client would have built",
  bleT.differing.length === 0 &&
    bleT.keys.length >= 6 &&
    bleT.fromSdkDefaults &&
    bleT.withResponse === true,
  `${bleT.keys.length} fields compared, write-with-response=${bleT.withResponse}`,
);
check(
  "the tap is transparent: instanceof, getters and capabilities all survive it",
  bleT.tapKeepsInstanceof && bleT.tapForwardsGetters && bleT.tapOverridesTwo,
  `instanceof=${bleT.tapKeepsInstanceof} getters=${bleT.tapForwardsGetters}`,
);

check("connect pill after mock connect", (await evaluate(CONNECT)) === "connected via mock");

const ident = await evaluate(`
  const t = id => document.getElementById(id).textContent;
  return { name:t('idName'), mac:t('idMac'), hw:t('idHw'), fw:t('idFw'),
    btModule:t('idBtModule'),
    batt:t('idBatt'), link:t('idLink'), imPill:t('imPill'),
    rate:document.getElementById('ratePill').textContent,
    fields:document.querySelectorAll('#configForm .field').length,
    sensorBoxes:document.querySelectorAll('[data-sensor-bit]').length,
    checked:[...document.querySelectorAll('[data-sensor-bit]')].filter(b=>b.checked).length,
    hexRows:document.querySelectorAll('.hexview-row').length,
    flags:document.querySelectorAll('#statusFlags .flag').length };
`);
check(
  "identity line populated",
  /* The name is the sensor's OWN configured name, out of the configuration
     image, not the advertising name the link reported — that one is the
     fallback and says so when it is used. The hardware line is platform,
     board and SR code rather than the raw hardware id, which told a reader
     nothing that "Shimmer3R" does not. */
  ident.name === "Shimmer_8091" &&
    ident.mac === "000666668091" &&
    ident.hw === "Shimmer3R GSR+ (SR48-3-0)" &&
    ident.fw.includes("LogAndStream"),
  JSON.stringify(ident),
);
check(
  "and the Bluetooth module is named from what the module itself replied",
  /* A Shimmer3R answers with a line the Shimmer firmware composes from the
     CYW20820's version record; a Shimmer3 forwards its RN module's banner.
     Both are parsed, and the version shown is the module's own. */
  ident.btModule === "CYW20820 v1.4.18.18",
  ident.btModule,
);
check(
  "the battery percentage is rounded, not the estimator's raw float",
  /* The SDK returns the polynomial's output, as a library should. A reading
     carrying fifteen decimal places reads as a fault. */
  /^\d+\.\d\d V \((<1|\d{1,3}) %\)( — charger \w+)?$/.test(ident.batt),
  ident.batt,
);
check(
  "form + sensor grid + hex view built",
  ident.fields === 39 + EXG_BLOCK_EXTRA_FIELDS + HC_EXTRA_FIELDS &&
    ident.sensorBoxes === 17 &&
    ident.checked === 3 &&
    ident.hexRows === 24,
  `${ident.fields} fields, ${ident.sensorBoxes} sensor boxes (${ident.checked} on), ${ident.hexRows} hex rows`,
);

// ---- field edit lands on the byte the tooltip names
const edit = await evaluate(`
  const tip = k => (document.querySelector('#configForm .field[data-field-key="'+k+'"] select, #configForm .field[data-field-key="'+k+'"] input')||{}).title;
  const wrap = document.querySelector('#configForm .field[data-field-key="wrAccelRange"]');
  const ctl = wrap.querySelector('select');
  const tooltip = ctl.title;
  const composites = { gyro: tip('gyroRange.lsm6dsv'), press: tip('pressureOversampling.bmp390_581') };
  ctl.value = [...ctl.options].map(o=>o.value).find(v => v !== ctl.value);
  ctl.dispatchEvent(new Event('change', {bubbles:true}));
  await new Promise(r=>setTimeout(r,80));
  return { tooltip, composites, dirty: wrap.classList.contains('dirty'),
    pill: document.getElementById('dirtyPill').textContent,
    changed: [...document.querySelectorAll('.hexview-byte.changed')].map(c=>c.title) };
`);
check(
  "edit marks dirty and changes the byte the in-byte-mask tooltip names",
  edit.dirty &&
    edit.changed[0] === "byte 6 (0x6)" &&
    /* A range change also writes the sensor's own calibration for the new
       range into the WR accel block (bytes 97-117), as the Java driver does;
       nothing else moves. On host-core the library does it; on the web SDK,
       its applyCalibrationRules (DEV-1818). */
    edit.changed.length > 1 &&
    edit.changed.slice(1).every(inBytes(97, 117)) &&
    // in-byte mask: bits 2-3 is 0x0C, not the unshifted 0x03
    edit.tooltip === "byte 6, bits 2-3 (mask 0x0C)" &&
    // each half of a composite is shifted by its OWN shift
    edit.composites.gyro ===
      "byte 8, bits 0-1 (mask 0x03) + byte 130, bit 2 (mask 0x04)" &&
    edit.composites.press ===
      "byte 9, bits 4-5 (mask 0x30) + byte 130, bit 0 (mask 0x01)",
  `${edit.tooltip} -> ${edit.changed.join()} / ${edit.pill} | gyro: ${edit.composites.gyro} | pressure: ${edit.composites.press}`,
);

// ---- rate helper
const rate = await evaluate(`
  const h = document.getElementById('rateHelper');
  h.value = '204.8'; h.dispatchEvent(new Event('change', {bubbles:true}));
  await new Promise(r=>setTimeout(r,80));
  return { pill: document.getElementById('ratePill').textContent,
    divider: document.querySelector('#configForm .field[data-field-key="samplingRate"] input').value,
    changed: [...document.querySelectorAll('.hexview-byte.changed')].map(c=>c.title) };
`);
check(
  "common-rate helper writes the divider",
  rate.pill === "204.8 Hz" &&
    rate.divider === "160" &&
    rate.changed.includes("byte 0 (0x0)"),
  JSON.stringify(rate),
);

// ---- sensor toggle
const sens = await evaluate(`
  const b = [...document.querySelectorAll('[data-sensor-bit]')].find(x => x.closest('label').textContent.includes('Pressure'));
  b.checked = true; b.dispatchEvent(new Event('change', {bubbles:true}));
  await new Promise(r=>setTimeout(r,80));
  return { pill: document.getElementById('dirtyPill').textContent,
    changed: [...document.querySelectorAll('.hexview-byte.changed')].map(c=>c.title) };
`);
check(
  "sensor toggle counts as a change and moves sensors2",
  /* Four changes by now, not three, and five dirty bytes. The pass has edited
     the wide-range accel range (byte 6) and the sampling rate (bytes 0-1),
     and setting 204.8 Hz also DERIVES the shared LSM6DSV accel/gyro rate into
     byte 7 — "derived Gyro/Accel Rate 5 → 7 (enabled at 204.8 Hz)" in the log.
     That derivation arrived with the rate-coverage work and this pin was never
     updated for it. Pressure itself moves byte 5 alone, which a fresh page
     confirms: one change, one byte. */
  /* Five with the WR accel calibration block the range change rewrote, on
     both engines (DEV-1818). On host-core, seven: also the two ExG register
     banks, blank in the mock, which the library fills with the Java driver's
     defaults at the first sensor change (bytes 10-29). */
  sens.pill === (CORE ? "7 changes" : "5 changes") &&
    sens.changed.includes("byte 5 (0x5)") &&
    sens.changed.includes("byte 7 (0x7)") &&
    sens.changed.every(
      (b) =>
        [
          "byte 0 (0x0)",
          "byte 1 (0x1)",
          "byte 5 (0x5)",
          "byte 6 (0x6)",
          "byte 7 (0x7)",
        ].includes(b) ||
        inBytes(97, 117)(b) ||
        (CORE && inBytes(10, 29)(b)),
    ),
  JSON.stringify(sens),
);

// ---- apply: order, confirm text, re-read
const apply = await evaluate(`
  window.mockTransport.writes.length = 0;
  const t0 = performance.now();
  document.getElementById('btnApply').click();
  for (let i = 0; i < 300; i++) {
    await new Promise(r=>setTimeout(r,100));
    if (document.getElementById('dirtyPill').hidden) break;
  }
  const ops = window.mockTransport.writes.map(w => w.bytes[0]);
  const seq = [];
  for (const o of ops) {
    const k = '0x' + o.toString(16).padStart(2,'0');
    if (!seq.length || seq[seq.length-1].op !== k) seq.push({op:k, n:1});
    else seq[seq.length-1].n++;
  }
  return { elapsedMs: Math.round(performance.now()-t0), seq, confirm: window.__confirm,
    /* Each SET_INFOMEM's [length, offset]: [0x8c, len, offLo, offHi, ...]. */
    infomemWrites: window.mockTransport.writes.map(w => w.bytes)
      .filter(b => b[0] === 0x8c).map(b => [b[1], b[2] | (b[3] << 8)]),
    dirtyHidden: document.getElementById('dirtyPill').hidden,
    changedAfter: document.querySelectorAll('.hexview-byte.changed').length,
    row0: [...document.querySelectorAll('.hexview-row')][0].textContent };
`);
const opString = apply.seq
  .map((s) => s.op + (s.n > 1 ? "x" + s.n : ""))
  .join(" ");
// The web SDK: the image goes out as three whole 128-byte SET_INFOMEM pages
// (0x8c x3), on BLE too, from SDK 0.5.25. Released firmware keeps calibration
// only from a chunk starting at 0 or 128, so the 64-byte BLE chunks (x6)
// before it lost the gyro, mag and WR accel calibration (DEV-1562, DEV-1564).
// Then 0x9C, and the live setters for what changed: sensors, the rate, the WR
// accel range.
//
// host-core (DEV-1647): the library writes only the page that changed, here
// page 0 as one 128-byte chunk from offset 0, then reads the configuration
// (0x8e x3), the calibration dump (0x9a x2) and the channel list back, as the
// Java driver's writeConfigBytes does. No live setters follow, and none are
// needed: the firmware's SET_INFOMEM copies into the same storedConfig the
// setters write, and the running rate is read from there (log-and-stream-common
// shimmer_bt_uart.c, shimmer_config.c). Then the page's own 0x9C, inquiry and
// re-read.
check(
  "apply runs the firmware's order",
  ENGINE === "core"
    ? opString === "0x8c 0x8ex3 0x9ax2 0x01 0x9c 0x01 0x8ex3" &&
        JSON.stringify(apply.infomemWrites) === "[[128,0]]"
    : opString === "0x8cx3 0x9c 0x08 0x01 0x05 0x09 0x01 0x8ex3",
  `${opString}; SET_INFOMEM [length, offset] ${JSON.stringify(apply.infomemWrites)}`,
);
/* The confirmation lists the steps that will run, so on host-core it lists
   the library's write and no live setters: four steps, not seven. */
check(
  `apply confirm lists changes and the ${ENGINE === "core" ? 4 : 7} steps`,
  /Sampling Rate: 640 . 160/.test(apply.confirm) &&
    /WR Accel Range/.test(apply.confirm) &&
    /Enabled sensors: 0x0000E0 . 0x0400E0/.test(apply.confirm) &&
    (ENGINE === "core"
      ? /1\. Write the configuration pages that changed/.test(apply.confirm) &&
        !/to the running configuration/.test(apply.confirm) &&
        /4\. Re-read the configuration image/.test(apply.confirm)
      : /7\. Re-read the configuration image/.test(apply.confirm)),
  apply.confirm.split("\n").filter(Boolean).length + " lines",
);
check(
  "apply re-reads and re-baselines",
  apply.dirtyHidden &&
    apply.changedAfter === 0 &&
    apply.row0.startsWith("0000A00001E00004"),
  apply.row0,
);

/* The re-inquire step only where the link has an inquiry (DEV-1780). Neither
   dock client has inquiry(): the dock protocol behind USB-C has no INQUIRY.
   Listing the step anyway made a USB-C Apply call it, report "client.inquiry
   is not a function" after a write that had succeeded, and stop before the
   re-read. The real clients, not stand-ins, so a dock client that gains or
   loses the method shows up here. */
const inquiryPlan = await evaluate(`
  const [m, sdk, dock] = await Promise.all([
    import('/common/shimmer3-config-schema.js'),
    import('/vendor/shimmer-web-sdk.esm.js'),
    import('/common/host-core/dock-client.js'),
  ]);
  const wired = new sdk.WiredShimmerClient({ transport: new sdk.LoopbackTransport() });
  const radio = new sdk.Shimmer3RClient({ debug: false });
  const steps = (caps, mode) =>
    m.buildApplyPlan(['samplingRateHz'], { caps, mode }).steps.map((s) => s.step);
  return {
    dockClients: {
      wired: typeof wired.inquiry,
      hostCore: typeof dock.HostCoreDockClient.prototype.inquiry,
    },
    caps: {
      wiredUsb: m.describeShimmer3Caps(wired, 'usb').inquiry,
      radioBle: m.describeShimmer3Caps(radio, 'ble').inquiry,
      radioRfcomm: m.describeShimmer3Caps(radio, 'rfcomm').inquiry,
      radioUsb: m.describeShimmer3Caps(radio, 'usb').inquiry,
    },
    plans: {
      wiredUsb: steps(m.describeShimmer3Caps(wired, 'usb'), 'usb'),
      radioBle: steps(m.describeShimmer3Caps(radio, 'ble'), 'ble'),
      noCapsUsb: steps(undefined, 'usb'),
      noCapsBle: steps(undefined, 'ble'),
    },
  };
`);
check(
  "the Apply plan re-inquires only on a link with an inquiry, and always re-reads",
  inquiryPlan.dockClients.wired === "undefined" &&
    inquiryPlan.dockClients.hostCore === "undefined" &&
    inquiryPlan.caps.wiredUsb === false &&
    inquiryPlan.caps.radioBle === true &&
    inquiryPlan.caps.radioRfcomm === true &&
    inquiryPlan.caps.radioUsb === false &&
    !inquiryPlan.plans.wiredUsb.includes("inquiry") &&
    !inquiryPlan.plans.noCapsUsb.includes("inquiry") &&
    inquiryPlan.plans.radioBle.slice(-2).join() ===
      "inquiry,readInfoMemBytes" &&
    inquiryPlan.plans.noCapsBle.slice(-2).join() ===
      "inquiry,readInfoMemBytes" &&
    inquiryPlan.plans.wiredUsb.at(-1) === "readInfoMemBytes" &&
    inquiryPlan.plans.noCapsUsb.at(-1) === "readInfoMemBytes",
  JSON.stringify(inquiryPlan),
);

// ===========================================================================
// SD card tab
//
// showDirectoryPicker cannot be driven headlessly (and cannot be driven at
// all without a user gesture), so the destination handle is STUBBED: MEMFS
// below is an in-memory FileSystemDirectoryHandle good enough for the SDK's
// ensureDirectoryPath / getFileHandle / createWritable / getFile calls. The
// bytes it collects are then compared against what the mock served, so the
// transfer itself is verified end to end even though the picker is not.
// ===========================================================================
console.log("\n--- SD card tab ---");

const MEMFS = `
window.__mkfs = (label) => {
  const files = new Map();
  const fileHandle = (path) => ({
    kind: 'file', name: path.slice(path.lastIndexOf('/') + 1),
    async getFile() {
      const b = files.get(path) ?? new Uint8Array(0);
      return { size: b.length, arrayBuffer: async () => b.slice().buffer };
    },
    async createWritable(o) {
      let buf = o && o.keepExistingData
        ? new Uint8Array(files.get(path) ?? [])
        : new Uint8Array(0);
      return {
        async write(c) {
          const d = new Uint8Array(c.data);
          const p = c.position ?? 0;
          if (p + d.length > buf.length) {
            const n = new Uint8Array(p + d.length); n.set(buf); buf = n;
          }
          buf.set(d, p);
        },
        async close() { files.set(path, buf); },
      };
    },
  });
  const dirHandle = (prefix) => ({
    kind: 'directory',
    name: prefix ? prefix.slice(prefix.lastIndexOf('/') + 1) : label,
    async queryPermission() { return 'granted'; },
    async requestPermission() { return 'granted'; },
    async getDirectoryHandle(seg) {
      return dirHandle(prefix ? prefix + '/' + seg : seg);
    },
    async getFileHandle(seg, o) {
      const p = prefix ? prefix + '/' + seg : seg;
      if (!files.has(p)) {
        if (!o || !o.create) throw new DOMException('missing', 'NotFoundError');
        files.set(p, new Uint8Array(0));
      }
      return fileHandle(p);
    },
  });
  return { root: dirHandle(''), files };
};
window.__useFs = async (label) => {
  window.__fs = window.__mkfs(label);
  window.showDirectoryPicker = async () => window.__fs.root;
  return window.sdBrowser.pickDestination();
};
window.__sdRole = (r) => document.querySelector('[data-sd-role="' + r + '"]');
window.__sdStats = () => {
  const out = {};
  for (const s of document.querySelectorAll('#sdPanel [data-sd-stat]'))
    out[s.dataset.sdStat] = s.textContent;
  return out;
};
window.__opCount = (op) =>
  window.mockTransport.writes.filter((w) => w.bytes[0] === op).length;
`;

// ---- the capability key the whole tab hangs off
const sdCaps = await evaluate(`
  const m = await import('/common/shimmer3-config-schema.js');
  const full = { sdListDir(){}, sdReadFileWindow(){} };
  return {
    ble: m.describeShimmer3Caps(full, 'ble').sdTransfer,
    rfcomm: m.describeShimmer3Caps(full, 'rfcomm').sdTransfer,
    usb: m.describeShimmer3Caps(full, 'usb').sdTransfer,
    noMethods: m.describeShimmer3Caps({}, 'ble').sdTransfer,
  };
`);
check(
  "sdTransfer capability is radio-only, so the USB dock link can never offer the tab",
  sdCaps.ble === true &&
    sdCaps.rfcomm === true &&
    sdCaps.usb === false &&
    sdCaps.noMethods === false,
  JSON.stringify(sdCaps),
);

// ---- the tree, the readouts, and that listing actually paged
const sdTree = await evaluate(
  MEMFS +
    `
  window.mockTransport.writes.length = 0;
  document.querySelector('.tabs [data-tab="tabSd"]').click();
  await window.sdBrowser.refresh();
  const rows = [...document.querySelectorAll('[data-sd-role="tree"] > ul > li')].map(li => ({
    path: li.querySelector('label').textContent.trim(),
    meta: li.querySelector(':scope > .sd-size').textContent,
    files: [...li.querySelectorAll('ul > li')].map(f => f.textContent),
  }));
  return { rows, stats: window.__sdStats(),
    listCmds: window.__opCount(0xCC), freeCmds: window.__opCount(0xC8),
    tabDisabled: document.getElementById('tabBtnSd').disabled,
    banner: document.getElementById('sdBanner').textContent,
    card: window.mockTransport.sdCard.files };
`,
);
check(
  "the synthetic card renders as a two-session tree with per-file sizes",
  sdTree.rows.length === 2 &&
    sdTree.rows[0].path === "data/DefaultTrial_5f2c1a90/Shimmer_8091-000" &&
    sdTree.rows[0].meta === "2 file(s), 327.2 KB" &&
    sdTree.rows[0].files.length === 2 &&
    sdTree.rows[0].files[0] === "000286.2 KB" &&
    sdTree.rows[1].files.length === 3,
  sdTree.rows.map((r) => `${r.path} [${r.meta}]`).join(" | "),
);
check(
  "card readouts show free space, capacity, file count and total bytes",
  sdTree.stats.files === "5" &&
    sdTree.stats.bytes === "351.4 KB" &&
    /GB$/.test(sdTree.stats.free) &&
    sdTree.stats.capacity === "29.72 GB" &&
    sdTree.freeCmds === 1,
  JSON.stringify(sdTree.stats),
);
check(
  "listing four directories took five SD_LIST_DIR pages, so paging was followed",
  sdTree.listCmds === 5 && sdTree.tabDisabled === false && sdTree.banner === "",
  `${sdTree.listCmds} list commands`,
);

// ---- download, byte-for-byte against what the mock served
const sdDownload = await evaluate(`
  window.mockTransport.writes.length = 0;
  const picked = await window.__useFs('MemDest');
  const dest = window.__sdRole('dest').textContent;
  const preview = window.__sdRole('preview').textContent;
  /* The element is created "row muted" and repainted per layout, so the class
     it ends up with is worth pinning: assigning the whole string once dropped
     the "row" and with it the line's spacing. (No backticks in here -- this
     comment lives inside the template literal handed to Runtime.evaluate.) */
  const previewClasses = [...window.__sdRole('preview').classList];
  const session = 'data/DefaultTrial_5f2c1a90/Shimmer_8091-001';
  await window.sdBrowser.download([session], { deleteVerified: false });
  const cmp = [...window.__fs.files.keys()].map(hostPath => {
    const cardPath = hostPath.slice(hostPath.indexOf('/data/') + 1);
    const want = window.mockTransport.sdCard.bytes(cardPath);
    const got = window.__fs.files.get(hostPath);
    let mismatchAt = -1;
    if (!want) mismatchAt = -3;
    else if (want.length !== got.length) mismatchAt = -2;
    else for (let i = 0; i < want.length; i++)
      if (want[i] !== got[i]) { mismatchAt = i; break; }
    return { hostPath, cardPath, bytes: got.length, mismatchAt };
  });
  return { picked, dest, preview, previewClasses, cmp,
    progress: window.__sdRole('progress').textContent,
    readCmds: window.__opCount(0xC4),
    cardIntact: window.mockTransport.sdCard.files.length };
`);
const stampRe = /^\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}\.\d{2}$/;
check(
  "a picked destination is reported with the path the layout will produce",
  sdDownload.picked === true &&
    sdDownload.dest === "Saving into: MemDest" &&
    /* The device level is the sensor's MAC, lowercase, because that is where
       Consensys looks — the preview shows the REAL one so that a run about to
       be filed under a Shimmer name instead is noticed here rather than at
       import time. */
    /^Files will be written to MemDest\/\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}\.\d{2}\/000666668091\/data\/…$/.test(
      sdDownload.preview,
    ) &&
    // Keeps its layout classes, and is not wearing the missing-MAC warning.
    sdDownload.previewClasses.includes("row") &&
    !sdDownload.previewClasses.includes("preview-warn"),
  `${sdDownload.dest} — ${sdDownload.preview} [${sdDownload.previewClasses.join(" ")}]`,
);
check(
  "downloading a session writes every file byte-for-byte, in the Consensys Backup layout",
  sdDownload.cmp.length === 3 &&
    sdDownload.cmp.every((f) => f.mismatchAt === -1) &&
    sdDownload.cmp.every(
      (f) =>
        stampRe.test(f.hostPath.split("/")[0]) &&
        f.hostPath.split("/")[1] === "000666668091",
    ) &&
    sdDownload.cmp.map((f) => f.bytes).join() === "17622,6145,931" &&
    sdDownload.progress === "Done" &&
    sdDownload.cardIntact === 5,
  sdDownload.cmp
    .map((f) => `${f.hostPath} ${f.bytes}B ok=${f.mismatchAt === -1}`)
    .join(" | "),
);

// ---- rolling rate and ETA, over a file that spans three read windows
const sdRate = await evaluate(`
  await window.__useFs('RateDest');
  const label = window.__sdRole('progress');
  const seen = [];
  const run = window.sdBrowser.download(
    ['data/DefaultTrial_5f2c1a90/Shimmer_8091-000'], { deleteVerified: false });
  for (let i = 0; i < 300; i++) {
    await new Promise(r => setTimeout(r, 100));
    const t = label.textContent;
    if (t && seen[seen.length - 1] !== t) seen.push(t);
    if (t === 'Done' || /^Failed|^Aborted/.test(t)) break;
  }
  await run;
  const withRate = seen.filter(t => /@ [\\d.]+ KB\\/s, ETA /.test(t));
  const rates = withRate.map(t => Number(/@ ([\\d.]+) KB/.exec(t)[1]));
  const etas = withRate.map(t => /ETA (.+)$/.exec(t)[1]);
  // Same defensiveness as the resume block below: a transfer that wrote
  // nothing must make this check FAIL, not throw out of the whole pass.
  const bigKey = [...window.__fs.files.keys()].find(k => k.endsWith('-000/000'));
  return { seen, withRate, rates, etas, final: label.textContent,
    big: bigKey ? window.__fs.files.get(bigKey).length : 0 };
`);
check(
  "progress reports a rolling throughput and an ETA while a multi-window file transfers",
  sdRate.withRate.length >= 2 &&
    sdRate.rates.every((r) => r > 20 && r < 1000) &&
    sdRate.etas.every((e) => /^\d+m \d{2}s$|^\d+s$/.test(e)) &&
    sdRate.final === "Done" &&
    sdRate.big === 293117,
  `${sdRate.withRate.length} labels with a rate: ${sdRate.rates.join("/")} KB/s, ETA ${sdRate.etas.join("/")}`,
);

// ---- apply and streaming both refused while a transfer holds the link
const sdContend = await evaluate(`
  await window.__useFs('ContendDest');
  const run = window.sdBrowser.download(['data'], { deleteVerified: false });
  // The SDK emits nothing between "enumerate" and the first completed read
  // window, so wait for the download phase rather than guessing a delay.
  const label = window.__sdRole('progress');
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 100));
    if (/^download: /.test(label.textContent)) break;
  }
  const during = {
    apply: document.getElementById('btnApply').disabled,
    read: document.getElementById('btnRead').disabled,
    imWrite: document.getElementById('btnImWrite').disabled,
    streamStart: document.getElementById('btnStreamStart').disabled,
    note: document.getElementById('applyNote').textContent,
    refresh: window.__sdRole('refresh').disabled,
    dlAll: window.__sdRole('downloadAll').disabled,
    abort: window.__sdRole('abort').disabled,
    progress: window.__sdRole('progress').textContent,
    file: window.__sdRole('file').textContent,
    treeRows: document.querySelectorAll('[data-sd-role="tree"] > ul > li').length,
  };
  window.sdBrowser.abort();
  await run;
  await new Promise(r => setTimeout(r, 400));
  const partial = [...window.__fs.files.entries()].map(([k, v]) => [k.slice(k.indexOf('/data/') + 1), v.length]);
  return { during, partial,
    final: window.__sdRole('progress').textContent,
    sawAbortCmd: window.mockTransport.writes.some(w => w.bytes[0] === 0xC7),
    cardIntact: window.mockTransport.sdCard.files.length,
    after: { apply: document.getElementById('btnApply').disabled,
      note: document.getElementById('applyNote').textContent,
      refresh: window.__sdRole('refresh').disabled } };
`);
check(
  "a transfer in flight refuses apply, a configuration read and a stream start, with a reason",
  sdContend.during.apply &&
    sdContend.during.read &&
    sdContend.during.imWrite &&
    sdContend.during.streamStart &&
    /a download and a configuration write cannot share the link/.test(
      sdContend.during.note,
    ),
  sdContend.during.note,
);
check(
  "the panel keeps its tree and its progress while transferring, and only Abort stays live",
  sdContend.during.refresh &&
    sdContend.during.dlAll &&
    !sdContend.during.abort &&
    sdContend.during.treeRows === 2 &&
    /^download: /.test(sdContend.during.progress) &&
    /Shimmer_8091-000\/000 \(/.test(sdContend.during.file),
  `${sdContend.during.progress} — ${sdContend.during.file}`,
);
check(
  "abort stops the transfer mid-file, leaves the part already written, and touches nothing on the card",
  sdContend.final === "Aborted (resumable)" &&
    sdContend.sawAbortCmd &&
    sdContend.cardIntact === 5 &&
    sdContend.partial.length === 1 &&
    sdContend.partial[0][1] > 0 &&
    sdContend.partial[0][1] < 293117,
  `${sdContend.final}; on disk ${sdContend.partial.map((p) => p.join("=")).join()} of 293117`,
);
check(
  "the page is handed back once the transfer stops",
  !sdContend.after.apply &&
    sdContend.after.note === "" &&
    !sdContend.after.refresh,
);

// ---- an aborted download resumes into the same import folder
const sdResume = await evaluate(`
  const partialKey = [...window.__fs.files.keys()].find(k => k.endsWith('-000/000'));
  /* A check whose PREREQUISITE failed must fail, not throw: the abort above
     leaves a part-written file, and when that transfer failed outright there
     is nothing on disk to resume from. Reading \`.length\` off the missing
     entry threw out of \`evaluate\`, which ended the whole pass on the spot
     and took roughly 150 later checks with it — so one flaky area could hide
     every regression after it. */
  if (!partialKey) {
    return { unavailable: 'the aborted transfer left nothing on disk to resume from' };
  }
  const before = window.__fs.files.get(partialKey).length;
  const preview = window.__sdRole('preview').textContent;
  window.mockTransport.writes.length = 0;
  await window.sdBrowser.download(
    ['data/DefaultTrial_5f2c1a90/Shimmer_8091-000'], { deleteVerified: false });
  const keys = [...window.__fs.files.keys()].filter(k => k.endsWith('-000/000'));
  const got = window.__fs.files.get(partialKey);
  const want = window.mockTransport.sdCard.bytes('data/DefaultTrial_5f2c1a90/Shimmer_8091-000/000');
  let mismatchAt = -1;
  if (!want) mismatchAt = -3;
  else if (want.length !== got.length) mismatchAt = -2;
  else for (let i = 0; i < want.length; i++)
    if (want[i] !== got[i]) { mismatchAt = i; break; }
  const first = window.mockTransport.writes.find(w => w.bytes[0] === 0xC4);
  return { before, copies: keys.length, size: got.length, mismatchAt,
    stampReused: preview.includes(partialKey.split('/')[0]),
    previewAfter: window.__sdRole('preview').textContent,
    firstOffset: first ? new DataView(new Uint8Array(first.bytes).buffer).getUint32(1, true) : null };
`);
check(
  "re-running after an abort resumes into the same import folder, from the bytes on disk",
  !sdResume.unavailable &&
    sdResume.before > 0 &&
    sdResume.stampReused &&
    sdResume.copies === 1 &&
    sdResume.firstOffset === sdResume.before &&
    sdResume.size === 293117 &&
    sdResume.mismatchAt === -1,
  sdResume.unavailable ??
    `resumed at offset ${sdResume.firstOffset} (${sdResume.before} B on disk) → ${sdResume.size} B` +
      `, mismatchAt ${sdResume.mismatchAt}, ${sdResume.copies} copy on disk`,
);

// ---- delete only what was downloaded AND verified
const sdDelete = await evaluate(`
  await window.__useFs('DelDest');
  window.mockTransport.writes.length = 0;
  const before = window.mockTransport.sdCard.files.map(f => f.path);
  await window.sdBrowser.download(
    ['data/DefaultTrial_5f2c1a90/Shimmer_8091-001'], { deleteVerified: true });
  return { before, after: window.mockTransport.sdCard.files.map(f => f.path),
    dirs: window.mockTransport.sdCard.dirs,
    deleteCmds: window.__opCount(0xCA),
    confirm: window.__confirm,
    stats: window.__sdStats(),
    logs: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /deleted from card/.test(l)) };
`);
check(
  "delete-after-verified names the scope before deleting",
  /3 file\(s\), 24\.1 KB/.test(sdDelete.confirm) &&
    /1 session folder\(s\)/.test(sdDelete.confirm),
  sdDelete.confirm.split("\n").filter(Boolean).slice(2, 5).join(" / "),
);
check(
  "only the three verified files leave the card; the other session is untouched",
  sdDelete.before.length === 5 &&
    sdDelete.after.length === 2 &&
    sdDelete.after.every((p) => p.includes("-000/")) &&
    sdDelete.deleteCmds === 3 &&
    sdDelete.logs.length === 3 &&
    sdDelete.stats.files === "2",
  `${sdDelete.before.length} → ${sdDelete.after.length} files, ${sdDelete.deleteCmds} SD_DELETE commands`,
);

// ---- the throughput test
const sdLink = await evaluate(`
  await window.sdBrowser.measureLinkSpeed(1200);
  // The event log flushes on an animation frame, so the last lines are not
  // in the DOM the instant the call returns.
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 60)));
  return { link: window.__sdStats().link,
    on: window.mockTransport.writes.some(w => w.bytes[0] === 0xA4 && w.bytes[1] === 1),
    off: window.mockTransport.writes.some(w => w.bytes[0] === 0xA4 && w.bytes[1] === 0),
    guide: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /raw throughput: |as a guide|currently on this card/.test(l)) };
`);
const linkKBps = Number(/^([\d.]+) KB\/s$/.exec(sdLink.link)?.[1]);
check(
  "the throughput test runs the firmware data-rate test and reports a plausible rate",
  sdLink.on &&
    sdLink.off &&
    linkKBps > 100 &&
    linkKBps < 300 &&
    sdLink.guide.length === 3 &&
    /1 MB ≈ \d+s, 5 MB ≈ /.test(sdLink.guide[1]),
  `${sdLink.link} — ${sdLink.guide[1]?.slice(-72) ?? "no guide line"}`,
);

// ---- 4. and the button that starts it now lives in the Test tab
const linkBtn = await evaluate(`
  const btn = document.getElementById('btnLinkTest');
  const pill = document.getElementById('linkSpeedPill');
  document.getElementById('tabBtnTest').click();
  await new Promise(r => setTimeout(r, 200));
  const before = { inTestTab: btn.closest('#tabTest') !== null,
    disabled: btn.disabled, note: document.getElementById('linkTestNote').textContent,
    title: btn.title };
  btn.click();
  await new Promise(r => setTimeout(r, 1200));
  const during = { pill: pill.textContent, disabled: btn.disabled,
    applyNote: document.getElementById('applyNote').textContent,
    note: document.getElementById('linkTestNote').textContent };
  for (let i = 0; i < 100 && document.getElementById('btnLinkTest').disabled; i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 60)));
  return { before, during, after: pill.textContent,
    stat: window.__sdStats().link,
    noteAfter: document.getElementById('linkTestNote').textContent };
`);
check(
  "the throughput button works from the Test tab and reports beside itself",
  linkBtn.before.inTestTab &&
    !linkBtn.before.disabled &&
    linkBtn.before.note === "" &&
    /measures the pipe itself/.test(linkBtn.before.title) &&
    /KB\/s/.test(linkBtn.after) &&
    linkBtn.after === linkBtn.stat &&
    linkBtn.noteAfter === "",
  `pill ${linkBtn.after}, card stat ${linkBtn.stat}`,
);
check(
  "and while it runs it names itself as the thing holding the link",
  linkBtn.during.disabled &&
    /^(measuring…|[\d.]+ KB\/s …)$/.test(linkBtn.during.pill) &&
    /throughput test/.test(linkBtn.during.applyNote) &&
    /Measuring/.test(linkBtn.during.note),
  `${linkBtn.during.pill} | ${linkBtn.during.applyNote}`,
);

// ---- stream, stats, plot, apply refused while streaming
const stream = await evaluate(`
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  await new Promise(r=>setTimeout(r,4000));
  const charts = [...document.querySelectorAll('.plot-panel canvas')].map(c => {
    const ch = Chart.getChart(c);
    return { title: ch.options.plugins.title.text, traces: ch.data.datasets.map(d=>d.label),
      points: ch.data.datasets.map(d=>d.data.length) };
  });
  const axisTitles = {};
  for (const c of document.querySelectorAll('.plot-panel canvas')) {
    const ch = Chart.getChart(c);
    axisTitles[ch.options.plugins.title.text] =
      ch.options.scales.y.title?.display ? ch.options.scales.y.title.text : '';
  }
  const cells = {};
  for (const d of document.querySelectorAll('#stats > div'))
    cells[d.querySelector('.stat-label').textContent] = d.querySelector('.stat-value').textContent;
  // 5. Plots keep the whole page width with the log drawer collapsed — the
  // reason the log is a bottom drawer and not a right-hand rail. Scrolled to
  // the very foot of the page, the last one still clears the drawer, which is
  // what "never permanently covers content" means.
  const plotBox = document.querySelector('.plot-panel').getBoundingClientRect();
  const pageBox = document.querySelector('.page').getBoundingClientRect();
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise(r => requestAnimationFrame(r));
  const panels = document.querySelectorAll('.plot-panel');
  return { charts, cells, axisTitles, statsEngine: window.__statsEngine?.(),
    drawerOpen: document.documentElement.dataset.logOpen,
    plotWidth: plotBox.width, pageWidth: pageBox.width,
    scrolledTo: window.scrollY,
    plotBottomClear: panels[panels.length - 1].getBoundingClientRect().bottom <=
      document.getElementById('logDrawer').getBoundingClientRect().top + 1,
    applyDisabled: document.getElementById('btnApply').disabled,
    applyNote: document.getElementById('applyNote').textContent,
    btStop: !document.getElementById('btnStreamStop').disabled,
    sdStop: !document.getElementById('btnSdStop').disabled,
    recStart: !document.getElementById('btnRecStart').disabled };
`);
check(
  "plots keep the full page width with the drawer collapsed, and clear of it",
  stream.drawerOpen === "false" &&
    stream.plotWidth > stream.pageWidth - 26 &&
    stream.plotBottomClear,
  `plot ${Math.round(stream.plotWidth)}px inside a ${Math.round(stream.pageWidth)}px page; ` +
    `scrolled to ${Math.round(stream.scrolledTo)}px, last panel clear=${stream.plotBottomClear}`,
);
check(
  "stream draws one panel per sensor group with points",
  /* Five, not three: pressure and temperature reach the plot now that the SDK
     decodes them and `plot.js` gives each its own panel. They are separate
     panels on purpose — kPa and °C share no axis with each other, let alone
     with an accelerometer. */
  stream.charts.length === 5 &&
    stream.charts.every((c) => c.points.every((p) => p > 50)),
  stream.charts.map((c) => `${c.title}: ${c.points.join("/")} pts`).join(", "),
);
check(
  "and each panel's y axis is titled with the unit its traces share",
  /* The axis title is the unit of the RESOLVED kind, so it follows the
     Raw/Calibrated selector rather than being fixed at schema time. A panel
     whose traces disagree on a unit gets no title, which is why pressure and
     temperature cannot be one panel. */
  stream.axisTitles["Low-noise accelerometer"] === "m/s²" &&
    stream.axisTitles["Gyroscope"] === "deg/s" &&
    stream.axisTitles["Pressure"] === "kPa" &&
    stream.axisTitles["Temperature"] === "°C",
  JSON.stringify(stream.axisTitles),
);
check(
  "stats strip reads a sane rate and 0% loss",
  stream.cells.Rate === "204.8 Hz" &&
    stream.cells.Expected === "204.8 Hz" &&
    stream.cells.Loss === "0.0 %",
  JSON.stringify(stream.cells),
);
check(
  "and its CRC and Received cells come from the engine streaming",
  /* DEV-1803. CRC: "off" without a link CRC, "ok" with one and no failures;
     on the host-core engine the count is the library's own, since it drops a
     failed packet before the page sees it. Received is the library's packet
     reception rate, which the web SDK has no figure for. */
  stream.statsEngine === (CORE ? "host-core" : "sdk") &&
    stream.cells.CRC === (CRC_MODE === "0" ? "off" : "ok") &&
    (CORE
      ? /^(99|100)\.\d %$/.test(stream.cells.Received)
      : stream.cells.Received === "–"),
  `${stream.statsEngine}: ${JSON.stringify(stream.cells)}`,
);
check(
  "apply refused while streaming, with a reason",
  stream.applyDisabled &&
    /NACKs configuration commands while sensing/.test(stream.applyNote),
  stream.applyNote,
);
check(
  "only the Bluetooth stop button is live while streaming without SD",
  stream.btStop && !stream.sdStop,
);

// ---- the layout toggle (DEV-1669): a multi-trace panel's traces on one
// shared y-axis, or a lane each on its own, from an icon at its top right
const SHARED_AXIS = "Show all signals on one shared y-axis";
const OWN_AXIS = "Show each signal on its own y-axis";
const layout = await evaluate(`
  const info = (p) => {
    const ch = Chart.getChart(p.querySelector('canvas'));
    const b = p.querySelector('.plot-layout-toggle');
    return { title: ch.options.plugins.title.text, traces: ch.data.datasets.length,
      toggle: b ? { title: b.title, name: b.getAttribute('aria-label'),
                    icon: !!b.querySelector('svg') } : null,
      axes: ch.data.datasets.map((d) => d.yAxisID ?? 'y'),
      tops: ch.data.datasets.map((d) => Math.round(ch.scales[d.yAxisID ?? 'y'].top)),
      ranges: ch.data.datasets.map((d) => {
        const s = ch.options.scales[d.yAxisID ?? 'y'];
        return Number.isFinite(s.min) && Number.isFinite(s.max) && s.max > s.min;
      }),
      stacked: !!ch.options.scales.y.stack,
      height: Math.round(p.getBoundingClientRect().height) };
  };
  const panels = [...document.querySelectorAll('.plot-panel')];
  const before = panels.map(info);
  const accel = panels.find((p) => info(p).title === 'Low-noise accelerometer');
  const click = async () => {
    accel.querySelector('.plot-layout-toggle').click();
    await new Promise(r => setTimeout(r, 400));
  };
  await click();
  const split = info(accel);
  const stored = localStorage.getItem('shimmerCapture.plotLayout');
  await click();
  return { before, split, stored, back: info(accel),
    storedBack: localStorage.getItem('shimmerCapture.plotLayout') };
`);
{
  const accelBefore = layout.before.find(
    (p) => p.title === "Low-noise accelerometer",
  );
  check(
    "every panel with more than one trace has a layout toggle saying what it does, and no other (DEV-1669)",
    layout.before.every((p) => p.traces > 1 === !!p.toggle) &&
      layout.before
        .filter((p) => p.toggle)
        .every(
          (p) =>
            p.toggle.title === OWN_AXIS &&
            p.toggle.name === OWN_AXIS &&
            p.toggle.icon,
        ) &&
      !!accelBefore?.toggle,
    layout.before
      .map((p) => `${p.title}: ${p.traces}, ${p.toggle?.title ?? "no toggle"}`)
      .join("; "),
  );
  check(
    "a click gives each trace a lane and a y-axis of its own, top to bottom in legend order (DEV-1669)",
    layout.split.stacked &&
      new Set(layout.split.axes).size === layout.split.traces &&
      layout.split.tops.every((t, i, a) => i === 0 || t > a[i - 1]) &&
      layout.split.ranges.every(Boolean) &&
      layout.split.height > accelBefore.height &&
      layout.split.toggle.title === SHARED_AXIS &&
      layout.split.toggle.name === SHARED_AXIS &&
      JSON.parse(layout.stored ?? "{}").LN_ACCEL === "split",
    JSON.stringify({ split: layout.split, stored: layout.stored }),
  );
  check(
    "and a second click puts them back on one shared axis, remembered too (DEV-1669)",
    !layout.back.stacked &&
      layout.back.axes.every((a) => a === "y") &&
      layout.back.height === accelBefore.height &&
      layout.back.toggle.title === OWN_AXIS &&
      JSON.parse(layout.storedBack ?? "{}").LN_ACCEL === "overlay",
    JSON.stringify({ back: layout.back, stored: layout.storedBack }),
  );
}

// ---- the SD tab is refused while the sensor is sensing
const sdWhileStreaming = await evaluate(`
  return { tabDisabled: document.getElementById('tabBtnSd').disabled,
    tabTitle: document.getElementById('tabBtnSd').title,
    banner: document.getElementById('sdBanner').textContent,
    refresh: window.__sdRole('refresh').disabled,
    dlAll: window.__sdRole('downloadAll').disabled,
    // 4. The link test is no longer a card control at all.
    linkTestRoleGone: window.__sdRole('linkTest') === null,
    linkTest: document.getElementById('btnLinkTest').disabled,
    linkTestNote: document.getElementById('linkTestNote').textContent,
    linkTestTitle: document.getElementById('btnLinkTest').title,
    treeRows: document.querySelectorAll('[data-sd-role="tree"] > ul > li').length,
    stats: window.__sdStats() };
`);
check(
  "the SD tab is closed off while the sensor is sensing, with the reason on it",
  sdWhileStreaming.tabDisabled &&
    /refuses every SD command while it is/.test(sdWhileStreaming.banner) &&
    sdWhileStreaming.banner === sdWhileStreaming.tabTitle &&
    sdWhileStreaming.refresh &&
    sdWhileStreaming.dlAll &&
    sdWhileStreaming.treeRows === 0 &&
    sdWhileStreaming.stats.files === "–",
  sdWhileStreaming.banner.slice(0, 80) + "…",
);
check(
  "the throughput test is refused while streaming, and says why rather than just greying",
  sdWhileStreaming.linkTestRoleGone &&
    sdWhileStreaming.linkTest &&
    /deliberately saturates the link/.test(sdWhileStreaming.linkTestNote) &&
    /Stop the stream first/.test(sdWhileStreaming.linkTestNote) &&
    sdWhileStreaming.linkTestTitle === sdWhileStreaming.linkTestNote,
  sdWhileStreaming.linkTestNote.slice(0, 80) + "…",
);

// ---- record, then a dropped link mid-stream
const rec = await evaluate(`
  document.getElementById('btnRecStart').click();
  await new Promise(r=>setTimeout(r,3000));
  const mid = { pill: document.getElementById('recPill').textContent,
    rows: document.getElementById('recRows').textContent,
    engine: window.__recordingEngine };
  window.mockTransport.emitDisconnect(new Error('cable yanked (mock)'));
  /* Wait for the page to have SETTLED, rather than for a length of time. The
     drop unwinds several things — the stream stops, the recorder closes its
     file, the identity clears, the connect buttons come back — and a fixed
     1.5 s was enough on a developer's laptop and not on a loaded CI runner,
     where this failed while the behaviour was perfectly correct. The last
     thing to land is the recording pill, because closing the file is async. */
  for (let i = 0; i < 120; i++) {
    await new Promise(r => setTimeout(r, 50));
    if (document.getElementById('connPill').textContent === 'disconnected'
        && document.getElementById('recPill').textContent === 'not recording'
        && window.__blobs.length) break;
  }
  const after = { connPill: document.getElementById('connPill').textContent,
    recPill: document.getElementById('recPill').textContent,
    rows: document.getElementById('recRows').textContent,
    bytes: document.getElementById('recBytes').textContent,
    idName: document.getElementById('idName').textContent,
    bleEnabled: !document.getElementById('btnBle').disabled,
    /* Whether this BROWSER has Web Bluetooth at all. The BLE button is gated
       on the capability as well as on the connection, and capability is a
       floor the connected-state cannot lift — so on a browser without it the
       button correctly stays disabled after a drop, and an assertion that it
       comes back is asserting something about the host rather than about the
       page. Headless Chrome on Linux has no Web Bluetooth; the same Chrome on
       Windows does, which is why this passed locally and failed in CI. */
    bleSupported: !!navigator.bluetooth,
    stopDisabled: document.getElementById('btnStreamStop').disabled,
    streamTabEnabled: !document.getElementById('tabBtnStream').disabled,
    toasts: [...document.querySelectorAll('.toast')].map(t=>t.textContent) };
  let csv = null;
  if (window.__blobs.length) {
    const txt = await window.__blobs[window.__blobs.length-1].text();
    const lines = txt.split(/\\r?\\n/).filter(Boolean);
    csv = { header: lines[0], units: lines[1], cols: lines[0].split(',').length,
      dataRows: lines.length - 2, lastCols: lines[lines.length-1].split(',').length };
  }
  return { mid, after, csv, blobs: window.__blobs.length };
`);
check(
  "the recording is laid out by the engine streaming",
  /* DEV-1803: shimmer-host-core's own recording layout on its engine, the web
     SDK's ObjectCluster columns on the web SDK's. recording-parity.mjs holds
     the two files to each other. */
  rec.mid.engine === ENGINE,
  `laid out by ${rec.mid.engine}`,
);
check(
  "recording accepts rows while streaming",
  Number(rec.mid.rows.replace(/,/g, "")) > 100 && rec.mid.pill === "recording",
  JSON.stringify(rec.mid),
);
check(
  "dropped link finishes the recording and keeps the CSV",
  rec.blobs === 1 &&
    rec.csv &&
    rec.csv.dataRows > 100 &&
    rec.csv.cols === rec.csv.lastCols,
  `${rec.csv?.dataRows} rows, ${rec.csv?.cols} columns, reported ${rec.after.rows} / ${rec.after.bytes}`,
);
check(
  "CSV header matches the stream columns",
  /* Three time columns, and they are three different numbers: the host's
     arrival time, the sensor's raw tick counter (which restarts every 512 s),
     and the unwrapped milliseconds those ticks amount to. `Timestamp_Unix_CAL`
     is the name Consensys writes for the wall clock, so a file from this page
     and one from Consensys can be compared column for column. */
  rec.csv.header.startsWith(
    "HostTime_ms,TIMESTAMP,TIMESTAMP_CAL,Timestamp_Unix_CAL,",
  ) &&
    rec.csv.units.startsWith("ms,ticks,ms,ms,") &&
    /,LN_ACCEL_X_RAW,/.test(rec.csv.header) &&
    /,LN_ACCEL_X_CAL,/.test(rec.csv.header),
  rec.csv.header.slice(0, 110) + "…",
);
check(
  "and a raw column's unit is 'no_units', not an empty cell",
  /* An empty cell reads as "the unit was not recorded"; `no_units` says there
     is no unit. Java draws the same distinction with the same word. */
  rec.csv.units.split(",")[
    rec.csv.header.split(",").indexOf("LN_ACCEL_X_RAW")
  ] === "no_units",
  rec.csv.units.slice(0, 110) + "…",
);
check(
  "row count matches what the page reported",
  String(rec.csv.dataRows) === rec.after.rows.replace(/,/g, ""),
  `csv ${rec.csv.dataRows} vs page ${rec.after.rows}`,
);
check(
  "UI recovers after the drop",
  rec.after.connPill === "disconnected" &&
    rec.after.recPill === "not recording" &&
    rec.after.idName === "–" &&
    // Live again if and only if this browser can do BLE at all.
    rec.after.bleEnabled === rec.after.bleSupported &&
    rec.after.stopDisabled &&
    rec.after.streamTabEnabled,
  /* Every field, not just the toasts. Six things have to be true here and the
     detail used to name none of them, so a failure said only that something
     about the recovery was wrong — which is no use at all when it fails on a
     machine you cannot attach a debugger to. */
  JSON.stringify(rec.after),
);

// ===========================================================================
/* An Apply over the USB-C link (DEV-1780). The mock, run as that link: the
   page takes it as a USB connection and its client has no inquiry(), as
   neither dock client has. Before the fix the plan still listed "Re-inquire
   the channel list", so the run called client.inquiry(), reported the write
   that had succeeded as failed ("Apply stopped at step …") and never reached
   the re-read: the form kept "1 change" until "Read from device". */
console.log("\n--- USB-C link: Apply re-reads without an inquiry ---");
await goto(`${BASE}?mock=1&link=usb`);
check(
  "connect the mock as the USB-C link",
  (await evaluate(CONNECT)) === "connected via mock",
);
const usbApply = await evaluate(`
  const toasts = [];
  const seen = new MutationObserver((records) => {
    for (const r of records)
      for (const n of r.addedNodes)
        if (n.classList?.contains('toast')) toasts.push(n.textContent);
  });
  seen.observe(document.body, { childList: true, subtree: true });
  const linkState = {
    link: document.getElementById('idLink').textContent,
    streamTabOff: document.getElementById('tabBtnStream').disabled,
    inquiry: typeof window.mockClient.inquiry,
    recName: document.getElementById('recName').textContent,
  };
  const h = document.getElementById('rateHelper');
  h.value = '204.8'; h.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  const pillBefore = document.getElementById('dirtyPill').textContent;
  const logFrom = document.querySelectorAll('#log .log-line').length;
  window.mockTransport.writes.length = 0;
  document.getElementById('btnApply').click();
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (document.getElementById('dirtyPill').hidden) break;
  }
  await new Promise((r) => setTimeout(r, 200));
  seen.disconnect();
  const ops = window.mockTransport.writes.map((w) => w.bytes[0]);
  return {
    ...linkState, pillBefore, toasts,
    confirm: window.__confirm ?? '',
    lines: [...document.querySelectorAll('#log .log-line')].slice(logFrom).map((l) => l.textContent),
    lastOps: ops.slice(-3).map((o) => '0x' + o.toString(16)).join(' '),
    dirtyHidden: document.getElementById('dirtyPill').hidden,
    changedAfter: document.querySelectorAll('.hexview-byte.changed').length,
  };
`);
check(
  "the page runs the mock as the USB-C link, with no inquiry on its client",
  /USB-C/.test(usbApply.link) &&
    usbApply.streamTabOff === true &&
    usbApply.inquiry === "undefined",
  `link "${usbApply.link}", stream tab off ${usbApply.streamTabOff}, inquiry ${usbApply.inquiry}`,
);
check(
  "a Shimmer3R's files are still named Shimmer3R_<mac>_… (DEV-1780)",
  /^Shimmer3R_8091_\d{8}_\d{6}\.csv$/.test(usbApply.recName),
  usbApply.recName,
);
{
  const stepLines = usbApply.confirm
    .split("\n")
    .filter((l) => /^\s+\d+\. /.test(l));
  check(
    "a USB-C Apply's confirmation lists no re-inquire step and ends with the re-read",
    /^\d+ changes?$/.test(usbApply.pillBefore) &&
      !/Re-inquire/.test(usbApply.confirm) &&
      stepLines.length > 0 &&
      /Re-read the configuration image/.test(stepLines.at(-1)),
    stepLines.map((l) => l.trim()).join(" | "),
  );
}
check(
  "a USB-C Apply runs to the end: re-read, re-baselined, 0 changes, no failure",
  usbApply.dirtyHidden &&
    usbApply.changedAfter === 0 &&
    usbApply.lastOps === "0x8e 0x8e 0x8e" &&
    usbApply.toasts.some((t) => /Configuration applied/.test(t)) &&
    !usbApply.toasts.some((t) => /Apply stopped/.test(t)) &&
    !usbApply.lines.some((l) =>
      /inquiry is not a function|inquire the channel list failed/.test(l),
    ) &&
    usbApply.lines.some((l) =>
      /apply step \d+\/\d+: Re-read the configuration image/.test(l),
    ),
  JSON.stringify({
    lastOps: usbApply.lastOps,
    dirtyHidden: usbApply.dirtyHidden,
    changedAfter: usbApply.changedAfter,
    toasts: usbApply.toasts,
    steps: usbApply.lines.filter((l) => /apply step|inquir/i.test(l)),
  }),
);

// ===========================================================================
console.log("\n--- unframed (Classic-Bluetooth-like, 3-byte dribble) ---");
await goto(`${BASE}?mock=1&framed=0&rate=102.4`);
check(
  "connect over the unframed transport",
  (await evaluate(CONNECT)) === "connected via mock",
);
const un = await evaluate(`
  const t = id => document.getElementById(id).textContent;
  return { name:t('idName'), mac:t('idMac'), fw:t('idFw'), link:t('idLink'),
    hw:t('idHw'), btModule:t('idBtModule'),
    imPill:t('imPill'), rate:document.getElementById('ratePill').textContent,
    fields:document.querySelectorAll('#configForm .field').length };
`);
check(
  "unframed link reads identity and the whole image",
  /* The configured name, not the link's: a serial link reports no device name
     at all, which is why this row read "(name not reported)" on every
     classic-Bluetooth and USB connection. The two identity reads added
     alongside it also have to survive the unframer here — over BLE a
     notification is already one whole message, which would hide a response
     the length table does not know how to end. */
  un.name === "Shimmer_8091" &&
    un.hw === "Shimmer3R GSR+ (SR48-3-0)" &&
    un.btModule === "CYW20820 v1.4.18.18" &&
    un.mac === "000666668091" &&
    un.imPill === "384 bytes read" &&
    un.rate === "102.4 Hz" &&
    un.fields === 39 + EXG_BLOCK_EXTRA_FIELDS + HC_EXTRA_FIELDS,
  JSON.stringify(un),
);

// ---- InfoMem save -> mutate -> load round trip
const round = await evaluate(`
  document.getElementById('btnImSave').click();
  await new Promise(r=>setTimeout(r,250));
  const saved = new Uint8Array(await window.__blobs[0].arrayBuffer());
  const wr = document.querySelector('#configForm .field[data-field-key="wrAccelRange"] select');
  wr.value = [...wr.options].map(o=>o.value).find(v => v !== wr.value);
  wr.dispatchEvent(new Event('change', {bubbles:true}));
  await new Promise(r=>setTimeout(r,80));
  const mutated = { pill: document.getElementById('dirtyPill').textContent,
    changed: document.querySelectorAll('.hexview-byte.changed').length,
    bytes: [...document.querySelectorAll('.hexview-byte.changed')].map(c => c.title) };
  const dt = new DataTransfer();
  dt.items.add(new File([saved], 'roundtrip.bin', {type:'application/octet-stream'}));
  const input = document.getElementById('imFile');
  input.files = dt.files;
  input.dispatchEvent(new Event('change', {bubbles:true}));
  await new Promise(r=>setTimeout(r,300));
  return { savedBytes: saved.length, mutated,
    loaded: { pill: document.getElementById('dirtyPill').textContent,
      hidden: document.getElementById('dirtyPill').hidden,
      changed: document.querySelectorAll('.hexview-byte.changed').length,
      banner: document.getElementById('imBanner').textContent } };
`);
check(
  "InfoMem hex view round-trips a Save then Load",
  round.savedBytes === 384 &&
    /* The range edit also rewrites the WR accel calibration block (bytes
       97-117) with the new range's, on both engines (DEV-1818). */
    round.mutated.bytes[0] === "byte 6 (0x6)" &&
    round.mutated.bytes.length > 1 &&
    round.mutated.bytes.slice(1).every(inBytes(97, 117)) &&
    round.loaded.changed === 0 &&
    round.loaded.hidden &&
    /0 of 384 bytes differ/.test(round.loaded.banner),
  `saved ${round.savedBytes} B, after edit ${round.mutated.changed} changed byte, after load ${round.loaded.changed}`,
);

// ---- a card download over the byte-stream link: the SD frames have to
//      survive the SDK's re-framing, arriving 3 bytes at a time
const sdUnframed = await evaluate(
  MEMFS +
    `
  window.mockTransport.writes.length = 0;
  document.querySelector('.tabs [data-tab="tabSd"]').click();
  await window.sdBrowser.refresh();
  await window.__useFs('UnframedDest');
  await window.sdBrowser.download(
    ['data/DefaultTrial_5f2c1a90/Shimmer_8091-001'], { deleteVerified: false });
  const cmp = [...window.__fs.files.keys()].map(hostPath => {
    const cardPath = hostPath.slice(hostPath.indexOf('/data/') + 1);
    const want = window.mockTransport.sdCard.bytes(cardPath);
    const got = window.__fs.files.get(hostPath);
    let mismatchAt = -1;
    if (!want) mismatchAt = -3;
    else if (want.length !== got.length) mismatchAt = -2;
    else for (let i = 0; i < want.length; i++)
      if (want[i] !== got[i]) { mismatchAt = i; break; }
    return { cardPath, bytes: got.length, mismatchAt };
  });
  return { cmp, stats: window.__sdStats(),
    rows: document.querySelectorAll('[data-sd-role="tree"] > ul > li').length,
    progress: window.__sdRole('progress').textContent };
`,
);
check(
  "the card downloads intact over the unframed link too, 3 bytes at a time",
  sdUnframed.rows === 2 &&
    sdUnframed.stats.bytes === "351.4 KB" &&
    sdUnframed.cmp.length === 3 &&
    sdUnframed.cmp.every((f) => f.mismatchAt === -1) &&
    sdUnframed.cmp.map((f) => f.bytes).join() === "17622,6145,931" &&
    sdUnframed.progress === "Done",
  sdUnframed.cmp
    .map(
      (f) =>
        `${f.cardPath.split("/").pop()} ${f.bytes}B ok=${f.mismatchAt === -1}`,
    )
    .join(" | "),
);

// ---- streaming and SD logging on the unframed link
const sd = await evaluate(`
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnSdStart').click();
  await new Promise(r=>setTimeout(r,3000));
  const cells = {};
  for (const d of document.querySelectorAll('#stats > div'))
    cells[d.querySelector('.stat-label').textContent] = d.querySelector('.stat-value').textContent;
  const ops = window.mockTransport.writes.map(w => w.bytes[0]);
  const during = { cells,
    btStop: !document.getElementById('btnStreamStop').disabled,
    sdStop: !document.getElementById('btnSdStop').disabled,
    applyNote: document.getElementById('applyNote').textContent,
    sawStartSdbt: ops.includes(0x70) };
  document.getElementById('btnSdStop').click();
  await new Promise(r=>setTimeout(r,1200));
  const ops2 = window.mockTransport.writes.map(w => w.bytes[0]);
  return { during, sawStopSdbt: ops2.includes(0x97),
    afterStop: { btStop: !document.getElementById('btnStreamStop').disabled,
      applyDisabled: document.getElementById('btnApply').disabled,
      applyNote: document.getElementById('applyNote').textContent } };
`);
check(
  "stream + SD logging sends START_SDBT (0x70) and STOP_SDBT (0x97)",
  sd.during.sawStartSdbt && sd.sawStopSdbt,
);
check(
  "while streaming and logging, both stops are live: Stop stream leaves the log, Stop stream + SD logging ends both",
  sd.during.btStop && sd.during.sdStop,
);
check(
  "apply is refused while logging to the card",
  /NACKs configuration commands while sensing/.test(sd.during.applyNote),
  sd.during.applyNote,
);
check(
  "apply is offered again once logging stops",
  !sd.afterStop.btStop && sd.afterStop.applyNote === "",
);
check(
  "SD stream stats are sane at 102.4 Hz",
  sd.during.cells.Rate === "102.4 Hz" && sd.during.cells.Loss === "0.0 %",
  JSON.stringify(sd.during.cells),
);

// ===========================================================================
// Device naming
//
// A page load of its own, because the last check in here arms a restart and
// disconnects — and because the mock's synthetic EEPROM should start from the
// stock record for the stock-detection checks.
// ===========================================================================
console.log("\n--- device naming ---");
await goto(`${BASE}?mock=1`);
check(
  "connect for the device-naming pass",
  (await evaluate(CONNECT)) === "connected via mock",
);

/* Shared helpers for this section. MEMFS comes along because it carries
   `__opCount` and `__sdRole`, and a `goto` has wiped the previous load's
   injections. */
const BRAND =
  MEMFS +
  `
window.__brandStats = () => {
  const out = {};
  for (const s of document.querySelectorAll('#brandPanel [data-brand-stat]'))
    out[s.dataset.brandStat] = s.textContent;
  return out;
};
window.__brandRole = (r) => document.querySelector('[data-brand-role="' + r + '"]');
window.__brandInput = (k) => document.querySelector('[data-brand-input="' + k + '"]');
window.__brandError = (k) => document.querySelector('[data-brand-error="' + k + '"]').textContent;
window.__brandPreview = (k) => document.querySelector('[data-brand-preview="' + k + '"]').textContent;
window.__type = (k, v) => {
  const i = window.__brandInput(k);
  i.value = v;
  i.dispatchEvent(new Event('input', { bubbles: true }));
};
window.__sameBytes = (a, b) => {
  if (a.length !== b.length) return -2;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i;
  return -1;
};
`;

// ---- the capability key the whole tab hangs off
const brandCaps = await evaluate(`
  const m = await import('/common/shimmer3-config-schema.js');
  const full = { readDaughterCardMem(){}, writeDaughterCardMem(){} };
  return {
    ble: m.describeShimmer3Caps(full, 'ble').branding,
    rfcomm: m.describeShimmer3Caps(full, 'rfcomm').branding,
    usb: m.describeShimmer3Caps(full, 'usb').branding,
    readOnly: m.describeShimmer3Caps({ readDaughterCardMem(){} }, 'ble').branding,
    noMethods: m.describeShimmer3Caps({}, 'ble').branding,
  };
`);
check(
  "the branding capability is offered on every link, including the USB dock",
  brandCaps.ble === true &&
    brandCaps.rfcomm === true &&
    brandCaps.usb === true &&
    brandCaps.readOnly === false &&
    brandCaps.noMethods === false,
  JSON.stringify(brandCaps),
);

// ---- the stock record the mock was seeded with
const brandStock = await evaluate(
  BRAND +
    `
  window.mockTransport.writes.length = 0;
  document.querySelector('.tabs [data-tab="tabBrand"]').click();
  for (let i = 0; i < 60 && !window.brandEditor.record(); i++)
    await new Promise(r => setTimeout(r, 100));
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  const onDevice = window.mockTransport.eeprom.brandBytes();
  return { stats: window.__brandStats(),
    pill: window.__brandRole('recordPill').textContent,
    pillClass: window.__brandRole('recordPill').className,
    note: window.__brandRole('recordNote').textContent,
    isStock: window.brandEditor.isStockRecord(),
    bleCap: window.brandEditor.bleCap(),
    bleMaxAttr: window.__brandInput('ble').maxLength,
    reads: window.__opCount(0x69), writes: window.__opCount(0x67),
    parsed: sdk.parseBrandRecord(onDevice),
    matchesStock: window.__sameBytes(onDevice, window.mockTransport.eeprom.stockBrandBytes()),
    banner: document.getElementById('brandBanner').textContent };
`,
);
check(
  "opening the tab reads the record once and reports the stock names as stock",
  brandStock.reads === 1 &&
    brandStock.writes === 0 &&
    brandStock.isStock === true &&
    brandStock.pill === "valid · factory names" &&
    brandStock.pillClass === "pill on" &&
    /seeded by SHIMMER3R/.test(brandStock.note) &&
    brandStock.stats.btClassic === "Shimmer3R" &&
    brandStock.stats.ble === "Shimmer3R" &&
    brandStock.stats.usbProduct === "Shimmer" &&
    brandStock.stats.usbManufacturer === "Shimmer Research Ltd." &&
    brandStock.stats.device === "Shimmer3R" &&
    brandStock.stats.mac === "8091" &&
    brandStock.banner === "",
  `${brandStock.pill} — ${JSON.stringify(brandStock.stats)}`,
);
check(
  "an identified Shimmer3R gets the full 10-character BLE cap",
  brandStock.bleCap === 10 && brandStock.bleMaxAttr === 10,
  `cap ${brandStock.bleCap}, maxlength ${brandStock.bleMaxAttr}`,
);

// ---- per-field validation, and that nothing reaches the sensor while it fails
const brandBad = await evaluate(`
  window.mockTransport.writes.length = 0;
  const cases = {};
  const record = (name) => {
    cases[name] = {
      errors: { bt: window.__brandError('btClassic'), ble: window.__brandError('ble'),
        product: window.__brandError('usbProduct'), man: window.__brandError('usbManufacturer') },
      write: window.__brandRole('write').disabled,
      bad: [...document.querySelectorAll('#brandPanel input.bad')].map(i => i.dataset.brandInput),
    };
  };
  record('empty');
  window.__type('btClassic', 'ThisNameIsFarTooLong');
  record('tooLong');
  window.__type('btClassic', 'Has,Comma');
  record('comma');
  /* Attempted from HERE, with a name the firmware would reject: the button is
     disabled, so this is the programmatic door, and it has to be shut too. */
  const attempted = await window.brandEditor.write();
  window.__type('btClassic', 'Acme');
  window.__type('ble', 'ElevenChars');
  record('bleOverCap');
  window.__type('ble', '');
  window.__type('usbManufacturer', '');
  record('noManufacturer');
  window.__type('usbManufacturer', 'Acme Instruments Ltd.');
  record('ok');
  return { cases, attempted, writes: window.__opCount(0x67),
    lastLog: [...document.querySelectorAll('#log .log-line')].slice(-2).map(l => l.textContent) };
`);
check(
  "each name is refused on its own, with Write disabled and nothing sent",
  brandBad.cases.empty.write &&
    brandBad.cases.empty.errors.bt === "enter a name" &&
    brandBad.cases.tooLong.write &&
    /longer than 16/.test(brandBad.cases.tooLong.errors.bt) &&
    brandBad.cases.tooLong.bad.join() === "btClassic" &&
    brandBad.cases.comma.write &&
    /comma/i.test(brandBad.cases.comma.errors.bt) &&
    brandBad.cases.bleOverCap.write &&
    /longer than 10/.test(brandBad.cases.bleOverCap.errors.ble) &&
    brandBad.cases.bleOverCap.bad.join() === "ble" &&
    brandBad.cases.noManufacturer.write &&
    brandBad.cases.noManufacturer.errors.man === "enter a manufacturer name" &&
    !brandBad.cases.ok.write &&
    brandBad.cases.ok.bad.length === 0 &&
    // and the programmatic door is shut as well
    brandBad.attempted === false &&
    brandBad.writes === 0,
  `empty:"${brandBad.cases.empty.errors.bt}" long:"${brandBad.cases.tooLong.errors.bt}" ` +
    `comma:"${brandBad.cases.comma.errors.bt}" ble:"${brandBad.cases.bleOverCap.errors.ble}" ` +
    `man:"${brandBad.cases.noManufacturer.errors.man}" — ${brandBad.writes} commands sent`,
);

// ---- a name write: derived fallbacks, the confirmation, the byte compare
const brandWrite = await evaluate(`
  window.mockTransport.writes.length = 0;
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  window.__type('btClassic', 'AcmeWristband');
  window.__type('ble', '');
  window.__type('usbProduct', '');
  window.__type('usbManufacturer', 'Acme Instruments Ltd.');
  const previews = { bt: window.__brandPreview('btClassic'), ble: window.__brandPreview('ble'),
    product: window.__brandPreview('usbProduct'), man: window.__brandPreview('usbManufacturer') };
  const effective = window.brandEditor.fields();
  const ok = await window.brandEditor.write();
  const cmd = window.mockTransport.writes.find(w => w.bytes[0] === 0x67);
  const onDevice = window.mockTransport.eeprom.brandBytes();
  const expected = sdk.buildBrandRecord(effective);
  return { ok, effective, previews, confirm: window.__confirm,
    stats: window.__brandStats(),
    pill: window.__brandRole('recordPill').textContent,
    isStock: window.brandEditor.isStockRecord(),
    writes: window.__opCount(0x67), reads: window.__opCount(0x69),
    cmdOffset: cmd ? cmd.bytes[2] | (cmd.bytes[3] << 8) : null,
    cmdLen: cmd ? cmd.bytes[1] : null,
    sentMatchesBuilt: window.__sameBytes(cmd.bytes.slice(4), expected),
    deviceMatchesBuilt: window.__sameBytes(onDevice, expected),
    parsed: sdk.parseBrandRecord(onDevice),
    banner: !window.__brandRole('restart-banner').hidden,
    autoHidden: window.__brandRole('restartAuto').hidden,
    manualHidden: window.__brandRole('restartManual').hidden,
    toasts: [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent) };
`);
check(
  "the BLE and USB-product prefixes derive from the classic one, capped, and that is what is written",
  brandWrite.effective.btClassic === "AcmeWristband" &&
    brandWrite.effective.ble === "AcmeWristb" &&
    brandWrite.effective.usbProduct === "AcmeWristband" &&
    brandWrite.parsed.ble === "AcmeWristb" &&
    brandWrite.parsed.usbProduct === "AcmeWristband" &&
    /AcmeWristb-8091-BLE/.test(brandWrite.previews.ble) &&
    /truncated from the Classic Bluetooth prefix/.test(
      brandWrite.previews.ble,
    ) &&
    /USB product "AcmeWristband 8091"/.test(brandWrite.previews.product),
  `BLE "${brandWrite.effective.ble}" (cap 10) · product "${brandWrite.effective.usbProduct}" · ${brandWrite.previews.ble}`,
);
check(
  "the write goes to the record offset as one CRC'd 80-byte command and verifies byte for byte",
  brandWrite.ok === true &&
    brandWrite.writes === 1 &&
    brandWrite.reads === 1 &&
    brandWrite.cmdOffset === 1936 &&
    brandWrite.cmdLen === 80 &&
    brandWrite.sentMatchesBuilt === -1 &&
    brandWrite.deviceMatchesBuilt === -1 &&
    brandWrite.parsed.valid === true &&
    brandWrite.isStock === false &&
    brandWrite.pill === "valid · custom names",
  `${brandWrite.cmdLen} B at host offset ${brandWrite.cmdOffset}, read back and compared, now "${brandWrite.pill}"`,
);
check(
  "the confirmation shows the old name next to the new one before anything is written",
  /Shimmer3R → AcmeWristband/.test(brandWrite.confirm) &&
    /Shimmer Research Ltd\. → Acme Instruments Ltd\./.test(
      brandWrite.confirm,
    ) &&
    /read back and compared byte for byte/.test(brandWrite.confirm),
  brandWrite.confirm.split("\n").filter(Boolean).slice(1, 5).join(" / "),
);
check(
  "a verified write raises the restart banner, on its Bluetooth route",
  brandWrite.banner &&
    !brandWrite.autoHidden &&
    brandWrite.manualHidden &&
    brandWrite.toasts.some((t) => /written and verified/.test(t)),
  brandWrite.toasts.join(" | "),
);

// ---- the link is shared: a name write and a stream / a card transfer cannot
const brandContend = await evaluate(
  MEMFS +
    `
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 1200));
  window.mockTransport.writes.length = 0;
  const streaming = {
    tab: document.getElementById('tabBtnBrand').disabled,
    title: document.getElementById('tabBtnBrand').title,
    banner: document.getElementById('brandBanner').textContent,
    write: window.__brandRole('write').disabled,
    read: window.__brandRole('read').disabled,
    attempted: await window.brandEditor.write(),
    cmds: window.__opCount(0x67),
  };
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 800));

  document.querySelector('.tabs [data-tab="tabSd"]').click();
  await window.sdBrowser.refresh();
  await window.__useFs('BrandContendDest');
  const run = window.sdBrowser.download(['data'], { deleteVerified: false });
  const label = window.__sdRole('progress');
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 100));
    if (/^download: /.test(label.textContent)) break;
  }
  window.mockTransport.writes.length = 0;
  const transferring = {
    tab: document.getElementById('tabBtnBrand').disabled,
    banner: document.getElementById('brandBanner').textContent,
    write: window.__brandRole('write').disabled,
    attempted: await window.brandEditor.write(),
    cmds: window.__opCount(0x67),
  };
  window.sdBrowser.abort();
  await run;
  await new Promise(r => setTimeout(r, 500));
  return { streaming, transferring,
    after: { tab: document.getElementById('tabBtnBrand').disabled,
      banner: document.getElementById('brandBanner').textContent,
      write: window.__brandRole('write').disabled } };
`,
);
check(
  "a name write is refused while the sensor is sensing, with the restart reason given",
  brandContend.streaming.tab &&
    brandContend.streaming.write &&
    brandContend.streaming.read &&
    brandContend.streaming.attempted === false &&
    brandContend.streaming.cmds === 0 &&
    /skips a restart while it is sensing/.test(brandContend.streaming.banner) &&
    brandContend.streaming.title === brandContend.streaming.banner,
  brandContend.streaming.banner.slice(0, 100) + "…",
);
check(
  "a name write is refused while an SD transfer holds the link, and offered again after",
  brandContend.transferring.tab &&
    brandContend.transferring.write &&
    brandContend.transferring.attempted === false &&
    brandContend.transferring.cmds === 0 &&
    /cannot share it/.test(brandContend.transferring.banner) &&
    !brandContend.after.tab &&
    !brandContend.after.write &&
    brandContend.after.banner === "",
  brandContend.transferring.banner.slice(0, 90) + "…",
);

// ---- and the other direction: an SD transfer is refused while a name writes
const brandBlocksSd = await evaluate(`
  document.querySelector('.tabs [data-tab="tabBrand"]').click();
  /* Streaming dropped the panel's floor, which cleared the record, so
     re-opening the tab re-reads it — wait for that rather than racing it. */
  for (let i = 0; i < 60 && !window.brandEditor.record(); i++)
    await new Promise(r => setTimeout(r, 100));
  window.__type('btClassic', 'AcmeTwo');
  const run = window.brandEditor.write();
  /* Poll rather than guess a delay: the write is two round trips, and the
     mock answers on a zero-delay timer. */
  const note = document.getElementById('applyNote');
  for (let i = 0; i < 50 && !/name write/.test(note.textContent); i++)
    await new Promise(r => setTimeout(r, 5));
  const during = {
    apply: document.getElementById('btnApply').disabled,
    applyNote: document.getElementById('applyNote').textContent,
    sdRefresh: window.__sdRole('refresh').disabled,
    sdDownloadAll: window.__sdRole('downloadAll').disabled,
  };
  const ok = await run;
  await new Promise(r => setTimeout(r, 200));
  return { ok, during, afterApply: document.getElementById('applyNote').textContent,
    afterSdRefresh: window.__sdRole('refresh').disabled };
`);
check(
  "while a name is being written, Apply and the SD panel are refused with a reason",
  brandBlocksSd.ok === true &&
    brandBlocksSd.during.apply &&
    brandBlocksSd.during.sdRefresh &&
    brandBlocksSd.during.sdDownloadAll &&
    /name write and a configuration write cannot share the link/.test(
      brandBlocksSd.during.applyNote,
    ) &&
    brandBlocksSd.afterApply === "" &&
    !brandBlocksSd.afterSdRefresh,
  brandBlocksSd.during.applyNote,
);

// ---- restore the factory names: erase, then prove the restart re-seeds them
const brandRestore = await evaluate(`
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  window.mockTransport.writes.length = 0;
  const before = window.mockTransport.eeprom.brandBytes();
  const ok = await window.brandEditor.restoreDefaults();
  const erased = window.mockTransport.eeprom.brandBytes();
  const afterErase = {
    pill: window.__brandRole('recordPill').textContent,
    note: window.__brandRole('recordNote').textContent,
    matchesBlank: window.__sameBytes(erased, sdk.buildBlankBrandRecord()),
    stats: window.__brandStats(),
    inputs: { bt: window.__brandInput('btClassic').value,
      man: window.__brandInput('usbManufacturer').value },
    isStock: window.brandEditor.isStockRecord(),
    armed: window.mockTransport.eeprom.rebootArmed,
    reboots: window.mockTransport.eeprom.reboots,
  };
  return { ok, confirm: window.__confirm, wasCustom: sdk.parseBrandRecord(before).btClassic,
    afterErase, writes: window.__opCount(0x67) };
`);
check(
  "restore-defaults erases the record and says the factory names come back at the restart",
  brandRestore.ok === true &&
    brandRestore.wasCustom === "AcmeTwo" &&
    brandRestore.writes === 1 &&
    brandRestore.afterErase.matchesBlank === -1 &&
    /invalid: blank \(erased\) record/.test(brandRestore.afterErase.pill) &&
    /using its factory names/.test(brandRestore.afterErase.note) &&
    brandRestore.afterErase.inputs.bt === "" &&
    brandRestore.afterErase.inputs.man === "Shimmer Research Ltd." &&
    /Shimmer3R/.test(brandRestore.confirm) &&
    brandRestore.afterErase.reboots === 0,
  `${brandRestore.afterErase.pill}; confirmed "${
    brandRestore.confirm.split("\n").filter(Boolean)[1]?.trim() ?? ""
  }"`,
);

// ---- the Bluetooth route: arm the restart, drop the link, and the firmware
//      re-seeds the factory record at boot
const brandRestart = await evaluate(`
  window.mockTransport.writes.length = 0;
  const armedBefore = window.mockTransport.eeprom.rebootArmed;
  const ok = await window.brandEditor.armRestart();
  await new Promise(r => setTimeout(r, 400));
  const feature = window.mockTransport.writes.find(w => w.bytes[0] === 0xB7);
  const onDevice = window.mockTransport.eeprom.brandBytes();
  return { ok, armedBefore,
    featureCmd: feature ? [...feature.bytes] : null,
    reboots: window.mockTransport.eeprom.reboots,
    armedAfter: window.mockTransport.eeprom.rebootArmed,
    reseeded: window.__sameBytes(onDevice, window.mockTransport.eeprom.stockBrandBytes()),
    connPill: document.getElementById('connPill').textContent,
    bannerHidden: window.__brandRole('restart-banner').hidden,
    brandTabStat: window.__brandStats().btClassic,
    logs: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /restart/i.test(l)) };
`);
check(
  "the Bluetooth route arms a one-shot restart with SET_FEATURE, then drops the link",
  brandRestart.ok === true &&
    brandRestart.armedBefore === false &&
    brandRestart.featureCmd?.join() === "183,2,1" &&
    brandRestart.connPill === "disconnected" &&
    brandRestart.bannerHidden &&
    brandRestart.brandTabStat === "–",
  `SET_FEATURE ${brandRestart.featureCmd?.join(" ")} → ${brandRestart.connPill}`,
);
check(
  "the restart fires once, clears itself, and the factory record is back byte for byte",
  brandRestart.reboots === 1 &&
    brandRestart.armedAfter === false &&
    brandRestart.reseeded === -1,
  `${brandRestart.reboots} restart, armed=${brandRestart.armedAfter}, stock bytes restored=${brandRestart.reseeded === -1}`,
);

// ===========================================================================
// Device naming on a sensor that will not say what it is.
//
// THE trap: the page defaults an unknown hardware version to 10 (Shimmer3R)
// when it builds the InfoMem context, because the field schema needs some
// layout to render. The naming panel must NOT see that default, or an
// unidentified Shimmer3 is offered a 10-character BLE prefix its own firmware
// truncates to 8 on air — invisibly, from this page.
// ===========================================================================
console.log("\n--- device naming: a sensor that will not identify itself ---");
await goto(`${BASE}?mock=1&hw=none`);
const brandUnknown = (await connectUnidentified(
  "connect to a sensor that refuses GET_DEVICE_VERSION",
))
  ? await evaluate(
      BRAND +
        `
  document.querySelector('.tabs [data-tab="tabBrand"]').click();
  for (let i = 0; i < 60 && !window.brandEditor.record(); i++)
    await new Promise(r => setTimeout(r, 100));
  window.__type('btClassic', 'AcmeWristband');
  window.__type('ble', 'TenCharsXX');
  const overCap = { error: window.__brandError('ble'), write: window.__brandRole('write').disabled };
  window.__type('ble', '');
  return { idHw: document.getElementById('idHw').textContent,
    contextHw: window.brandEditor.bleCap(), overCap,
    maxAttr: window.__brandInput('ble').maxLength,
    fields: document.querySelectorAll('#configForm .field').length,
    isStock: window.brandEditor.isStockRecord(),
    pill: window.__brandRole('recordPill').textContent,
    note: window.__brandRole('recordNote').textContent,
    stats: window.__brandStats(),
    derived: window.brandEditor.fields().ble,
    preview: window.__brandPreview('btClassic'),
    recName: document.getElementById('recName').textContent,
    /* The identification warning itself. The SD tab's refusal on this
       sensor also says it "did not report its hardware version", so a bare
       match on that phrase counts both. */
    warned: [...document.querySelectorAll('#log .log-line')]
      .filter(l => /did not report its hardware version, so this page assumes/.test(l.textContent)).length };
`,
    )
  : null;
/* Files are named by the family the sensor stated (DEV-1780), and a sensor
   that stated none is not called a Shimmer3R for it. */
if (brandUnknown) {
  check(
    "a sensor that will not say its family records to Shimmer_<mac>_<stamp>.csv",
    /^Shimmer_8091_\d{8}_\d{6}\.csv$/.test(brandUnknown.recName),
    brandUnknown.recName,
  );
}
if (!brandUnknown) {
  skipCheck(
    "an unidentified sensor keeps the SHORT BLE cap, even though the config form defaulted to a Shimmer3R",
    UNIDENTIFIED_ON_CORE,
  );
  skipCheck(
    "and it declines to call the record stock or custom, rather than guessing",
    UNIDENTIFIED_ON_CORE,
  );
} else {
  check(
    "an unidentified sensor keeps the SHORT BLE cap, even though the config form defaulted to a Shimmer3R",
    /* The hardware line leads with the BOARD when the sensor will not say which
     platform it is: "unknown hardware GSR+" reads like a fault, and the SR
     code is the useful half. That the platform is genuinely still unknown is
     what the BLE cap assertions below prove — an unidentified sensor keeps the
     shorter Shimmer3 cap, which is safe on either platform. */
    brandUnknown.idHw === "GSR+ (SR48-3-0)" &&
      brandUnknown.fields === 39 + EXG_BLOCK_EXTRA_FIELDS + HC_EXTRA_FIELDS &&
      brandUnknown.contextHw === 8 &&
      brandUnknown.maxAttr === 8 &&
      brandUnknown.derived === "AcmeWris" &&
      /longer than 8 characters/.test(brandUnknown.overCap.error) &&
      brandUnknown.overCap.write &&
      brandUnknown.warned === 1,
    `cap ${brandUnknown.contextHw}, maxlength ${brandUnknown.maxAttr}, derived "${brandUnknown.derived}", "${brandUnknown.overCap.error}"`,
  );
  check(
    "and it declines to call the record stock or custom, rather than guessing",
    brandUnknown.isStock === null &&
      brandUnknown.pill === "valid" &&
      /did not report which hardware it is/.test(brandUnknown.note) &&
      brandUnknown.stats.device === "not identified" &&
      /on a Shimmer3, .*on a Shimmer3R/.test(brandUnknown.preview),
    `${brandUnknown.pill} — ${brandUnknown.preview}`,
  );
}

// ===========================================================================
// Device naming over a link with no soft restart.
//
// The dock UART has no SET_FEATURE, so the panel has to walk the user through
// a power-cycle instead. The mock is always a Bluetooth client, so this one
// mounts the panel directly on a wired-shaped client: the same two
// daughter-card calls, no setRebootOnDisconnect.
// ===========================================================================
console.log("\n--- device naming: a link that cannot ask for a restart ---");
const brandWired = await evaluate(`
  const [m, sdk] = await Promise.all([
    import('/common/brand-editor.js'),
    import('/vendor/shimmer-web-sdk.esm.js'),
  ]);
  const store = new Uint8Array(2032).fill(0xff);
  store.set(sdk.buildBrandRecord({ btClassic: 'Shimmer3', ble: 'S3BLE',
    usbProduct: 'Shimmer', usbManufacturer: 'Shimmer Research Ltd.',
    seededPlatform: sdk.BRAND_PLATFORM.SHIMMER3 }), sdk.BRAND_RECORD_HOST_OFFSET);
  const wired = {
    async readDaughterCardMem(off, len) { return store.slice(off, off + len); },
    async writeDaughterCardMem(off, data) { store.set(data, off); },
  };
  const hostEl = document.createElement('div');
  document.body.appendChild(hostEl);
  const lines = [];
  const panel = m.createBrandEditor(hostEl, {
    client: wired, mode: 'usb', identifiedHardwareVersion: 3, macSuffix: 'AB12',
    log: { log: (s) => lines.push(s), warn: (s) => lines.push(s), error: (s) => lines.push(s) },
    confirm: () => true,
  });
  const beforeEnable = await panel.write();
  panel.setEnabled(true);
  const rec = await panel.read();
  const role = (r) => hostEl.querySelector('[data-brand-role="' + r + '"]');
  const input = (k) => hostEl.querySelector('[data-brand-input="' + k + '"]');
  panel.setFields({ btClassic: 'DockBrand', usbManufacturer: 'Dock Ltd.' });
  const bleCap = panel.bleCap();
  const bleMax = input('ble').maxLength;
  const ok = await panel.write();
  const written = sdk.parseBrandRecord(store.slice(sdk.BRAND_RECORD_HOST_OFFSET,
    sdk.BRAND_RECORD_HOST_OFFSET + sdk.BRAND_RECORD_SIZE));
  const out = {
    beforeEnable, ok, bleCap, bleMax,
    stockOnRead: panel.isStockRecord(rec),
    canSoftRestart: panel.canSoftRestart(),
    bannerShown: !role('restart-banner').hidden,
    autoHidden: role('restartAuto').hidden,
    manualHidden: role('restartManual').hidden,
    restartHidden: role('restart').hidden,
    steps: [...hostEl.querySelectorAll('.brand-steps li')].map(li => li.textContent.slice(0, 40)),
    manualText: role('restartManual').textContent.slice(0, 200),
    written: { bt: written.btClassic, ble: written.ble, product: written.usbProduct, man: written.usbManufacturer },
    productPreview: hostEl.querySelector('[data-brand-preview="usbProduct"]').textContent,
    armed: await panel.armRestart(),
    refusal: lines.filter(l => /restart/i.test(l)),
  };
  panel.destroy();
  hostEl.remove();
  return out;
`);
check(
  "the panel mounts unchanged on a wired client and writes over it",
  brandWired.beforeEnable === false &&
    brandWired.ok === true &&
    brandWired.stockOnRead === true &&
    brandWired.written.bt === "DockBrand" &&
    brandWired.written.ble === "DockBran" &&
    brandWired.written.product === "DockBrand" &&
    brandWired.written.man === "Dock Ltd.",
  JSON.stringify(brandWired.written),
);
check(
  "a positively identified Shimmer3 gets the 8-character cap and the Shimmer3 name shapes",
  brandWired.bleCap === 8 &&
    brandWired.bleMax === 8 &&
    /unused on a Shimmer3/.test(brandWired.productPreview),
  `cap ${brandWired.bleCap} — ${brandWired.productPreview}`,
);
check(
  "with no soft restart the banner walks the user through a power-cycle instead",
  brandWired.canSoftRestart === false &&
    brandWired.bannerShown &&
    brandWired.autoHidden &&
    !brandWired.manualHidden &&
    brandWired.restartHidden &&
    brandWired.steps.length === 3 &&
    /dock\/USB serial protocol has no such command/.test(
      brandWired.manualText,
    ) &&
    brandWired.armed === false &&
    brandWired.refusal.some((l) => /power-cycle it by hand/.test(l)),
  brandWired.refusal.join(" | ") || brandWired.manualText,
);

// ===========================================================================
// Calibration.
//
// Its own page loads: the tab reads a whole dump, edits it and writes it
// back, and each of the hardware variants below needs the mock rebuilt with a
// different hardware id.
// ===========================================================================
console.log("\n--- calibration ---");
await goto(`${BASE}?mock=1`);
check("connect for the calibration pass", (await evaluate(CONNECT)) === "connected via mock");
{
  /* DEV-1802: the calibration editors read, build and default calibrations
     with the engine's own codecs: on host-core, the library's (C ABI 46). The
     checks below then hold that engine's codecs to the same bytes. */
  const want = ENGINE === "core" ? "host-core" : "sdk";
  const codecs = await evaluate(`return window.__calibrationCodecs ?? null`);
  check(
    `the calibration editors use the ${ENGINE} engine's codecs`,
    codecs === want,
    `window.__calibrationCodecs is ${JSON.stringify(codecs)}`,
  );
}

/* Shared helpers for this section: the panel plants `data-cal-*` roles rather
   than ids, exactly as the SD and device-naming panels do, so a page can
   mount it twice. */
const CAL = `
  const P = () => document.getElementById('calPanel');
  const role = (r) => P().querySelector('[data-cal-role="' + r + '"]');
  const card = (g) => P().querySelector('[data-cal-sensor="' + g + '"]');
  const cell = (g, part, i) =>
    P().querySelector('input[data-cal-input="' + g + ':' + part + ':' + i + '"]');
  const setCell = (g, part, i, v) => {
    const c = cell(g, part, i);
    c.value = v;
    c.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const pill = (g) => card(g).querySelector('[data-cal-state]').textContent;
  const cells = (g, part) =>
    [...P().querySelectorAll('input[data-cal-input^="' + g + ':' + part + '"]')]
      .map(i => i.value).join(',');
  const setRange = (g, v) => {
    const s = card(g).querySelector('[data-cal-range]');
    s.value = String(v);
    s.dispatchEvent(new Event('change', { bubbles: true }));
  };
  /* Every SET_CALIB_DUMP chunk since \`from\`, reassembled at its own offsets
     — which is also the assertion that the chunks arrived in order and
     covered the dump with no hole. */
  const sentDump = (from) => {
    const chunks = window.mockTransport.writes.slice(from)
      .map(w => Array.from(w.bytes)).filter(b => b[0] === 0x98);
    if (!chunks.length) return null;
    const total = chunks.reduce((n, c) => n + c.length - 4, 0);
    const out = new Uint8Array(total);
    for (const c of chunks) out.set(c.slice(4), c[2] | (c[3] << 8));
    return { bytes: out, sizes: chunks.map(c => c.length - 4),
             offsets: chunks.map(c => c[2] | (c[3] << 8)) };
  };
`;

// ---- the tab exists, sits next to Configure, and Configure no longer has it
const calTab = await evaluate(`
  ${CAL}
  return {
    order: [...document.querySelectorAll('.tabs [data-tab]')].map(b => b.dataset.tab),
    label: document.querySelector('.tabs [data-tab=tabCal]').textContent.trim(),
    goneFromConfig: [...document.querySelectorAll('#tabConfig .card-title')]
      .map(t => t.textContent.trim()),
    noOldIds: ['btnCalRead','btnCalWrite','btnCalSave','btnCalLoad','calTable','calPill']
      .filter(id => document.getElementById(id)),
    ownsItsButtons: ['read','write','save','load']
      .every(r => !!P().querySelector('[data-cal-role="' + r + '"]')),
  };
`);
check(
  "Calibration is a tab of its own, next to Configure, and has left it",
  // The whole strip is pinned, not just Calibration's neighbour, so that a
  // tab appearing in the wrong place is caught as loudly as one going
  // missing. General leads it — the one-shot commands you reach for straight
  // after connecting, as in the Verisense device console — and Test ends it:
  // the tab you reach for once the sensor is set up, not part of setting it
  // up.
  calTab.order.join(",") ===
    "tabGeneral,tabConfig,tabCal,tabStream,tabSd,tabBrand,tabTest" &&
    calTab.label === "Calibration" &&
    !calTab.goneFromConfig.includes("Calibration") &&
    calTab.noOldIds.length === 0 &&
    calTab.ownsItsButtons,
  `${calTab.order.join(" → ")}; Configure now holds ${calTab.goneFromConfig.join(", ")}`,
);

// ---- the dump reads, and every sensor renders with its own range and date
const calRead = await evaluate(`
  ${CAL}
  document.querySelector('.tabs [data-tab=tabCal]').click();
  /* Sliced from HERE, not from the start of the session: the page reads the
     calibration as part of its connect handshake now, so the writes already
     hold one complete paged read before this click adds a second. Filtering
     the whole history would assert on both at once. */
  const from = window.mockTransport.writes.length;
  role('read').click();
  await new Promise(r => setTimeout(r, 2500));
  const reads = window.mockTransport.writes.slice(from)
    .filter(w => w.bytes[0] === 0x9a)
    .map(w => ({ len: w.bytes[1], off: w.bytes[2] | (w.bytes[3] << 8) }));
  return {
    pill: role('storePill').textContent,
    banner: role('storeBanner').textContent,
    change: role('changeNote').textContent,
    reads,
    sensors: [...P().querySelectorAll('[data-cal-sensor]')].map(c => ({
      key: c.dataset.calSensor,
      id: Number(c.dataset.calSensorId),
      state: c.dataset.calState,
      avail: c.dataset.calAvailability,
      pill: c.querySelector('[data-cal-state]').textContent,
      range: c.querySelector('[data-cal-range]')?.value ?? null,
      rangeLabel: c.querySelector('[data-cal-range] option:checked')?.textContent ?? null,
      asOf: c.querySelector('[data-cal-as-of]')?.textContent ?? '',
      offset: cells(c.dataset.calSensor, 'offset'),
      sens: cells(c.dataset.calSensor, 'sens'),
      align: cells(c.dataset.calSensor, 'align'),
    })),
  };
`);
const byKey = Object.fromEntries(calRead.sensors.map((s) => [s.key, s]));
check(
  "the dump reads and renders per sensor, per range, with the date it was taken",
  calRead.pill === "209 bytes read" &&
    /6 records/.test(calRead.banner) &&
    byKey.lnAccel.id === 37 &&
    byKey.lnAccel.offset === "12,-30,4" &&
    byKey.lnAccel.sens === "1674,1670,1673" &&
    byKey.lnAccel.align === "-1,0,0,0,1,0,0,0,-1" &&
    /^calibrated 2026-06-11/.test(byKey.lnAccel.pill) &&
    /^as of 2026-06-11/.test(byKey.lnAccel.asOf) &&
    byKey.gyro.range === "3" &&
    /1000dps/.test(byKey.gyro.rangeLabel) &&
    byKey.mag.id === 42 &&
    /^calibrated 2026-04-02/.test(byKey.mag.pill),
  `${calRead.pill}; ln ${byKey.lnAccel.pill}; gyro at ${byKey.gyro.rangeLabel}`,
);
check(
  "sensitivity is three cells, not nine — the block stores a diagonal",
  calRead.sensors
    .filter((s) => s.state !== "unmodelled")
    .every(
      (s) => s.sens.split(",").length === 3 && s.align.split(",").length === 9,
    ),
  `sensitivity ${byKey.lnAccel.sens.split(",").length} cells, alignment ${byKey.lnAccel.align.split(",").length}`,
);
check(
  "the dump is paged at 128 bytes, the total taken from the first page",
  calRead.reads.length === 2 &&
    calRead.reads[0].len === 128 &&
    calRead.reads[0].off === 0 &&
    calRead.reads[1].off === 128 &&
    calRead.reads[1].len === 81,
  JSON.stringify(calRead.reads),
);
check(
  "the gyro's own values are the factory defaults, and the tab says so",
  byKey.gyro.state === "defaults" &&
    byKey.gyro.pill === "factory defaults" &&
    /firmware seeded this itself/.test(byKey.gyro.asOf) &&
    byKey.wrAccel.state === "defaults",
  `${byKey.gyro.pill} — ${byKey.gyro.asOf}`,
);

// ---- never calibrated is its own state, both flavours of it
check(
  "a sensor with no record at all reads as never calibrated, not as zeros",
  byKey.altAccel.state === "never" &&
    byKey.altAccel.pill === "never calibrated" &&
    byKey.altAccel.offset === ",," &&
    /* The date line is on EVERY card once something has been read, saying
       "no date" where there is none. It used to be blank here, which read as
       "these three sensors are the only ones with a calibration date" when
       what it meant was "the others have no calibration at all" — a
       different fact, and one the pill beside the title already makes. */
    /^no date — nothing is stored/.test(byKey.altAccel.asOf),
  `${byKey.altAccel.pill}, boxes "${byKey.altAccel.offset}", date "${byKey.altAccel.asOf}"`,
);
check(
  "and so does a record whose block is all 0xFF — not 65535s",
  byKey.altMag.state === "never" &&
    byKey.altMag.pill === "never calibrated" &&
    byKey.altMag.sens === ",," &&
    !/65535/.test(byKey.altMag.sens),
  `${byKey.altMag.pill}, boxes "${byKey.altMag.sens}"`,
);
const calNever = await evaluate(`
  ${CAL}
  setRange('gyro', 0);
  await new Promise(r => setTimeout(r, 200));
  const at0 = { pill: pill('gyro'), state: card('gyro').dataset.calState,
    value: cells('gyro', 'sens'), placeholder: cell('gyro','sens',0).placeholder,
    note: card('gyro').querySelector('[data-cal-note]').textContent };
  setRange('gyro', 3);
  await new Promise(r => setTimeout(r, 200));
  return { at0, backAt3: cells('gyro', 'sens') };
`);
check(
  "a range with no record shows the defaults greyed and says nothing is stored",
  calNever.at0.state === "never" &&
    calNever.at0.value === ",," &&
    calNever.at0.placeholder === "229" &&
    /Nothing is stored for this sensor at this range/.test(calNever.at0.note) &&
    calNever.backAt3 === "29,29,29",
  `at ±125dps: "${calNever.at0.value}" with placeholder ${calNever.at0.placeholder}`,
);

// ---- the pressure sensor is present but not a kinematic set
check(
  "the pressure sensor is shown, disabled, with the reason — not hidden",
  byKey["id:43"] &&
    byKey["id:43"].avail === "disabled" &&
    byKey["id:43"].range === null &&
    /stored 2026-04-02/.test(byKey["id:43"].pill),
  byKey["id:43"] ? byKey["id:43"].pill : "(no pressure card)",
);

// ---- a value the format cannot hold: refused, and NOTHING goes on the wire
const calBad = await evaluate(`
  ${CAL}
  const before = window.mockTransport.writes.length;
  setCell('lnAccel', 'align', 0, '5');
  await new Promise(r => setTimeout(r, 200));
  const alignOnly = {
    error: card('lnAccel').querySelector('[data-cal-error]').textContent,
    header: role('changeNote').textContent,
  };
  setCell('lnAccel', 'offset', 1, '40000');
  await new Promise(r => setTimeout(r, 200));
  const state = {
    alignOnly,
    pill: pill('lnAccel'),
    cardState: card('lnAccel').dataset.calState,
    error: card('lnAccel').querySelector('[data-cal-error]').textContent,
    errorShown: !card('lnAccel').querySelector('[data-cal-error]').hidden,
    marked: cell('lnAccel','align',0).classList.contains('bad') &&
            cell('lnAccel','offset',1).classList.contains('bad'),
    untouchedClean: !cell('lnAccel','offset',0).classList.contains('bad'),
    writeDisabled: role('write').disabled,
    header: role('changeNote').textContent,
  };
  role('write').click();
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 800)));
  state.sent = window.mockTransport.writes.slice(before).map(w => w.bytes[0]);
  state.discarded = window.mockTransport.calib.discarded;
  return state;
`);
check(
  "an out-of-range alignment or offset is refused, Write is disabled, nothing is sent",
  calBad.cardState === "invalid" &&
    calBad.writeDisabled &&
    calBad.marked &&
    calBad.untouchedClean &&
    calBad.errorShown &&
    /-1\.28 to 1\.27 in steps of 0\.01/.test(calBad.alignOnly.error) &&
    /1 value the calibration format cannot hold/.test(
      calBad.alignOnly.header,
    ) &&
    /a whole number from -32768 to 32767/.test(calBad.error) &&
    /One other value also needs attention/.test(calBad.error) &&
    /2 values the calibration format cannot hold/.test(calBad.header) &&
    calBad.sent.length === 0 &&
    calBad.discarded === 0,
  `${calBad.error.slice(0, 80)}… — ${calBad.sent.length} commands sent`,
);
const calRound = await evaluate(`
  ${CAL}
  setCell('lnAccel', 'align', 0, '-1');
  setCell('lnAccel', 'offset', 1, '12.5');
  await new Promise(r => setTimeout(r, 150));
  const fractionalOffset = card('lnAccel').querySelector('[data-cal-error]').textContent;
  setCell('lnAccel', 'offset', 1, '-30');
  setCell('gyro', 'sens', 0, '29.005');
  await new Promise(r => setTimeout(r, 150));
  const finerThanTheScale = card('gyro').querySelector('[data-cal-error]').textContent;
  setCell('gyro', 'sens', 0, '29');
  await new Promise(r => setTimeout(r, 150));
  return { fractionalOffset, finerThanTheScale,
    clean: role('changeNote').textContent, writeDisabled: role('write').disabled };
`);
check(
  "a value the encoder would round or truncate is refused too, not silently changed",
  /must be a whole number/.test(calRound.fractionalOffset) &&
    /must be a multiple of 0\.01/.test(calRound.finerThanTheScale) &&
    calRound.clean === "No changes since the dump was read." &&
    calRound.writeDisabled,
  `${calRound.fractionalOffset.slice(0, 46)}… / ${calRound.finerThanTheScale.slice(0, 46)}…`,
);

// ---- a real edit: the exact bytes on the wire, then read back and compared
const calWrite = await evaluate(`
  ${CAL}
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  setCell('lnAccel', 'offset', 0, '25');
  await new Promise(r => setTimeout(r, 200));
  const dirtyCard = card('lnAccel').dataset.calDirty;
  const dirtyPill = pill('lnAccel');
  const from = window.mockTransport.writes.length;
  role('write').click();
  await new Promise(r => setTimeout(r, 3000));
  const sent = sentDump(from);
  const rec = sdk.parseCalibDump(sent.bytes).records
    .find(r => r.sensorId === 37 && r.range === 0);
  const expected = sdk.generateKinematicCalibBlock(
    [25, -30, 4], [1674, 1670, 1673], [-1, 0, 0, 0, 1, 0, 0, 0, -1],
    { sensitivityScale: 1 });
  const untouched = sdk.parseCalibDump(sent.bytes).records
    .find(r => r.sensorId === 38);
  const gyroDefault = sdk.getDefaultCalibration('shimmer3r', 'gyro', 3);
  return {
    dirtyCard, dirtyPill,
    confirm: window.__confirm,
    sizes: sent.sizes, offsets: sent.offsets,
    onWire: Array.from(rec.calibBytes).join(','),
    expected: Array.from(expected).join(','),
    gyroUntouched: Array.from(untouched.calibBytes).join(',') ===
      Array.from(sdk.generateKinematicCalibBlock(gyroDefault.calibration.offset,
        gyroDefault.calibration.sensitivity, gyroDefault.calibration.alignment,
        { sensitivityScale: 100 })).join(','),
    upd: window.mockTransport.calib.updates,
    discarded: window.mockTransport.calib.discarded,
    deviceHasIt: Array.from(window.mockTransport.calib.bytes()).join(',') ===
      Array.from(sent.bytes).join(','),
    afterPill: pill('lnAccel'),
    afterBoxes: cells('lnAccel', 'offset'),
    afterHeader: role('changeNote').textContent,
    log: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /calibration/i.test(l)).slice(-3),
  };
`);
check(
  "an edit writes exactly the bytes the block encodes to, and only that record moves",
  calWrite.onWire === calWrite.expected &&
    calWrite.onWire ===
      "0,25,255,226,0,4,6,138,6,134,6,137,156,0,0,0,100,0,0,0,156" &&
    calWrite.gyroUntouched,
  `on the wire ${calWrite.onWire}`,
);
/* The web SDK follows the last chunk with UPD_CALIB_DUMP (0x9B). host-core
   doesn't (DEV-1647): the firmware applies the dump when its last chunk is in,
   doing what UPD_CALIB_DUMP does (log-and-stream-common shimmer_bt_uart.c,
   SET_CALIB_DUMP: ShimCalib_ramWrite returns 1, then
   ShimCalib_calibDumpToConfigBytesAndSdHeaderAll), so the command would only
   repeat it. */
check(
  ENGINE === "core"
    ? "the write starts at offset 0 and runs forward, and the firmware applies it at the last chunk"
    : "the write starts at offset 0 and runs forward, then asks the firmware to apply it",
  calWrite.offsets[0] === 0 &&
    calWrite.offsets.every(
      (o, i) =>
        i === 0 || o === calWrite.offsets[i - 1] + calWrite.sizes[i - 1],
    ) &&
    calWrite.sizes.reduce((a, b) => a + b, 0) === 209 &&
    calWrite.upd === (ENGINE === "core" ? 0 : 1) &&
    calWrite.deviceHasIt &&
    calWrite.discarded === 0,
  `${calWrite.sizes.join("+")} bytes at offsets ${calWrite.offsets.join(", ")}, ${calWrite.upd} UPD_CALIB_DUMP`,
);
check(
  "the confirmation names the store and shows the value that moves",
  /CALIBRATION DUMP/.test(calWrite.confirm) &&
    /Low-noise accelerometer \(LSM6DSV\) at ± 2g/.test(calWrite.confirm) &&
    /was\s+offset \[12, -30, 4\]/.test(calWrite.confirm) &&
    /now\s+offset \[25, -30, 4\]/.test(calWrite.confirm) &&
    /rebuild the dump from the configuration bytes/.test(calWrite.confirm),
  calWrite.confirm
    .split("\n")
    .find((l) => /was\s+offset/.test(l))
    ?.trim(),
);
check(
  "the write is read back and byte-compared, and the tab settles on what came back",
  calWrite.deviceHasIt &&
    calWrite.afterBoxes === "25,-30,4" &&
    calWrite.afterHeader === "No changes since the dump was read." &&
    calWrite.log.some((l) => /read back byte-identical/.test(l)) &&
    calWrite.dirtyCard === "true" &&
    calWrite.dirtyPill === "edited, not written",
  calWrite.log[calWrite.log.length - 1],
);

// ---- restore defaults is the SDK's own block, byte for byte
const calDefaults = await evaluate(`
  ${CAL}
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  card('lnAccel').querySelector('[data-cal-defaults]').click();
  await new Promise(r => setTimeout(r, 200));
  const filled = cells('lnAccel', 'offset') + ' | ' + cells('lnAccel', 'sens');
  const from = window.mockTransport.writes.length;
  role('write').click();
  await new Promise(r => setTimeout(r, 3000));
  const rec = sdk.parseCalibDump(sentDump(from).bytes).records
    .find(r => r.sensorId === 37 && r.range === 0);
  const d = sdk.getDefaultCalibration('shimmer3r', 'lnAccel', 0);
  const exp = sdk.generateKinematicCalibBlock(d.calibration.offset,
    d.calibration.sensitivity, d.calibration.alignment,
    { sensitivityScale: d.sensitivityScale });
  return { filled, onWire: Array.from(rec.calibBytes).join(','),
    expected: Array.from(exp).join(','),
    pill: pill('lnAccel'), state: card('lnAccel').dataset.calState };
`);
check(
  "restore defaults produces the SDK's default block byte for byte, and says so",
  calDefaults.onWire === calDefaults.expected &&
    calDefaults.filled === "0,0,0 | 1672,1672,1672" &&
    calDefaults.state === "defaults" &&
    calDefaults.pill === "factory defaults",
  `${calDefaults.filled} → ${calDefaults.pill}`,
);

// ---- save and load the raw dump, as the retired card did
const calFile = await evaluate(`
  ${CAL}
  window.__blobs = [];
  role('save').click();
  await new Promise(r => setTimeout(r, 300));
  const saved = new Uint8Array(await window.__blobs.at(-1).arrayBuffer());
  /* Load it back through the panel's own entry point, which is what the file
     picker calls once the bytes are read. Byte 23 is the first record's
     offset-x low byte: 2 length + 8 version + 4 record header + 8 timestamp,
     then the block. */
  const edited = Uint8Array.from(saved);
  edited[23] = 0x63;
  const ok = window.calibrationEditor.load(edited);
  await new Promise(r => setTimeout(r, 300));
  return { savedLen: saved.length, ok,
    pill: role('storePill').textContent,
    note: role('storeNote').textContent,
    offsets: cells('lnAccel', 'offset'),
    loadEnabled: !role('load').disabled };
`);
check(
  "the raw dump still saves and loads, and a loaded one says it came from a file",
  calFile.savedLen === 209 &&
    calFile.ok &&
    /loaded/.test(calFile.pill) &&
    /came from a file on this host/.test(calFile.note) &&
    calFile.offsets === "99,0,0" &&
    calFile.loadEnabled,
  `${calFile.savedLen} bytes saved; reloaded offset ${calFile.offsets}`,
);

// ---- a Shimmer3 still on the pre-2025 KXTC9 default says so (DEV-1528)
/* Firmware before Feb 2025 wrote offset 2253 / sensitivity 92 as a Shimmer3's
   own LN accel record; it reads about 17 % high. The card shows it as stored,
   with the SDK's warning, never as "this sensor's own values". The mock is a
   Shimmer3R, so this runs with the sensor let go and a Shimmer3 dump loaded
   from a file: with nothing connected, the dump's own hardware id decides. */
const calStale = await evaluate(`
  ${CAL}
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  document.getElementById('btnDisconnect').click();
  await new Promise(r => setTimeout(r, 900));
  const ALIGN = [0, -1, 0, -1, 0, 0, 0, 0, -1];
  const dumpOf = (offset, sens) => {
    const block = sdk.generateKinematicCalibBlock([offset, offset, offset],
      [sens, sens, sens], ALIGN);
    return sdk.generateCalibDump(
      { hardwareId: 3, firmwareId: 3, firmwareMajor: 1, firmwareMinor: 1, firmwareInternal: 9 },
      [{ sensorId: sdk.SC_SENSOR.ANALOG_ACCEL, range: 0, calibLen: block.length,
         timestampTicks: new Uint8Array(8), calibBytes: block, isDefault: false }]);
  };
  const look = async (bytes) => {
    const ok = window.calibrationEditor.load(bytes);
    await new Promise(r => setTimeout(r, 300));
    const c = card('lnAccel');
    return { ok, pill: c ? pill('lnAccel') : null, state: c?.dataset.calState ?? null,
      note: c?.querySelector('[data-cal-note]')?.textContent ??
        c?.textContent ?? '',
      offsets: c ? cells('lnAccel', 'offset') : null };
  };
  return { stale: await look(dumpOf(2253, 92)), current: await look(dumpOf(2047, 83)),
    warning: sdk.STALE_LN_ACCEL_DEFAULT_WARNING };
`);
check(
  "a Shimmer3's pre-2025 LN accel default is shown as stored, with the warning",
  calStale.stale.ok &&
    calStale.stale.pill === "pre-2025 default" &&
    calStale.stale.state === "stale-default" &&
    calStale.stale.offsets === "2253,2253,2253" &&
    calStale.stale.note.includes(calStale.warning) &&
    calStale.current.ok &&
    calStale.current.pill !== "pre-2025 default" &&
    calStale.current.state !== "stale-default",
  `2253/92 → ${calStale.stale.pill} (${calStale.stale.state}); ` +
    `2047/83 → ${calStale.current.pill} (${calStale.current.state})`,
);
{
  const pill = await evaluate(CONNECT_AND_WAIT);
  check("reconnect after the stale-default check", pill === "connected via mock", `pill: ${pill}`);
}

// ---- the link is shared: calibration cannot race a stream or an SD transfer
const calContend = await evaluate(`
  ${CAL}
  role('read').click();
  await new Promise(r => setTimeout(r, 2000));
  document.querySelector('.tabs [data-tab=tabStream]').click();
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 1200));
  const during = {
    tabDisabled: document.getElementById('tabBtnCal').disabled,
    banner: document.getElementById('calBanner').textContent,
    readDisabled: role('read').disabled,
    writeDisabled: role('write').disabled,
    inputDisabled: cell('lnAccel', 'offset', 0).disabled,
  };
  const from = window.mockTransport.writes.length;
  /* Through the panel's own API, not the button: a disabled button proves
     the gate, this proves the panel refuses even when something reaches past
     it — and it is what produces the line in the log. */
  during.readAttempt = await window.calibrationEditor.read();
  during.writeAttempt = await window.calibrationEditor.write();
  during.sentWhileStreaming = window.mockTransport.writes.slice(from)
    .filter(w => [0x98, 0x9a, 0x9b].includes(w.bytes[0])).length;
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 120)));
  during.refusal = [...document.querySelectorAll('#log .log-line')].slice(-6)
    .map(l => l.textContent).find(l => /calibration cannot be reached/.test(l)) ?? '';
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 1200));
  document.querySelector('.tabs [data-tab=tabCal]').click();
  return { during,
    after: { tabDisabled: document.getElementById('tabBtnCal').disabled,
             readDisabled: role('read').disabled,
             banner: document.getElementById('calBanner').textContent } };
`);
check(
  "a calibration read or write is refused while the sensor is streaming",
  calContend.during.tabDisabled &&
    calContend.during.readDisabled &&
    calContend.during.writeDisabled &&
    calContend.during.inputDisabled &&
    /firmware refuses every configuration command while it is/.test(
      calContend.during.banner,
    ) &&
    calContend.during.readAttempt === null &&
    calContend.during.writeAttempt === false &&
    calContend.during.sentWhileStreaming === 0 &&
    /calibration cannot be reached/.test(calContend.during.refusal),
  `${calContend.during.sentWhileStreaming} calibration commands sent while streaming`,
);
check(
  "and offered again the moment the stream stops",
  !calContend.after.tabDisabled &&
    !calContend.after.readDisabled &&
    calContend.after.banner === "",
  `tab ${calContend.after.tabDisabled ? "still closed" : "open"} after stop`,
);

const calVsSd = await evaluate(
  MEMFS +
    `
  ${CAL}
  document.querySelector('.tabs [data-tab="tabSd"]').click();
  await window.sdBrowser.refresh();
  await window.__useFs('CalibContendDest');
  const run = window.sdBrowser.download(['data'], { deleteVerified: false });
  const label = window.__sdRole('progress');
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 100));
    if (/^download: /.test(label.textContent)) break;
  }
  const from = window.mockTransport.writes.length;
  const during = {
    tabDisabled: document.getElementById('tabBtnCal').disabled,
    banner: document.getElementById('calBanner').textContent,
    readDisabled: role('read').disabled,
    readAttempt: await window.calibrationEditor.read(),
    writeAttempt: await window.calibrationEditor.write(),
  };
  during.sentDuringTransfer = window.mockTransport.writes.slice(from)
    .filter(w => [0x98, 0x9a, 0x9b].includes(w.bytes[0])).length;
  window.sdBrowser.abort();
  await run.catch(() => {});
  await new Promise(r => setTimeout(r, 600));
  during.afterTab = document.getElementById('tabBtnCal').disabled;
  return during;
`,
);
check(
  "and refused while an SD transfer is holding the link",
  calVsSd.tabDisabled &&
    calVsSd.readDisabled &&
    calVsSd.readAttempt === null &&
    calVsSd.writeAttempt === false &&
    /SD card transfer is using the link/.test(calVsSd.banner) &&
    calVsSd.sentDuringTransfer === 0 &&
    !calVsSd.afterTab,
  `${calVsSd.sentDuringTransfer} calibration commands sent during the transfer`,
);

// ===========================================================================
// Calibration on a Shimmer3, which has neither of the alternate sensors.
// ===========================================================================
console.log("\n--- calibration: a Shimmer3 ---");
/* SR48-2-0 on purpose: the expansion board's revision is what separates an
   old-IMU Shimmer3 from a new-IMU one (revision >= 3 on a GSR+ board), and
   this pass is about the older LSM303DLHC/MPU9150 tables. It used to be left
   to whatever the mock's id page happened to hold, which was nothing at all --
   the page was reading the wrong EEPROM page and inferring the generation
   from unrelated bytes. */
await goto(`${BASE}?mock=1&hw=3&srBoard=48-2-0`);
check("connect to a Shimmer3", (await evaluate(CONNECT)) === "connected via mock");
const calS3 = await evaluate(`
  ${CAL}
  document.querySelector('.tabs [data-tab=tabCal]').click();
  role('read').click();
  await new Promise(r => setTimeout(r, 2500));
  return {
    hw: document.getElementById('idHw').textContent,
    sensors: [...P().querySelectorAll('[data-cal-sensor]')].map(c => ({
      key: c.dataset.calSensor, id: Number(c.dataset.calSensorId),
      chip: c.querySelector('.cal-chip').textContent,
      state: c.dataset.calState,
      range: c.querySelector('[data-cal-range] option:checked')?.textContent ?? null,
      sens: cells(c.dataset.calSensor, 'sens'),
    })),
    records: role('storeBanner').textContent,
  };
`);
const s3keys = calS3.sensors.map((s) => s.key);
check(
  "a Shimmer3 hides the high-g accel and the alternate magnetometer it does not have",
  calS3.hw === "Shimmer3 GSR+ (SR48-2-0)" &&
    !s3keys.includes("altAccel") &&
    !s3keys.includes("altMag") &&
    s3keys.join(",") === "lnAccel,gyro,wrAccel,mag,id:36",
  `cards: ${s3keys.join(", ")}`,
);
check(
  "and names the Shimmer3's own chips and sensor ids, not the Shimmer3R's",
  calS3.sensors.find((s) => s.key === "lnAccel").id === 2 &&
    calS3.sensors.find((s) => s.key === "gyro").id === 30 &&
    calS3.sensors.find((s) => s.key === "wrAccel").id === 31 &&
    calS3.sensors.find((s) => s.key === "mag").id === 32 &&
    calS3.sensors.find((s) => s.key === "mag").chip === "LSM303DLHC" &&
    calS3.sensors.find((s) => s.key === "mag").sens === "1104,1098,981",
  calS3.sensors.map((s) => `${s.key}=${s.id}`).join(" "),
);
check(
  "the Shimmer3 gyro's ±2000dps default parses through its ×100 sensitivity scale",
  calS3.sensors.find((s) => s.key === "gyro").sens === "16.4,16.4,16.4" &&
    /2000dps/.test(calS3.sensors.find((s) => s.key === "gyro").range),
  calS3.sensors.find((s) => s.key === "gyro").sens,
);

/* DEV-1804: the special revision counts. An SRx-y-171 Shimmer3 has the new IMU
   (the Java driver's isSupportedNewImuSensors, and shimmer-host-core's), and
   the page read it as old until then: it left the special revision out. */
await goto(`${BASE}?mock=1&hw=3&srBoard=48-2-171`);
check(
  "connect to a Shimmer3 on an SRx-y-171 board",
  (await evaluate(CONNECT)) === "connected via mock",
);
const calS3s171 = await evaluate(`
  ${CAL}
  document.querySelector('.tabs [data-tab=tabCal]').click();
  role('read').click();
  await new Promise(r => setTimeout(r, 2500));
  return {
    hw: document.getElementById('idHw').textContent,
    mag: P().querySelector('[data-cal-sensor=mag] .cal-chip')?.textContent ?? null,
  };
`);
check(
  "an SRx-y-171 Shimmer3 is calibrated as the new IMU, whatever its board revision",
  calS3s171.hw === "Shimmer3 GSR+ (SR48-2-171)" && calS3s171.mag === "LSM303AHTR",
  JSON.stringify(calS3s171),
);

// ===========================================================================
// Calibration on a sensor that will not say what it is.
// ===========================================================================
console.log("\n--- calibration: an unidentified sensor ---");
await goto(`${BASE}?mock=1&hw=none`);
/* Sampled BEFORE connecting, which is now the only state in which nothing
   has named the hardware: the page reads the calibration as part of its
   connect handshake, and on this sensor — one that refuses
   GET_DEVICE_VERSION — the dump's own version header is what names it. That
   is the point of the fallback, and it is worth pinning that it happens
   without anybody pressing Read. */
const calUnknownBefore = await evaluate(`
  ${CAL}
  document.querySelector('.tabs [data-tab=tabCal]').click();
  return {
    unknownCard: !!P().querySelector('[data-cal-role=unknownHardware]'),
    text: P().querySelector('[data-cal-role=unknownHardware]')?.textContent ?? '',
    sensors: P().querySelectorAll('[data-cal-sensor]').length,
  };
`);
const calUnknown = (await connectUnidentified(
  "connect to a sensor that refuses GET_DEVICE_VERSION",
))
  ? await evaluate(`
  ${CAL}
  document.querySelector('.tabs [data-tab=tabCal]').click();
  return { after: {
    unknownCard: !!P().querySelector('[data-cal-role=unknownHardware]'),
    sensors: [...P().querySelectorAll('[data-cal-sensor]')].map(c => c.dataset.calSensor),
    lnAccel: cells('lnAccel', 'sens'),
    reads: window.mockTransport.writes.filter(w => w.bytes[0] === 0x9a).length,
  } };
`)
  : null;
if (!calUnknown) {
  skipCheck(
    "an unidentified sensor gets its sensor cards from the dump the connect read fetched",
    UNIDENTIFIED_ON_CORE,
  );
} else
  check(
    "an unidentified sensor gets its sensor cards from the dump the connect read fetched",
    calUnknownBefore.unknownCard &&
      calUnknownBefore.sensors === 0 &&
      /Connect a sensor, or load a saved dump/.test(calUnknownBefore.text) &&
      !calUnknown.after.unknownCard &&
      calUnknown.after.sensors.length === 7 &&
      calUnknown.after.lnAccel === "1674,1670,1673" &&
      // Two pages, from the connect handshake alone — nobody pressed Read.
      calUnknown.after.reads === 2,
    `${calUnknownBefore.sensors} cards before connecting, ${calUnknown.after.sensors.length} after, ` +
      `${calUnknown.after.reads} dump page reads`,
  );

// ---- the capability key, and which links actually have the dump commands
const calCaps = await evaluate(`
  const m = await import('/common/shimmer3-config-schema.js');
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  const full = { readCalibDump(){}, writeCalibDump(){}, updateCalibDump(){} };
  const wired = new sdk.WiredShimmerClient({ transport: new sdk.LoopbackTransport() });
  const radio = new sdk.Shimmer3RClient({ debug: false });
  return {
    full: m.describeShimmer3Caps(full, 'ble').calibration,
    readOnly: m.describeShimmer3Caps({ readCalibDump(){} }, 'ble').calibration,
    noUpdate: m.describeShimmer3Caps(
      { readCalibDump(){}, writeCalibDump(){} }, 'ble').calibration,
    none: m.describeShimmer3Caps({}, 'ble').calibration,
    /* Not link-gated: the same stub answers the same on every link, and it
       is the real clients that differ. */
    overUsb: m.describeShimmer3Caps(full, 'usb').calibration,
    realRadio: m.describeShimmer3Caps(radio, 'ble').calibration,
    realDock: m.describeShimmer3Caps(wired, 'usb').calibration,
    dockInfomem: m.describeShimmer3Caps(wired, 'usb').infomem,
  };
`);
check(
  "the calibration capability needs read and write, not the separate apply step",
  calCaps.full === true &&
    calCaps.overUsb === true &&
    calCaps.readOnly === false &&
    /* writeCalibDump issues UPD_CALIB_DUMP itself, so a bundle that does not
       expose the apply step as its own method still has a working editor. */
    calCaps.noUpdate === true &&
    calCaps.none === false &&
    calCaps.realRadio === true &&
    calCaps.realDock === false &&
    calCaps.dockInfomem === true,
  JSON.stringify(calCaps),
);

// ===========================================================================
// Calibration on a link with no calibration-dump commands, where the tab
// falls back to the six InfoMem blocks — read-only, and saying so.
// ===========================================================================
console.log("\n--- calibration: the InfoMem fallback ---");
await goto(`${BASE}?mock=1`);
check("connect for the fallback pass", (await evaluate(CONNECT)) === "connected via mock");
const calFallback = await evaluate(`
  ${CAL}
  /* Shadow the dump commands on the connected client — prototype methods, so
     an own-property set to undefined is what hides them. This is exactly what the
     dock link and the classic Shimmer3Client present: an InfoMem they can
     read and no calibration-dump commands at all. */
  const c = window.calibrationEditor;
  window.mockClient.readCalibDump = undefined;
  window.mockClient.writeCalibDump = undefined;
  window.mockClient.updateCalibDump = undefined;
  document.querySelector('.tabs [data-tab=tabCal]').click();
  const before = window.mockTransport.writes.length;
  const read = await c.read();
  await new Promise(r => setTimeout(r, 800));
  const out = {
    store: c.store(),
    read: !!read,
    banner: role('storeBanner').textContent,
    bannerKind: role('storeBanner').className,
    writeDisabled: role('write').disabled,
    loadDisabled: role('load').disabled,
    inputsReadOnly: [...P().querySelectorAll('input.cal-cell')].every(i => i.readOnly),
    availability: card('lnAccel').dataset.calAvailability,
    writeAttempt: await c.write(),
    calibCmds: window.mockTransport.writes.slice(before)
      .filter(w => [0x98, 0x9a, 0x9b].includes(w.bytes[0])).length,
  };
  /* The log paints on an animation frame, so its newest lines are a frame
     behind the call that produced them. */
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 120)));
  out.refusal = [...document.querySelectorAll('#log .log-line')].slice(-6)
    .map(l => l.textContent)
    .find(l => /does not write the configuration image/.test(l)) ?? '';
  return out;
`);
check(
  "a link with no dump commands falls back to the InfoMem blocks, read-only and labelled",
  calFallback.store === "infomem" &&
    calFallback.read === true &&
    /CONFIGURATION IMAGE \(InfoMem\)/.test(calFallback.banner) &&
    /shown read-only/.test(calFallback.banner) &&
    calFallback.bannerKind === "banner warn" &&
    calFallback.inputsReadOnly &&
    calFallback.availability === "readonly" &&
    calFallback.writeDisabled &&
    calFallback.loadDisabled &&
    calFallback.writeAttempt === false &&
    calFallback.calibCmds === 0 &&
    /does not write the configuration image/.test(calFallback.refusal),
  `${calFallback.store}; ${calFallback.banner.slice(0, 80)}…`,
);

// ===========================================================================
// 2c. The raw byte tap against a 1024 Hz sensor: byte-exact on control
// traffic, silent on data packets until asked, and capped either way.
// ===========================================================================
console.log("\n--- raw byte tap ---");
await goto(`${BASE}?mock=1&rate=1024`);
const tapBytes = await evaluate(`
  const chk = document.getElementById('chkRawBytes');
  chk.checked = true; chk.dispatchEvent(new Event('change'));
  /* The pass's link CRC, as CONNECT sets it: the CRC trailer is part of what
     the tap has to show, so VERIFY_CRC=0 has to reach this section too. */
  const crcSel = document.getElementById('crcMode');
  if (crcSel && !crcSel.disabled) {
    crcSel.value = '${CRC_MODE}';
    crcSel.dispatchEvent(new Event('change', { bubbles: true }));
  }
  document.getElementById('btnMock').click();
  for (let i = 0; i < 80 && !document.getElementById('rateHelper'); i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 500));
  const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join(' ');
  const strip = sel => [...document.querySelectorAll(sel)]
    .map(l => l.textContent.replace(/^\\S+ \\S+ /, ''));
  const tx = strip('#log .log-line.sev-tx');
  const rx = strip('#log .log-line.sev-rx');
  return {
    writes: window.mockTransport.writes.map(w => 'TX ' + hex(w.bytes)),
    tx, rxCount: rx.length, firstRx: rx[0], lastTx: tx.at(-1),
    // Nothing the page says about the tap should itself land in the filter.
    strays: tx.concat(rx).filter(l => !/^(TX|RX) [0-9a-f]/.test(l)),
  };
`);
check(
  "with the tap on, every command the mock received appears as a TX line, byte for byte",
  tapBytes.tx.length === tapBytes.writes.length &&
    tapBytes.tx.length > 8 &&
    tapBytes.tx.join("|") === tapBytes.writes.join("|") &&
    tapBytes.strays.length === 0,
  `${tapBytes.tx.length} writes, last ${tapBytes.lastTx}`,
);
check(
  "and every reply the mock sent appears as an RX line",
  tapBytes.rxCount >= tapBytes.tx.length - 1 &&
    /^RX ff /.test(tapBytes.firstRx),
  `${tapBytes.rxCount} RX lines, first ${tapBytes.firstRx}`,
);

/* DEV-1519: the tap used to stop every line at 32 bytes, so a 128-byte
   InfoMem page -- 131 bytes with its ACK and header, 133 with a 2-byte CRC --
   was logged as its first 32 and "… +101 of 133", and the CRC trailer never
   appeared at all. Long traffic in both directions, each line compared with
   what actually crossed the link: the InfoMem page read, then written back
   unchanged (132 bytes out), then the calibration dump in 128-byte chunks. */
const tapLong = await evaluate(`
  const mt = window.mockTransport;
  const client = window.mockClient;
  const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join(' ');
  const sent = [];
  const ownNotify = Object.prototype.hasOwnProperty.call(mt, 'notify');
  const realNotify = mt.notify;
  mt.notify = function (data) {
    sent.push('RX ' + hex(data instanceof Uint8Array ? data : new Uint8Array(data)));
    return realNotify.call(this, data);
  };
  const writesBefore = mt.writes.length;
  document.getElementById('btnLogClear').click();
  let error = null;
  try {
    const page = await client.readInfoMem(0, 128);
    /* The page with one byte changed, then the page as it was. host-core
       writes only what changed (DEV-1647), so an unchanged page would send
       nothing. Byte 29 is the second ExG chip's last register, which this
       board, with no ExG, doesn't use. */
    const edited = Uint8Array.from(page);
    edited[29] ^= 0x01;
    await client.writeInfoMem(0, edited);
    await client.writeInfoMem(0, page);
    await client.readCalibDump();
  } catch (e) {
    error = String(e?.message ?? e);
  } finally {
    if (ownNotify) mt.notify = realNotify;
    else delete mt.notify;
  }
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const strip = sel => [...document.querySelectorAll(sel)]
    .map(l => l.textContent.replace(/^\\S+ \\S+ /, ''));
  const tx = strip('#log .log-line.sev-tx');
  const rx = strip('#log .log-line.sev-rx');
  const width = l => l.split(' ').length - 1;
  const infoMem = rx.find(l => /^RX ff 8d 80 /.test(l)) ?? '';
  return {
    error, crc: client.crcMode,
    tx, rx,
    wrote: mt.writes.slice(writesBefore).map(w => 'TX ' + hex(w.bytes)),
    // Data packets are the tap's to leave out; nothing else is.
    sent: sent.filter(l => !/^RX 00 /.test(l)),
    infoMemBytes: width(infoMem), infoMemTail: infoMem.slice(-17),
    longestTx: Math.max(0, ...tx.map(width)),
    longestRx: Math.max(0, ...rx.map(width)),
    elided: tx.concat(rx).filter(l => l.includes('…')).length,
  };
`);
check(
  "a reply longer than 32 bytes is logged whole, CRC trailer included, and so is a long command",
  tapLong.error === null &&
    tapLong.crc === Number(CRC_MODE) &&
    tapLong.elided === 0 &&
    tapLong.infoMemBytes === 131 + tapLong.crc &&
    tapLong.longestRx > 32 &&
    tapLong.longestTx === 132 &&
    tapLong.rx.length > 2 &&
    tapLong.rx.join("|") === tapLong.sent.join("|") &&
    tapLong.tx.join("|") === tapLong.wrote.join("|"),
  tapLong.error ??
    `InfoMem page ${tapLong.infoMemBytes} bytes on CRC ${tapLong.crc} ` +
      `(ends ${tapLong.infoMemTail}), ${tapLong.rx.length} RX lines up to ` +
      `${tapLong.longestRx} bytes, ${tapLong.tx.length} TX up to ${tapLong.longestTx}`,
);

const tapStream = await evaluate(`
  document.getElementById('btnLogClear').click();
  const t0 = performance.now();
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 2500));
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 600));
  const lines = [...document.querySelectorAll('#log .log-line')].map(l => l.textContent);
  const excluded = {
    frames: lines.filter(l => /RX 00 /.test(l)).length,
    summaries: lines.filter(l => /data packets not shown/.test(l)),
    total: lines.length,
  };
  // Opt in and do it again.
  document.getElementById('btnLogClear').click();
  const d = document.getElementById('chkRawData');
  d.checked = true; d.dispatchEvent(new Event('change'));
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 2500));
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 600));
  const lines2 = [...document.querySelectorAll('#log .log-line')].map(l => l.textContent);
  const included = {
    frames: lines2.filter(l => /RX 00 /.test(l)).length,
    capped: lines2.filter(l => /capped/.test(l)).length,
    sample: lines2.find(l => /RX 00 /.test(l)) ?? '',
  };
  // Still painting frames: rAF has to come back, and a tab click has to work.
  const rafStart = performance.now();
  await new Promise(r => requestAnimationFrame(r));
  const rafMs = performance.now() - rafStart;
  document.querySelector('.tabs [data-tab=tabSd]').click();
  return { excluded, included, rafMs, elapsed: performance.now() - t0,
    tab: document.querySelector('.tabs [aria-selected=true]').dataset.tab,
    rate: document.getElementById('ratePill').textContent };
`);
check(
  "a 1024 Hz stream logs no data packets by default, and says how many it held back",
  tapStream.rate === "1024 Hz" &&
    tapStream.excluded.frames === 0 &&
    tapStream.excluded.summaries.length >= 2 &&
    tapStream.excluded.summaries.every((l) =>
      /RX — \d+ data packets not shown/.test(l),
    ) &&
    Number(tapStream.excluded.summaries[1].match(/(\d+) data/)[1]) > 500,
  tapStream.excluded.summaries[1] ?? "(none)",
);
check(
  "opting in shows them, capped so a 1000-a-second burst cannot run away with the page",
  tapStream.included.frames > 100 &&
    tapStream.included.frames < 700 &&
    tapStream.included.capped >= 2 &&
    /^\S+ \S+ RX 00 /.test(tapStream.included.sample),
  `${tapStream.included.frames} frames shown over ~3 s, ${tapStream.included.capped} cap notices`,
);
check(
  "and the page is still responsive with the tap wide open",
  tapStream.rafMs < 200 && tapStream.tab === "tabSd",
  `rAF ${tapStream.rafMs.toFixed(0)} ms, tab click landed on ${tapStream.tab}`,
);

// ===========================================================================
// 3. The device identity panel: beside the Sensor link card, on every tab,
// above the fold, and stacked rather than squeezed on a phone.
// ===========================================================================
console.log("\n--- device identity panel ---");
const laptop = {
  width: 1366,
  height: 700,
  deviceScaleFactor: 1,
  mobile: false,
};
await send("Emulation.setDeviceMetricsOverride", laptop);
// testMs shortens the mock's per-step dwell so the narrow-screen half of this
// section can print a whole self-test report in a couple of seconds.
await goto(`${BASE}?mock=1&testMs=20`);
check("connect on a laptop viewport", (await evaluate(CONNECT)) === "connected via mock");

const panel = await evaluate(`
  const r = el => el.getBoundingClientRect();
  const link = document.getElementById('btnBle').closest('.card');
  const dev = document.getElementById('devicePanel');
  const tabs = document.querySelector('.tabs');
  const perTab = {};
  for (const b of document.querySelectorAll('.tabs [data-tab]')) {
    if (b.disabled) continue;
    b.click();
    await new Promise(r => requestAnimationFrame(r));
    const box = r(dev);
    perTab[b.dataset.tab] = {
      visible: dev.offsetParent !== null && box.width > 0 && box.height > 0,
      name: document.getElementById('idName').textContent,
      flags: dev.querySelectorAll('#statusFlags .flag').length,
      batt: document.getElementById('idBatt').textContent,
    };
  }
  document.querySelector('.tabs [data-tab=tabConfig]').click();
  return {
    perTab,
    sideBySide: r(dev).left > r(link).right - 2 &&
      Math.abs(r(dev).top - r(link).top) < 4,
    tabsBottom: r(tabs).bottom,
    viewport: window.innerHeight,
    // The clock has its own card on the GENERAL tab — it is a device
    // command, not a stored setting, so it does not belong with the
    // configuration image. The battery is one reading in one place rather
    // than two of the same number.
    clockCard: [...document.querySelectorAll('#tabGeneral .card-title')]
      .map(t => t.textContent.trim()),
    clockGoneFromConfig: ![...document.querySelectorAll('#tabConfig .card-title')]
      .some(t => t.textContent.trim() === 'Clock'),
    battDetailGone: !document.getElementById('battDetail'),
    refreshInPanel: !!dev.querySelector('#btnRefreshDevice'),
  };
`);
const tabIds = Object.keys(panel.perTab);
check(
  "the identity panel sits beside the Sensor link card and stays put on every tab",
  panel.sideBySide &&
    // Seven: General, Configure, Calibration, Stream, SD card, Naming,
    // Test. Counted rather than named on purpose: a tab that goes missing is
    // as much a regression as one that paints wrong.
    tabIds.length === 7 &&
    tabIds.every((t) => panel.perTab[t].visible) &&
    tabIds.every((t) => panel.perTab[t].name === "Shimmer_8091") &&
    tabIds.every((t) => panel.perTab[t].flags === 9) &&
    /V \(.*%\) — charger/.test(panel.perTab.tabSd.batt),
  `${tabIds.join(", ")} — ${panel.perTab.tabSd.batt}`,
);
check(
  "and it does not push the tab strip below the fold on a laptop",
  /* 424px is where the tab strip sat before this panel existed, measured on
     the same viewport against the commit before it — so the budget started as
     "no lower than the identity list it replaced", not an arbitrary line.
     Raised to 450 when the Bluetooth-module row was added: one more row costs
     about 21px, the panel is what decides this height rather than the connect
     column beside it, and the strip still ends less than two thirds of the way
     down the shortest laptop viewport measured here. Any further row is a
     deliberate decision, which is the point of the budget.

     Raised again to `TAB_STRIP_BUDGET_PX` because the same DOM is about 13px
     taller on Linux than on Windows — the system font stack resolves
     differently — so a budget calibrated on one platform failed on the other,
     and a check that cannot agree with itself across platforms cannot gate
     anything. The number now comes from the intent it always had: the strip
     must end well clear of the fold on the shortest laptop viewport measured
     here, 700px, with room for the widest font metrics seen rather than the
     narrowest. It is still a budget, and one more row still breaks it. */
  panel.tabsBottom < panel.viewport &&
    panel.tabsBottom <= TAB_STRIP_BUDGET_PX &&
    panel.refreshInPanel &&
    panel.battDetailGone &&
    panel.clockCard[0] === "Clock" &&
    panel.clockGoneFromConfig,
  `tab strip ends at ${Math.round(panel.tabsBottom)}px of ${panel.viewport}px`,
);

await send("Emulation.setDeviceMetricsOverride", {
  width: 375,
  height: 812,
  deviceScaleFactor: 1,
  mobile: false,
});
const narrow = await evaluate(`
  const r = el => el.getBoundingClientRect();
  const link = document.getElementById('btnBle').closest('.card');
  const dev = document.getElementById('devicePanel');
  const overflow = {};
  for (const b of document.querySelectorAll('.tabs [data-tab]')) {
    if (b.disabled) continue;
    b.click();
    await new Promise(r => requestAnimationFrame(r));
    overflow[b.dataset.tab] =
      document.documentElement.scrollWidth - document.documentElement.clientWidth;
  }
  document.querySelector('.tabs [data-tab=tabConfig]').click();
  await new Promise(r => requestAnimationFrame(r));
  return { overflow,
    stacked: r(dev).top >= r(link).bottom - 1 && Math.abs(r(dev).left - r(link).left) < 2,
    devWidth: r(dev).width, linkWidth: r(link).width,
    bodyScrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth };
`);
check(
  "at 375px the panel stacks under the link card instead of squeezing beside it",
  narrow.stacked && Math.abs(narrow.devWidth - narrow.linkWidth) < 2,
  `${Math.round(narrow.devWidth)}px wide, top of panel below the link card`,
);
check(
  "and no tab gives the page a horizontal scrollbar at 375px",
  Object.values(narrow.overflow).every((n) => n <= 0),
  `scrollWidth ${narrow.bodyScrollWidth} vs clientWidth ${narrow.clientWidth}; ` +
    JSON.stringify(narrow.overflow),
);

/* The sweep above measures every tab EMPTY. The Test tab is the one that
   fills with content wider than the screen — an 80-column fixed-pitch report
   the firmware prints, and a canvas — so it is measured again with a report
   actually on it. A report that scrolls its own box sideways is a nuisance;
   one that scrolls the whole page is a bug, and they look the same until you
   check which element overflowed. */
const narrowTest = await evaluate(`
  ${TEST}
  document.querySelector('.tabs [data-tab=tabTest]').click();
  role('run').click();
  for (let i = 0; i < 200 && window.factoryTestPanel.running(); i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 250));
  return {
    reportChars: role('report').textContent.length,
    bodyOverflow:
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
    reportScrolls: role('report').scrollWidth <= role('report').clientWidth + 1,
    plotWidth: D().querySelector('canvas').getBoundingClientRect().width,
  };
`);
check(
  "a printed report wraps at 375px rather than scrolling the page sideways",
  narrowTest.reportChars > 1500 &&
    narrowTest.reportScrolls &&
    narrowTest.bodyOverflow <= 0,
  `${narrowTest.reportChars} chars, page overflow ${narrowTest.bodyOverflow}px`,
);
check(
  "and the drift plot fits the viewport it is drawn into",
  narrowTest.plotWidth > 0 && narrowTest.plotWidth <= 375,
  `${Math.round(narrowTest.plotWidth)}px of 375px`,
);

await send("Emulation.setDeviceMetricsOverride", {
  width: 1440,
  height: 1000,
  deviceScaleFactor: 1,
  mobile: false,
});

// ===========================================================================
// 4. The status flags: where they come from, and whether the panel says so.
//
// Read once at connect and once per Refresh press is not enough — the flags
// have three sources now (a read, a push from the firmware, and the page's own
// last command) and the panel has to distinguish them.
// ===========================================================================
console.log("\n--- device status flags ---");
await send("Emulation.setDeviceMetricsOverride", laptop);
await goto(`${BASE}?mock=1`);
check("connect for the status-flag pass", (await evaluate(CONNECT)) === "connected via mock");

/* One reader for the whole section: the flags with their state and whether
   each is marked as inferred, plus the freshness badge and where the tab strip
   ends — the panel is the taller column above the tabs, so a freshness
   indication that cost a line would show up here. */
const FLAGS = `
  const snap = () => {
    const fresh = document.getElementById('statusFresh');
    const flag = label => [...document.querySelectorAll('#statusFlags .flag')]
      .find(s => s.textContent.replace(/ \\*$/, '') === label);
    return {
      count: document.querySelectorAll('#statusFlags .flag').length,
      on: label => !!flag(label)?.classList.contains('on'),
      starred: label => / \\*$/.test(flag(label)?.textContent ?? ''),
      marks: [...document.querySelectorAll('#statusFlags .flag.inferred')]
        .map(s => s.textContent),
      badge: fresh.hidden ? null : fresh.textContent,
      why: fresh.title,
      unread: fresh.classList.contains('unread'),
      tabsBottom: Math.round(document.querySelector('.tabs').getBoundingClientRect().bottom),
    };
  };
  const state = () => { const s = snap(); return {
    count: s.count, marks: s.marks, badge: s.badge, why: s.why,
    unread: s.unread, tabsBottom: s.tabsBottom,
    streaming: s.on('Streaming'), sensing: s.on('Sensing'),
    sdLogging: s.on('SD logging'), docked: s.on('Docked'),
    sdPresent: s.on('SD card present'),
    streamingStarred: s.starred('Streaming'),
    sdLoggingStarred: s.starred('SD logging'),
  }; };
`;

const read = await evaluate(`${FLAGS} return state();`);
check(
  "the flags read at connect are labelled as read, and the mock's own card shows through",
  read.badge !== null &&
    /^read \d\d:\d\d:\d\d$/.test(read.badge) &&
    !read.unread &&
    read.marks.length === 0 &&
    read.sdPresent &&
    !read.streaming &&
    read.count === 9,
  `${read.badge} — ${read.count} flags, ${read.marks.length} inferred`,
);

// ---- a start lights Streaming with no GET_STATUS on the wire at all
const started = await evaluate(`
  ${FLAGS}
  const from = window.mockTransport.writes.length;
  const lit = () => snap().on('Streaming');
  const t0 = performance.now();
  document.getElementById('btnStreamStart').click();
  for (let i = 0; i < 300 && !lit(); i++) await new Promise(r => setTimeout(r, 5));
  const s = state();
  s.ms = Math.round(performance.now() - t0);
  s.statusCmds = window.mockTransport.writes.slice(from)
    .filter(w => w.bytes[0] === 0x72).length;
  return s;
`);
check(
  "starting a stream lights Streaming without a status round trip, and marks it as inferred",
  started.streaming &&
    started.sensing &&
    !started.sdLogging &&
    started.statusCmds === 0 &&
    started.streamingStarred &&
    started.marks.length === 2 &&
    /^inferred \d\d:\d\d:\d\d$/.test(started.badge) &&
    started.unread &&
    /have not been read back/.test(started.why),
  `lit in ${started.ms}ms, ${started.statusCmds} GET_STATUS sent, marks: ${started.marks.join(", ")}`,
);
check(
  "and saying how fresh the flags are still costs the tab strip nothing",
  started.tabsBottom === read.tabsBottom &&
    started.tabsBottom <= TAB_STRIP_BUDGET_PX,
  `tab strip ends at ${started.tabsBottom}px, same as with the flags freshly read`,
);

// ---- and a stop clears it again
const stopped = await evaluate(`
  ${FLAGS}
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 900));
  return state();
`);
check(
  "stopping clears Streaming, still marked as this page's word rather than the sensor's",
  !stopped.streaming &&
    !stopped.sensing &&
    stopped.streamingStarred &&
    stopped.unread &&
    /^inferred /.test(stopped.badge),
  `${stopped.badge} — marks: ${stopped.marks.join(", ")}`,
);

// ---- SD logging is its own flag, and only the SD start claims it
const sdStarted = await evaluate(`
  ${FLAGS}
  document.getElementById('btnSdStart').click();
  await new Promise(r => setTimeout(r, 900));
  const during = state();
  document.getElementById('btnSdStop').click();
  await new Promise(r => setTimeout(r, 900));
  return { during, after: state() };
`);
check(
  "starting stream + SD logging lights the SD logging flag too, and stopping clears it",
  sdStarted.during.sdLogging &&
    sdStarted.during.streaming &&
    sdStarted.during.sdLoggingStarred &&
    sdStarted.during.marks.length === 3 &&
    !sdStarted.after.sdLogging &&
    !sdStarted.after.streaming,
  `during: ${sdStarted.during.marks.join(", ")}`,
);

// ---- the next authoritative read replaces the guesses
const confirmed = await evaluate(`
  ${FLAGS}
  document.getElementById('btnRefreshDevice').click();
  await new Promise(r => setTimeout(r, 1200));
  return state();
`);
check(
  "a Refresh turns the inferred flags back into a reading and drops the marks",
  confirmed.marks.length === 0 &&
    !confirmed.unread &&
    /^read \d\d:\d\d:\d\d$/.test(confirmed.badge) &&
    !confirmed.streaming &&
    confirmed.sdPresent,
  confirmed.badge,
);

// ---- a read that does not answer must not pass the guesses off as readings
const unconfirmed = await evaluate(`
  ${FLAGS}
  /* Started and stopped first, so there are inferred marks to survive the
     failure — and Refresh is gated to an idle sensor, so the stop is also
     what makes the button clickable. */
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 700));
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 900));
  const before = state();
  const real = window.mockClient.getStatus.bind(window.mockClient);
  window.mockClient.getStatus = () => Promise.reject(new Error('Instream response 0x71 timeout'));
  document.getElementById('btnRefreshDevice').click();
  await new Promise(r => setTimeout(r, 1500));
  const s = state();
  s.before = before;
  window.mockClient.getStatus = real;
  document.getElementById('btnRefreshDevice').click();
  await new Promise(r => setTimeout(r, 1200));
  s.recovered = state().badge;
  return s;
`);
check(
  "a Refresh whose read does not answer keeps the values but stops calling them read",
  // The same badge it had, plus the admission — so the failed read did not
  // restamp the values as freshly known either.
  unconfirmed.badge === unconfirmed.before.badge + ", unconfirmed" &&
    unconfirmed.unread &&
    /did not answer/.test(unconfirmed.why) &&
    // Values it could not refresh are kept rather than wiped to "-", and the
    // marks stay: a failed confirmation must not silently promote a guess.
    unconfirmed.count === 9 &&
    unconfirmed.sdPresent &&
    unconfirmed.streamingStarred &&
    unconfirmed.marks.length === 2 &&
    /^read /.test(unconfirmed.recovered),
  `${unconfirmed.before.badge} → ${unconfirmed.badge} → ${unconfirmed.recovered} once the read answers again`,
);

// ---- and when it answers with something else, the sensor wins and says why
const disagreed = await evaluate(`
  ${FLAGS}
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 700));
  const before = document.querySelectorAll('#log .log-line').length;
  /* The sensor insists it is still streaming — which is what an ACKed stop
     that did not take effect looks like from the host. */
  const real = window.mockClient.getStatus.bind(window.mockClient);
  window.mockClient.getStatus = async () => ({ ...(await real()), streaming: true, sensing: true });
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 900));
  document.getElementById('btnRefreshDevice').click();
  await new Promise(r => setTimeout(r, 1200));
  const s = state();
  s.warned = [...document.querySelectorAll('#log .log-line')].slice(before)
    .map(l => l.textContent).filter(l => /did not take effect/.test(l));
  window.mockClient.getStatus = real;
  return s;
`);
check(
  "a read that contradicts what the page inferred wins, and the contradiction is logged",
  disagreed.streaming &&
    disagreed.marks.length === 0 &&
    /^read /.test(disagreed.badge) &&
    disagreed.warned.length === 2 &&
    disagreed.warned.some((l) => /streaming=true/.test(l)),
  disagreed.warned[0]?.slice(20, 120) ?? "(nothing logged)",
);

// ---- the firmware's own news: a dock and an undock, unasked for
const docked = await evaluate(`
  ${FLAGS}
  document.getElementById('btnRefreshDevice').click();
  await new Promise(r => setTimeout(r, 1200));
  const before = state();
  const from = window.mockTransport.writes.length;
  window.mockTransport.status.setDocked(true);
  await new Promise(r => setTimeout(r, 400));
  const onDock = state();
  onDock.hostSent = window.mockTransport.writes.slice(from).length;
  window.mockTransport.status.setDocked(false);
  await new Promise(r => setTimeout(r, 400));
  const onUndock = state();
  onUndock.pushed = [...document.querySelectorAll('#log .log-line')].slice(-8)
    .some(l => /the sensor pushed a status change/.test(l.textContent));
  return { before, onDock, onUndock };
`);
check(
  "an unsolicited status pushed while idle updates the panel with no command from the host",
  !docked.before.docked &&
    docked.onDock.docked &&
    !docked.onUndock.docked &&
    docked.onDock.hostSent === 0 &&
    docked.onDock.count === 9 &&
    docked.onUndock.pushed,
  `docked ${docked.before.docked} → ${docked.onDock.docked} → ${docked.onUndock.docked}, ` +
    `${docked.onDock.hostSent} commands sent`,
);
check(
  "and a pushed value is labelled as pushed, not as read and not as inferred",
  /^pushed \d\d:\d\d:\d\d$/.test(docked.onDock.badge) &&
    !docked.onDock.unread &&
    docked.onDock.marks.length === 0 &&
    /without being asked/.test(docked.onDock.why) &&
    /^read /.test(docked.before.badge),
  `${docked.before.badge} → ${docked.onDock.badge} → ${docked.onUndock.badge}`,
);

/* The firmware does not log while docked, yet ACKs Start stream + SD logging
   and streams, so the page holds that button back, and says why, for as long
   as the sensor says it is docked. Plain streaming stays available. */
const sdGate = await evaluate(`
  const look = () => ({
    sdStart: !document.getElementById('btnSdStart').disabled,
    logStart: !document.getElementById('btnLogStart').disabled,
    stream: !document.getElementById('btnStreamStart').disabled,
    note: document.getElementById('sdStartNoteRow').hidden ? null
      : document.getElementById('sdStartNote').textContent,
    title: document.getElementById('btnSdStart').title,
  });
  const before = look();
  window.mockTransport.status.setDocked(true);
  await new Promise(r => setTimeout(r, 400));
  const onDock = look();
  window.mockTransport.status.setDocked(false);
  await new Promise(r => setTimeout(r, 400));
  return { before, onDock, onUndock: look() };
`);
check(
  "while the sensor says it is docked, Start stream + SD logging and Start SD logging are held back with the reason, and plain streaming is not",
  sdGate.before.sdStart &&
    sdGate.before.logStart &&
    sdGate.before.note === null &&
    !sdGate.onDock.sdStart &&
    !sdGate.onDock.logStart &&
    sdGate.onDock.stream &&
    /docked/.test(sdGate.onDock.note ?? "") &&
    sdGate.onDock.title === sdGate.onDock.note &&
    sdGate.onUndock.sdStart &&
    sdGate.onUndock.logStart &&
    sdGate.onUndock.note === null &&
    sdGate.onUndock.title === "",
  JSON.stringify(sdGate),
);

/* SD logging on its own (START_LOGGING 0x92 / STOP_LOGGING 0x93): with no
   stream, and added to and taken from one. The page follows the sensor. */
const LOG_LOOK = `
  const $ = (id) => document.getElementById(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const look = () => ({
    logStart: !$('btnLogStart').disabled,
    logStop: !$('btnLogStop').disabled,
    sdStart: !$('btnSdStart').disabled,
    sdStop: !$('btnSdStop').disabled,
    streamStart: !$('btnStreamStart').disabled,
    streamStop: !$('btnStreamStop').disabled,
    streamStopTitle: $('btnStreamStop').title,
    note: !$('logOnlyNoteRow').hidden,
    sensorLogs: window.mockTransport.status.logging,
    flags: [...document.querySelectorAll('#statusFlags .flag.on')].map((e) => e.textContent),
  });
`;
const logOnly = await evaluate(`${LOG_LOOK}
  const before = look();
  $('btnLogStart').click();
  await wait(2000); // the start, then the read-back 1.2 s later
  const logging = look();
  $('btnLogStop').click();
  await wait(600);
  return { before, logging, stopped: look() };
`);
check(
  "Start SD logging logs with no stream, read back from the sensor; Stop SD logging ends it",
  logOnly.before.logStart &&
    !logOnly.before.logStop &&
    logOnly.logging.sensorLogs &&
    logOnly.logging.logStop &&
    !logOnly.logging.logStart &&
    !logOnly.logging.sdStart &&
    logOnly.logging.streamStart &&
    logOnly.logging.note &&
    logOnly.logging.flags.includes("SD logging") &&
    !logOnly.stopped.sensorLogs &&
    logOnly.stopped.logStart &&
    !logOnly.stopped.logStop &&
    !logOnly.stopped.note,
  JSON.stringify(logOnly),
);

const logAndStream = await evaluate(`${LOG_LOOK}
  $('btnStreamStart').click();
  await wait(800);
  const streaming = look();
  $('btnLogStart').click();
  await wait(800);
  const both = look();
  $('btnStreamStop').click();
  await wait(1000); // the stop drains the tail first
  const logLeft = look();
  $('btnLogStop').click();
  await wait(600);
  return { streaming, both, logLeft, done: look() };
`);
check(
  "a log added to a running stream; Stop stream then leaves it logging, and Stop SD logging ends it",
  logAndStream.streaming.logStart &&
    logAndStream.streaming.streamStop &&
    !logAndStream.streaming.sdStop &&
    logAndStream.both.sensorLogs &&
    logAndStream.both.logStop &&
    logAndStream.both.sdStop &&
    logAndStream.both.streamStop &&
    /logging/.test(logAndStream.both.streamStopTitle) &&
    !logAndStream.both.note &&
    logAndStream.logLeft.sensorLogs &&
    logAndStream.logLeft.logStop &&
    logAndStream.logLeft.streamStart &&
    !logAndStream.logLeft.streamStop &&
    logAndStream.logLeft.note &&
    !logAndStream.done.sensorLogs &&
    logAndStream.done.logStart &&
    !logAndStream.done.logStop,
  JSON.stringify(logAndStream),
);

/* DEV-1549: the clock set waits for the end of a session, on every firmware,
   with the reason beside it. Streaming already greyed it. An SD log on its own
   did not, and a set then stepped the log on released firmware or was held,
   unseen, on newer. Reading the clock is not held back by a log. */
const clockHold = await evaluate(`${LOG_LOOK}
  const clock = () => ({
    set: !$('btnSetClock').disabled,
    read: !$('btnReadClock').disabled,
    note: $('clockSetNoteRow').hidden ? null : $('clockSetNote').textContent,
    title: $('btnSetClock').title,
  });
  const idle = clock();
  $('btnLogStart').click();
  await wait(2000); // the start, then the read-back 1.2 s later
  const logging = clock();
  $('btnStreamStart').click();
  await wait(800);
  const both = clock();
  $('btnStreamStop').click();
  await wait(1000); // the stop drains the tail first
  $('btnLogStop').click();
  await wait(600);
  return { idle, logging, both, stopped: clock() };
`);
check(
  "Set device clock from host is held back, with the reason, while the sensor SD logs or streams, and offered again after the stop; Read device clock is not held back by a log",
  clockHold.idle.set &&
    clockHold.idle.note === null &&
    clockHold.idle.title === "" &&
    !clockHold.logging.set &&
    clockHold.logging.read &&
    /^Stop SD logging first/.test(clockHold.logging.note ?? "") &&
    clockHold.logging.title === clockHold.logging.note &&
    !clockHold.both.set &&
    /^Stop the stream and SD logging first/.test(clockHold.both.note ?? "") &&
    clockHold.stopped.set &&
    clockHold.stopped.note === null &&
    clockHold.stopped.title === "",
  JSON.stringify(clockHold),
);

/* Firmware that NACKs a log start it cannot carry out: the start fails with
   the reason, and the page claims no log. Here the card fault is one the
   sensor has not reported, so the page's own gate cannot hold the button. */
const logRefused = await evaluate(`${LOG_LOOK}
  window.mockTransport.status.nackRefusedLogStart = true;
  window.mockTransport.status.setQuietly({ sdBadFile: true });
  const lines = () => document.getElementById('log').textContent;
  const before = lines().length;
  $('btnLogStart').click();
  await wait(800);
  const after = look();
  const said = lines().slice(before);
  window.mockTransport.status.setQuietly({ sdBadFile: false });
  window.mockTransport.status.nackRefusedLogStart = false;
  return { after, said: said.slice(0, 400) };
`);
check(
  "a log start the firmware refuses (NACK) fails with the reason, and the page claims no log",
  !logRefused.after.sensorLogs &&
    logRefused.after.logStart &&
    !logRefused.after.logStop &&
    !logRefused.after.flags.includes("SD logging") &&
    /refused to start an SD log/.test(logRefused.said),
  JSON.stringify(logRefused),
);

/* The push and the answer to GET_STATUS are the same message built by the same
   function — this is the assertion that they stayed that way. */
check(
  "the status the mock pushes is byte for byte the status it answers a read with",
  await evaluate(`
    const pushed = Array.from(window.mockTransport.status.bytes()).slice(2);
    const answered = Array.from((await window.mockClient.getStatus()).raw);
    return JSON.stringify(pushed) === JSON.stringify(answered);
  `),
);

/* And over a byte stream, where the push has to be re-framed out of 3-byte
   dribbles before the client can see it at all — the framer has to know the
   platform's status length to find the message boundary, and getting that
   wrong is what swallows the ACK behind it. */
await goto(`${BASE}?mock=1&framed=0`);
check(
  "connect over the unframed transport for the push",
  (await evaluate(CONNECT)) === "connected via mock",
);
const dribbled = await evaluate(`
  ${FLAGS}
  const before = state();
  window.mockTransport.status.setDocked(true);
  await new Promise(r => setTimeout(r, 600));
  const onDock = state();
  /* A command straight after, to prove the re-framer consumed exactly the
     push and left the control channel usable. */
  onDock.stillTalks = (await window.mockClient.getStatus()).docked;
  return { before, onDock };
`);
check(
  "a push re-framed out of a 3-byte-at-a-time byte stream lands, and the link still works after it",
  !dribbled.before.docked &&
    dribbled.onDock.docked &&
    /^pushed /.test(dribbled.onDock.badge) &&
    dribbled.onDock.count === 9 &&
    dribbled.onDock.stillTalks === true,
  `${dribbled.before.badge} → ${dribbled.onDock.badge}`,
);
await goto(`${BASE}?mock=1`);
check(
  "reconnect framed for the teardown check",
  (await evaluate(CONNECT)) === "connected via mock",
);

// ---- and a sensor the page has let go cannot paint the panel any more
const letGo = await evaluate(`
  ${FLAGS}
  const transport = window.mockTransport;
  document.getElementById('btnDisconnect').click();
  await new Promise(r => setTimeout(r, 900));
  const after = state();
  transport.status.setDocked(true);
  await new Promise(r => setTimeout(r, 400));
  return { after, still: state(),
    flagsText: document.getElementById('statusFlags').textContent };
`);
check(
  "letting the sensor go clears the flags, and a late push cannot repaint them",
  letGo.after.badge === null &&
    letGo.after.count === 0 &&
    letGo.flagsText === "–" &&
    letGo.still.count === 0 &&
    letGo.still.badge === null,
  `flags "${letGo.flagsText}", badge ${JSON.stringify(letGo.after.badge)}`,
);
await send("Emulation.setDeviceMetricsOverride", {
  width: 1440,
  height: 1000,
  deviceScaleFactor: 1,
  mobile: false,
});

// ===========================================================================
// 5. The event log as a drawer docked to the bottom of the viewport.
// ===========================================================================
console.log("\n--- event log drawer ---");
await goto(`${BASE}?mock=1`);
// Start from no remembered preference, which is the state a first visit is in.
await evaluate(
  `try { localStorage.removeItem('shimmerCaptureLogDrawer'); } catch {} return 1;`,
);
await goto(`${BASE}?mock=1`);

const shut = await evaluate(`
  const d = document.getElementById('logDrawer');
  const box = d.getBoundingClientRect();
  return { attr: document.documentElement.dataset.logOpen,
    expanded: document.getElementById('btnLogDrawer').getAttribute('aria-expanded'),
    bodyDisplay: getComputedStyle(document.getElementById('logDrawerBody')).display,
    height: box.height, bottom: box.bottom, left: box.left,
    width: box.width, viewportW: document.documentElement.clientWidth,
    viewportH: document.documentElement.clientHeight,
    // Reserved, not overlaid: the page's own foot padding covers the bar.
    pagePad: parseFloat(getComputedStyle(document.querySelector('.page')).paddingBottom),
    last: document.getElementById('logLast').textContent };
`);
check(
  "with nothing remembered the drawer starts collapsed, docked to the bottom edge",
  shut.attr === "false" &&
    shut.expanded === "false" &&
    shut.bodyDisplay === "none" &&
    shut.height > 25 &&
    shut.height < 45 &&
    Math.abs(shut.bottom - shut.viewportH) < 1 &&
    shut.left === 0 &&
    Math.abs(shut.width - shut.viewportW) < 1 &&
    shut.pagePad >= shut.height,
  `${Math.round(shut.height)}px bar, page reserves ${Math.round(shut.pagePad)}px`,
);

check(
  "connect with the drawer collapsed",
  (await evaluate(CONNECT)) === "connected via mock",
);
const collapsed = await evaluate(`
  const alerts = () => document.querySelectorAll(
    '#log .log-line.sev-err, #log .log-line.sev-warn').length;
  const lines = [...document.querySelectorAll('#log .log-line')].map(l => l.textContent);
  const badge = document.getElementById('logBadge');
  const before = { badge: badge.textContent, hidden: badge.hidden, alerts: alerts(),
    last: document.getElementById('logLast').textContent,
    newest: lines.at(-1) };
  // Three warnings, one per call: disconnected, the panel has no client to
  // run the firmware's data-rate test against.
  document.getElementById('btnDisconnect').click();
  await new Promise(r => setTimeout(r, 400));
  const mid = alerts();
  for (let i = 0; i < 3; i++) await window.sdBrowser.measureLinkSpeed();
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 80)));
  return { before, mid, after: { badge: Number(document.getElementById('logBadge').textContent),
    hidden: document.getElementById('logBadge').hidden, alerts: alerts(),
    last: document.getElementById('logLast').textContent } };
`);
check(
  "collapsed it shows the newest line and badges the errors and warnings behind it",
  // The bar drops the date (same all session) and keeps the clock time.
  collapsed.before.newest.endsWith(collapsed.before.last) &&
    /^\d\d:\d\d:\d\d: /.test(collapsed.before.last) &&
    Number(collapsed.before.badge) === collapsed.before.alerts &&
    collapsed.before.hidden === false &&
    collapsed.after.alerts === collapsed.mid + 3 &&
    collapsed.after.badge === collapsed.after.alerts &&
    /data-rate test/.test(collapsed.after.last),
  `badge ${collapsed.before.badge} → ${collapsed.after.badge}, bar "${collapsed.after.last}"`,
);

const opened = await evaluate(`
  /* More than a drawer's worth of log, so sticking to the tail means
     something. The web SDK's own logging used to provide it; on host-core
     (DEV-1647) the log is shorter, so the check makes its own: each call
     warns at once while disconnected. */
  for (let i = 0; i < 30; i++) await window.sdBrowser.measureLinkSpeed();
  document.getElementById('btnLogDrawer').click();
  await new Promise(r => requestAnimationFrame(r));
  const d = document.getElementById('logDrawer');
  const panel = document.getElementById('log');
  const box = d.getBoundingClientRect();
  const bar = document.querySelector('#tabConfig .action-bar').getBoundingClientRect();
  const opened = { badge: document.getElementById('logBadge').hidden,
    expanded: document.getElementById('btnLogDrawer').getAttribute('aria-expanded'),
    height: box.height, width: box.width, viewportW: document.documentElement.clientWidth,
    logWidth: panel.getBoundingClientRect().width,
    // The log's own stick-to-the-tail, restored as the panel becomes visible.
    atTail: panel.scrollHeight - panel.scrollTop - panel.clientHeight < 4,
    scrollHeight: panel.scrollHeight,
    // Nothing is covered: the sticky action bar stops above the drawer.
    actionBarClear: bar.bottom <= box.top + 1,
    pagePad: parseFloat(getComputedStyle(document.querySelector('.page')).paddingBottom),
    everyControl: ['logFilter','logSeverity','chkRawBytes','chkRawData','btnLogClear','btnLogDownload','logCount']
      .filter(id => document.getElementById('logDrawerBody').contains(document.getElementById(id))).length };
  // While it is open the badge stays out of the way.
  await window.sdBrowser.measureLinkSpeed();
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 80)));
  opened.badgeStillHidden = document.getElementById('logBadge').hidden;
  return opened;
`);
check(
  "opening clears the badge, keeps the full page width and covers nothing",
  opened.badge === true &&
    opened.badgeStillHidden === true &&
    opened.expanded === "true" &&
    opened.height > 200 &&
    Math.abs(opened.width - opened.viewportW) < 1 &&
    opened.logWidth > opened.viewportW * 0.9 &&
    opened.atTail &&
    opened.scrollHeight > 400 &&
    opened.actionBarClear &&
    opened.pagePad >= opened.height &&
    opened.everyControl === 7,
  `${Math.round(opened.height)}px tall, log ${Math.round(opened.logWidth)} of ${opened.viewportW}px, all 7 controls kept`,
);

/* ---- and an alert that arrives while the drawer is OPEN but scrolled back
   through history still badges. An error nobody can see is an error nobody
   scrolled to, whether the drawer is shut or merely showing older lines —
   which is the whole reason the log moved to the bottom of the viewport. */
const badgeAway = await evaluate(`
  const panel = document.getElementById('log');
  const el = document.getElementById('logBadge');
  const badge = () => (el.hidden ? 0 : Number(el.textContent));
  const away = () => panel.scrollHeight - panel.scrollTop - panel.clientHeight >= 60;
  panel.scrollTop = 0;
  panel.dispatchEvent(new Event('scroll'));
  await new Promise(r => setTimeout(r, 100));
  const out = { open: document.documentElement.dataset.logOpen,
    scrolledAway: away(), before: badge() };
  // One warning: disconnected, the panel has no client to measure against.
  await window.sdBrowser.measureLinkSpeed();
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 120)));
  out.whileAway = badge();
  out.heldPosition = panel.scrollTop;
  out.stillAway = away();
  // Coming back to the newest line is as much an acknowledgement as opening.
  panel.scrollTop = panel.scrollHeight;
  panel.dispatchEvent(new Event('scroll'));
  await new Promise(r => setTimeout(r, 150));
  out.afterReturn = badge();
  return out;
`);
check(
  "an alert badges while the drawer is open but scrolled away, and clears on return",
  badgeAway.open === "true" &&
    badgeAway.scrolledAway &&
    badgeAway.before === 0 &&
    badgeAway.whileAway === 1 &&
    badgeAway.heldPosition === 0 &&
    badgeAway.stillAway &&
    badgeAway.afterReturn === 0,
  `badge ${badgeAway.before} → ${badgeAway.whileAway} → ${badgeAway.afterReturn}, ` +
    `scroll held at ${badgeAway.heldPosition}`,
);

await goto(`${BASE}?mock=1`);
const remembered = await evaluate(`
  const open = document.documentElement.dataset.logOpen;
  document.getElementById('btnLogDrawer').click();
  return { afterReload: open,
    stored: (() => { try { return localStorage.getItem('shimmerCaptureLogDrawer'); }
      catch { return 'unreadable'; } })() };
`);
await goto(`${BASE}?mock=1`);
const remembered2 = await evaluate(
  `return document.documentElement.dataset.logOpen;`,
);
check(
  "the drawer remembers open and closed across a reload",
  remembered.afterReload === "true" &&
    remembered.stored === "closed" &&
    remembered2 === "false",
  `reopened ${remembered.afterReload}, then reclosed → ${remembered2}`,
);

await send("Emulation.setDeviceMetricsOverride", {
  width: 375,
  height: 812,
  deviceScaleFactor: 1,
  mobile: false,
});
const sheet = await evaluate(`
  document.getElementById('btnLogDrawer').click();
  await new Promise(r => requestAnimationFrame(r));
  const box = document.getElementById('logDrawer').getBoundingClientRect();
  return { left: box.left, width: box.width, height: box.height,
    viewportW: document.documentElement.clientWidth,
    viewportH: document.documentElement.clientHeight,
    bottom: box.bottom,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
`);
check(
  "at 375px it stays a full-width bottom sheet and still scrolls nothing sideways",
  sheet.left === 0 &&
    Math.abs(sheet.width - sheet.viewportW) < 1 &&
    Math.abs(sheet.bottom - sheet.viewportH) < 1 &&
    sheet.height > sheet.viewportH * 0.5 &&
    sheet.overflow <= 0,
  `${Math.round(sheet.width)}x${Math.round(sheet.height)} on a ${sheet.viewportW}x${sheet.viewportH} screen`,
);
await evaluate(
  `try { localStorage.removeItem('shimmerCaptureLogDrawer'); } catch {} return 1;`,
);
await send("Emulation.setDeviceMetricsOverride", {
  width: 1440,
  height: 1000,
  deviceScaleFactor: 1,
  mobile: false,
});

// ===========================================================================
// A firmware below the SD-transfer gate. v1.01.009 and v1.01.010 serve the
// protocol and corrupt every block, so the tab has to refuse them by version
// — the same "permanent" branch the USB dock link takes.
// ===========================================================================
console.log("\n--- firmware below the SD-transfer gate ---");
await goto(`${BASE}?mock=1&fw=1.01.010`);
check("connect to a sensor on v1.01.010", (await evaluate(CONNECT)) === "connected via mock");
const oldFw = await evaluate(`
  const btn = document.getElementById('tabBtnSd');
  return { fw: document.getElementById('idFw').textContent,
    tabDisabled: btn.disabled, title: btn.title,
    banner: document.getElementById('sdBanner').textContent,
    bannerKind: document.getElementById('sdBanner').className,
    selected: document.querySelector('.tabs [aria-selected="true"]').dataset.tab,
    streamTab: !document.getElementById('tabBtnStream').disabled,
    logs: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /SD file transfer/.test(l)) };
`);
check(
  "v1.01.010 closes the SD tab and says which firmware version is needed",
  oldFw.fw === "LogAndStream v1.01.010" &&
    oldFw.tabDisabled &&
    /v1\.01\.011 or later/.test(oldFw.banner) &&
    /corrupt every block/.test(oldFw.banner) &&
    oldFw.bannerKind === "banner warn" &&
    oldFw.title === oldFw.banner &&
    oldFw.selected === "tabGeneral" &&
    oldFw.streamTab &&
    oldFw.logs.length === 1,
  oldFw.banner.slice(0, 90) + "…",
);

// ===========================================================================
// The gate is per generation (DEV-1517). Only a Shimmer3R serves SD file
// transfer: log-and-stream-common builds the module and its opcodes for
// SHIMMER3R alone, and the Shimmer3 numbers its LogAndStream releases on a
// line of its own, so the Shimmer3R's v1.01.011 says nothing about it. The
// page used to tell a Shimmer3 on v1.01.009 to update to Shimmer3R firmware,
// and would have opened the tab for one on v1.01.011. Each refusal names its
// own reason, and none of them sends an SD command.
// ===========================================================================
console.log("\n--- SD transfer refused per generation ---");
const SD_REFUSAL = `
  const btn = document.getElementById('tabBtnSd');
  const sdOps = new Set([0xcc, 0xc2, 0xc4, 0xc7, 0xc8, 0xca]);
  return { tabDisabled: btn.disabled, title: btn.title,
    banner: document.getElementById('sdBanner').textContent,
    bannerKind: document.getElementById('sdBanner').className,
    streamTab: !document.getElementById('tabBtnStream').disabled,
    sdWrites: (window.mockTransport.writes ?? [])
      .filter(w => sdOps.has((w.bytes ?? w.data)[0])).length,
    logs: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /SD file transfer/.test(l)) };
`;
const refusedSd = (r) =>
  r.tabDisabled &&
  r.bannerKind === "banner warn" &&
  r.title === r.banner &&
  r.streamTab &&
  r.sdWrites === 0 &&
  r.logs.length === 1;

for (const fw of ["1.01.009", "1.01.022"]) {
  await goto(`${BASE}?mock=1&hw=3&fw=${fw}`);
  check(`connect to a Shimmer3 on v${fw}`, (await evaluate(CONNECT)) === "connected via mock");
  const s3 = await evaluate(SD_REFUSAL);
  check(
    `a Shimmer3 on v${fw} closes the SD tab as a Shimmer3, not as old Shimmer3R firmware`,
    refusedSd(s3) &&
      /^Wireless transfer of SD-logged files is only supported on Shimmer3R\./.test(s3.banner) &&
      /Dock this Shimmer3/.test(s3.banner) &&
      !/LogAndStream_Shimmer3R|v1\.01\.011|corrupt/.test(s3.banner),
    s3.banner.slice(0, 90) + "…",
  );
}

await goto(`${BASE}?mock=1&fw=1.01.008`);
check("connect to a Shimmer3R on v1.01.008", (await evaluate(CONNECT)) === "connected via mock");
const s3rOld = await evaluate(SD_REFUSAL);
check(
  "a Shimmer3R before v1.01.009 is told it does not serve SD transfer, not that it corrupts",
  refusedSd(s3rOld) &&
    /v1\.01\.008 does not serve SD file transfer/.test(s3rOld.banner) &&
    /LogAndStream_Shimmer3R v1\.01\.011 or later/.test(s3rOld.banner) &&
    !/corrupt/.test(s3rOld.banner),
  s3rOld.banner.slice(0, 90) + "…",
);

await goto(`${BASE}?mock=1&hw=none`);
if (
  await connectUnidentified(
    "connect to a sensor that will not say its hardware",
  )
) {
  const unknownHw = await evaluate(SD_REFUSAL);
  check(
    "a sensor that does not report its hardware version gets no SD tab, and is told why",
    refusedSd(unknownHw) &&
      /did not report its hardware version/.test(unknownHw.banner),
    unknownHw.banner.slice(0, 90) + "…",
  );
} else {
  skipCheck(
    "a sensor that does not report its hardware version gets no SD tab, and is told why",
    UNIDENTIFIED_ON_CORE,
  );
}

// ===========================================================================
// Every panel competes for one link, so every panel's "why can't I" text has
// to know about every OTHER panel's busy flag. Each was written with the
// panels that existed at the time, so each new panel silently aged the ones
// written before it, and a control could grey out with nothing on screen.
// Source-level on purpose: driving four concurrent link holders through the
// UI is slow and flaky, and what needs pinning is that adding a holder
// teaches every panel about it.
// ===========================================================================
// The ExG preset path. Nothing here touched ExG until the 0.1.24 re-vendor
// turned a working apply into a refusal -- the new helpers READ the banks
// before writing where the old ones wrote blind, and the mock only served the
// write. The bytes are asserted, not just the call: a preset that reaches the
// wire with the wrong PGA gain looks exactly like one that is right. The bytes
// expected are the ones the Java driver writes (DEV-1607). This block used to
// say three of them were wrong in the shipped bundle; they were the driver's
// values, judged against the commented-out arrays in SensorEXG.java.
// ===========================================================================
// Device time is a PLAIN UNIX EPOCH: the page writes Date.now() and renders
// what comes back with the host's own formatter, so the timezone is applied
// exactly once, on the way to the screen. It used to be local civil time with
// the offset baked into the value, which had to be read back with the UTC
// accessors instead -- so a half-migrated page shifts it twice. Invisible in
// UTC, which is where a CI box and most benches sit, so the checks run under
// an emulated +09:00 where a double shift is nine hours wide.
// ===========================================================================
// One SDK copy, reached one way. Two module instances means two class
// identities, and `client.connect()` does
// `if (t instanceof WebBluetoothTransport) this.device = t.device`, which then
// silently stops matching -- nothing throws, one instanceof just goes quiet.
//
// In webBLEDemos this rule was about the Chrome extension, which had to carry
// a private copy because only its own folder is packed for the store, and the
// check caught this harness importing THAT copy after the shared one moved to
// /vendor. The extension stayed behind in webBLEDemos when this page split
// out, so the specific trap is gone and the rule is not: there is exactly one
// bundle here, and every import must land on it.
// ===========================================================================
console.log("\n--- one SDK copy, reached one way ---");
/* Checked over HTTP rather than on disk, so it tests what is actually served,
   and by resolving each specifier rather than string-matching it, so a new way
   of spelling a wrong path cannot slip past. Extend this list when something
   starts importing the SDK -- and when something stops. */
const SDK_CONSUMERS = [
  "index.html",
  "common/audio-panel.js",
  "common/brand-editor.js",
  "common/bt-module-update.js",
  "common/calibration-editor.js",
  "common/device-clock.js",
  "common/event-channel-panel.js",
  "common/exg-panel.js",
  "common/factory-test-panel.js",
  "common/kinematic-block-editor.js",
  "common/rtc-drift-panel.js",
  "common/sd-browser.js",
  "common/sr-number-panel.js",
  "common/stream-stats.js",
  "common/dev/mock-shimmer3r.js",
];
const THE_BUNDLE = new URL("vendor/shimmer-web-sdk.esm.js", BASE).href;
const strayImports = [];
for (const f of SDK_CONSUMERS) {
  const text = await (await fetch(new URL(f, BASE))).text();
  /* Doc-comment examples are matched too, on purpose: they are what the next
     page copies from, so a stale one is a defect waiting to be pasted. */
  for (const m of text.matchAll(
    /from\s+["']([^"']*shimmer-web-sdk[^"']*)["']/g,
  )) {
    const resolved = new URL(m[1], new URL(f, BASE)).href;
    if (resolved !== THE_BUNDLE) strayImports.push(`${f} -> ${m[1]}`);
  }
}
check(
  "every SDK import resolves to the one vendored bundle",
  strayImports.length === 0,
  strayImports.length
    ? strayImports.join(", ")
    : `${SDK_CONSUMERS.length} files checked`,
);

/* And that bundle is actually there to be reached. A consumer list that all
   agrees on a path nobody serves would pass the check above. */
const sharedCopy = await fetch(THE_BUNDLE);
const sharedText = sharedCopy.ok ? await sharedCopy.text() : "";
check(
  "the vendored bundle is served",
  sharedCopy.ok && sharedText.includes("WebBluetoothTransport"),
  `${sharedCopy.status}/${sharedText.length}B`,
);

// ===========================================================================
console.log("\n--- device time is not shifted twice ---");
await send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Tokyo" });
await goto(`${BASE}?mock=1`);
check("connect under an emulated +09:00", (await evaluate(CONNECT)) === "connected via mock");

const clocks = await evaluate(`
  document.getElementById('btnSetClock').click();
  await new Promise(r => setTimeout(r, 700));
  document.getElementById('btnRefreshDevice')?.click();
  await new Promise(r => setTimeout(r, 900));
  const rwc = document.getElementById('rwcValue').textContent;
  return {
    offsetMin: new Date().getTimezoneOffset(),
    rwc,
    host: document.getElementById('hostClock').textContent,
  };
`);

/* Both lines are "YYYY-MM-DD HH:MM:SS"; the RWC one carries a tick count
   after it. Compare to the minute: the two reads are a beat apart. */
const toMinute = (text) => (text ?? "").trim().slice(0, 16);
const rwcMinute = toMinute(clocks.rwc);
const hostMinute = toMinute(clocks.host);
/* Compared with a minute of tolerance, not as strings. The two values are
   read a beat apart, so a string compare fails whenever the clock happens to
   tick between them -- a flake that says "timezone bug" when there is none.
   The bug this is looking for is hours wide; a minute is noise. */
const asMinutes = (t) => {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(t);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000 : NaN;
};
const driftMinutes = Math.abs(asMinutes(rwcMinute) - asMinutes(hostMinute));
check(
  "the browser really is nine hours off UTC for this check",
  clocks.offsetMin === -540,
  `getTimezoneOffset() = ${clocks.offsetMin}`,
);
check(
  "a clock set from the host reads back as the same wall clock, not offset by the timezone",
  rwcMinute.length === 16 && Number.isFinite(driftMinutes) && driftMinutes <= 1,
  `device ${rwcMinute || "(empty)"} vs host ${hostMinute} (${driftMinutes} min apart)`,
);
/* Same domain, same hazard, and the existing calibration check cannot see it:
   it asserts the date only, so an offset that does not cross midnight leaves
   it green.

   This used to assert that a stored stamp reads IDENTICALLY in Tokyo and in
   UTC, which was right while device time was local civil time -- the offset
   lived inside the value, so the value had to render the same everywhere.
   The page now treats the sensor's real-world clock as what it actually is,
   a plain Unix epoch in UTC: written with Date.now(), read back through the
   host's own formatter. A true epoch renders in LOCAL time by definition, so
   "identical everywhere" is now false by design and asserting it would be
   asserting the bug.
   The property that survives the change -- and the one that catches a double
   shift just as well -- is that the same stored instant reads exactly one
   timezone apart: 540 minutes later in Tokyo than in UTC. A stamp shifted
   twice is 1080 minutes out, an unshifted one is 0, and neither is 540.

   THIS CHECK IS RED as it stands, and it is right to be: the migration is
   half done. The page's own clock card renders through formatClock(), which
   reads a Date with the LOCAL accessors, but common/calibration-editor.js
   still has formatStamp() on the getUTC* accessors the old local-civil
   convention required. readStamp() already hands it a true epoch, so the same
   instant now comes out in local time on the Configure tab and in UTC on the
   Calibration tab -- nine hours apart on a Tokyo bench, and identical on the
   UTC box where nobody would notice. The fix is formatStamp's five accessors;
   until then this is the one readout left on the old convention. */
const stampTokyo = await evaluate(`
  ${CAL}
  document.querySelector('.tabs [data-tab=tabCal]').click();
  role('read').click();
  await new Promise(r => setTimeout(r, 2500));
  const c = P().querySelector('[data-cal-sensor="lnAccel"]');
  return c.querySelector('[data-cal-as-of]')?.textContent ?? '';
`);
/* Explicitly UTC, not "" — clearing the override returns the page to THIS
   MACHINE's zone, which is an hour off UTC for half the year, and the
   assertion below would then be 480 minutes on a summer afternoon in
   Dublin and 540 in January. The check is about the page, not the bench. */
await send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
await goto(`${BASE}?mock=1`);
await evaluate(CONNECT);
const stampUtc = await evaluate(`
  ${CAL}
  document.querySelector('.tabs [data-tab=tabCal]').click();
  role('read').click();
  await new Promise(r => setTimeout(r, 2500));
  const c = P().querySelector('[data-cal-sensor="lnAccel"]');
  return c.querySelector('[data-cal-as-of]')?.textContent ?? '';
`);
/* Reuses the same "YYYY-MM-DD HH:MM" -> minutes parser as the readback check
   above, so nothing about the date is hard-coded: the mock seeds whatever
   instant it likes and the assertion is on the difference alone. The stamp is
   rendered as "as of <date>", so the date is picked out of the sentence. */
const stampDate = (t) =>
  /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.exec(t ?? "")?.[0] ?? "";
const stampApart =
  asMinutes(stampDate(stampTokyo)) - asMinutes(stampDate(stampUtc));
check(
  "a calibration stamp reads exactly nine hours later in Tokyo than in UTC",
  stampDate(stampTokyo).length === 16 && stampApart === 540,
  `+09:00 "${stampTokyo}" vs UTC "${stampUtc}" (${stampApart} min apart, want 540)`,
);
// Back to this machine's own zone for everything after this section.
await send("Emulation.setTimezoneOverride", { timezoneId: "" });

// ===========================================================================
console.log("\n--- a clock set made while the sensor logs unseen ---");
/* DEV-1549. The button is held while the page knows the sensor is sensing.
   This is a log it does not know about, one started before it connected or
   whose push the link lost, so the set goes out. The status read after it
   says the sensor is logging, and the page says so rather than "set". Run
   against both firmware behaviours: `rwcDefer=1` holds the set until the log
   stops (DEV-1539), and the default applies it at once, as released firmware
   up to v1.01.027 does. The sensor starts nine hours out, its clock on Tokyo
   civil time, so a set that waited and a set that took read differently. */
await send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Tokyo" });
const UNSEEN_LOG_SET = `
  const $ = (id) => document.getElementById(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // The sensor's clock minus this host's, in hours to two places.
  const offH = () =>
    Math.round((window.mockTransport.rtc.deviceNowMs() - Date.now()) / 36000) / 100;
  const toasts = () =>
    [...document.querySelectorAll('.toast')].map((t) => t.textContent);
  window.mockTransport.status.logQuietly(true);
  const offered = !$('btnSetClock').disabled;
  const before = offH();
  $('btnSetClock').click();
  await wait(2500);
  const during = {
    off: offH(),
    pending: window.mockTransport.rtc.setPending,
    held: $('btnSetClock').disabled,
    note: $('clockSetNoteRow').hidden ? null : $('clockSetNote').textContent,
    toasts: toasts(),
  };
  $('btnLogStop').click();
  await wait(800);
  return {
    offered,
    before,
    during,
    after: {
      off: offH(),
      pending: window.mockTransport.rtc.setPending,
      offered: !$('btnSetClock').disabled,
    },
  };
`;
const saidLogging = (r) =>
  r.during.toasts.some((t) =>
    /was logging to its SD card when the set arrived/.test(t),
  ) && !r.during.toasts.some((t) => /Sensor clock set from this host/.test(t));

await goto(`${BASE}?mock=1&rwcDefer=1&clockBase=local`);
check(
  "connect to a sensor that holds a clock set made while it senses",
  (await evaluate(CONNECT)) === "connected via mock",
);
const heldSet = await evaluate(UNSEEN_LOG_SET);
check(
  "a set the sensor holds until its log stops is reported as waiting, not as set, and the clock moves only at the stop",
  heldSet.offered &&
    heldSet.before === 9 &&
    heldSet.during.pending &&
    heldSet.during.off === 9 &&
    heldSet.during.held &&
    /^Stop SD logging first/.test(heldSet.during.note ?? "") &&
    saidLogging(heldSet) &&
    !heldSet.after.pending &&
    heldSet.after.off === 0 &&
    heldSet.after.offered,
  JSON.stringify(heldSet),
);

/* DEV-1549 and DEV-1553 together: the firmware applies a held set when
   `sensing` clears, at the end of the stop, so a set held during an unseen
   log waits through the tail of the stop that ends it. Meanwhile the button
   says the stop is still finishing. A fresh sensor, nine hours out again. */
await goto(`${BASE}?mock=1&rwcDefer=1&clockBase=local`);
check(
  "connect again for a held set across a stop's tail",
  (await evaluate(CONNECT)) === "connected via mock",
);
const tailSet = await evaluate(`
  const $ = (id) => document.getElementById(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const offH = () =>
    Math.round((window.mockTransport.rtc.deviceNowMs() - Date.now()) / 36000) / 100;
  const look = () => ({
    tail: window.mockTransport.status.stopTailRunning,
    pending: window.mockTransport.rtc.setPending,
    off: offH(),
    held: $('btnSetClock').disabled,
    note: $('clockSetNoteRow').hidden ? null : $('clockSetNote').textContent,
  });
  window.mockTransport.status.logQuietly(true);
  $('btnSetClock').click();
  await wait(2500);
  window.mockTransport.status.stopTail(2000);
  $('btnLogStop').click();
  await wait(700);
  const inTail = look();
  await wait(3000);
  const after = look();
  window.mockTransport.status.stopTail(0);
  return { inTail, after };
`);
check(
  "a set held during a log waits through the stop's tail and is applied when the sensor stops sensing, with the button saying the stop is still finishing",
  tailSet.inTail.tail &&
    tailSet.inTail.pending &&
    tailSet.inTail.off === 9 &&
    tailSet.inTail.held &&
    /still finishing the stop/.test(tailSet.inTail.note ?? "") &&
    !tailSet.after.tail &&
    !tailSet.after.pending &&
    tailSet.after.off === 0 &&
    !tailSet.after.held &&
    tailSet.after.note === null,
  JSON.stringify(tailSet),
);

await goto(`${BASE}?mock=1&clockBase=local`);
check(
  "connect to a sensor that applies a clock set at once",
  (await evaluate(CONNECT)) === "connected via mock",
);
const steppedSet = await evaluate(UNSEEN_LOG_SET);
check(
  "on firmware that applies it at once the clock moves inside the log, and the page still says the sensor was logging rather than claiming a clean set",
  steppedSet.offered &&
    steppedSet.before === 9 &&
    !steppedSet.during.pending &&
    steppedSet.during.off === 0 &&
    steppedSet.during.held &&
    saidLogging(steppedSet) &&
    steppedSet.after.off === 0 &&
    steppedSet.after.offered,
  JSON.stringify(steppedSet),
);
await send("Emulation.setTimezoneOverride", { timezoneId: "" });

// ===========================================================================
console.log("\n--- ExG presets ---");
/* On an ExG board, an SR47 (DEV-1647). A Shimmer3R has the ExG settings only
   with one (the Java driver's listOfCompatibleVersionInfoExgGeneral), and
   host-core writes no ExG registers on any other board; on the mock's default
   board this pass tested a write a real sensor would have no chips for. */
await goto(`${BASE}?mock=1&srBoard=47-4-0`);
check("connect for the ExG pass", (await evaluate(CONNECT)) === "connected via mock");

/* The ExG block (DEV-1651): Consensys's ECG/EMG tile, as a row of mode tiles
   (Off, ECG, EMG, ExG Test, Respiration, Three Unipolar Inputs), a gain for all four channels, a
   resolution and the advanced settings. Every edit lands in the working image
   (both banks and the ExG bits), so what is checked after Apply is the image
   read back from the sensor, which is the same on both engines. */
const EXG = `
  const tile = (id) => document.getElementById('exgMode-' + id);
  const settle = () => new Promise(r => setTimeout(r, 200));
  const pick = async (id) => {
    const t = tile(id);
    t.checked = true;
    t.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  const choose = async (id, value) => {
    const s = document.getElementById(id);
    s.value = String(value);
    s.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  const apply = async () => {
    document.getElementById('btnApply').click();
    for (let i = 0; i < 150 && document.getElementById('btnApply').disabled; i++)
      await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 900));
  };
  const hex = (a) => Array.from(a, b => b.toString(16).padStart(2, '0')).join(' ');
  const bank = (key) => {
    const v = document.querySelector('#configForm .field[data-field-key="' + key + '"] input')?.value ?? '';
    return (v.replace(/[^0-9a-f]/gi, '').match(/../g) ?? []).map(h => h.toLowerCase());
  };
  const view = () => ({
    modes: [...document.querySelectorAll('#exgModes input[name=exgMode]')]
      .filter(i => !i.closest('label').hidden)
      .map(i => ({ id: i.value, checked: i.checked, disabled: i.disabled,
        title: i.closest('label').title })),
    gain: document.getElementById('exgGain').selectedOptions[0]?.textContent ?? '',
    gainDisabled: document.getElementById('exgGain').disabled,
    resolution: document.getElementById('exgResolution').value,
    state: document.getElementById('exgState').textContent,
    streams: document.getElementById('exgStreams').textContent,
    exg1: bank('exg1'),
    exg2: bank('exg2'),
  });
`;

/* The library's own answer for an edit, in the page: the vendored host-core
   loaded a second time, its Configuration made from the bytes given with the
   connected device's identity, `fn` applied, and the bytes it leaves. What the
   tab wrote on host-core is held to this, byte for byte (DEV-1797). */
const HC_REF = `
  const hcRef = async (bytes, fn) => {
    const ls = await import('./vendor/host-core/logandstream.js');
    const { loadWasm } = await import('./vendor/host-core/wasm.js');
    window.__hcRefLib ??= await loadWasm(await (await fetch('./vendor/host-core/shimmer_host_core.wasm')).arrayBuffer());
    const c = ls.Configuration.fromBytes(window.__hcRefLib, bytes,
      window.mockClient.session.protocol.deviceIdentity);
    try { fn(c); return c.bytes; } finally { c.close(); }
  };
  const imageNow = () => Uint8Array.from([...document.querySelectorAll('#hexview .hexview-byte:not(.blank)')]
    .map(s => parseInt(s.textContent, 16)));
`;

const exgFirst = await evaluate(`${EXG}
  return view();
`);
check(
  "the ExG block offers Consensys's five modes and Off, Respiration included on an SR47",
  ["off", "ecg", "emg", "test-signal", "respiration", "three-unipolar"].every(
    (id) => exgFirst.modes.some((m) => m.id === id && !m.disabled),
  ),
  JSON.stringify(
    exgFirst.modes.map((m) => `${m.id}${m.disabled ? " (disabled)" : ""}`),
  ),
);

const exg = await evaluate(`${EXG}
  const t = window.mockTransport;
  await pick('test-signal');
  const picked = view();
  const before = t.writes.length;
  await apply();
  const after = t.writes.slice(before).map(w => w.bytes);
  const firstSet = after.findIndex(b => b[0] === 0x61);
  return {
    picked,
    readBack: view(),
    banks: after.filter(b => b[0] === 0x61).map(b => ({ chip: b[1], regs: hex(b.slice(4)) })),
    getAfterSet: firstSet >= 0 && after.slice(firstSet).some(b => b[0] === 0x63),
    confirm: window.__confirm ?? '',
    refused: Array.from(document.querySelectorAll('#log .log-line'))
      .some(n => /refused .*ExG registers/i.test(n.textContent)),
  };
`);
check(
  "picking ExG Test puts the test-signal registers in the image at 24-bit, Consensys's default width",
  /ExG Test, 24-bit, gain 1/.test(exg.picked.state) &&
    exg.picked.resolution === "24bit",
  exg.picked.state,
);
check(
  "and the confirm names the ExG change in words",
  /ExG: .* → ExG Test, 24-bit, gain 1/.test(exg.confirm),
  (exg.confirm.match(/ExG:[^\n]*/) ?? ["no ExG line"])[0],
);
/* CH1SET/CH2SET are regs[3] and regs[4]. Bits 6:4 are the PGA gain, and
   the Java driver writes 0x15 for the test signal: gain 1, test-signal input,
   on all four channels. Enabling the sensor runs ShimmerObject.setEXGTestSignal,
   which calls setExGGainSetting(GAIN_1). Consensys and shimmer-host-core write
   0x15 too.

   This check used to expect 0x05 (gain 6) and call that "the driver's PGA
   gain". It came from the commented-out byte array above
   SensorEXG.setEXGTestSignal, which is not what the driver writes, and the SDK
   carried the same mistake until 0.5.28 (DEV-1607). The 0x15 it called "the
   old bundle's" was the right value.

   Judged on the image read back after Apply, which is the sensor's own copy
   on both engines. */
check(
  "after Apply the sensor holds the test signal at the Java driver's gain: 0x15, gain 1, on all four channels",
  !exg.refused &&
    exg.readBack.exg1[3] === "15" &&
    exg.readBack.exg1[4] === "15" &&
    exg.readBack.exg2[3] === "15" &&
    exg.readBack.exg2[4] === "15",
  exg.refused
    ? "the sensor refused it"
    : `chip 1 ${exg.readBack.exg1.join(" ")} | chip 2 ${exg.readBack.exg2.join(" ")}`,
);
check(
  "and the block shows what was read back: ExG Test, 24-bit, gain 1",
  exg.readBack.modes.find((m) => m.checked)?.id === "test-signal" &&
    /ExG Test, 24-bit, gain 1/.test(exg.readBack.state) &&
    exg.readBack.gain === "1",
  `${exg.readBack.modes.find((m) => m.checked)?.id} | ${exg.readBack.state} | gain ${exg.readBack.gain}`,
);
/* The web SDK writes the banks to the chips again after the image and reads
   them back, which is what moves its stream calibration to the new gain.
   host-core's writeExgRegisters sends SET_EXG_REGS only for a chip that
   differs from the configuration just written, so it has nothing to send. */
if (ENGINE === "sdk") {
  check(
    "the web SDK writes both banks with SET_EXG_REGS and reads them back",
    exg.banks.length === 2 && exg.getAfterSet,
    `${exg.banks.length} SET_EXG_REGS writes, read back: ${exg.getAfterSet}`,
  );
}

const resp = await evaluate(`${EXG}
  await choose('exgResolution', '16bit');
  await pick('respiration');
  // Gain 8 is setting 5.
  await choose('exgGain', 5);
  const picked = view();
  const phase32 = document.getElementById('exgKnob-respirationPhase').options.length;
  await choose('exgKnob-respirationFrequency', 1);
  const phase64 = document.getElementById('exgKnob-respirationPhase').options.length;
  const refs = [...document.getElementById('exgKnob-referenceElectrode').options].map(o => o.textContent);
  const knobsShown = [...document.querySelectorAll('[data-exg-knob]')]
    .filter(w => !w.hidden).map(w => w.dataset.exgKnob);
  await apply();
  return { picked, phase32, phase64, refs, knobsShown, readBack: view() };
`);
check(
  "Respiration at 16-bit, gain 8: chip 2 runs the respiration circuit and every channel is at gain 8",
  /Respiration, 16-bit, gain 8/.test(resp.readBack.state) &&
    resp.readBack.modes.find((m) => m.checked)?.id === "respiration" &&
    // REG9 (index 8) bits 7 and 6: demodulation and modulation on.
    (parseInt(resp.readBack.exg2[8], 16) & 0xc0) === 0xc0 &&
    [
      resp.readBack.exg1[3],
      resp.readBack.exg1[4],
      resp.readBack.exg2[3],
      resp.readBack.exg2[4],
    ].every((r) => (parseInt(r, 16) & 0x70) === 0x50),
  `${resp.readBack.state} | chip 1 ${resp.readBack.exg1.join(" ")} | chip 2 ${resp.readBack.exg2.join(" ")}`,
);
check(
  "the advanced settings are Consensys's for respiration, with the phase list following the frequency",
  resp.knobsShown.includes("respirationFrequency") &&
    resp.knobsShown.includes("leadOffDetection") &&
    resp.phase32 === 16 &&
    resp.phase64 === 8 &&
    resp.refs.join(",") === "Fixed Potential",
  `${resp.knobsShown.join(",")}; phases ${resp.phase32}/${resp.phase64}; refs ${resp.refs.join(",")}`,
);

/* Three Unipolar Inputs (DEV-1683), picked from its tile: the Java driver's
   setExgThreeUnipolarInput registers (gain 4; chip 1's channels and chip 2's
   CH2 RLDIN to the negative input, chip 2's CH1 shorted), reference Fixed
   Potential, and lead-off as the driver sets it in this mode, with chip 1's
   CH1 negative input (RLDIN) left unsensed. Then a stream, which names the
   three traces and leaves out chip 2's shorted CH1, as Consensys and
   shimmer-host-core do. */
const tu = await evaluate(`${EXG}
  await choose('exgResolution', '24bit');
  await pick('three-unipolar');
  const picked = view();
  const refSelect = document.getElementById('exgKnob-referenceElectrode');
  const refs = [...refSelect.options].map(o => o.textContent);
  const ref = refSelect.selectedOptions[0]?.textContent ?? '';
  const knobsShown = [...document.querySelectorAll('[data-exg-knob]')]
    .filter(w => !w.hidden).map(w => w.dataset.exgKnob);
  await choose('exgKnob-leadOffDetection', 1);
  await apply();
  const readBack = view();
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 2500));
  const traces = [...document.querySelectorAll('.plot-panel canvas')]
    .map(c => Chart.getChart(c))
    .filter(ch => ch.options.plugins.title.text === 'ExG')
    .flatMap(ch => ch.data.datasets.map(d => d.label));
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 1500));
  document.querySelector('.tabs [data-tab="tabConfig"]')?.click();
  return { picked, refs, ref, knobsShown, readBack, traces };
`);
check(
  "picking Three Unipolar Inputs puts the Java driver's registers in the image, at 24-bit and gain 4",
  /Three Unipolar Inputs, 24-bit, gain 4/.test(tu.picked.state) &&
    tu.picked.exg1.slice(3, 5).join(" ") === "47 47" &&
    tu.picked.exg2.slice(3, 5).join(" ") === "41 47" &&
    /three unipolar inputs/i.test(tu.picked.streams),
  `${tu.picked.state} | chip 1 ${tu.picked.exg1.join(" ")} | chip 2 ${tu.picked.exg2.join(" ")}`,
);
check(
  "its reference starts at Fixed Potential, of the mode's two, and lead-off is offered",
  tu.ref === "Fixed Potential" &&
    tu.refs.join(",") === "Fixed Potential,Inverse of Ch1+Ch2" &&
    tu.knobsShown.includes("referenceElectrode") &&
    tu.knobsShown.includes("leadOffDetection"),
  `ref ${tu.ref}; refs ${tu.refs.join(",")}; ${tu.knobsShown.join(",")}`,
);
check(
  "after Apply the sensor holds three unipolar inputs, with lead-off leaving chip 1's CH1 negative input unsensed",
  tu.readBack.modes.find((m) => m.checked)?.id === "three-unipolar" &&
    tu.readBack.exg1.slice(3, 5).join(" ") === "47 47" &&
    tu.readBack.exg2.slice(3, 5).join(" ") === "41 47" &&
    // LOFF_SENS (index 6) bits 3-0: CH2-, CH2+, CH1-, CH1+.
    (parseInt(tu.readBack.exg1[6], 16) & 0x0f) === 0b0101 &&
    (parseInt(tu.readBack.exg2[6], 16) & 0x0f) === 0b0100,
  `${tu.readBack.modes.find((m) => m.checked)?.id} | chip 1 ${tu.readBack.exg1.join(" ")} | chip 2 ${tu.readBack.exg2.join(" ")}`,
);
check(
  "streaming with three unipolar inputs plots ExG1 CH1, ExG1 CH2 and ExG2 CH2, and no shorted chip 2 CH1",
  ["ExG1 CH1", "ExG1 CH2", "ExG2 CH2"].every((n) =>
    tu.traces.some((t) => t.startsWith(n)),
  ) && !tu.traces.some((t) => /Exg2_CH1|ExG2 CH1/.test(t)),
  JSON.stringify(tu.traces),
);

/* The plot names the traces as the mode does (ECG LL-RA, not Exg1_CH1_24Bit),
   and leaves out the channel ECG does not decode, as Consensys and
   shimmer-host-core do. */
const exgPlot = await evaluate(`${EXG}
  await choose('exgResolution', '24bit');
  await pick('ecg');
  await apply();
  const state = view().state;
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 2500));
  const traces = [...document.querySelectorAll('.plot-panel canvas')]
    .map(c => Chart.getChart(c))
    .filter(ch => ch.options.plugins.title.text === 'ExG')
    .flatMap(ch => ch.data.datasets.map(d => d.label));
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 1500));
  return { traces, state };
`);
check(
  "streaming in ECG names the ExG traces by lead, and plots no unused chip 2 CH1",
  /ECG, 24-bit/.test(exgPlot.state) &&
    ["ECG LL-RA", "ECG LA-RA", "ECG Vx-RL"].every((n) =>
      exgPlot.traces.some((t) => t.startsWith(n)),
    ) &&
    !exgPlot.traces.some((t) => /Exg2_CH1/.test(t)),
  `${exgPlot.state} | ${JSON.stringify(exgPlot.traces)}`,
);

const exgOff = await evaluate(`${EXG}${HC_REF}
  const before = view();
  const image = imageNow();
  await pick('off');
  const ref = ${CORE} ? await hcRef(image, (c) => c.setExgMode(-1)) : null;
  return { before, after: view(),
    ref: ref && { exg1: hex(ref.slice(10, 20)).split(' '), exg2: hex(ref.slice(20, 30)).split(' ') } };
`);
if (CORE) {
  check(
    "Off clears the ExG bits and puts the registers in the Java driver's off state, as shimmer-host-core does, and the gain greys out",
    /* The library's setExgMode(-1): the Java driver's ExG-off registers (gain
       and reference electrode back to their off values), where the web SDK
       keeps them. Held to the library's own bytes for the same image, and to
       a change, so a page that left the banks alone cannot pass. */
    exgOff.after.modes.find((m) => m.checked)?.id === "off" &&
      exgOff.after.gainDisabled &&
      exgOff.after.exg1.join(" ") === exgOff.ref.exg1.join(" ") &&
      exgOff.after.exg2.join(" ") === exgOff.ref.exg2.join(" ") &&
      exgOff.after.exg1.join(" ") !== exgOff.before.exg1.join(" "),
    `${exgOff.after.modes.find((m) => m.checked)?.id}, gain disabled ${exgOff.after.gainDisabled} | ` +
      `chip 1 ${exgOff.before.exg1.join(" ")} → ${exgOff.after.exg1.join(" ")} (library ${exgOff.ref.exg1.join(" ")})`,
  );
} else {
  check(
    "Off clears the ExG bits only: the registers stay as they were and the gain greys out",
    exgOff.after.modes.find((m) => m.checked)?.id === "off" &&
      exgOff.after.gainDisabled &&
      exgOff.after.exg1.join(" ") === exgOff.before.exg1.join(" ") &&
      exgOff.after.exg2.join(" ") === exgOff.before.exg2.join(" "),
    `${exgOff.after.modes.find((m) => m.checked)?.id}, gain disabled ${exgOff.after.gainDisabled}`,
  );
}
await evaluate(`document.getElementById('btnDiscard').click();`);

/* A register bank typed in its raw field, then a range change (C ABI 47). On
   host-core the bank is set through the library's setExgRegisters, so the
   range change is still made on the configuration the session read from the
   device, which holds the unit's calibration for every range. A bank written
   as bytes made the next edit start again from the bytes, and the page then
   patched the calibration block from a second configuration (its "as its
   session holds it" note); one made again from the bytes also loses the
   button mode the device was read in (host-core #317). Held to the library's
   own bytes for the same two edits on the session's configuration. */
if (CORE) {
  const exgRaw = await evaluate(`${EXG}${HC_REF}
    await new Promise(r => setTimeout(r, 300));
    const input = document.querySelector('#configForm .field[data-field-key="exg1"] input');
    const was = bank('exg1');
    const typed = was.slice();
    typed[3] = typed[3] === '45' ? '15' : '45'; // CH1SET: another PGA gain
    input.value = typed.join(' ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    const range = document.querySelector('#configForm .field[data-field-key^="gyroRange"] select');
    const from = range.value;
    const to = [...range.options].map(o => o.value).find(v => v !== from && !range.querySelector('option[value="' + v + '"]').disabled);
    const logFrom = document.querySelectorAll('#log .log-line').length;
    range.value = to;
    range.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    const notes = [...document.querySelectorAll('#log .log-line')].slice(logFrom)
      .map(n => n.textContent).filter(t => /calibration:/.test(t));
    const image = imageNow();
    const c = window.mockClient.session.editConfiguration();
    let ref;
    try {
      c.setExgRegisters(0, Uint8Array.from(typed.map(h => parseInt(h, 16))));
      c.set('gyro_range', Number(to));
      ref = c.bytes;
    } finally { c.close(); }
    const differ = [];
    for (let i = 0; i < ref.length; i++) if (image[i] !== ref[i]) differ.push(i);
    document.getElementById('btnDiscard').click();
    return { was: was.join(' '), now: hex(image.slice(10, 20)), typed: typed.join(' '), from, to, notes, differ };
  `);
  check(
    "a bank typed in its raw field is set through the library, and a range change after it is still made on the device's configuration",
    exgRaw.now === exgRaw.typed &&
      exgRaw.from !== exgRaw.to &&
      exgRaw.notes.length === 0 &&
      exgRaw.differ.length === 0,
    `chip 1 ${exgRaw.was} → ${exgRaw.now}; gyro range ${exgRaw.from} → ${exgRaw.to}; ` +
      `${exgRaw.differ.length ? "differs from the library at " + exgRaw.differ.join(",") : "the library's bytes"}` +
      (exgRaw.notes.length ? ` | ${exgRaw.notes.join(" | ")}` : ""),
  );
}

// ===========================================================================
// The Test tab: the sensor's own factory self-test, the clock-drift monitor
// that used to be a page of its own, and the red LED.
//
// The self-test is unlike every other panel here. It is one command that
// produces a MINUTE of unsolicited, unframed ASCII, printed a line at a time
// with no length up front and no acknowledgement at the end -- so what is
// being checked is mostly reassembly and release: that the text arrives whole
// and in order, that the page can tell when it is over, and that the link is
// handed back exactly once. And there is no abort: Cancel stops the page
// listening, but the sensor prints to its own end regardless, which is why
// this is the only panel that stays busy after the user has told it to stop.
// ===========================================================================
console.log("\n--- the Test tab itself ---");
// testMs shortens the mock's per-step dwell from the firmware's real 2 s per
// LED to something a pass can wait for.
await goto(`${BASE}?mock=1&testMs=30`);

const tabInfo = await evaluate(`
  const btns = [...document.querySelectorAll('.tabs [data-tab]')];
  const t = document.getElementById('tabBtnTest');
  return {
    ids: btns.map(b => b.dataset.tab),
    last: btns[btns.length - 1]?.id,
    role: t.getAttribute('role'),
    controls: t.getAttribute('aria-controls'),
    panelRole: document.getElementById('tabTest')?.getAttribute('role'),
    disabled: t.disabled,
    banner: document.getElementById('testBanner').textContent,
  };
`);
check(
  "the Test tab is last in the strip and is a real ARIA tab",
  tabInfo.ids.length === 7 &&
    tabInfo.last === "tabBtnTest" &&
    tabInfo.role === "tab" &&
    tabInfo.controls === "tabTest" &&
    tabInfo.panelRole === "tabpanel",
  JSON.stringify(tabInfo.ids),
);
/* Disconnected, this tab is the one place that explains what a connection
   would buy you, so it must not be greyed out before there is anything to
   grey out -- an unreachable tab cannot tell you why it is unreachable. */
check(
  /* And it offers only what every link can do. It used to say all three links
     would "measure the link", which the dock cannot: the throughput card's own
     note carries that restriction, so the banner must not contradict it. */
  "disconnected, the tab stays open and says what a connection would offer",
  !tabInfo.disabled &&
    /^Connect over BLE/.test(tabInfo.banner) &&
    /self-test/.test(tabInfo.banner) &&
    !/measure/.test(tabInfo.banner),
  tabInfo.banner.slice(0, 60),
);

check("connect for the Test-tab pass", (await evaluate(CONNECT)) === "connected via mock");

const testOpts = await evaluate(`
  ${TEST}
  return {
    types: [...role('type').options].map(o => [o.value, o.textContent.trim()]),
    timeout: role('timeout').value,
    runDisabled: role('run').disabled,
  };
`);
/* The four values are the firmware's own enum, and they go out on the wire as
   the byte after SET_FACTORY_TEST -- so their ORDER is a protocol constant,
   not a presentation choice. Reordering the list would silently run a
   different test than the one named. */
check(
  "the four firmware test types, in firmware order",
  testOpts.types.length === 4 &&
    testOpts.types.map((t) => t[0]).join() === "0,1,2,3",
  JSON.stringify(testOpts.types),
);
check(
  "Run is live once connected",
  !testOpts.runDisabled,
  `${testOpts.timeout} s timeout`,
);

// ===========================================================================
console.log("\n--- running a report ---");
const run = await evaluate(`
  ${TEST}
  document.querySelector('.tabs [data-tab=tabTest]').click();
  role('type').value = '0';
  role('type').dispatchEvent(new Event('change'));
  const before = opCount(0xA8);
  role('run').click();
  await new Promise(r => setTimeout(r, 400));
  const early = role('report').textContent.length;
  const applyDisabledMidRun = document.getElementById('btnApply').disabled;
  const applyNote = document.getElementById('applyNote').textContent;
  const sdBanner = document.getElementById('sdBanner').textContent;
  const brandBanner = document.getElementById('brandBanner').textContent;
  const calBanner = document.getElementById('calBanner').textContent;
  const disconnectEnabled = !document.getElementById('btnDisconnect').disabled;
  for (let i = 0; i < 250 && window.factoryTestPanel.running(); i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 300));
  const text = role('report').textContent;
  return {
    sent: opCount(0xA8) - before,
    lastWrite: Array.from((window.mockTransport.writes.at(-1).bytes ?? [])),
    early, finalLen: text.length,
    startsWithBanner: text.startsWith('//****'),
    hasEnd: /TEST END/.test(text),
    matchesMock: text === window.mockTransport.factoryTest.text(),
    modelLine: text.includes(' - S3R_TEST_0003 - PASS: Shimmer3R IMU (SR68-1-0)'),
    pass: P().querySelectorAll('.tr-pass').length,
    warn: P().querySelectorAll('.tr-warn').length,
    fail: P().querySelectorAll('.tr-fail').length,
    summary: role('summary').textContent,
    summaryClass: role('summary').className,
    copyDisabled: role('copy').disabled,
    txtDisabled: role('saveTxt').disabled,
    csvDisabled: role('csv')?.disabled,
    parsedOverall: window.factoryTestPanel.lastReport()?.parsed?.overall?.result,
    applyDisabledMidRun, applyNote, sdBanner, brandBanner, calBanner, disconnectEnabled,
    applyAfter: document.getElementById('btnApply').disabled,
  };
`);
check(
  "Run sends SET_FACTORY_TEST once, with the chosen type",
  run.sent === 1 && run.lastWrite[0] === 0xa8,
  JSON.stringify(run.lastWrite),
);
/* The report has to appear as it arrives. A minute of silence followed by a
   wall of text is indistinguishable, to the person at the bench, from a
   sensor that has hung -- which is the state this test exists to find. */
check(
  "the report arrives incrementally, not in one piece at the end",
  run.early > 0 && run.early < run.finalLen,
  `${run.early} → ${run.finalLen} chars`,
);
check(
  "the whole report arrives, banner to banner",
  run.startsWithBanner && run.hasEnd && run.finalLen > 1500,
  `${run.finalLen} chars`,
);
/* The strong form of the same claim: not "it looks right" but "it is what the
   sensor printed", compared against the mock's own copy of what it sent. */
check(
  "what is on screen is byte-for-byte what the sensor printed",
  run.matchesMock,
);
/* The reassembly hazard in one line: the mock deliberately splits this one
   across two writes and several notifications, because the firmware's own
   output is not aligned to anything. */
check(
  "a line split across two writes and many notifications reassembles",
  run.modelLine,
);
check(
  "PASS and WARNING are coloured, and nothing failed in this run",
  run.pass > 15 && run.warn === 1 && run.fail === 0,
  `pass ${run.pass} warn ${run.warn} fail ${run.fail}`,
);
check(
  "the summary reads the parsed overall verdict, not the last line printed",
  /^Overall: PASS/.test(run.summary) &&
    run.summaryClass.includes("on") &&
    run.parsedOverall === "PASS",
  run.summary,
);
check(
  "the exports come alive once there is a report",
  !run.copyDisabled && !run.txtDisabled && run.csvDisabled === false,
);
/* The link is held for the whole run, so every other panel has to say so in
   words -- "self-test" specifically, not a generic "busy": a control that
   greys out with no sentence anywhere is the failure mode the reason matrix
   at the end of this pass exists to prevent. */
check(
  "mid-run, every other panel is refused with a sentence naming the self-test",
  run.applyDisabledMidRun &&
    /self-test/.test(run.applyNote) &&
    /self-test/.test(run.sdBanner) &&
    /self-test/.test(run.brandBanner) &&
    /self-test/.test(run.calBanner),
  run.applyNote.slice(0, 60),
);
/* There is no abort command, so pulling the link is the only real escape.
   Disabling Disconnect during a run would trap the user for a minute. */
check(
  "Disconnect stays available during a run — the only real escape",
  run.disconnectEnabled,
);
check("the link is released when the report ends", run.applyAfter === false);

const saved = await evaluate(`
  ${TEST}
  window.__blobs.length = 0;
  role('saveTxt').click();
  role('csv').click();
  await new Promise(r => setTimeout(r, 200));
  const out = [];
  for (const b of window.__blobs) {
    /* The BOM is asserted on the RAW BYTES, not on b.text(): Blob.text()
       decodes as UTF-8 and strips a leading BOM, so a text compare passes
       whether or not the BOM was ever written -- and the BOM is the whole
       point, because Excel reads a BOM-less CSV as the local codepage. */
    const bytes = new Uint8Array(await b.arrayBuffer());
    out.push({
      type: b.type,
      head: (await b.text()).slice(0, 40),
      first3: Array.from(bytes.slice(0, 3)),
      size: b.size,
    });
  }
  return out;
`);
check(
  "Save .txt writes the report verbatim, and Save CSV writes a BOM'd table",
  saved.length === 2 &&
    saved[0].type.startsWith("text/plain") &&
    saved[0].head.startsWith("//****") &&
    saved[1].type.startsWith("text/csv") &&
    saved[1].first3.join() === "239,187,191",
  JSON.stringify(saved.map((s) => [s.type, s.size])),
);

// ===========================================================================
console.log("\n--- a failing unit ---");
await goto(`${BASE}?mock=1&testMs=20&testFail=1`);
check(
  "connect to a sensor that fails its self-test",
  (await evaluate(CONNECT)) === "connected via mock",
);
const failRun = await evaluate(`
  ${TEST}
  document.querySelector('.tabs [data-tab=tabTest]').click();
  role('run').click();
  for (let i = 0; i < 250 && window.factoryTestPanel.running(); i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 300));
  const text = role('report').textContent;
  const lines = text.split('\\r\\n');
  return {
    fail: P().querySelectorAll('.tr-fail').length,
    summary: role('summary').textContent,
    cls: role('summary').className,
    longest: Math.max(...lines.map(l => l.length)),
    gluedLine: lines.find(l => l.length > 128)?.slice(0, 50),
    failedNames: window.factoryTestPanel.lastReport()?.parsed?.overall?.failedTestNames,
  };
`);
check(
  "a FAIL line and the verdict are both coloured",
  failRun.fail >= 2,
  `${failRun.fail} spans`,
);
/* The mask is the machine-readable half of the verdict, and the only place
   the failed test's NAME can come from -- the firmware prints the number. */
check(
  "the summary decodes the fail mask and names what failed",
  /FAIL \(0x00000040\)/.test(failRun.summary) && failRun.cls.includes("err"),
  failRun.summary,
);
check(
  "the parser names the failed test",
  Array.isArray(failRun.failedNames) && failRun.failedNames.length >= 1,
  JSON.stringify(failRun.failedNames),
);
/* The firmware truncates its own lines at 128 characters and carries on
   printing, with no newline at the seam. Nothing on this side can put the
   break back, so the page must show the seam as it is rather than inventing
   one -- a report that "looks tidy" here is a report that has been edited. */
check(
  "a line the firmware truncated at 128 chars is shown glued to the next",
  failRun.longest > 128,
  `${failRun.longest} chars: ${failRun.gluedLine}`,
);

// ===========================================================================
console.log("\n--- cancel, and the sensor that keeps printing ---");
await goto(`${BASE}?mock=1&testMs=120`);
check("connect for the cancel pass", (await evaluate(CONNECT)) === "connected via mock");
const cancelled = await evaluate(`
  ${TEST}
  document.querySelector('.tabs [data-tab=tabTest]').click();
  role('type').value = '3';
  role('type').dispatchEvent(new Event('change'));
  role('run').click();
  await new Promise(r => setTimeout(r, 600));
  const beforeOps = opCount(0xA8);
  role('cancel').click();
  await new Promise(r => setTimeout(r, 300));
  const midLen = window.mockTransport.factoryTest.text().length;
  const out = {
    running: window.factoryTestPanel.running(),
    draining: window.factoryTestPanel.draining(),
    status: role('status').textContent,
    applyDisabled: document.getElementById('btnApply').disabled,
    sensorStillPrinting: window.mockTransport.factoryTest.running,
    opsAfterCancel: opCount(0xA8) - beforeOps,
  };
  await new Promise(r => setTimeout(r, 1200));
  out.grew = window.mockTransport.factoryTest.text().length > midLen;
  for (let i = 0; i < 400 && window.factoryTestPanel.draining(); i++)
    await new Promise(r => setTimeout(r, 100));
  out.drainedApply = document.getElementById('btnApply').disabled;
  out.finalStatus = role('status').textContent;
  return out;
`);
check("Cancel stops the page listening", !cancelled.running);
/* The distinction the whole panel turns on: the page has stopped, the SENSOR
   has not. Releasing the link here would let an apply go out into the middle
   of a report still being printed. */
check(
  "but the page stays busy, because the sensor keeps printing",
  cancelled.draining &&
    cancelled.applyDisabled &&
    /still running/i.test(cancelled.status),
  cancelled.status.slice(0, 90),
);
check(
  "nothing was sent to stop it — there is no such command",
  cancelled.opsAfterCancel === 0,
);
check(
  "the sensor really does keep printing",
  cancelled.sensorStillPrinting && cancelled.grew,
);
check(
  "the link frees itself once the report would have ended",
  cancelled.drainedApply === false,
  cancelled.finalStatus.slice(0, 80),
);

// ===========================================================================
console.log("\n--- the firmware's own refusal ---");
await goto(`${BASE}?mock=1&testMs=20`);
check("connect for the refusal pass", (await evaluate(CONNECT)) === "connected via mock");
const refused = await evaluate(`
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 700));
  const streamingState = {
    tabDisabled: document.getElementById('tabBtnTest').disabled,
    banner: document.getElementById('testBanner').textContent,
  };
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 700));
  return streamingState;
`);
/* The one refusal that closes the tab rather than banner it: the firmware
   will not start a self-test while it is sensing, so there is nothing on the
   tab that could work. Every other holder is transient and leaves it open --
   see the paintTestGating pin at the end of this pass. */
check(
  "while streaming, the tab closes and says the refusal is the firmware's",
  refused.tabDisabled && /refuses a self-test/.test(refused.banner),
  refused.banner.slice(0, 80),
);

// ===========================================================================
console.log("\n--- a refusal the page could not see, and the give-up time ---");
/* DEV-1808. A refusal the page's last status read did not foresee, such as a
   log just started from the sensor's button, comes back as a NACK: the panel
   must say so, as it does for any refusal, rather than report an empty report
   as one that ended early. */
const unseen = await evaluate(`
  ${TEST}
  document.querySelector('.tabs [data-tab=tabTest]').click();
  window.mockTransport.factoryTest.refuse = true;
  role('type').value = '2';
  role('type').dispatchEvent(new Event('change'));
  const before = opCount(0xA8);
  role('run').click();
  for (let i = 0; i < 100 && (window.factoryTestPanel.running() || window.factoryTestPanel.draining()); i++)
    await new Promise(r => setTimeout(r, 100));
  window.mockTransport.factoryTest.refuse = false;
  const log = document.getElementById('log').textContent;
  return {
    sent: opCount(0xA8) - before,
    busy: window.factoryTestPanel.running() || window.factoryTestPanel.draining(),
    saysRefused: /refused the self-test/.test(role('status').textContent),
    logsRefused: /self-test refused by the sensor/.test(log),
    logsEndedEarly: /ended before its TEST END/.test(log),
  };
`);
check(
  "a self-test the sensor refuses unseen says it was refused, not that the report ended early",
  unseen.sent === 1 &&
    !unseen.busy &&
    unseen.saysRefused &&
    unseen.logsRefused &&
    !unseen.logsEndedEarly,
  JSON.stringify(unseen),
);
/* "Give up after" is the panel's, on either engine: a report that stops
   coming ends at the time set, as a timeout. The shortest suite's floor is
   23 s, and the mock's slowed report takes over a minute. */
await goto(`${BASE}?mock=1&testMs=20000`);
check("connect for the give-up pass", (await evaluate(CONNECT)) === "connected via mock");
const gaveUp = await evaluate(`
  ${TEST}
  document.querySelector('.tabs [data-tab=tabTest]').click();
  role('type').value = '2';
  role('type').dispatchEvent(new Event('change'));
  role('timeout').value = '1';
  role('timeout').dispatchEvent(new Event('input'));
  role('timeout').dispatchEvent(new Event('change'));
  const started = Date.now();
  role('run').click();
  for (let i = 0; i < 400 && window.factoryTestPanel.running(); i++)
    await new Promise(r => setTimeout(r, 100));
  return {
    secs: Math.round((Date.now() - started) / 100) / 10,
    box: role('timeout').value,
    status: role('status').textContent.slice(0, 40),
    logsTimeout: /self-test timed out after 23 s/.test(document.getElementById('log').textContent),
    sensorStillPrinting: window.mockTransport.factoryTest.running,
  };
`);
/* The status line moves on to the drain ("Timed out — the sensor is still
   running…") as soon as the run gives up, so the log is what says why. */
check(
  "the self-test gives up at the time set, as a timeout, while the sensor goes on printing",
  gaveUp.box === "23" &&
    gaveUp.secs >= 22 &&
    gaveUp.secs < 30 &&
    /^Timed out/.test(gaveUp.status) &&
    gaveUp.logsTimeout &&
    gaveUp.sensorStillPrinting,
  JSON.stringify(gaveUp),
);
await goto(`${BASE}?mock=1&testMs=20`);
check("connect again for the LED pass", (await evaluate(CONNECT)) === "connected via mock");

// ===========================================================================
console.log("\n--- the red LED ---");
const led = await evaluate(`
  ${TEST}
  document.querySelector('.tabs [data-tab=tabTest]').click();
  const before = opCount(0x06);
  document.getElementById('btnLedToggle').click();
  await new Promise(r => setTimeout(r, 700));
  const afterToggle = {
    ops: opCount(0x06) - before,
    bit: (window.mockTransport.status.bytes()[2] & 0x80) !== 0,
    pill: document.getElementById('ledPill').textContent,
    pillClass: document.getElementById('ledPill').className,
  };
  document.getElementById('btnLedOn').click();
  await new Promise(r => setTimeout(r, 700));
  const idempotent = opCount(0x06) - before;
  document.getElementById('btnLedOff').click();
  await new Promise(r => setTimeout(r, 900));
  return {
    afterToggle,
    idempotent,
    offOps: opCount(0x06) - before,
    offBit: (window.mockTransport.status.bytes()[2] & 0x80) !== 0,
    offPill: document.getElementById('ledPill').textContent,
  };
`);
/* The pill is painted from the sensor's own status bit rather than from what
   the page last asked for: the firmware's flag survives a disconnect, so the
   only honest source is the sensor. */
check(
  "Toggle sends the command and the pill follows the sensor's own bit",
  led.afterToggle.ops === 1 &&
    led.afterToggle.bit &&
    /red LED on/.test(led.afterToggle.pill) &&
    led.afterToggle.pillClass.includes("on"),
  led.afterToggle.pill,
);
/* The firmware has a TOGGLE, not a set, so "on" and "off" have to be built
   out of it: read the bit, and write only if it disagrees. Asking for a state
   the sensor is already in must put nothing on the wire, or the buttons flip
   the LED instead of setting it. */
check(
  "Red LED on is idempotent — already on, so nothing is written",
  led.idempotent === 1,
  `${led.idempotent} toggles`,
);
check(
  "Red LED off drives it back",
  led.offOps === 2 && !led.offBit && /red LED off/.test(led.offPill),
  led.offPill,
);

// ===========================================================================
console.log("\n--- clock drift ---");
/* ppm is deliberately enormous. The SDK steps the device clock in whole
   seconds, so a sample only moves when ppm × elapsed exceeds one second --
   at a realistic 20 ppm that is fourteen hours. 20000 ppm puts a step inside
   every 2 s interval while staying under a second per interval, which is what
   keeps the fitted slope meaningful rather than quantised to nothing.
   clockBase=local starts the sensor on this host's civil time instead of UTC,
   which is what a sensor last set by the old convention looks like. */
await send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Tokyo" });
await goto(`${BASE}?mock=1&ppm=20000&clockBase=local`);
check(
  "connect to a sensor with a fast clock, under +09:00",
  (await evaluate(CONNECT)) === "connected via mock",
);
const drift = await evaluate(`
  ${TEST}
  document.querySelector('.tabs [data-tab=tabTest]').click();
  drole('interval').value = '2';
  drole('interval').dispatchEvent(new Event('change'));
  const before = opCount(0x91);
  drole('start').click();
  await new Promise(r => setTimeout(r, 6500));
  const out = {
    samples: dstat('samples'),
    reads: opCount(0x91) - before,
    ppmText: dstat('ppm'),
    fit: window.rtcDriftPanel.monitor()?.ppmFit(),
    base: window.rtcDriftPanel.clockBaseSec(),
    baseText: drole('base')?.textContent,
    running: window.rtcDriftPanel.running(),
  };
  window.__blobs.length = 0;
  drole('csv').click();
  await new Promise(r => setTimeout(r, 200));
  out.csvHead = window.__blobs.length ? (await window.__blobs[0].text()).slice(0, 260) : '';
  // Raw bytes again: Blob.text() would strip the BOM and hide its absence.
  out.csvBom = window.__blobs.length
    ? Array.from(new Uint8Array(await window.__blobs[0].arrayBuffer()).slice(0, 3)).join() === '239,187,191'
    : false;
  drole('stop').click();
  await new Promise(r => setTimeout(r, 200));
  out.stopped = !window.rtcDriftPanel.running();
  return out;
`);
/* The first sample is taken immediately rather than after one interval: a
   monitor left running overnight is useless if it cannot show anything for
   the first ten minutes. */
check(
  "sampling starts at once and keeps to its interval",
  Number(drift.samples) >= 3 && drift.reads >= 3,
  `${drift.samples} samples / ${drift.reads} reads`,
);
check(
  "the fitted slope is the drift the sensor was actually given",
  drift.fit != null && Math.abs(drift.fit - 20000) / 20000 < 0.2,
  `${Math.round(drift.fit)} ppm vs 20000`,
);
/* A whole-hour offset between sensor and host is a clock BASE, not drift: a
   sensor set by something that wrote local civil time. Folding it into the
   error would report a 32400-second "drift" and hide the ppm entirely. */
check(
  "a +09:00 sensor clock is recognised as a clock base, not as error",
  drift.base === 32400,
  `base ${drift.base} s — ${String(drift.baseText).slice(0, 70)}`,
);
check(
  "the CSV carries its metadata preamble and a BOM",
  drift.csvBom &&
    /clock_base_s/.test(drift.csvHead) &&
    /ppm_fit/.test(drift.csvHead),
  drift.csvHead.split(String.fromCharCode(10))[1],
);
check("Stop ends the run", drift.stopped);

/* The drift panel is the one panel that WAITS instead of closing when another
   panel takes the link -- so a skipped tick has to say so. A silent skip and
   a dead monitor look identical on a plot. */
const skip = await evaluate(`
  ${TEST}
  drole('interval').value = '2';
  drole('interval').dispatchEvent(new Event('change'));
  drole('start').click();
  await new Promise(r => setTimeout(r, 300));
  const before = opCount(0x91);
  document.getElementById('btnLinkTest').click();
  await new Promise(r => setTimeout(r, 3000));
  const status = drole('status').textContent;
  const during = opCount(0x91) - before;
  drole('stop').click();
  return { status, during };
`);
check(
  "a sample is skipped, with the reason, while another panel holds the link",
  /skipped/i.test(skip.status) && /throughput/i.test(skip.status),
  skip.status.slice(0, 90),
);
await send("Emulation.setTimezoneOverride", { timezoneId: "" });

// ===========================================================================
console.log("\n--- refusal reasons cover every other link holder ---");

const pageSrc = await (await fetch(`${BASE}index.html`)).text();

/** The body of a `function name() { … }` declaration, brace-matched. */
function fnBody(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) return null;
  const i = src.indexOf("{", start);
  if (i < 0) return null;
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return src.slice(i, j + 1);
  }
  return null;
}

/* asking panel -> the flags it must be able to explain. Its own flag is
   absent by design: a panel refuses its own second operation itself. */
const MUST_EXPLAIN = {
  linkTestUnavailableReason: [
    "streaming",
    "sdLogging",
    "stopping",
    "sdBusy",
    "brandBusy",
    "calibBusy",
    "testBusy",
    "otaBusy",
  ],
  sdUnavailableReason: [
    "streaming",
    "sdLogging",
    "stopping",
    "linkTesting",
    "brandBusy",
    "calibBusy",
    "testBusy",
    "otaBusy",
  ],
  brandUnavailableReason: [
    "streaming",
    "sdLogging",
    "stopping",
    "linkTesting",
    "sdBusy",
    "calibBusy",
    "testBusy",
    "otaBusy",
  ],
  calibLinkHeldReason: [
    "streaming",
    "sdLogging",
    "stopping",
    "linkTesting",
    "sdBusy",
    "brandBusy",
    "testBusy",
    "otaBusy",
  ],
  /* The self-test is the sixth holder, and the first that outlives its own
     Cancel: the firmware has no abort, so testBusy stays up while the sensor
     finishes printing. That makes it exactly the flag the other five would
     have aged past silently. */
  testUnavailableReason: [
    "streaming",
    "sdLogging",
    "stopping",
    "linkTesting",
    "sdBusy",
    "brandBusy",
    "calibBusy",
    "otaBusy",
  ],
  /* The drift monitor is the one panel that waits instead of closing, so its
     skip reason has to name every holder INCLUDING the self-test it shares a
     tab with -- a silent skip is indistinguishable from a dead monitor. */
  driftSampleSkipReason: [
    "streaming",
    "sdLogging",
    "stopping",
    "linkTesting",
    "sdBusy",
    "brandBusy",
    "calibBusy",
    "testBusy",
    "otaBusy",
  ],
  /* The Bluetooth module update is the seventh holder. It names every other
     one, and every other one names it, because it owns the link for the
     longest of any of them: through the module's restart and the reconnect. */
  btUpdateHeldReason: [
    "streaming",
    "sdLogging",
    "stopping",
    "linkTesting",
    "sdBusy",
    "brandBusy",
    "calibBusy",
    "testBusy",
    "busy",
  ],
  /* The battery auto-refresh (DEV-1512) waits like the drift monitor, on a
     timer and unseen, so it has to name every holder too -- and the automatic
     reconnect, which takes the link back and restarts a stream right after
     the connect sequence that starts the poll. */
  batteryRefreshSkipReason: [
    "streaming",
    "sdLogging",
    "stopping",
    "linkTesting",
    "sdBusy",
    "brandBusy",
    "calibBusy",
    "testBusy",
    "otaBusy",
    "busy",
    "reconnect",
  ],
};

/**
 * A reason function's body, together with the body of any other function in
 * MUST_EXPLAIN that it hands on to: batteryRefreshSkipReason starts from
 * driftSampleSkipReason rather than repeating it, and a flag that the function
 * it calls names is a flag it explains.
 */
function explainingBody(src, name, seen = new Set()) {
  const body = fnBody(src, name);
  if (!body || seen.has(name)) return body;
  seen.add(name);
  let out = body;
  for (const other of Object.keys(MUST_EXPLAIN)) {
    if (other !== name && body.includes(`${other}(`)) {
      out += explainingBody(src, other, seen) ?? "";
    }
  }
  return out;
}

for (const [fn, flags] of Object.entries(MUST_EXPLAIN)) {
  const body = explainingBody(pageSrc, fn);
  const missing = body ? flags.filter((f) => !body.includes(f)) : flags;
  check(
    `${fn} can explain every other panel holding the link`,
    !!body && missing.length === 0,
    body ? `missing: ${missing.join(", ") || "none"}` : "function not found",
  );
}

/* The board read has to be the ID page, not the card MEMORY page. Firmware
   maps host offset 0 of the memory read past the first EEPROM page, so
   `readDaughterCardMem(0, 16)` returns absolute bytes 16..31 and its first
   three bytes are not an SR code at all. The page inferred the sensor's part
   generation from them for as long as it did that, and the mistake is
   invisible on a Shimmer3R (hardware id 10 decides) and silent on a Shimmer3
   (it just offers the wrong option tables). Checked at source level because
   the wrong answer is still a well-formed one. */
/* `readIdentity`, where the one connect sequence every link runs asks a
   Bluetooth client for its identity. */
const radioConnect = fnBody(pageSrc, "readIdentity") ?? "";
check(
  "the SR board comes from the id page, not from the card-memory page",
  radioConnect.includes("readSrBoard()") &&
    /* The mistake itself, rather than the string: the page's own comment
       quotes the old call deliberately, to say why it is not that. */
    !pageSrc.includes("parseExpansionBoard(await client.readDaughterCardMem"),
  radioConnect.includes("readSrBoard()")
    ? "readSrBoard"
    : "still reading the wrong page",
);
/* One call site: the connect sequence is one for every link, so the
   generation is inferred once, from the board it read. */
check(
  "and the generation is inferred from that same read, not a second one",
  (pageSrc.match(/inferShimmer3Generation\(/g) ?? []).length === 1 &&
    (pageSrc.match(/boardId: srBoard\.boardId/g) ?? []).length === 1,
  `${(pageSrc.match(/inferShimmer3Generation\(/g) ?? []).length} call sites, ` +
    `${(pageSrc.match(/boardId: srBoard\.boardId/g) ?? []).length} fed from srBoard`,
);

/* The Device row prefers the sensor's OWN name over the link's. Pinned
   because the fallback is what a reader sees when it breaks, and it broke
   quietly before: on a serial link there is no advertising name at all, so
   the row read "(name not reported)" on every classic-Bluetooth and USB
   connection. */
const nameLabel = fnBody(pageSrc, "deviceNameLabel") ?? "";
check(
  "the Device row prefers the configured name and labels the fallback as advertised",
  nameLabel.includes("configuredName") &&
    nameLabel.indexOf("configuredName") < nameLabel.indexOf("deviceName") &&
    nameLabel.includes("advertising name"),
  nameLabel ? "configured first, advertising named as such" : "not found",
);
check(
  "and it reads that name with a context, which is what parseInfoMem takes",
  /* Handed a layout instead, parseInfoMem resolves a layout FROM it and reads
     every field at an undefined offset — which fails silently, as an empty
     name. */
  !pageSrc.includes("parseInfoMem(deviceImage, layout)") &&
    pageSrc.includes("parseInfoMem(deviceImage, context)"),
  pageSrc.includes("parseInfoMem(deviceImage, context)")
    ? "context"
    : "not the context",
);

/* The one that had drifted: the calibration tab's disabled state must come
   from the same predicate as its sentence, not a hand-copied list. */
const CALIB_DISABLE = "btn.disabled = !!client && !!calibLinkHeldReason()";
const calibPaint = fnBody(pageSrc, "paintCalibGating");
check(
  "the calibration tab closes on the same predicate that explains why",
  !!calibPaint && calibPaint.includes(CALIB_DISABLE),
  (calibPaint ?? "")
    .split(String.fromCharCode(10))
    .find((l) => l.includes("btn.disabled")) ?? "not found",
);

/* The Test tab deliberately does NOT follow that rule, so pin the exception
   too — otherwise the next person to "fix the inconsistency" closes the tab
   whenever any other panel touches the link, and takes the drift plot down
   with it. Only the firmware's own refusal (it will not self-test while it is
   sensing) closes this tab; every other holder is a transient banner over a
   tab that stays open. */
const TEST_DISABLE = "btn.disabled = !!client && (streaming || sdLogging);";
const testPaint = fnBody(pageSrc, "paintTestGating");
check(
  "the Test tab closes only on the refusal that is the firmware's, not on a busy link",
  !!testPaint && testPaint.includes(TEST_DISABLE),
  (testPaint ?? "")
    .split(String.fromCharCode(10))
    .find((l) => l.includes("btn.disabled")) ?? "not found",
);

/* The run gate and the "worth knowing" note are different things, and the
   panel cannot tell them apart: it refuses on ANY sentence `canRun` hands
   back. They were once one function, which read well and silently stopped
   the USB-C link -- the one link this tab documents with a footnote of its
   own -- from ever running a self-test. Checked at source level, because
   reproducing it needs a dock on the bench. */
const runGate = fnBody(pageSrc, "selfTestUnavailableReason") ?? "";
const linkNote = fnBody(pageSrc, "selfTestLinkNote") ?? "";
const USB_TEST = 'mode === "usb"';
check(
  "the self-test run gate returns refusals only, never the USB note",
  runGate.length > 0 && !runGate.includes(USB_TEST),
  runGate.includes(USB_TEST)
    ? "selfTestUnavailableReason still returns the USB note"
    : "clean",
);
check(
  "and that note lives in a function the run gate does not consult",
  linkNote.includes(USB_TEST),
  linkNote ? "selfTestLinkNote carries it" : "selfTestLinkNote not found",
);
const canRunWiring = pageSrc.slice(
  pageSrc.indexOf("canRun:"),
  pageSrc.indexOf("canRun:") + 200,
);
check(
  "the panel is wired to the gate, not to the note",
  canRunWiring.includes("selfTestUnavailableReason") &&
    !canRunWiring.includes("selfTestLinkNote"),
  canRunWiring.split(String.fromCharCode(10))[1] ?? "",
);

// ===========================================================================
// The General tab, the kinematic block editor, and the log's Copy button —
// the alignment pass against the Verisense device console.
// ===========================================================================
console.log("\n--- the General tab ---");
await goto(`${BASE}?mock=1`);

const generalIdle = await evaluate(`
  const btn = [...document.querySelectorAll('.tabs [data-tab]')][0];
  return {
    first: btn.dataset.tab,
    label: btn.textContent.trim(),
    selected: document.querySelector('.tabs [aria-selected="true"]').dataset.tab,
    /* The cards shown: the audio card joins them only for a sensor whose
       firmware records audio (DEV-99), which this mock's does not. */
    cards: [...document.querySelectorAll('#tabGeneral .card:not([hidden]) .card-title')]
      .map(t => t.textContent.trim()),
    /* Every control on it is a device command, so every one is gated on a
       link. A button that is live with nothing connected would fail on its
       first press with a message about the client rather than about the
       link. */
    live: [...document.querySelectorAll('#tabGeneral button')]
      .filter(b => !b.disabled).map(b => b.id),
  };
`);
check(
  "General leads the strip, is what the page opens on, and holds the three cards",
  generalIdle.first === "tabGeneral" &&
    generalIdle.label === "General" &&
    generalIdle.selected === "tabGeneral" &&
    generalIdle.cards.join(",") === "Clock,LEDs,Device commands",
  `${generalIdle.label} first, showing ${generalIdle.cards.join(" / ")}`,
);
check(
  "disconnected, nothing on it is pressable",
  generalIdle.live.length === 0,
  generalIdle.live.length ? generalIdle.live.join(", ") : "all gated",
);

check("connect for the General tab", (await evaluate(CONNECT)) === "connected via mock");

const general = await evaluate(`
  document.querySelector('.tabs [data-tab=tabGeneral]').click();
  const from = window.mockTransport.writes.length;
  document.getElementById('btnReadClock').click();
  await new Promise(r => setTimeout(r, 900));
  const clockOps = window.mockTransport.writes.slice(from)
    .map(w => w.bytes[0]);
  const afterClock = {
    rwc: document.getElementById('rwcValue').textContent,
    host: document.getElementById('hostClock').textContent,
    note: document.getElementById('generalNote').textContent,
  };
  const from2 = window.mockTransport.writes.length;
  document.getElementById('btnInquiry').click();
  await new Promise(r => setTimeout(r, 900));
  return {
    clockOps, afterClock,
    inquiryOps: window.mockTransport.writes.slice(from2).map(w => w.bytes[0]),
    /* The LED and the clock left the tabs they were on, and nothing was left
       behind on either — a duplicate id would make $() return whichever came
       first in the document and quietly wire half the page to it. */
    ledOnGeneral: !!document.querySelector('#tabGeneral #btnLedToggle'),
    ledGoneFromTest: !document.querySelector('#tabTest #btnLedToggle'),
    clockGoneFromConfig: !document.querySelector('#tabConfig #btnSetClock'),
    oneOfEach: ['btnSetClock','btnLedToggle','btnReadClock','btnInquiry']
      .map(id => document.querySelectorAll('#' + id).length),
  };
`);
check(
  "Read device clock reads the clock and nothing else, and reports the skew",
  // GET_RWC_COMMAND (0x91) once: the point of the button is that it is not
  // Refresh, which also reads the battery and the status bytes.
  general.clockOps.join(",") === "145" &&
    /^\d{4}-\d{2}-\d{2} /.test(general.afterClock.rwc) &&
    /^\d{4}-\d{2}-\d{2} /.test(general.afterClock.host) &&
    /within a second of|s from/.test(general.afterClock.note),
  `ops [${general.clockOps.join(",")}] — ${general.afterClock.note}`,
);
check(
  "Re-inquire channel list sends one INQUIRY and nothing else",
  general.inquiryOps.join(",") === "1",
  `ops [${general.inquiryOps.join(",")}]`,
);
check(
  "the clock and the LEDs moved to General, leaving nothing behind",
  general.ledOnGeneral &&
    general.ledGoneFromTest &&
    general.clockGoneFromConfig &&
    general.oneOfEach.every((n) => n === 1),
  `one of each: ${general.oneOfEach.join(",")}`,
);

// ===========================================================================
console.log("\n--- calibration blocks in the configuration form ---");

const kin = await evaluate(`
  document.querySelector('.tabs [data-tab=tabConfig]').click();
  const body = document.querySelector('[data-group-body="calibration"]');
  body.closest('details').open = true;
  await new Promise(r => requestAnimationFrame(r));
  const cell = (key, part, i) => document.querySelector(
    '[data-field-key="' + key + '"] [data-cal-part=' + part + '][data-cal-index="' + i + '"]');
  const cells = (key, part) => [...document.querySelectorAll(
    '[data-field-key="' + key + '"] [data-cal-part=' + part + ']')].map(i => i.value);
  const before = {
    fields: [...body.querySelectorAll('.field')].length,
    /* No hex box anywhere in the group: two editors on one 21-byte field
       would be two writers, and whichever committed last would win. */
    hexBoxes: [...body.querySelectorAll('input[placeholder$="hex characters"]')].length,
    ranges: [...body.querySelectorAll('.cal-inline .pill')].map(p => p.textContent),
    lnSens: cells('calib.lnAccel', 'sens'),
    lnAlign: cells('calib.lnAccel', 'align'),
    faint: [...body.querySelectorAll('input.cal-cell.faint')].length,
    /* The mock's image carries no calibration, so every box holds the greyed
       factory default — 90 of them across six sensors. */
    allCells: [...body.querySelectorAll('input.cal-cell')].length,
    note: document.querySelector('[data-field-key="calib.lnAccel"] .field-hint.muted').textContent,
  };

  // A value the format cannot hold: alignment is i8/100, so 5 is refused.
  const bad = cell('calib.lnAccel', 'align', 0);
  const was = bad.value;
  bad.value = '5';
  bad.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => requestAnimationFrame(r));
  const refused = {
    error: document.querySelector('[data-field-key="calib.lnAccel"] .cal-error').textContent,
    flagged: bad.classList.contains('bad'),
    dirty: document.getElementById('dirtyPill').textContent,
    dirtyHidden: document.getElementById('dirtyPill').hidden,
  };

  // …and one it can. Committing turns the greyed defaults into real values.
  bad.value = was;
  bad.dispatchEvent(new Event('change', { bubbles: true }));
  const box = cell('calib.lnAccel', 'offset', 0);
  box.value = '123';
  box.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => requestAnimationFrame(r));
  const accepted = {
    dirty: document.getElementById('dirtyPill').textContent,
    error: document.querySelector('[data-field-key="calib.lnAccel"] .cal-error').textContent,
    faint: document.querySelectorAll('[data-field-key="calib.lnAccel"] input.cal-cell.faint').length,
    offsets: cells('calib.lnAccel', 'offset'),
    /* The bytes are what the form actually holds, so the hex view is where
       the edit has to show up — an editor that painted boxes and wrote
       nothing would look identical up to here. */
    highlighted: document.querySelectorAll('#hexview .hex-byte.changed, #hexview .changed').length > 0,
  };

  document.getElementById('btnDiscard').click();
  await new Promise(r => requestAnimationFrame(r));
  return { before, refused, accepted, after: {
    offsets: cells('calib.lnAccel', 'offset'),
    faint: document.querySelectorAll('[data-field-key="calib.lnAccel"] input.cal-cell.faint').length,
    dirtyHidden: document.getElementById('dirtyPill').hidden,
  } };
`);
check(
  "the six calibration blocks render as matrices, not as hex, one field each",
  kin.before.fields === 6 &&
    kin.before.hexBoxes === 0 &&
    kin.before.allCells === 90 &&
    kin.before.lnSens.length === 3 &&
    kin.before.lnAlign.length === 9,
  `${kin.before.fields} fields, ${kin.before.allCells} boxes, ${kin.before.hexBoxes} hex boxes`,
);
check(
  "each block names the range the image is configured for",
  kin.before.ranges.length === 6 &&
    kin.before.ranges.filter((r) => /^configured: /.test(r)).length === 4 &&
    // The Shimmer3R's LIS2MDL magnetometer has one range, so the schema
    // declares no range field for it — and that is not a lookup failure.
    kin.before.ranges.filter((r) => r === "single range").length === 2,
  kin.before.ranges.join(" · "),
);
check(
  "an empty block shows the factory defaults it falls back to, greyed and labelled",
  kin.before.faint === 90 &&
    /every byte is 0x00 or 0xFF/.test(kin.before.note) &&
    /factory defaults/.test(kin.before.note) &&
    // LSM6DSV low-noise accel at +/- 2g
    kin.before.lnSens.join(",") === "1672,1672,1672",
  `${kin.before.faint} greyed boxes; sensitivity ${kin.before.lnSens.join(",")}`,
);
check(
  "a value the 21-byte format cannot hold is refused, and says which box",
  /align row 1 column 1/.test(kin.refused.error) &&
    /1\.28 to 1\.27 in steps of 0\.01/.test(kin.refused.error) &&
    kin.refused.flagged,
  kin.refused.error,
);
check(
  "a value it can hold reaches the bytes, and stops being a greyed default",
  kin.accepted.error === "" &&
    kin.accepted.faint === 0 &&
    kin.accepted.offsets.join(",") === "123,0,0" &&
    /change/.test(kin.accepted.dirty) &&
    kin.accepted.highlighted,
  `${kin.accepted.dirty}, offsets ${kin.accepted.offsets.join(",")}`,
);
check(
  "Discard puts the greyed defaults back, exactly as it does any other field",
  kin.after.offsets.join(",") === "0,0,0" &&
    kin.after.faint === 15 &&
    kin.after.dirtyHidden,
  `offsets ${kin.after.offsets.join(",")}, ${kin.after.faint} greyed`,
);

// ===========================================================================
console.log("\n--- the event log's toolbar ---");

const logBar = await evaluate(`
  const ids = ['logFilter','logSeverity','chkRawBytes','chkRawData',
               'btnLogCopy','btnLogClear','btnLogDownload'];
  const order = [...document.querySelectorAll('#logDrawerBody .log-toolbar *')]
    .filter(n => ids.includes(n.id)).map(n => n.id);
  /* Copied by clicking, not by calling the API: the button is the thing that
     has to be wired. The clipboard is unavailable in a headless pass, so what
     is asserted is that it REPORTS either way — a copy that silently does
     nothing is the failure mode this replaced. */
  window.__toasts = [];
  const realToast = window.showToast;
  document.getElementById('btnLogCopy').click();
  await new Promise(r => setTimeout(r, 400));
  return {
    order,
    severities: [...document.querySelectorAll('#logSeverity option')]
      .map(o => o.textContent),
    copyTitle: document.getElementById('btnLogCopy').title,
    toasts: [...document.querySelectorAll('.toast')].map(t => t.textContent),
    themeTitle: document.getElementById('themeBtn').title,
    drawerTitle: document.querySelector('.log-drawer-title').textContent,
  };
`);
check(
  "the toolbar reads filter, severity, the two taps, then Copy / Clear / Download",
  logBar.order.join(",") ===
    "logFilter,logSeverity,chkRawBytes,chkRawData,btnLogCopy,btnLogClear,btnLogDownload",
  logBar.order.join(" → "),
);
check(
  "the drawer title and the severity wording match the console's",
  logBar.drawerTitle === "Event log" &&
    logBar.severities.join(",") === "All,Errors,Warnings+,TX/RX",
  `"${logBar.drawerTitle}": ${logBar.severities.join(" / ")}`,
);
check(
  "Copy reports what happened rather than failing silently",
  logBar.toasts.some((t) =>
    /Copied \d+ log lines|clipboard is not available/.test(t),
  ) &&
    /every line, not just the ones the filter is showing/.test(
      logBar.copyTitle,
    ),
  logBar.toasts.join(" | ") || "no toast",
);
check(
  "the theme toggle says which way the click goes, as the console's does",
  /^Switch to (light|dark) theme$/.test(logBar.themeTitle),
  logBar.themeTitle,
);

// ===========================================================================
// The clock read, and the gate that decides whether to offer it.
//
// These have to agree. They did not: the button was gated on
// `describeShimmer3Caps(...).rtcRead`, which counts the dock's `getConfig`
// property as a way to read the clock, while the handler tested for the
// Bluetooth `getRtcTime` method and refused. So over USB the control was
// enabled and always said "This link cannot read the sensor clock" — and the
// README had been written to match the bug. Found by Copilot on #76.
//
// Source-level and stub-level on purpose: the mock transport speaks the radio
// protocol only, so there is no dock client here to drive the button with.
// What can be pinned is the agreement, which is what actually broke.
// ===========================================================================
console.log("\n--- the clock read agrees with the gate that offers it ---");

const clockGate = await evaluate(`
  const schema = await import('/common/shimmer3-config-schema.js');
  const clock = await import('/common/device-clock.js');
  /* The four client shapes that exist, crossed with every link. "dock" is a
     getConfig-only client and "both" is the stub shape that carries each
     read — it cannot arise from the real clients (Shimmer3RClient has no
     getConfig, WiredShimmerClient no getRtcTime) but it is what pins which
     path wins on the dock link. */
  const shapes = {
    radio: { async getRtcTime(){ return { ticks: 1n, unixMs: 1 }; } },
    dock:  { async getConfig(){ return new Uint8Array(8); } },
    both:  { async getRtcTime(){ return { ticks: 1n, unixMs: 1 }; },
             async getConfig(){ return new Uint8Array(8); } },
    mute:  {},
  };
  const rows = [];
  for (const [shape, client] of Object.entries(shapes)) {
    for (const mode of ['ble', 'rfcomm', 'usb']) {
      let read = 'threw';
      try { read = (await clock.readDeviceRwc(client, mode)).viaDock ? 'dock' : 'radio'; }
      catch { /* refused, which is a result */ }
      rows.push({
        shape, mode,
        caps: schema.describeShimmer3Caps(client, mode).rtcRead,
        gate: clock.canReadRwc(client),
        read,
      });
    }
  }
  return {
    rows,
    /* The bug this module was written for: a control the capability enables
       that the reader then refuses. */
    enabledButRefuses: rows.filter(r => r.caps && r.read === 'threw')
      .map(r => r.shape + '/' + r.mode),
    /* And its sibling, one layer down: the gate and the reader disagreeing,
       which is what Copilot found in the first version of this module. */
    gateDisagrees: rows.filter(r => r.gate !== (r.read !== 'threw'))
      .map(r => r.shape + '/' + r.mode),
    /* canReadRwc takes no mode: whether a clock can be read is a property of
       the CLIENT. Pinned by call, not by reading the source. */
    modeIgnored: clock.canReadRwc(shapes.dock, 'ble') === clock.canReadRwc(shapes.dock, 'usb'),
    nothingConnected: clock.canReadRwc(null),
    src: await (await fetch('/index.html')).text(),
  };
`);
const dockOnUsb = clockGate.rows.find(
  (r) => r.shape === "dock" && r.mode === "usb",
);
const bothOnUsb = clockGate.rows.find(
  (r) => r.shape === "both" && r.mode === "usb",
);
const bothOnBle = clockGate.rows.find(
  (r) => r.shape === "both" && r.mode === "ble",
);
check(
  "no client/link shape is offered the clock by the capability and refused by the reader",
  clockGate.enabledButRefuses.length === 0 &&
    // …and the case that broke really is offered, rather than agreeing on "no".
    dockOnUsb.caps === true &&
    dockOnUsb.read === "dock",
  clockGate.enabledButRefuses.length
    ? `enabled but refuses: ${clockGate.enabledButRefuses.join(", ")}`
    : `${clockGate.rows.length} shapes, dock-over-usb reads via ${dockOnUsb.read}`,
);
check(
  "the gate and the reader agree on every one of them, and the gate ignores the link",
  clockGate.gateDisagrees.length === 0 &&
    clockGate.modeIgnored &&
    clockGate.nothingConnected === false,
  clockGate.gateDisagrees.length
    ? `gate disagrees: ${clockGate.gateDisagrees.join(", ")}`
    : "gate === reader on all 12",
);
check(
  "the link chooses the path: the dock's own command wins on the dock link",
  // A client carrying both reads takes the dock property over USB — the radio
  // command does not exist on that link whatever the object offers — and the
  // radio command everywhere else.
  bothOnUsb.read === "dock" && bothOnBle.read === "radio",
  `both-reads client: usb via ${bothOnUsb.read}, ble via ${bothOnBle.read}`,
);
check(
  "both of the page's clock reads go through the shared reader, not a method test",
  /canReadRwc\(client\)/.test(clockGate.src) &&
    /readDeviceRwc\(client, mode\)/.test(clockGate.src) &&
    // The two call sites are the button and the Device panel's Refresh.
    (clockGate.src.match(/readDeviceRwc\(client, mode\)/g) ?? []).length ===
      2 &&
    !/typeof client\.getRtcTime === "function"/.test(clockGate.src) &&
    !/typeof client\?\.getRtcTime !== "function"/.test(clockGate.src),
  `${(clockGate.src.match(/readDeviceRwc\(client, mode\)/g) ?? []).length} call sites, no getRtcTime property test`,
);

// ===========================================================================
console.log("\n--- a calibration block follows the range field beside it ---");
await goto(`${BASE}?mock=1`);
check(
  "connect for the refresh-hook pass",
  (await evaluate(CONNECT)) === "connected via mock",
);

const refreshHook = await evaluate(`
  document.querySelector('.tabs [data-tab=tabConfig]').click();
  document.querySelector('[data-group-body="calibration"]').closest('details').open = true;
  document.querySelector('[data-group-body="gyro"]').closest('details').open = true;
  await new Promise(r => requestAnimationFrame(r));
  const cells = (k, part) => [...document.querySelectorAll(
    '[data-field-key="' + k + '"] [data-cal-part=' + part + ']')].map(i => i.value);
  const pill = (k) => document.querySelector('[data-field-key="' + k + '"] .pill').textContent;
  const faint = (k) => document.querySelectorAll(
    '[data-field-key="' + k + '"] input.cal-cell.faint').length;
  const sel = document.querySelector('[data-field-key="gyroRange.lsm6dsv"] select');

  const before = { pill: pill('calib.gyro'), sens: cells('calib.gyro', 'sens') };

  // 1. change the range: the pill AND the greyed defaults must follow it
  sel.value = '4';                                  // +/- 2000 dps
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => requestAnimationFrame(r));
  const moved = { pill: pill('calib.gyro'), sens: cells('calib.gyro', 'sens'),
                  faint: faint('calib.gyro'),
                  otherPill: pill('calib.lnAccel'),
                  otherSens: cells('calib.lnAccel', 'sens') };

  // 2. type a real value, then change the range again: the boxes must NOT move
  const box = document.querySelector(
    '[data-field-key="calib.gyro"] [data-cal-part=offset][data-cal-index="0"]');
  box.value = '777';
  box.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => requestAnimationFrame(r));
  sel.value = '0';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => requestAnimationFrame(r));
  const kept = { pill: pill('calib.gyro'), off: cells('calib.gyro', 'offset'),
                 sens: cells('calib.gyro', 'sens'), faint: faint('calib.gyro') };
  /* host-core logs the library's derived change, the web SDK engine its own
     line (DEV-1818). */
  const said = [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
    .filter(l => /derived .*Calibration rewritten|calibration: .* set for the configured range/.test(l)).length;
  return { before, moved, kept, said };
`);
check(
  "changing the range writes the sensor's own calibration for the new range into the block, as the Java driver does",
  /* A range change writes the calibration the sensor's dump holds for the
     new range (the mock's: 14 at 2000 dps), so the block holds real values
     and nothing is greyed. The firmware stores the block a write carries
     under the range it selects, so leaving the old range's block there would
     file it under the new range. On host-core the library does this; on the
     web SDK engine, the web SDK's applyCalibrationRules (DEV-1818). */
  refreshHook.before.pill === "configured: +/- 250dps" &&
    refreshHook.before.sens.join(",") === "114,114,114" &&
    refreshHook.moved.pill === "configured: +/- 2000dps" &&
    refreshHook.moved.sens.join(",") === "14,14,14" &&
    refreshHook.moved.faint === 0,
  `${refreshHook.before.pill} ${refreshHook.before.sens[0]} → ${refreshHook.moved.pill} ${refreshHook.moved.sens[0]}, ${refreshHook.moved.faint} greyed`,
);
check(
  "and it leaves every OTHER block alone",
  refreshHook.moved.otherPill === "configured: ± 2g" &&
    refreshHook.moved.otherSens.join(",") === "1672,1672,1672",
  `${refreshHook.moved.otherPill}, ${refreshHook.moved.otherSens.join(",")}`,
);
check(
  "a value typed into the block is replaced by the new range's calibration on a range change, and the log says the block was rewritten",
  /* A calibration typed at 2000 dps is 2000 dps's, so a range change writes
     the sensor's calibration for the new range over it: 125 dps's 229 and a
     zero offset here. Kept, the firmware would file 2000 dps's numbers under
     125 dps. The log names the rewrite each time. */
  refreshHook.kept.pill === "configured: +/- 125dps" &&
    refreshHook.kept.off.join(",") === "0,0,0" &&
    refreshHook.kept.sens.join(",") === "229,229,229" &&
    refreshHook.said >= 2,
  `offset ${refreshHook.kept.off.join(",")}, sensitivity ${refreshHook.kept.sens.join(",")}, ${refreshHook.said} rewrite(s) logged`,
);

/* With no calibration dump to read (the dock's link has no dump commands),
   a range set back to the one the sensor is on must give the block the
   sensor's own calibration back, not the default for that range: Apply would
   otherwise write the default over the unit's own calibration (DEV-1818). The
   mock's blocks hold the defaults, so the pass first gives its gyro block a
   calibration of its own, through the page's Apply. */
await goto(`${BASE}?mock=1&link=usb`);
check(
  "connect over the dock's link for the no-dump pass",
  (await evaluate(CONNECT)) === "connected via mock",
);
const noDump = await evaluate(`
  document.querySelector('.tabs [data-tab=tabConfig]').click();
  document.querySelector('[data-group-body="calibration"]').closest('details').open = true;
  document.querySelector('[data-group-body="gyro"]').closest('details').open = true;
  const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 80)));
  await frame();
  const cells = (part) => [...document.querySelectorAll(
    '[data-field-key="calib.gyro"] [data-cal-part=' + part + ']')].map(i => i.value);
  const sel = () => document.querySelector('[data-field-key="gyroRange.lsm6dsv"] select');
  const setRange = async (v) => {
    sel().value = v; sel().dispatchEvent(new Event('change', { bubbles: true })); await frame();
  };
  const box = document.querySelector(
    '[data-field-key="calib.gyro"] [data-cal-part=offset][data-cal-index="0"]');
  box.value = '555';
  box.dispatchEvent(new Event('change', { bubbles: true }));
  await frame();
  const confirm = window.confirm;
  window.confirm = () => true;
  const clean = () => !document.querySelector('[data-field-key="calib.gyro"]').classList.contains('dirty');
  try {
    document.getElementById('btnApply').click();
    // Applied once the re-read has made the typed block the sensor's own.
    for (let i = 0; i < 150 && !(clean() && cells('offset')[0] === '555'); i++) {
      await new Promise(r => setTimeout(r, 100));
    }
  } finally { window.confirm = confirm; }
  const stored = { off: cells('offset'), sens: cells('sens'), clean: clean() };
  await setRange('4');
  const away = { off: cells('offset'), sens: cells('sens') };
  await setRange('1');
  const back = { off: cells('offset'), sens: cells('sens'),
                 dirty: document.querySelector('[data-field-key="calib.gyro"]').classList.contains('dirty') };
  return { stored, away, back };
`);
check(
  "with no dump, a range set back to the sensor's own gets the sensor's own block back, not the default",
  noDump.stored.off[0] === "555" &&
    noDump.stored.clean &&
    noDump.away.off.join(",") === "0,0,0" &&
    noDump.away.sens.join(",") === "14,14,14" &&
    noDump.back.off[0] === "555" &&
    noDump.back.sens.join(",") === "114,114,114" &&
    !noDump.back.dirty,
  `stored offset ${noDump.stored.off[0]}; at 2000 dps ${noDump.away.off[0]}/${noDump.away.sens[0]}; back at 250 dps ${noDump.back.off[0]}/${noDump.back.sens[0]}, ${noDump.back.dirty ? "dirty" : "clean"}`,
);

// ===========================================================================
// What the sensor says it is: the identity rows, across the range of answers
// a sensor can actually give.
// ===========================================================================
console.log("\n--- what the sensor says it is ---");

const IDENT = `
  const t = (id) => document.getElementById(id).textContent;
  const rows = () => ({ name: t('idName'), hw: t('idHw'), bt: t('idBtModule'),
                        batt: t('idBatt') });
`;

await goto(`${BASE}?mock=1&hw=3`);
check(
  "connect a Shimmer3 for its module banner",
  (await evaluate(CONNECT)) === "connected via mock",
);
const identS3 = await evaluate(`${IDENT}
  return { ...rows(),
    btRaw: window.mockTransport.identity.btVersion,
    board: JSON.stringify(window.mockTransport.identity.srBoard),
    idReads: (window.mockTransport.writes ?? [])
      .filter(w => (w.bytes ?? w.data)[0] === 0x66).length,
    verReads: (window.mockTransport.writes ?? [])
      .filter(w => (w.bytes ?? w.data)[0] === 0xa1).length,
    recName: t('recName') };
`);
check(
  "a Shimmer3 records to Shimmer3_<mac>_<stamp>.csv, not Shimmer3R_ (DEV-1780)",
  /^Shimmer3_8091_\d{8}_\d{6}\.csv$/.test(identS3.recName),
  identS3.recName,
);
check(
  "a Shimmer3 reports its RN module, parsed to the version the module named",
  /* The reply is the module's own banner, forwarded by the firmware with the
     RN4678's trailing CMD> prompt stripped. The Java driver labelled two of
     these with versions their own banner contradicts; this does not. */
  identS3.bt === "RN4678 v1.23" &&
    identS3.btRaw.startsWith("RN4678 V1.23 06/30/2021"),
  `${identS3.bt}  <-  "${identS3.btRaw}"`,
);
check(
  "and its hardware line is platform, board and SR code",
  identS3.hw === "Shimmer3 GSR+ (SR48-3-0)" &&
    identS3.board === '{"boardId":48,"boardRev":3,"specialRev":0}',
  identS3.hw,
);
check(
  "each identity read costs exactly one round trip on connect",
  identS3.idReads === 1 && identS3.verReads === 1,
  `id page ${identS3.idReads}, module version ${identS3.verReads}`,
);

await goto(`${BASE}?mock=1&srBoard=none&btVersion=`);
check(
  "connect a sensor that answers neither",
  (await evaluate(CONNECT)) === "connected via mock",
);
const identBlank = await evaluate(`${IDENT} return rows();`);
check(
  "an erased id page leaves the platform alone rather than inventing a board",
  identBlank.hw === "Shimmer3R",
  identBlank.hw,
);
check(
  "and a module that never answered says so, instead of reading as a fault",
  /* btVerStrResponse starts zeroed and is filled only once the module has
     replied to the firmware's own query, so a zero-length answer is a real
     state and not an error. */
  identBlank.bt === "not reported",
  identBlank.bt,
);

await goto(`${BASE}?mock=1&srBoard=52-1-0`);
check(
  "connect a sensor on an unlisted board",
  (await evaluate(CONNECT)) === "connected via mock",
);
const identNew = await evaluate(`${IDENT} return rows();`);
check(
  "an SR code newer than the name table still identifies the sensor",
  /* The code is the half a support engineer needs, so it survives the name
     being unknown. */
  identNew.hw === "Shimmer3R (SR52-1-0)",
  identNew.hw,
);

await goto(
  `${BASE}?mock=1&btVersion=${encodeURIComponent("RN4678 V1.23 " + "x".repeat(300))}`,
);
check(
  "connect a sensor whose module reply is longer than the protocol allows",
  (await evaluate(CONNECT)) === "connected via mock",
);
const identLong = await evaluate(`${IDENT}
  return { ...rows(), rawLen: window.mockTransport.identity.btVersion.length };
`);
check(
  "an over-long module reply is truncated to the firmware's buffer, not wrapped",
  /* The length byte is one byte. A reply longer than 255 characters would
     wrap it while the full string still went out, and the host would wait for
     the wrong number of bytes and time out. A real sensor cannot report more
     than its own char[100] holds. */
  identLong.rawLen > 255 && identLong.bt === "RN4678 v1.23",
  `${identLong.rawLen} chars offered → ${identLong.bt}`,
);

await goto(`${BASE}?mock=1&srBoard=0-0-0`);
check(
  "connect a sensor whose id page was never written",
  (await evaluate(CONNECT)) === "connected via mock",
);
const identZero = await evaluate(`${IDENT}
  const page = await window.mockClient.readSrBoard();
  return { ...rows(), board: JSON.stringify(page) };
`);
check(
  "an all-zero id page is no board, not the board SR0-0-0",
  /* All zeroes is as much "never written" as all 0xFF is "erased", and the
     SDK has to read BOTH as absent. */
  identZero.hw === "Shimmer3R" &&
    !identZero.hw.includes("SR0") &&
    identZero.board === "null",
  `${identZero.hw}  (readSrBoard -> ${identZero.board})`,
);

// ===========================================================================
// SR number programming (DEV-1493). Factory only: the card is on the Test tab
// when the page is opened with ?factory=1, and nowhere otherwise. The write is
// SET_DAUGHTER_CARD_ID with the whole 16-byte page Consensys writes, and it
// counts only once it reads back. The last number programmed is remembered on
// this computer, so a production run picks the board once.
// ===========================================================================
console.log("\n--- SR number (factory) ---");

const SR = `
  const P = () => document.getElementById('srPanel');
  const r = (n) => P().querySelector('[data-sr-role="' + n + '"]');
  const ops = (op) => (window.mockTransport?.writes ?? [])
    .map(w => Array.from(w.bytes ?? w.data)).filter(b => b[0] === op);
  const set = (node, v) => {
    node.value = v;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const settle = async () => {
    for (let i = 0; i < 60 && (r('result').hidden || r('program').textContent === ''); i++)
      await new Promise(res => setTimeout(res, 50));
  };
`;
const SR_KEY = "shimmerCaptureLastSrBoard";

await goto(`${BASE}?mock=1&srBoard=232-8-1`);
await evaluate(
  `try { localStorage.removeItem('${SR_KEY}'); } catch {} return 1;`,
);
await goto(`${BASE}?mock=1&srBoard=232-8-1`);
check(
  "the SR number card is not on the public page",
  await evaluate(`return document.getElementById('srCard').hidden`),
);

await goto(`${BASE}?mock=1&factory=1&srBoard=232-8-1`);
check(
  "connect a Shimmer3R whose SR number is wrong, with ?factory=1",
  (await evaluate(CONNECT)) === "connected via mock",
);
const srOpen = await evaluate(`${SR}
  document.querySelector('[data-tab="tabTest"]').click();
  await new Promise(res => setTimeout(res, 50));
  return { hidden: document.getElementById('srCard').hidden,
    inTest: document.getElementById('srCard').closest('#tabTest') !== null,
    current: r('current').textContent, last: r('last').textContent,
    options: [...r('board').options].map(o => o.textContent),
    picked: r('board').value, sr: r('sr').value, srOff: r('sr').readOnly || r('sr').disabled,
    preview: r('preview').textContent, programOff: r('program').disabled };
`);
check(
  "with ?factory=1 the card is on the Test tab",
  !srOpen.hidden && srOpen.inTest,
);
check(
  "it shows the number the sensor reports, an unnamed one included",
  srOpen.current === "SR232-8-1" && srOpen.last === "nothing yet",
  `${srOpen.current}; last: ${srOpen.last}`,
);
check(
  "a Shimmer3R is offered its five boards, each by name and SR number",
  JSON.stringify(srOpen.options) ===
    JSON.stringify([
      "Choose a board…",
      "IMU (SR31)",
      "PROTO3 Deluxe (SR38)",
      "ECG/EMG/Resp (SR47)",
      "GSR+ (SR48)",
      "Bridge Amplifier+ (SR49)",
      "Other SR number…",
    ]),
  srOpen.options.join(" | "),
);
check(
  "with nothing remembered the form starts from the sensor's own number, and warns about it",
  srOpen.picked === "other" &&
    srOpen.sr === "232" &&
    srOpen.srOff === false &&
    /SR232 is not a board a Shimmer3R is built on/.test(srOpen.preview) &&
    srOpen.programOff === false,
  srOpen.preview,
);

/* The board list and the SR number box are one control. Checked by what is
   on screen, not by attributes: `.field` is display:flex, which overrode the
   `hidden` attribute the first version relied on, and an attribute check
   passed while the box sat there editable on every choice. */
const srLink = await evaluate(`${SR}
  const box = r('sr');
  const fire = (type) => box.dispatchEvent(new Event(type, { bubbles: true }));
  const shown = () => getComputedStyle(box.closest('.field')).display !== 'none';
  set(r('board'), '48');
  const listed = { value: box.value, off: box.readOnly, shown: shown(),
    hint: r('srHint').textContent };
  set(r('board'), 'other');
  const other = { value: box.value, off: box.readOnly || box.disabled,
    focused: document.activeElement === box, hint: r('srHint').textContent };
  box.value = '49'; fire('input');
  const typing = { picked: r('board').value };
  fire('change');
  const left = { picked: r('board').value, value: box.value, off: box.readOnly };
  set(r('board'), 'other');
  box.value = '140'; fire('input'); fire('change');
  const unlisted = { picked: r('board').value, value: box.value,
    preview: r('preview').textContent };
  set(r('board'), '');
  const cleared = { value: box.value, program: r('program').disabled };
  return { listed, other, typing, left, unlisted, cleared };
`);
check(
  "choosing a board fills the SR number box with its number, shown but locked",
  srLink.listed.value === "48" &&
    srLink.listed.off === true &&
    srLink.listed.shown &&
    /Set by the board chosen/.test(srLink.listed.hint),
  `${srLink.listed.value}, ${srLink.listed.off ? "locked" : "editable"}, ${srLink.listed.shown ? "shown" : "not shown"}`,
);
check(
  "Other unlocks the box with the number kept, ready to type",
  srLink.other.value === "48" &&
    srLink.other.off === false &&
    srLink.other.focused &&
    /Type the board's SR number/.test(srLink.other.hint),
  `${srLink.other.value}, ${srLink.other.off ? "locked" : "editable"}, focused=${srLink.other.focused}`,
);
check(
  "a listed number typed on Other picks that board once the box is left, not while typing",
  srLink.typing.picked === "other" &&
    srLink.left.picked === "49" &&
    srLink.left.value === "49" &&
    srLink.left.off === true,
  `typing: ${srLink.typing.picked}; left: ${srLink.left.picked}`,
);
check(
  "an unlisted number stays on Other, with the warning",
  srLink.unlisted.picked === "other" &&
    srLink.unlisted.value === "140" &&
    /SR140 is not a board a Shimmer3R is built on/.test(
      srLink.unlisted.preview,
    ),
  srLink.unlisted.preview,
);
check(
  "Choose a board… empties the box and leaves nothing to program",
  srLink.cleared.value === "" && srLink.cleared.program === true,
);

const srWrite = await evaluate(`${SR}
  window.mockTransport.writes.length = 0;
  set(r('board'), '47'); set(r('rev'), '8'); set(r('special'), '1');
  const preview = r('preview').textContent;
  window.__confirm = null;
  r('program').click();
  await settle();
  await new Promise(res => setTimeout(res, 100));
  return { preview, confirm: window.__confirm,
    sets: ops(0x64), reads: ops(0x66).length,
    result: r('result').textContent, resultClass: r('result').className,
    hw: document.getElementById('idHw').textContent,
    stored: localStorage.getItem('${SR_KEY}'),
    onDevice: JSON.stringify(window.mockTransport.identity.srBoard),
    current: r('current').textContent, last: r('last').textContent,
    restartShown: !r('restart-banner').hidden, restartBtn: !r('restart').hidden };
`);
check(
  "changing the board id is called out before it is written",
  /This changes the board type, not just its revision/.test(srWrite.preview) &&
    /Now: SR232-8-1/.test(srWrite.confirm ?? "") &&
    /New: ECG\/EMG\/Resp \(SR47-8-1\)/.test(srWrite.confirm ?? ""),
  (srWrite.confirm ?? "(no confirmation asked)")
    .split("\n")
    .slice(0, 4)
    .join(" / "),
);
check(
  "it writes Consensys's page with SET_DAUGHTER_CARD_ID, then reads it back",
  srWrite.sets.length === 1 &&
    srWrite.sets[0].join() ===
      [0x64, 16, 0, 47, 8, 1, ...Array(13).fill(0xff)].join() &&
    srWrite.reads === 1 &&
    srWrite.onDevice === '{"boardId":47,"boardRev":8,"specialRev":1}',
  `${srWrite.sets.map((s) => s.slice(0, 6).join(" ")).join("; ")} …, ${srWrite.reads} read-back`,
);
check(
  "the read-back is reported, the identity line follows, and the number is remembered",
  srWrite.resultClass.includes("ok") &&
    /read back: ECG\/EMG\/Resp \(SR47-8-1\)/.test(srWrite.result) &&
    srWrite.hw === "Shimmer3R ECG/EMG/Resp (SR47-8-1)" &&
    srWrite.current === "ECG/EMG/Resp (SR47-8-1)" &&
    srWrite.last === "ECG/EMG/Resp (SR47-8-1)" &&
    srWrite.stored === '{"boardId":47,"boardRev":8,"specialRev":1}',
  `${srWrite.hw}; stored ${srWrite.stored}`,
);
check(
  "and a restart is offered, because the firmware chooses its sensors at boot",
  srWrite.restartShown && srWrite.restartBtn,
);

const srRestart = await evaluate(`${SR}
  window.mockTransport.writes.length = 0;
  const ok = await window.srNumberPanel.restart();
  await new Promise(res => setTimeout(res, 400));
  return { ok, feature: ops(0xB7)[0] ?? null,
    reboots: window.mockTransport.eeprom.reboots,
    connPill: document.getElementById('connPill').textContent };
`);
check(
  "Restart now arms the one-shot restart and drops the link",
  srRestart.ok === true &&
    srRestart.feature?.join() === "183,2,1" &&
    srRestart.connPill === "disconnected" &&
    srRestart.reboots >= 1,
  `SET_FEATURE ${srRestart.feature?.join(" ")} → ${srRestart.connPill}`,
);

/* The next sensor of the run: a fresh page and a fresh unit, and the board is
   already chosen. */
await goto(`${BASE}?mock=1&factory=1&srBoard=none`);
check(
  "connect the next sensor of the run, an unprogrammed one",
  (await evaluate(CONNECT)) === "connected via mock",
);
const srNext = await evaluate(`${SR}
  return { current: r('current').textContent, picked: r('board').value,
    rev: r('rev').value, special: r('special').value,
    preview: r('preview').textContent, programOff: r('program').disabled };
`);
check(
  "the remembered number is preselected for the next sensor",
  srNext.current === "not programmed" &&
    srNext.picked === "47" &&
    srNext.rev === "8" &&
    srNext.special === "1" &&
    /Will program ECG\/EMG\/Resp \(SR47-8-1\)\./.test(srNext.preview) &&
    srNext.programOff === false,
  `${srNext.current} → ${srNext.preview}`,
);

/* A write the sensor acknowledges but does not make must not be reported as
   done, nor remembered: the mock drops it the way the firmware drops an
   out-of-range one. */
const srLost = await evaluate(`${SR}
  window.mockTransport.identity.srWritesLand = false;
  set(r('board'), '48'); set(r('rev'), '8'); set(r('special'), '3');
  r('program').click();
  await settle();
  await new Promise(res => setTimeout(res, 100));
  window.mockTransport.identity.srWritesLand = true;
  return { result: r('result').textContent, resultClass: r('result').className,
    stored: localStorage.getItem('${SR_KEY}'),
    restartShown: !r('restart-banner').hidden };
`);
check(
  "a write that does not read back is reported as failed and not remembered",
  srLost.resultClass.includes("err") &&
    /did not read back: wrote SR48-8-3, read a blank page/.test(
      srLost.result,
    ) &&
    srLost.stored === '{"boardId":47,"boardRev":8,"specialRev":1}' &&
    !srLost.restartShown,
  srLost.result,
);

const srBusy = await evaluate(`${SR}
  document.getElementById('btnStreamStart').click();
  for (let i = 0; i < 40 && document.getElementById('btnStreamStop').disabled; i++)
    await new Promise(res => setTimeout(res, 50));
  await new Promise(res => setTimeout(res, 300));
  const during = { programOff: r('program').disabled,
    note: document.getElementById('srNote').textContent };
  document.getElementById('btnStreamStop').click();
  await new Promise(res => setTimeout(res, 500));
  return { ...during, after: r('program').disabled };
`);
check(
  "the write is refused while the sensor streams, and says why",
  srBusy.programOff === true &&
    /sensing/.test(srBusy.note) &&
    srBusy.after === false,
  srBusy.note,
);

await goto(`${BASE}?mock=1&factory=1&hw=3&srBoard=48-2-0`);
check(
  "connect a Shimmer3 with ?factory=1",
  (await evaluate(CONNECT)) === "connected via mock",
);
const srS3 = await evaluate(`${SR}
  return [...r('board').options].map(o => o.textContent);
`);
check(
  "a Shimmer3 is offered its sensor boards and never a dock or the Span",
  srS3.length === 14 &&
    srS3.includes("GSR+ (SR14)") &&
    srS3.includes("GSR+ (SR48)") &&
    !srS3.some((o) => /SR(9|41|42)\)/.test(o)),
  `${srS3.length - 2} boards`,
);
await evaluate(
  `try { localStorage.removeItem('${SR_KEY}'); } catch {} return 1;`,
);

// ===========================================================================
console.log("\n--- the Consensys note ---");
await goto(`${BASE}?mock=1`);
const note = await evaluate(`
  const n = document.getElementById('consensysNote');
  return { text: n.textContent.replace(/\\s+/g, ' ').trim(),
    next: n.nextElementSibling?.id ?? null,
    card: n.closest('.card')?.querySelector('.card-title')?.textContent?.trim() ?? null,
    links: n.querySelectorAll('a').length };
`);
check(
  "the page says it is an example and names Consensys, on the link card",
  /* On the card a user reaches first, not buried in a tab: somebody who
     arrived from a search should not mistake this for the product. */
  /example application/.test(note.text) &&
    /Consensys/.test(note.text) &&
    note.next === "platformBanner",
  `${note.card}: ${note.text.slice(0, 80)}…`,
);
check(
  "and it points at no URL, rather than guessing one",
  /* No link, but there IS text — `links === 0` alone is satisfied by an empty
     element, which is also what a broken template would leave behind. */
  note.links === 0 && note.text.length > 80,
  `${note.links} links, ${note.text.length} chars`,
);

// ===========================================================================
console.log("\n--- the sensor rules, newest choice wins ---");
const B = {
  GSR: 0x000004,
  INT_A3: 0x000400,
  INT_A0: 0x000200,
  BRIDGE: 0x008000,
};
/* Ticking a box the way a user does — the change event is what the page
   listens to — then reading back what the form now holds. `expPower` is read
   through the form's own field so this cannot pass against a page that only
   updated its own variable. */
const RULES = `
  const box = (bit) => document.querySelector('[data-sensor-bit="' + bit + '"]');
  const tick = async (bit, on) => {
    const b = box(bit);
    b.checked = on;
    b.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 120));
  };
  const expPower = () => {
    const f = document.querySelector('#configForm .field[data-field-key="expPower"]');
    const c = f?.querySelector('select, input');
    return c ? (c.type === 'checkbox' ? (c.checked ? '1' : '0') : c.value) : null;
  };
  const banner = () => {
    const n = document.getElementById('sensorRulesNote');
    return { hidden: n.hidden, kind: n.className,
      text: n.textContent.replace(/\\s+/g, ' ').trim(),
      fix: !!document.getElementById('btnSensorRulesFix') };
  };
  const logLines = () => [...document.querySelectorAll('#log .log-line')]
    .map(l => l.textContent).filter(t => /sensor rule/.test(t));
`;
await goto(`${BASE}?mock=1`);
check("connect for the sensor-rule pass", (await evaluate(CONNECT)) === "connected via mock");
/* The pair that shares an input on the mock's board, a Shimmer3R GSR+. By
   the web SDK: internal ADC A3 and GSR. shimmer-host-core gives that board no
   internal ADC A2 or A3 (the Java driver's list of the channels it carries),
   so on host-core the pair is internal ADC A1 and PPG, which reads it. Each
   step is the same either way: tick A, tick B (which turns A off and the rail
   on), tick A (which turns B off), untick A (which turns the rail off).
   Since web SDK 0.5.47 its rules, like host-core's, refuse internal ADC A3 on
   this board, so on that engine A3 is ticked as an image read off a sensor
   could have it, to show the firmware's shared-input rule still applies. The
   "on its own" check uses internal ADC A1, which this board carries on both. */
const ALONE = '[data-sensor-key="SENSOR_INT_A1"]';
const PAIR = CORE
  ? { a: '[data-sensor-key="SENSOR_INT_A1"]', aName: "Internal ADC A1",
      b: '[data-sensor-key="hc:ppg"]', bName: "PPG" }
  : { a: `[data-sensor-bit="${B.INT_A3}"]`, aName: "Internal ADC A3",
      b: `[data-sensor-bit="${B.GSR}"]`, bName: "GSR" };
const toggles = await evaluate(`${RULES}
  /* Which image bytes differ from the sensor's, right now. Sampled after
     every toggle rather than once at the end: the sequence below is
     deliberately reversible, so a single reading taken after the last untick
     is an EMPTY array — which satisfies any "every byte is one of these"
     assertion without testing a thing. */
  const moved = () => [...document.querySelectorAll('.hexview-byte.changed')]
    .map(b => Number(b.title.split(' ')[1]));
  const A = () => document.querySelector(${JSON.stringify(PAIR.a)});
  const Bx = () => document.querySelector(${JSON.stringify(PAIR.b)});
  const set = async (el, on) => {
    el.checked = on;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 120));
  };
  const lone = document.querySelector(${JSON.stringify(ALONE)});
  await set(lone, true);
  const alone = { banner: banner(), expPower: expPower() };
  await set(lone, false);
  await set(A(), true);
  const first = { banner: banner(), expPower: expPower(), moved: moved() };
  await set(Bx(), true);
  const second = { banner: banner(), expPower: expPower(),
    intA3: A().checked, gsr: Bx().checked,
    moved: moved(), log: logLines() };
  await set(A(), true);
  const third = { expPower: expPower(),
    intA3: A().checked, gsr: Bx().checked,
    moved: moved(), banner: banner() };
  await set(A(), false);
  const fourth = { expPower: expPower(), moved: moved() };
  return { alone, first, second, third, fourth };
`);
check(
  "an internal ADC channel on its own breaks no rule",
  toggles.alone.banner.hidden && toggles.alone.expPower === "0",
  `banner hidden=${toggles.alone.banner.hidden}, expPower=${toggles.alone.expPower}`,
);
check(
  `enabling ${PAIR.bName} unticks the ADC channel it shares an input with`,
  /* What the firmware would do at its next write, done here so the user sees
     it before pressing Apply rather than discovering it on read-back. On
     host-core the banner carries the library's notes in the page's words. */
  toggles.second.gsr &&
    !toggles.second.intA3 &&
    new RegExp(PAIR.aName).test(toggles.second.banner.text),
  toggles.second.banner.text.slice(0, 120),
);
const RAIL_ON = CORE
  ? /Expansion-Board Power turned on: PPG \(internal ADC\) needs it/
  : /Expansion-board power switched on/;
check(
  `and derives the expansion rail ${PAIR.bName} needs, saying so`,
  toggles.second.expPower === "1" && RAIL_ON.test(toggles.second.banner.text),
  `expPower=${toggles.second.expPower}`,
);
check(
  "the explanation reaches the log as well as the banner",
  /* Both changes, by content. A count alone passed on any two lines matching
     `sensor rule`, including two copies of one message. */
  toggles.second.log.some((l) =>
    CORE
      ? /Internal ADC A1 turned off: it conflicts with PPG/.test(l)
      : /Internal ADC A3 unticked/.test(l),
  ) && toggles.second.log.some((l) => RAIL_ON.test(l)),
  JSON.stringify(toggles.second.log).slice(0, 200),
);
check(
  "the newest choice wins in both directions",
  /* Ticking the ADC channel back unticks GSR, rather than refusing the click.
     A rule that only ever pushes one way makes the second sensor unreachable
     without knowing which box to untick first. */
  toggles.third.intA3 && !toggles.third.gsr && toggles.third.expPower === "1",
  `intA3=${toggles.third.intA3} gsr=${toggles.third.gsr} expPower=${toggles.third.expPower}`,
);
check(
  "and the rail goes off again when nothing left needs it",
  toggles.fourth.expPower === "0",
  `expPower=${toggles.fourth.expPower}`,
);
const movedByStep = [
  toggles.first.moved,
  toggles.second.moved,
  toggles.third.moved,
  toggles.fourth.moved,
];
const movedEver = [...new Set(movedByStep.flat())].sort((a, b) => a - b);
/* On host-core also byte 31, the derived-sensor flag PPG sets, and the ExG
   register banks (10-29): blank in the mock, the library fills them with the
   Java driver's defaults at the first sensor change. */
const RULE_BYTES = (b) =>
  [3, 4, 5, 9].includes(b) || (CORE && (b === 31 || (b >= 10 && b <= 29)));
check(
  CORE
    ? "only the sensor bitmap, the expansion-power byte, PPG's derived-sensor flag and the ExG banks the library filled ever moved"
    : "only the sensor bitmap and the expansion-power byte ever moved",
  /* Bytes 3-5 are the enabled-sensor bitmap and byte 9 carries the
     expansion-power bit. A rule that reached any further would be editing
     something the user did not touch. The first three steps must each have
     moved SOMETHING, or this is asserting over an empty set. */
  movedEver.length > 0 &&
    movedEver.every(RULE_BYTES) &&
    movedByStep.slice(0, 3).every((m) => m.length > 0),
  `moved ${movedEver.join(",")} across steps ` +
    movedByStep.map((m) => `[${m.join(",")}]`).join(" "),
);
check(
  CORE
    ? "and the four toggles leave nothing behind but the ExG banks the library filled"
    : "and the four toggles leave no residue when they undo each other",
  /* Tick A, tick B (which unticks A), tick A again (which unticks B), untick
     A: the image is back where it started, expansion power included. A
     derived bit that latched on would show up here as a byte still dirty.
     On host-core the ExG banks it filled stay filled, and only they. */
  (CORE
    ? toggles.fourth.moved.every((b) => b >= 10 && b <= 29)
    : toggles.fourth.moved.length === 0) && toggles.fourth.expPower === "0",
  `${toggles.fourth.moved.length} bytes dirty, expPower=${toggles.fourth.expPower}`,
);

/* On host-core an ExG mode needs an SR47 (from revision 3), so the check
   runs on one; and the library gives an SR47 no internal ADC channels at all,
   so what is checked there is that they are refused, and that ECG still turns
   on the rail it needs. */
if (CORE) {
  await goto(`${BASE}?mock=1&srBoard=47-4-0`);
  check(
    "connect an SR47-4 for the ExG rule",
    (await evaluate(CONNECT)) === "connected via mock",
  );
}
const exgRule = await evaluate(`${RULES}
  const refusedA0 = { disabled: box(${B.INT_A0}).disabled,
    title: (box(${B.INT_A0}).closest('label')?.title ?? '').replace(/\\s+/g, ' ') };
  if (!box(${B.INT_A0}).disabled) await tick(${B.INT_A0}, true);
  const ecg = document.getElementById('exgMode-ecg');
  ecg.checked = true;
  ecg.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 200));
  const chosen = document.querySelector('#exgModes input[name=exgMode]:checked')?.value ?? 'none';
  return { chosen, intA0: box(${B.INT_A0}).checked, refusedA0,
    expPower: expPower(), banner: banner() };
`);
if (CORE) {
  check(
    "an SR47 is refused the internal ADC channels, with its board named, and choosing ECG turns on the expansion rail it needs",
    exgRule.refusedA0.disabled &&
      /SR47-4-0/.test(exgRule.refusedA0.title) &&
      exgRule.chosen === "ecg" &&
      !exgRule.intA0 &&
      exgRule.expPower === "1" &&
      /Expansion-Board Power turned on: ECG needs it/.test(exgRule.banner.text),
    `${exgRule.chosen}: A0 refused=${exgRule.refusedA0.disabled} expPower=${exgRule.expPower} | ${exgRule.refusedA0.title.slice(0, 120)}`,
  );
} else {
  check(
    "choosing an ExG mode clears the ADC channels ExG cannot share with",
    exgRule.chosen === "ecg" && !exgRule.intA0 && exgRule.expPower === "1",
    `${exgRule.chosen}: intA0=${exgRule.intA0} expPower=${exgRule.expPower}`,
  );
}

// ---- an image that arrived already broken gets a Fix button
await goto(`${BASE}?mock=1&sensors=0x000404`);
check(
  "connect a sensor whose stored image already breaks a rule",
  (await evaluate(CONNECT)) === "connected via mock",
);
const broken = await evaluate(`${RULES}
  const before = banner();
  document.getElementById('btnSensorRulesFix').click();
  await new Promise(r => setTimeout(r, 200));
  return { before, after: banner(), expPower: expPower(),
    intA3: box(${B.INT_A3}).checked, gsr: box(${B.GSR}).checked,
    dirty: document.getElementById('dirtyPill').textContent,
    log: logLines() };
`);
check(
  "an image read off the device is explained, not silently corrected",
  /* Nothing here is a "newest choice", so there is nothing to correct
     automatically — the user's own stored configuration is not the page's to
     rewrite behind their back. It says what is wrong and offers a Fix. */
  !broken.before.hidden && /warn/.test(broken.before.kind) && broken.before.fix,
  broken.before.text.slice(0, 140),
);
check(
  "and Fix applies exactly what the banner described",
  /* The banner named the ADC channel and the rail before the click; the form
     has to match afterwards. Reading the before-text into the assertion is
     what makes this "exactly what it described" rather than "something". */
  broken.gsr &&
    !broken.intA3 &&
    broken.expPower === "1" &&
    /Internal ADC A3/.test(broken.before.text),
  `gsr=${broken.gsr} intA3=${broken.intA3} expPower=${broken.expPower}; ` +
    `banner said: ${broken.before.text.slice(0, 70)}`,
);
check(
  "after which the warning is replaced by a note saying what changed",
  /* Not hidden: the same rules that had a violation to report now have a
     change to report, and a banner that vanished would leave a user looking
     at a form they did not edit. The Fix button goes, though — there is
     nothing left to fix. */
  !broken.after.hidden &&
    /info/.test(broken.after.kind) &&
    !broken.after.fix &&
    /Internal ADC A3/.test(broken.after.text),
  `${broken.after.kind}: ${broken.after.text.slice(0, 90)}`,
);
check(
  "and the form is left dirty, for the user to Apply",
  /* Fix edits the working image, exactly as any other field edit does. It
     does not write to the sensor. */
  /change/.test(broken.dirty),
  broken.dirty,
);
check(
  "Fix says what it changed, in the log, as a fix",
  broken.log.some((l) => /sensor rule fix/.test(l)),
  JSON.stringify(broken.log.filter((l) => /fix/.test(l))).slice(0, 160),
);

// ---- gating: a board that cannot carry a sensor
await goto(`${BASE}?mock=1&srBoard=47-1-0`);
check(
  "connect an ECG/EMG board (SR47) for the gating pass",
  (await evaluate(CONNECT)) === "connected via mock",
);
const gated = await evaluate(`${RULES}
  const b = (bit) => { const x = box(bit); return { disabled: x.disabled,
    title: (x.closest('label')?.title ?? '').replace(/\\s+/g, ' ') }; };
  const mode = (id) => { const x = document.getElementById('exgMode-' + id);
    return { disabled: x.disabled, title: x.closest('label')?.title ?? '' }; };
  return { gsr: b(${B.GSR}), bridge: b(${B.BRIDGE}),
    exgMode: mode('ecg').disabled, ecg: mode('ecg'), respiration: mode('respiration') };
`);
check(
  "a sensor this board cannot have is greyed out, with the board named",
  gated.gsr.disabled && /SR47/.test(gated.gsr.title),
  gated.gsr.title.slice(0, 130),
);
if (CORE) {
  /* shimmer-host-core offers ExG on a Shimmer3R from an SR47 at revision 3
     (its list of the boards that carry it), where the web SDK takes any
     SR47: so an SR47-1 is refused ExG and Respiration, with the revision it
     needs and its own named, and an SR47-4 carries both. */
  check(
    "an SR47 before revision 3 is refused ExG on a Shimmer3R, with its revision named, as shimmer-host-core has it",
    gated.exgMode === true &&
      /SR47\) from revision 3/.test(gated.ecg.title) &&
      /SR47-1-0/.test(gated.ecg.title) &&
      gated.gsr.disabled === true,
    `exgMode disabled=${gated.exgMode}: ${gated.ecg.title.slice(0, 160)}`,
  );
  check(
    "and Respiration too, for the same reason",
    gated.respiration.disabled === true &&
      /from revision 3/.test(gated.respiration.title),
    `disabled=${gated.respiration.disabled}: ${gated.respiration.title.slice(0, 160)}`,
  );
} else check(
  "and the ExG control this board CAN carry stays live",
  /* An SR47 is an ExG board, so the ExG control must NOT be gated — and the
     `disabled === false` half of that is a control's default, true of a page
     with no gating at all. Paired with the GSR box above, which this same
     board must gate, the two together can only both hold if the gating ran
     and discriminated. */
  gated.exgMode === false && gated.gsr.disabled === true,
  `exgMode disabled=${gated.exgMode}, GSR disabled=${gated.gsr.disabled}`,
);
if (!CORE)
  check(
    "and Respiration is offered too: the SR47 has the respiration circuit",
    gated.respiration.disabled === false,
    `disabled=${gated.respiration.disabled}: ${gated.respiration.title}`,
  );
check(
  "the bridge amplifier is refused on a Shimmer3R with an SR47, and says it needs an SR49 from revision 3",
  /* As the Java driver has it (shimmer-web-sdk #274): a Shimmer3R streams the
     bridge amplifier from an SR49 at revision 3 or later
     (listOfCompatibleVersionInfoBrAmp), so the refusal names that board. */
  gated.bridge.disabled &&
    (CORE
      ? /SR49\) from revision 3/.test(gated.bridge.title)
      : /SR49-3/.test(gated.bridge.title)),
  gated.bridge.title.slice(0, 200),
);
if (CORE) {
  await goto(`${BASE}?mock=1&srBoard=47-4-0`);
  check(
    "connect an SR47-4 for the gating pass",
    (await evaluate(CONNECT)) === "connected via mock",
  );
  const sr474 = await evaluate(`${RULES}
    const mode = (id) => document.getElementById('exgMode-' + id).disabled;
    return { ecg: mode('ecg'), respiration: mode('respiration'),
      threeUnipolar: mode('three-unipolar'), gsr: box(${B.GSR}).disabled };
  `);
  check(
    "and an SR47-4 carries ExG and Respiration, while its GSR stays refused",
    sr474.ecg === false &&
      sr474.respiration === false &&
      sr474.threeUnipolar === false &&
      sr474.gsr === true,
    JSON.stringify(sr474),
  );
}

await goto(`${BASE}?mock=1&srBoard=37-1-0`);
check(
  "connect a Shimmer3's ECG/EMG board (SR37) on a Shimmer3R",
  (await evaluate(CONNECT)) === "connected via mock",
);
const sr37 = await evaluate(`
  const mode = (id) => { const x = document.getElementById('exgMode-' + id);
    return { disabled: x.disabled, title: x.closest('label')?.title ?? '' }; };
  return { ecg: mode('ecg'), respiration: mode('respiration'),
    threeUnipolar: mode('three-unipolar') };
`);
check(
  "a Shimmer3R refuses ExG on an SR37: only the SR47 carries it there",
  /* As the Java driver has it (DEV-1654, shimmer-web-sdk #269):
     listOfCompatibleVersionInfoExgGeneral takes only the SR47 on a
     Shimmer3R, while a Shimmer3 keeps SR37 or SR47. */
  sr37.ecg.disabled === true && sr37.threeUnipolar.disabled === true,
  `ECG disabled=${sr37.ecg.disabled}, three unipolar disabled=${sr37.threeUnipolar.disabled}: ${sr37.ecg.title}`,
);
check(
  "and Respiration is refused on an SR37, which has no respiration circuit, and says it needs the SR47",
  /* The Java driver offers it on the ExG-unified board only
     (listOfCompatibleVersionInfoExgRespiration). */
  sr37.respiration.disabled && /SR47/.test(sr37.respiration.title),
  `disabled=${sr37.respiration.disabled}: ${sr37.respiration.title}`,
);

await goto(`${BASE}?mock=1&srBoard=none`);
check(
  "connect a sensor with no board id",
  (await evaluate(CONNECT)) === "connected via mock",
);
const blankBoard = await evaluate(`${RULES}
  return { disabled: [...document.querySelectorAll('[data-sensor-bit]')]
    .filter(b => b.disabled).map(b => b.dataset.sensorKey).sort(),
    exgMode: document.getElementById('exgMode-ecg').disabled };
`);
check(
  "a blank board carries no board sensor: GSR, ExG, the bridge, the internal ADCs and the alternative accel and mag are refused",
  /* As Consensys has it (DEV-1637): the Java driver's board is then UNKNOWN,
     which matches no sensor's list of compatible boards, so
     sensorMapCheckandCorrectHwDependencies turns all of them off, and
     shimmer-host-core does the same. The internal ADC lines are refused here,
     not only warned about: their usual warning is for a real board the table
     does not list, which a blank page is not. A Shimmer3R's high-g accel and
     alternative magnetometer are on that list too: the driver offers them by
     the boards that carry them (isShimmer3RwithHighGAccelSupport,
     isShimmer3RwithAltMagSupport; shimmer-web-sdk #274). Exactly these and no
     more, so a rule that started refusing an on-board sensor shows up too. */
  blankBoard.disabled.join(",") ===
    [
      "SENSOR_ACCEL_ALT",
      "SENSOR_BRIDGE_AMP",
      "SENSOR_GSR",
      "SENSOR_INT_A0",
      "SENSOR_INT_A1",
      "SENSOR_INT_A2",
      "SENSOR_INT_A3",
      "SENSOR_MAG_ALT",
    ].join(",") && blankBoard.exgMode === true,
  `disabled: ${blankBoard.disabled.join(", ") || "none"}; ` +
    `exgMode disabled=${blankBoard.exgMode}`,
);

/* The board's revision reaches the rules, not its id alone (shimmer-web-sdk
   #274). By id alone every SR48 is offered a Shimmer3R's high-g accel and
   alternative magnetometer, and every SR49 the bridge amplifier; by revision,
   as the Java driver lists them, an SR48-8-2 has neither alternative sensor
   and an SR49 carries the bridge on a Shimmer3R from revision 3. Each pair is
   one board refused and one offered, so the pair can only pass if the page
   passed the revision and the rules told the two apart. */
const boardRules = async (srBoard) => {
  await goto(`${BASE}?mock=1&srBoard=${srBoard}`);
  const connected = (await evaluate(CONNECT)) === "connected via mock";
  const boxes = await evaluate(`
    const b = (key) => {
      const x = document.querySelector('[data-sensor-key="' + key + '"]');
      return x ? { disabled: x.disabled,
        title: (x.closest('label')?.title ?? '').replace(/\\s+/g, ' ') } : null;
    };
    return { accelAlt: b('SENSOR_ACCEL_ALT'), magAlt: b('SENSOR_MAG_ALT'),
      bridge: b('SENSOR_BRIDGE_AMP') };
  `);
  return { connected, ...boxes };
};
const sr4882 = await boardRules("48-8-2");
check(
  "an SR48-8-2 is refused the high-g accel and the alternative magnetometer, by its revision",
  sr4882.connected &&
    sr4882.accelAlt?.disabled === true &&
    sr4882.magAlt?.disabled === true &&
    /SR48-8-2/.test(sr4882.accelAlt.title) &&
    /SR48-8-2/.test(sr4882.magAlt.title),
  `connected=${sr4882.connected}, high-g disabled=${sr4882.accelAlt?.disabled}, ` +
    `alt mag disabled=${sr4882.magAlt?.disabled}: ${(sr4882.accelAlt?.title ?? "").slice(0, 160)}`,
);
const sr4880 = await boardRules("48-8-0");
check(
  "and an SR48-8-0, which carries both, is offered them",
  sr4880.connected &&
    sr4880.accelAlt?.disabled === false &&
    sr4880.magAlt?.disabled === false,
  `connected=${sr4880.connected}, high-g disabled=${sr4880.accelAlt?.disabled}, ` +
    `alt mag disabled=${sr4880.magAlt?.disabled}`,
);
const sr4920 = await boardRules("49-2-0");
check(
  "an SR49 before revision 3 is refused the bridge amplifier on a Shimmer3R, with its revision named",
  sr4920.connected &&
    sr4920.bridge?.disabled === true &&
    /SR49-2-0/.test(sr4920.bridge.title),
  `connected=${sr4920.connected}, disabled=${sr4920.bridge?.disabled}: ` +
    (sr4920.bridge?.title ?? "").slice(0, 200),
);
const sr4930 = await boardRules("49-3-0");
check(
  "and an SR49-3 is offered it",
  sr4930.connected && sr4930.bridge?.disabled === false,
  `connected=${sr4930.connected}, disabled=${sr4930.bridge?.disabled}: ` +
    (sr4930.bridge?.title ?? "").slice(0, 160),
);

// ===========================================================================
console.log("\n--- calibrated channels and the clock axis ---");
await goto(`${BASE}?mock=1&sensors=0x2422e4&pressure=390&rate=51.2`);
check(
  "connect a sensor with pressure, GSR, battery, ADC and both magnetometers",
  (await evaluate(CONNECT)) === "connected via mock",
);
const calStream = await evaluate(`
  const log = () => [...document.querySelectorAll('#log .log-line')].map(l => l.textContent);
  /* The page owns onStreamFrame; wrapping it is how a frame is read without
     the page having to expose one for testing. */
  const client = window.mockClient;
  let frame = null;
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  /* Wrapped AFTER the page installs its own handler, not before: startStream
     assigns onStreamFrame once its inquiry round trip returns, so a wrapper
     installed first is overwritten. Waiting for the handler to APPEAR rather
     than sleeping a guessed 400 ms — the round trip is a mock's, but a slow
     machine still loses that race, and losing it makes every assertion below
     fail on a null frame rather than on the thing being tested. */
  for (let i = 0; i < 100 && !client.onStreamFrame; i++)
    await new Promise(r => setTimeout(r, 50));
  const prev = client.onStreamFrame;
  client.onStreamFrame = (f) => { frame = f; prev?.call(client, f); };
  await new Promise(r => setTimeout(r, 3000));
  const oc = frame;
  const val = (n, k) => oc?.get(n, k)?.value ?? null;
  const unit = (n, k) => oc?.get(n, k)?.unit ?? null;
  const panels = [...document.querySelectorAll('.plot-panel canvas')].map(c => {
    const ch = Chart.getChart(c);
    return { title: ch.options.plugins.title.text,
      axis: ch.options.scales.y.title?.display ? ch.options.scales.y.title.text : '',
      xTitle: ch.options.scales.x.title.display ? ch.options.scales.x.title.text : '',
      firstTick: ch.scales.x.ticks?.[0]?.label ?? null,
      xMin: ch.scales.x.min, xMax: ch.scales.x.max,
      traces: ch.data.datasets.map(d => d.label) };
  });
  return {
    kinds: oc ? [...new Set(oc.fields.map(f => f.kind))] : null,
    batteryMv: val('BATTERY', 'cal'), batteryUnit: unit('BATTERY', 'cal'),
    pressure: val('PRESSURE', 'cal'), pressureUnit: unit('PRESSURE', 'cal'),
    temperature: val('TEMPERATURE', 'cal'), temperatureUnit: unit('TEMPERATURE', 'cal'),
    gsrUnit: unit('GSR', 'cal'), gsrResistance: unit('GSR_RESISTANCE', 'cal'),
    unixMs: val('Timestamp_Unix', 'cal'),
    /* The page's own clock, read as the frame is read. Comparing the sensor's
       wall clock against Node's would fold in the CDP round trip and make the
       measurement about this script's latency. */
    hostMs: Date.now(),
    rawUnit: unit('LN_ACCEL_X', 'raw'),
    timeline: window.mockClient?.timelineState ?? null,
    calibration: window.mockClient?.calibrationInfo ?? null,
    panels,
    pressureLog: log().filter(l => /pressure/i.test(l)),
    clockLog: log().filter(l => /clock/i.test(l)),
  };
`);
check(
  "the second magnetometer gets its own panel rather than Other channels",
  /* `groupForField` matched `MAG` by prefix, which `ALT_MAG_X` does not start
     with, so a Shimmer3R's second magnetometer fell into OTHER and shared an
     axis with whatever else landed there. */
  calStream.panels.some((p) => p.title === "Alternate magnetometer") &&
    !calStream.panels.some((p) => p.title === "Other channels"),
  calStream.panels.map((p) => p.title).join(", "),
);
check(
  "the frame carries a calibrated value with a unit for every family",
  calStream.batteryUnit === "mV" &&
    calStream.pressureUnit === "kPa" &&
    calStream.temperatureUnit === "Degrees Celsius" &&
    calStream.gsrUnit === "uS" &&
    calStream.gsrResistance === "kOhms" &&
    calStream.rawUnit === "no_units",
  `${calStream.batteryUnit} / ${calStream.pressureUnit} / ${calStream.temperatureUnit} / ${calStream.gsrUnit} / ${calStream.gsrResistance}`,
);
check(
  "and the values are physical, not counts",
  /* A plausible cell voltage, sea-level-ish pressure and a room temperature.
     The mock feeds the compensation the BMP390's real reference coefficients,
     so the pressure and temperature here are the compensation arithmetic
     rather than a passthrough — 100.9 kPa and 23.2 °C are the datasheet
     vector's own answers. The battery bound is loose at the bottom because
     the mock swings its ADC sine around 2048 counts, which lands just under
     3.0 V at the trough. */
  calStream.batteryMv > 2800 &&
    calStream.batteryMv < 4500 &&
    calStream.pressure > 80 &&
    calStream.pressure < 120 &&
    calStream.temperature > 5 &&
    calStream.temperature < 45,
  `${calStream.batteryMv?.toFixed(1)} mV, ${calStream.pressure?.toFixed(3)} kPa, ${calStream.temperature?.toFixed(2)} °C`,
);
check(
  "the pressure part is named in the log, having been asked for",
  calStream.pressureLog.some((l) => /BMP390/i.test(l)),
  JSON.stringify(calStream.pressureLog).slice(0, 160),
);
check(
  "a Shimmer3R stream is pinned to the sensor's own clock, exactly",
  /* `rwc-aligned` is only available because the packet timestamp IS the low
     24 bits of the counter GET_RWC returns. The mock models that identity, so
     a regression to a host anchor — or to an aligned anchor against a counter
     that starts at zero — shows up here. */
  calStream.timeline?.source === "rwc-aligned" &&
    calStream.timeline?.anchorUncertaintyMs === 0,
  JSON.stringify(calStream.timeline),
);
check(
  "and the wall clock it produces agrees with the host's",
  /* The mock's sensor clock runs on this host's, so the two should differ by
     no more than the link's own latency. Minutes apart would be an anchor
     placed in the wrong wrap of the counter. */
  Math.abs(calStream.unixMs - calStream.hostMs) < 2000,
  `sensor ${new Date(calStream.unixMs).toISOString()} vs host ` +
    `${new Date(calStream.hostMs).toISOString()} — ` +
    `${(calStream.unixMs - calStream.hostMs).toFixed(0)} ms apart`,
);
check(
  "the x axis reads a local clock time, and says so",
  calStream.panels.every((p) => /^\d\d:\d\d:\d\d/.test(p.firstTick ?? "")) &&
    calStream.panels.every((p) => /local/.test(p.xTitle)),
  `${calStream.panels[0]?.firstTick} — ${calStream.panels[0]?.xTitle}`,
);
check(
  "the device's own calibration is what the inertial channels are using",
  /* `source` non-null was too weak: `'default'` is non-null and means the
     factory seed, which is the state this whole feature exists to move off.
     The low-noise accelerometer has to read `radio-dump`, because the mock
     serves a dump whose record matches the range the image configures.

     The gyro is the more interesting half. The mock's dump carries a gyro
     record at range 3 while the image configures range 1, and a block read at
     one range says nothing about another — so the honest answer is that
     range's default, and that is what this pins. A host applying the range-3
     numbers to range-1 counts would be out by a factor of four and would look
     perfectly calibrated. */
  calStream.calibration?.inertial?.lnAccel?.source === "radio-dump" &&
    calStream.calibration?.inertial?.lnAccel?.usingDefaultCalibration ===
      false &&
    calStream.calibration?.inertial?.gyro?.source === "default" &&
    calStream.calibration?.inertial?.gyro?.range === 1,
  `lnAccel ${JSON.stringify(calStream.calibration?.inertial?.lnAccel)}, ` +
    `gyro ${JSON.stringify(calStream.calibration?.inertial?.gyro)}`,
);

const cleared = await evaluate(`
  const pts = () => [...document.querySelectorAll('.plot-panel canvas')]
    .map(c => Chart.getChart(c).data.datasets[0].data.length);
  const before = pts();
  const axisBefore = Chart.getChart(document.querySelector('.plot-panel canvas'))
    .options.scales.x.title.text;
  document.getElementById('btnClearPlots').click();
  await new Promise(r => setTimeout(r, 60));
  const emptied = pts();
  const logged = [...document.querySelectorAll('#log .log-line')]
    .some(l => /plots cleared/.test(l.textContent));
  // And it fills again, so clearing did not stop the plot.
  await new Promise(r => setTimeout(r, 700));
  return { before, emptied, refilled: pts(), logged, axisBefore,
    axisAfter: Chart.getChart(document.querySelector('.plot-panel canvas'))
      .options.scales.x.title.text,
    gated: document.getElementById('btnClearPlots').disabled };
`);
check(
  "Clear plots empties every panel and says so, and the stream carries on",
  /* The Verisense console's equivalent zeroes its ring buffers and repaints;
     this does the same through `plot.clear`. Logged because a gap in a trace
     should be distinguishable afterwards from a dropped link. */
  cleared.before.every((n) => n > 20) &&
    /* Not zero: frames keep arriving while this is measured, so a live stream
       has a few samples back on the panel by the time it is read. The claim is
       that the history went, not that the plot stopped. */
    cleared.emptied.every((n, i) => n < cleared.before[i] / 10) &&
    cleared.refilled.every((n, i) => n > cleared.emptied[i]) &&
    cleared.logged &&
    !cleared.gated,
  `${cleared.before.join(",")} → ${cleared.emptied.join(",")} → ${cleared.refilled.join(",")}`,
);
const elapsed = await evaluate(`
  const sel = document.getElementById('selTimeAxis');
  sel.value = 'elapsed';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 600));
  const ch = () => Chart.getChart(document.querySelector('.plot-panel canvas'));
  /* Clear a SECOND time, here in Elapsed mode, because this is the only mode
     the origin shows up in — and keeping it is the whole reason the handler
     passes keepOrigin. In Clock mode the x values are unix seconds and the
     axis title carries only the date, so nothing there tells the two
     behaviours apart.

     Read from the TICK LABEL, not from scales.x.min. The scale holds raw x
     values — unix seconds — in BOTH modes, and the Elapsed view is produced
     entirely by a ticks.callback that subtracts the origin (formatXTick in
     common/plot.js), so the origin is invisible to the scale's own min.
     Reading x.min here gave a check that compared two epoch timestamps and
     could only ever report that time had moved forward. */
  const firstTick = () => ch().scales.x.ticks?.[0]?.label ?? null;
  const tickBeforeClear = firstTick();
  document.getElementById('btnClearPlots').click();
  await new Promise(r => setTimeout(r, 700));
  return { firstTick: firstTick(), tickBeforeClear,
    xTitle: ch().options.scales.x.title.text };
`);
check(
  "switching the axis to Elapsed counts seconds from the stream's first sample",
  /* Plain seconds, not a clock time, and small — the first tick is the left
     edge of the rolling window, so it is a few seconds in on a stream that
     has been running for a few seconds, and never an epoch-sized number.
     Above one, too: a zero here would mean the axis had re-based itself on the
     clear just performed, which is what the next check is about. */
  /^-?\d+(\.\d+)?$/.test(String(elapsed.firstTick)) &&
    Number(elapsed.firstTick) > 1 &&
    Number(elapsed.firstTick) < 60 &&
    /Time since start/.test(elapsed.xTitle),
  `${elapsed.firstTick} — ${elapsed.xTitle}`,
);
check(
  "and clearing does not re-zero it, so the plot and the CSV agree on when",
  /* A view control must not make the plot disagree with the file about when
     something happened: `TIMESTAMP_CAL` counts from the stream's first sample
     whatever this button does, so the axis has to as well.

     Asserted as "the labelled left edge moved forward", which is the
     invariant: with the origin kept, the samples after a clear sit further
     along the same axis than the window that was discarded. Re-basing the
     origin instead puts the left edge back at zero, so this goes backwards.

     Two earlier versions of this check could not fail, which is why it is
     spelt out. The first compared the CLOCK-mode axis TITLE, which carries the
     date and not the origin. The second compared `scales.x.min`, which is a
     raw unix timestamp in both modes and so only ever showed that time had
     passed. Both left the pass at 293/293 with keepOrigin flipped off, while
     the first Elapsed tick visibly went from 2.99 to 0.00. */
  Number(elapsed.firstTick) > Number(elapsed.tickBeforeClear) &&
    cleared.axisAfter === cleared.axisBefore,
  `elapsed first tick ${elapsed.tickBeforeClear} → ${elapsed.firstTick} s; ` +
    `clock axis "${cleared.axisBefore}" kept`,
);

// ---- pressure with no coefficients stays raw, and says so
await goto(`${BASE}?mock=1&sensors=0x0400e0&pressure=nack`);
check(
  "connect a sensor whose firmware will not serve 0xA7",
  (await evaluate(CONNECT)) === "connected via mock",
);
const rawOnly = await evaluate(`
  const log = () => [...document.querySelectorAll('#log .log-line')].map(l => l.textContent);
  const client = window.mockClient;
  let frame = null;
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  /* Wrapped AFTER the page installs its own handler, not before: startStream
     assigns onStreamFrame once its inquiry round trip returns, so a wrapper
     installed first is overwritten. Waiting for the handler to APPEAR rather
     than sleeping a guessed 400 ms — the round trip is a mock's, but a slow
     machine still loses that race, and losing it makes every assertion below
     fail on a null frame rather than on the thing being tested. */
  for (let i = 0; i < 100 && !client.onStreamFrame; i++)
    await new Promise(r => setTimeout(r, 50));
  const prev = client.onStreamFrame;
  client.onStreamFrame = (f) => { frame = f; prev?.call(client, f); };
  await new Promise(r => setTimeout(r, 2000));
  const oc = frame;
  return { raw: oc?.get('PRESSURE', 'raw')?.value ?? null,
    cal: oc?.get('PRESSURE', 'cal') ?? null,
    log: log().filter(l => /pressure/i.test(l)) };
`);
check(
  "pressure streams raw-only rather than inventing a calibration",
  /* Compensating against filler or defaults would produce a confident, wrong
     kPa. A raw-only column is the honest answer, and the log says which it
     is. */
  rawOnly.raw != null && rawOnly.cal === null,
  `raw ${rawOnly.raw}, cal ${JSON.stringify(rawOnly.cal)}`,
);
check(
  "and the log says the firmware would not serve the coefficients",
  rawOnly.log.some((l) => /raw only|raw-only|does not serve/i.test(l)),
  JSON.stringify(rawOnly.log).slice(0, 200),
);

// ---- a counter wrap must not walk the axis backwards
await goto(`${BASE}?mock=1&rtcWrapIn=6&rate=204.8`);
check(
  "connect a sensor about to roll its counter over",
  (await evaluate(CONNECT)) === "connected via mock",
);
const wrap = await evaluate(`
  const client = window.mockClient;
  let frame = null;
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  /* Wrapped AFTER the page installs its own handler, not before: startStream
     assigns onStreamFrame once its inquiry round trip returns, so a wrapper
     installed first is overwritten. Waiting for the handler to APPEAR rather
     than sleeping a guessed 400 ms — the round trip is a mock's, but a slow
     machine still loses that race, and losing it makes every assertion below
     fail on a null frame rather than on the thing being tested. */
  for (let i = 0; i < 100 && !client.onStreamFrame; i++)
    await new Promise(r => setTimeout(r, 50));
  const prev = client.onStreamFrame;
  client.onStreamFrame = (f) => { frame = f; prev?.call(client, f); };
  /* Waiting for the wrap rather than timing it: how long the connect
     handshake took decides when in the stream it lands, and a fixed sleep
     would make this check pass or fail on the host's speed. */
  for (let i = 0; i < 200; i++) {
    await new Promise(r => setTimeout(r, 100));
    if ((client.timelineState?.wraps ?? 0) >= 1 && i > 10) break;
  }
  const oc = frame;
  const ch = Chart.getChart(document.querySelector('.plot-panel canvas'));
  const xs = ch.data.datasets[0].data.map(p => p.x);
  let back = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] < xs[i-1]) back++;
  return { back, span: xs.length ? xs[xs.length-1] - xs[0] : 0,
    hostMs: Date.now(),
    wraps: window.mockClient?.timelineState?.wraps ?? null,
    deviceMs: oc?.get('TIMESTAMP', 'cal')?.value ?? null,
    unixMs: oc?.get('Timestamp_Unix', 'cal')?.value ?? null };
`);
check(
  "the counter wraps during the run",
  wrap.wraps >= 1,
  `${wrap.wraps} wrap(s), device clock ${wrap.deviceMs?.toFixed(0)} ms`,
);
check(
  "and nothing on the axis goes backwards across it",
  /* The `wraps >= 1` guard is the point of the check, not decoration. Where
     the wrap lands inside the run depends on how long the connect handshake
     took, so a slow connect can push it past the end — and without the guard
     "no backwards step" then passes over a run that never wrapped at all,
     which is exactly the run a broken unwrap would survive. */
  wrap.wraps >= 1 && wrap.back === 0 && wrap.span > 0,
  `${wrap.wraps} wrap(s), ${wrap.back} backwards steps over ${wrap.span.toFixed(2)} s`,
);
check(
  "and the wall clock stays on the sensor's own time across it",
  /* Within one wrap of this host, not equal to it: `rtcWrapIn` moves the
     sensor's clock forward by up to 512 s to put the counter where it is
     about to roll over. Ahead by less than a wrap is the sensor's real time;
     wrong by a multiple of 512 s would be an anchor in the wrong wrap. */
  wrap.unixMs > wrap.hostMs &&
    wrap.unixMs - wrap.hostMs < 512000 &&
    wrap.deviceMs > 0,
  `sensor ${new Date(wrap.unixMs).toISOString()}, ` +
    `${((wrap.unixMs - wrap.hostMs) / 1000).toFixed(1)} s ahead of this host`,
);

// ---- a clock never set places nothing (DEV-1646)
await goto(`${BASE}?mock=1&rwcSet=0`);
check(
  "connect a sensor whose clock was never set",
  (await evaluate(CONNECT)) === "connected via mock",
);
const unsetClock = await evaluate(`
  const client = window.mockClient;
  let frame = null;
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  /* Wrapped once the page's own handler is in place, as above. */
  for (let i = 0; i < 100 && !client.onStreamFrame; i++)
    await new Promise(r => setTimeout(r, 50));
  const prev = client.onStreamFrame;
  client.onStreamFrame = (f) => { frame = f; prev?.call(client, f); };
  await new Promise(r => setTimeout(r, 2000));
  const oc = frame;
  return { hostMs: Date.now(),
    sensorMs: window.mockTransport.rtc?.deviceNowMs?.() ?? null,
    timeline: client.timelineState ?? null,
    unixMs: oc?.get('Timestamp_Unix', 'cal')?.value ?? null };
`);
check(
  "its stream is placed on this host's clock, not on the sensor's",
  /* The status says the clock was never set (status byte 0 bit 2), and such a
     clock counts from the last reset, so it reads 1970. The web SDK takes the
     rule from shimmer-host-core: a clock never set anchors nothing, exact or
     estimated. */
  unsetClock.timeline?.source === "host",
  JSON.stringify(unsetClock.timeline),
);
check(
  "and the wall clock it produces is today's, although the sensor's reads 1970",
  /* Both halves: the sensor's own clock has to be the 1970 one, or a stream
     placed by it would also land on today and this would prove nothing. */
  unsetClock.sensorMs !== null &&
    unsetClock.sensorMs < 86400000 &&
    Math.abs(unsetClock.unixMs - unsetClock.hostMs) < 2000,
  `stream ${new Date(unsetClock.unixMs).toISOString()} vs host ` +
    `${new Date(unsetClock.hostMs).toISOString()}; sensor clock ` +
    `${unsetClock.sensorMs === null ? "unread" : new Date(unsetClock.sensorMs).toISOString()}`,
);

// ===========================================================================
console.log("\n--- Bluetooth module update (DEV-1164) ---");
/* Until a module release is chosen the deployable tree carries no image, and
   with no manifest the page never offers an update. When one is added, this
   check goes with it. */
const btShipped = await (
  await fetch(`${BASE}firmware/if820/manifest.json`)
).status;
check(
  "the deployable tree carries no module image yet, so nothing is offered",
  btShipped === 404,
  `firmware/if820/manifest.json: HTTP ${btShipped}`,
);
/* The mock link is not Web Bluetooth, so the page swaps the client's module
   update for one that runs the SDK's real OTA protocol against a scripted
   OTA service (`createMockIf820OtaDevice`). What this pass proves is the
   page's side: when it offers the update, that the bundled image reaches the
   module intact, and that the reconnect after the module's restart confirms
   the new version. */
const btLine = (v) =>
  encodeURIComponent(
    `CYW20820 app=v${v}, stack=0x00000000, protocol=0x0103, hardware=0x00`,
  );
const BT_PANEL = `
  const P = () => document.getElementById('btUpdatePanel');
  const waitFor = async (fn, ms) => {
    for (let i = 0; i < ms / 100 && !fn(); i++)
      await new Promise((r) => setTimeout(r, 100));
    return fn();
  };
`;

await goto(`${BASE}?mock=1`);
check(
  "connect with a current Bluetooth module",
  (await evaluate(CONNECT)) === "connected via mock",
);
const btCurrent = await evaluate(`
  ${BT_PANEL}
  await new Promise((r) => setTimeout(r, 500));
  return P().textContent;
`);
check(
  "a module already on the bundled version is offered nothing",
  btCurrent === "",
  btCurrent.slice(0, 80) || "(panel empty)",
);

/* Only a Shimmer3R on LogAndStream v1.01.022 or later is offered the update:
   older firmware does not recover by itself once the module restarts, and
   does not repair the SPP MTU an update leaves broken on v1.4.18.x. */
await goto(`${BASE}?mock=1&fw=1.01.021&btVersion=${btLine("01.04.16.16")}`);
check(
  "connect an older module on a Shimmer3R with v1.01.021",
  (await evaluate(CONNECT)) === "connected via mock",
);
const btOldFw = await evaluate(`
  ${BT_PANEL}
  await waitFor(() => P().textContent !== "", 3000);
  return {
    text: P().textContent,
    button: !!P().querySelector('button.primary, button:not(.bt-update-dismiss)'),
  };
`);
check(
  "older sensor firmware is told to update first, and offered no update",
  /must be updated first/.test(btOldFw.text) &&
    /LogAndStream v1\.01\.022 or later/.test(btOldFw.text) &&
    !btOldFw.button,
  `${btOldFw.text.slice(0, 110)} | button ${btOldFw.button}`,
);

await goto(
  `${BASE}?mock=1&hw=3&fw=1.01.022&btVersion=${btLine("01.04.16.16")}`,
);
check(
  "connect a Shimmer3 reporting an older IF820",
  (await evaluate(CONNECT)) === "connected via mock",
);
const btShimmer3 = await evaluate(`
  ${BT_PANEL}
  await new Promise((r) => setTimeout(r, 1500));
  return P().textContent;
`);
check(
  "a sensor that is not a Shimmer3R is offered nothing",
  btShimmer3 === "",
  btShimmer3.slice(0, 80) || "(panel empty)",
);

await goto(
  `${BASE}?mock=1&framed=0&fw=1.01.022&btVersion=${btLine("01.04.16.16")}`,
);
check(
  "connect an older module over a serial-like link",
  (await evaluate(CONNECT)) === "connected via mock",
);
const btSerial = await evaluate(`
  ${BT_PANEL}
  await waitFor(() => P().querySelector('button'), 3000);
  return { text: P().textContent, button: P().querySelector('button')?.textContent ?? null };
`);
check(
  "off BLE, the update is offered as a reconnect over BLE",
  /v1\.4\.18\.18/.test(btSerial.text) &&
    /v1\.4\.16\.16/.test(btSerial.text) &&
    /Reconnect over BLE/.test(btSerial.button ?? ""),
  `${btSerial.button} | ${btSerial.text.slice(0, 90)}`,
);

await goto(`${BASE}?mock=1&fw=1.01.022&btVersion=${btLine("01.04.16.16")}`);
check("connect an older module over BLE", (await evaluate(CONNECT)) === "connected via mock");
const btRun = await evaluate(`
  ${BT_PANEL}
  await waitFor(() => P().querySelector('button.primary:not([disabled])'), 5000);
  const offered = P().textContent;
  const manifest = await (await fetch('common/dev/if820-mock/manifest.json')).json();
  const image = new Uint8Array(
    await (await fetch('common/dev/if820-mock/' + manifest.file)).arrayBuffer(),
  );
  // The reconnect builds a new scripted module, so hold on to this one.
  const dev = window.mockOtaDevice;
  P().querySelector('button.primary').click();
  let sawProgress = false;
  let applyDuring = null;
  let connButtonsDuring = null;
  await waitFor(() => {
    if (P().querySelector('progress')) {
      sawProgress = true;
      if (applyDuring === null) applyDuring = document.getElementById('btnRefreshDevice').disabled;
      if (connButtonsDuring === null) {
        connButtonsDuring = ['btnBle', 'btnBt', 'btnUsb', 'btnDisconnect'].every(
          (id) => document.getElementById(id).disabled,
        );
      }
    }
    return P().querySelector('.banner.ok, .banner.err');
  }, 60000);
  /* The confirming reconnect builds a fresh mock sensor; the page's
     post-connect reads must reach its calibration dump (0x9A on the wire)
     rather than be refused because the update still held the link. */
  await waitFor(
    () =>
      window.mockTransport !== undefined &&
      window.mockOtaDevice !== dev &&
      window.mockTransport.writes.some((w) => w.bytes[0] === 0x9a),
    10000,
  );
  const got = dev.received();
  let same = got.length === image.length;
  for (let i = 0; same && i < got.length; i++) same = got[i] === image[i];
  await new Promise((r) => setTimeout(r, 300));
  return {
    offered,
    sawProgress,
    refreshDisabledDuring: applyDuring,
    connButtonsDuring,
    disconnectAfter: document.getElementById('btnDisconnect').disabled,
    result: P().textContent,
    ok: !!P().querySelector('.banner.ok'),
    same,
    bytes: got.length,
    commands: dev.commands.map((c) => c[0]),
    firstWrite: dev.writes[0],
    calAfter: {
      read:
        window.mockOtaDevice !== dev &&
        window.mockTransport.writes.some((w) => w.bytes[0] === 0x9a),
    },
    idBt: document.getElementById('idBtModule').textContent,
    pill: document.getElementById('connPill').textContent,
  };
`);
check(
  "an older module over BLE is offered the bundled version",
  /available/.test(btRun.offered) && /v1\.4\.18\.18/.test(btRun.offered),
  btRun.offered.slice(0, 90),
);
check(
  "the update shows progress and holds the rest of the page off the link",
  btRun.sawProgress && btRun.refreshDisabledDuring === true,
  `progress ${btRun.sawProgress}, Refresh disabled ${btRun.refreshDisabledDuring}`,
);
check(
  "the connect buttons and Disconnect are held while the update owns the link",
  btRun.connButtonsDuring === true && btRun.disconnectAfter === false,
  `held during ${btRun.connButtonsDuring}, Disconnect disabled after ${btRun.disconnectAfter}`,
);
check(
  "the module receives the bundled image byte for byte, then VERIFY",
  btRun.same && btRun.commands.join(",") === "1,2,3",
  `${btRun.bytes} bytes, commands ${btRun.commands.join(",")}`,
);
check(
  "after the restart the page reconnects and confirms the new version",
  btRun.ok && /v1\.4\.18\.18/.test(btRun.idBt) && /mock/.test(btRun.pill),
  `${btRun.result.slice(0, 60)} | ${btRun.idBt} | ${btRun.pill}`,
);

check(
  "the reconnect after the update reads the calibration, not refused by the update",
  btRun.calAfter.read,
  btRun.calAfter.read
    ? "GET_CALIB_DUMP sent on the confirming reconnect"
    : "no calibration read after the update",
);
const btDismiss = await evaluate(`
  const P = () => document.getElementById('btUpdatePanel');
  const x = P().querySelector('.bt-update-dismiss');
  x?.click();
  return { hadX: !!x, left: P().textContent };
`);
check(
  "the finished update's banner has a dismiss x that clears it",
  btDismiss.hadX && btDismiss.left === "",
  btDismiss.hadX
    ? `after click: "${btDismiss.left.slice(0, 40)}"`
    : "no dismiss button",
);
check(
  "the update starts with 512-byte writes",
  btRun.firstWrite === 512,
  `first data write ${btRun.firstWrite} bytes`,
);

/* A link whose packet airtime only fits 63-byte writes: the real module never
   answers a larger one. The SDK drops and re-opens the link and carries on at
   63; the page must see an update that succeeds, not a disconnect. */
await goto(
  `${BASE}?mock=1&otaStall=1&fw=1.01.022&btVersion=${btLine("01.04.16.16")}`,
);
check(
  "connect an older module on a slow-airtime link",
  (await evaluate(CONNECT)) === "connected via mock",
);
const btStall = await evaluate(`
  ${BT_PANEL}
  await waitFor(() => P().querySelector('button.primary:not([disabled])'), 5000);
  const dev = window.mockOtaDevice;
  P().querySelector('button.primary').click();
  await waitFor(() => P().querySelector('.banner.ok, .banner.err'), 75000);
  const lines = [...document.querySelectorAll('#log .log-line')].map((l) => l.textContent);
  return {
    ok: !!P().querySelector('.banner.ok'),
    text: P().textContent,
    writes: [...new Set(dev.writes)],
    disconnects: dev.disconnects,
    connects: dev.connects,
    retryLine: lines.some((l) => /512-byte writes stalled the link; continuing with 63-byte/.test(l)),
    errToast: [...document.querySelectorAll('.toast')].some((t) => /disconnected/i.test(t.textContent)),
    idBt: document.getElementById('idBtModule').textContent,
  };
`);
check(
  "a stalled 512-byte write reconnects and finishes at 63 bytes",
  btStall.ok &&
    btStall.writes[0] === 512 &&
    btStall.writes.includes(63) &&
    btStall.writes.slice(1).every((n) => n <= 63) &&
    btStall.disconnects === 1 &&
    btStall.connects === 1 &&
    btStall.retryLine &&
    /v1\.4\.18\.18/.test(btStall.idBt),
  `${btStall.text.slice(0, 50)} | writes ${btStall.writes} | drop ${btStall.disconnects}/${btStall.connects} | ${btStall.idBt}`,
);
check(
  "and the page does not report that reconnect as a lost sensor",
  !btStall.errToast,
  btStall.errToast ? "a 'disconnected' toast was shown" : "no disconnect toast",
);

/* The bench case: the first reconnect after the update reaches a sensor
   whose MCU has not rebooted onto the module yet, so it still reports the
   old version. The panel must keep asking, not fail on the first answer. */
await goto(
  `${BASE}?mock=1&otaLate=1&fw=1.01.022&btVersion=${btLine("01.04.16.16")}`,
);
check(
  "connect an older module whose sensor restarts late",
  (await evaluate(CONNECT)) === "connected via mock",
);
const btLate = await evaluate(`
  ${BT_PANEL}
  await waitFor(() => P().querySelector('button.primary:not([disabled])'), 5000);
  P().querySelector('button.primary').click();
  await waitFor(() => P().querySelector('.banner.ok, .banner.err'), 90000);
  const lines = [...document.querySelectorAll('#log .log-line')].map((l) => l.textContent);
  return {
    ok: !!P().querySelector('.banner.ok'),
    text: P().textContent,
    waited: lines.some((l) => /still reports Bluetooth module v1\.4\.16\.16; waiting/.test(l)),
    idBt: document.getElementById('idBtModule').textContent,
  };
`);
check(
  "a sensor that first reports the old version is waited for, not failed",
  btLate.ok && btLate.waited && /v1\.4\.18\.18/.test(btLate.idBt),
  `${btLate.text.slice(0, 50)} | waited ${btLate.waited} | ${btLate.idBt}`,
);

/* Cancel mid-transfer: the module must be told to ABORT, never asked to
   VERIFY, so it keeps the old image; the page must offer the update again on
   a link that still works, and a second run must go through. Each chunk is
   slowed (`otaMs`) so there is a transfer in progress to cancel. */
await goto(
  `${BASE}?mock=1&otaMs=40&fw=1.01.022&btVersion=${btLine("01.04.16.16")}`,
);
check(
  "connect an older module for a cancelled update",
  (await evaluate(CONNECT)) === "connected via mock",
);
const btCancel = await evaluate(`
  ${BT_PANEL}
  await waitFor(() => P().querySelector('button.primary:not([disabled])'), 5000);
  const dev = window.mockOtaDevice;
  P().querySelector('button.primary').click();
  await waitFor(() => dev.writes.length >= 2, 10000);
  const cancel = [...P().querySelectorAll('button')].find((b) => b.textContent === 'Cancel');
  cancel?.click();
  await waitFor(() => P().querySelector('button.primary:not([disabled])'), 10000);
  const afterCancel = {
    hadCancel: !!cancel,
    commands: dev.commands.map((c) => c[0]),
    partial: dev.writes.length,
    offeredAgain: !!P().querySelector('button.primary:not([disabled])'),
    idBt: document.getElementById('idBtModule').textContent,
    pill: document.getElementById('connPill').textContent,
    refresh: document.getElementById('btnRefreshDevice').disabled,
  };
  P().querySelector('button.primary').click();
  await waitFor(() => P().querySelector('.banner.ok, .banner.err'), 60000);
  return {
    ...afterCancel,
    retryOk: !!P().querySelector('.banner.ok'),
    retryCommands: dev.commands.map((c) => c[0]),
    idBtAfter: document.getElementById('idBtModule').textContent,
  };
`);
check(
  "Cancel mid-transfer sends ABORT and never VERIFY",
  btCancel.hadCancel &&
    btCancel.commands.join(",") === "1,2,7" &&
    btCancel.partial >= 2,
  `cancel button ${btCancel.hadCancel}, commands ${btCancel.commands.join(",")}, ${btCancel.partial} writes before cancel`,
);
check(
  "after a cancel the old version stays and the link is free to use",
  btCancel.offeredAgain &&
    /v1\.4\.16\.16/.test(btCancel.idBt) &&
    /mock/.test(btCancel.pill) &&
    btCancel.refresh === false,
  `${btCancel.idBt} | ${btCancel.pill} | Refresh disabled ${btCancel.refresh}`,
);
check(
  "and the update runs to completion on the same link afterwards",
  btCancel.retryOk &&
    btCancel.retryCommands.join(",") === "1,2,7,1,2,3" &&
    /v1\.4\.18\.18/.test(btCancel.idBtAfter),
  `${btCancel.retryCommands.join(",")} | ${btCancel.idBtAfter}`,
);

await goto(
  `${BASE}?mock=1&otaFail=1&fw=1.01.022&btVersion=${btLine("01.04.16.16")}`,
);
check(
  "connect an older module whose update will fail",
  (await evaluate(CONNECT)) === "connected via mock",
);
const btFail = await evaluate(`
  ${BT_PANEL}
  await waitFor(() => P().querySelector('button.primary:not([disabled])'), 5000);
  P().querySelector('button.primary').click();
  await waitFor(() => P().querySelector('.banner.ok, .banner.err'), 60000);
  return {
    text: P().textContent,
    err: !!P().querySelector('.banner.err'),
    idBt: document.getElementById('idBtModule').textContent,
    pill: document.getElementById('connPill').textContent,
    refresh: document.getElementById('btnRefreshDevice').disabled,
  };
`);
check(
  "a refused image is reported, the old version stays, and the link is free again",
  btFail.err &&
    /verification failed/.test(btFail.text) &&
    /v1\.4\.16\.16/.test(btFail.idBt) &&
    btFail.refresh === false,
  `${btFail.text.slice(0, 70)} | ${btFail.idBt} | Refresh disabled ${btFail.refresh}`,
);

// ===========================================================================
// The event channel and configuration byte 232 (DEV-971), on a mock whose
// firmware has them (`&events=1`). No release has them, so the page asks the
// sensor with a SET_FEATURE opt-out; every other section runs a mock that
// NACKs it, which is why their field count stays at 39.
//
// Press recording and the TTL input are event markers in Sensor Enables; how
// a log starts is SD Logging's Start-up. The TCXO is not offered.
// ===========================================================================
console.log("\n--- event channel (byte 232, button and TTL records) ---");
const LAYOUT = `
  const vis = (el) => !!el && el.offsetParent !== null;
  const fieldsIn = (id) => [...document.querySelectorAll('[data-subgroup-id="' + id + '"] .field:not(.page-owned)')]
    .map(f => f.querySelector('label, .field-editor-label')?.textContent.trim());
  const groups = [...document.querySelectorAll('#configForm details')]
    .filter(d => !d.hidden).map(d => d.querySelector(':scope > summary')?.textContent.trim());
`;
await goto(`${BASE}?mock=1`);
await evaluate(CONNECT);
const evtNone = await evaluate(
  LAYOUT +
    `
  document.querySelector('.tabs [data-tab="tabConfig"]').click();
  await new Promise(r => setTimeout(r, 200));
  return { groups, startup: fieldsIn('sdLogging.startup'), duration: fieldsIn('sdLogging.duration'),
    tile: !!document.getElementById('eventMarkerGroup'), select: !!document.getElementById('buttonLogging'),
    tcxo: !!document.querySelector('.field[data-field-key="tcxo"]') };
`,
);
check(
  "SD Logging's Start-up and Duration hold their fields, the TCXO is not offered, and without the event channel there are no markers",
  !evtNone.groups.includes("Button and Event Channel") &&
    evtNone.startup.join("|") ===
      "Start Logging On Button Press|Single-Touch Start" &&
    evtNone.duration.join("|") ===
      "Estimated Experiment Length (seconds)|Maximum Experiment Length, auto-stop (minutes)" +
        /* Both firmwares honour it; both engines show it since web SDK 0.5.47. */
        "|Stop Logging On Low Battery" &&
    !evtNone.tcxo &&
    !evtNone.tile &&
    !evtNone.select,
  `start-up ${evtNone.startup.join(", ")} | duration ${evtNone.duration.join(", ")}`,
);

await goto(`${BASE}?mock=1&events=1`);
check(
  "connect to a sensor whose firmware has the event channel",
  (await evaluate(CONNECT)) === "connected via mock",
);
const evtUp = await evaluate(
  LAYOUT +
    `
  for (let i = 0; i < 40 && !window.mockTransport.events.optedIn; i++)
    await new Promise(r => setTimeout(r, 50));
  await new Promise(r => setTimeout(r, 200));
  const keys = [...document.querySelectorAll('.field[data-field-key]')].map(n => n.dataset.fieldKey);
  const disabled = (k) => document.querySelector('.field[data-field-key="' + k + '"] select, .field[data-field-key="' + k + '"] input')?.disabled;
  return {
    fields: document.querySelectorAll('#configForm .field[data-field-key]').length,
    has: ['buttonMode', 'logTriggers', 'ttlInput'].every(k => keys.includes(k)),
    pageOwned: ['buttonMode', 'ttlInput'].map(k => getComputedStyle(document.querySelector('.field[data-field-key="' + k + '"]')).display),
    tile: document.getElementById('eventMarkerGroup')?.querySelector('h3').textContent,
    markers: [...document.querySelectorAll('#eventMarkerGroup label')].map(l => l.textContent.trim()),
    startup: fieldsIn('sdLogging.startup'),
    groups,
    logging: document.getElementById('buttonLogging')?.value,
    options: [...(document.getElementById('buttonLogging')?.options ?? [])].map(o => o.textContent),
    triggersOff: disabled('logTriggers'),
    buttonStartOff: disabled('buttonStart'),
    support: document.querySelector('#eventCard .muted').textContent,
    optedIn: window.mockTransport.events.optedIn,
    rows: [...document.querySelectorAll('#eventTable tbody tr')].map(r => r.cells[1].textContent),
    summary: document.getElementById('eventChannelSummary')?.textContent ?? null,
  };
`,
);
check(
  "the form gains byte 232's three fields, and only then",
  // Schema fields only ([data-field-key]), so the ExG block's are not counted.
  evtUp.has && evtUp.fields === 41 + HC_EXTRA_FIELDS,
  `${evtUp.fields} fields`,
);
check(
  "button presses and the TTL input are event markers in Sensor Enables, and how a log starts is in Start-up",
  evtUp.tile === "Event markers" &&
    evtUp.markers.join("|") === "Button presses|TTL input" &&
    evtUp.pageOwned.every((d) => d === "none") &&
    !evtUp.groups.includes("Button and Event Channel") &&
    evtUp.startup.join("|") ===
      "Button Starts and Stops Logging|Start Logging On Button Press|Single-Touch Start|What Else Starts Logging" &&
    evtUp.options.length === 4 &&
    evtUp.logging === "asBefore",
  `${evtUp.markers.join(", ")} | start-up ${evtUp.startup.join(", ")}`,
);
check(
  "as before, What Else Starts Logging is greyed out, as the sensor does not read it",
  evtUp.triggersOff === true && evtUp.buttonStartOff === false,
  `triggers disabled ${evtUp.triggersOff}, Start Logging On Button Press disabled ${evtUp.buttonStartOff}`,
);
check(
  "the page opts in, and the inputs' state at the opt-in arrives",
  evtUp.optedIn &&
    /has the event channel/.test(evtUp.support) &&
    evtUp.rows.length === 1 &&
    evtUp.rows[0] === "Initial state",
  JSON.stringify(evtUp.rows),
);
check(
  "a 0xFF or 0 byte is summarised as Start Logging On Button Press deciding",
  /As before leaves this to Start Logging On Button Press/.test(
    evtUp.summary ?? "",
  ),
  evtUp.summary,
);

// An older host can leave single touch (byte 218 bit 7) set. LogAndStream is
// built without it and clears it, so it must not stop the undock start. The
// TCXO (bit 4) is set too: no build supports it, and Apply clears it below.
const evtSingle = await evaluate(`
  await window.mockClient.writeInfoMem(218, new Uint8Array([0x90]));
  document.getElementById('btnRead').click();
  const node = document.getElementById('eventChannelSummary');
  for (let i = 0; i < 60 && !/Single-Touch/.test(node.textContent); i++)
    await new Promise(r => setTimeout(r, 50));
  return node.textContent;
`);
check(
  "a single-touch bit left by an older host is summarised as cleared, and the undock start stands",
  /Leaving the dock \(or unplugging USB-C\) starts logging/.test(evtSingle) &&
    /will clear Single-Touch Start/.test(evtSingle),
  evtSingle,
);

const evtEdit = await evaluate(`
  const wait = () => new Promise(r => setTimeout(r, 100));
  const select = document.getElementById('buttonLogging');
  const choose = (s, v) => { s.value = String(v); s.dispatchEvent(new Event('change', { bubbles: true })); };
  const disabled = (k) => document.querySelector('.field[data-field-key="' + k + '"] select, .field[data-field-key="' + k + '"] input')?.disabled;
  document.getElementById('markerButton').click();
  await wait();
  const ticked = {
    logging: select.value,
    disabled: [...select.options].filter(o => o.disabled).map(o => o.value),
    options: select.options.length,
    note: document.getElementById('buttonLoggingNote').textContent,
    moved: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /Button presses recorded/.test(l)).length,
    triggersOff: disabled('logTriggers'),
    buttonStartOff: disabled('buttonStart'),
  };
  choose(select, 'doublePress');
  await wait();
  choose(document.querySelector('.field[data-field-key="logTriggers"] select'), 0);
  await wait();
  document.getElementById('markerTtl').click();
  await wait();
  return {
    ticked,
    summary: document.getElementById('eventChannelSummary').textContent,
    config: document.querySelector('#eventCard .field-hint').textContent,
  };
`);
check(
  "ticking Button presses moves the button off As before, and marks As before and Single press disabled rather than removing them",
  evtEdit.ticked.logging === "none" &&
    evtEdit.ticked.disabled.join("|") === "asBefore|singlePress" &&
    evtEdit.ticked.options === 4 &&
    /a single press cannot start or stop logging/.test(evtEdit.ticked.note) &&
    evtEdit.ticked.moved === 1 &&
    evtEdit.ticked.triggersOff === false &&
    evtEdit.ticked.buttonStartOff === true,
  JSON.stringify(evtEdit.ticked).slice(0, 200),
);
check(
  "markers with a double press and TTL are spelled out, Start Logging On Button Press included",
  /A double press starts and stops logging/.test(evtEdit.summary) &&
    /Every press and release is recorded/.test(evtEdit.summary) &&
    /Leaving the dock does not start logging/.test(evtEdit.summary) &&
    /The TTL input is recorded/.test(evtEdit.summary) &&
    /set Start Logging On Button Press to on/.test(evtEdit.summary) &&
    /records button presses and the TTL input/.test(evtEdit.config),
  evtEdit.summary,
);

const evtApply = await evaluate(`
  window.confirm = () => true;
  const btn = document.getElementById('btnApply');
  btn.click();
  for (let i = 0; i < 100 && document.getElementById('dirtyPill')?.textContent !== '0 changes'; i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 300));
  const im = await window.mockClient.readInfoMemBytes();
  /* On host-core the library's applyFirmwareRules makes the firmware's
     checks, and the page says how many bytes it set. */
  const ruled = ${CORE} ? /firmware rules: \\d+ bytes? set as the sensor will, by shimmer-host-core/ : /TCXO: cleared/;
  return { b232: im[232], b217: im[217], b218: im[218], summary: document.getElementById('eventChannelSummary').textContent,
    tcxoLogged: [...document.querySelectorAll('#log .log-line')].some(l => ruled.test(l.textContent)) };
`);
check(
  "Apply writes 0x24, holds Start Logging On Button Press on and clears single touch and the TCXO, as the firmware would",
  evtApply.b232 === 0x24 &&
    (evtApply.b217 & 0x20) === 0x20 &&
    (evtApply.b218 & 0x90) === 0 &&
    evtApply.tcxoLogged,
  `byte 232 0x${evtApply.b232?.toString(16)}, byte 217 0x${evtApply.b217?.toString(16)}, byte 218 0x${evtApply.b218?.toString(16)}`,
);

const evtStatus = await evaluate(`
  document.getElementById('btnEventStatus').click();
  await new Promise(r => setTimeout(r, 600));
  return document.querySelector('#eventCard .field-hint.mono').textContent;
`);
check(
  "Read status shows the event channel's own view of the link",
  /^Inputs on: button \+ TTL/.test(evtStatus) &&
    /stream yes/.test(evtStatus) &&
    /TTL armed/.test(evtStatus),
  evtStatus,
);

const evtStream = await evaluate(`
  document.getElementById('tabBtnStream').click();
  document.getElementById('btnStreamStart').click();
  await new Promise(r => setTimeout(r, 1500));
  const ev = window.mockTransport.events;
  ev.button(true);
  await new Promise(r => setTimeout(r, 120));
  ev.button(false);
  await new Promise(r => setTimeout(r, 300));
  ev.ttl(true);
  await new Promise(r => setTimeout(r, 40));
  ev.ttl(false);
  await new Promise(r => setTimeout(r, 800));
  const rows = [...document.querySelectorAll('#eventTable tbody tr')].map(r => r.cells[1].textContent + '#' + r.cells[2].textContent);
  const out = {
    rows,
    crcFailures: window.mockClient.crcFailures,
    loss: [...document.querySelectorAll('#stats *')].map(n => n.textContent).join('|'),
    logs: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent).filter(l => /event: /.test(l)).length,
  };
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 500));
  return out;
`);
check(
  "button and TTL records arrive mid-stream, in order, and no packet is lost to them",
  evtStream.rows.slice(0, 4).join(",") ===
    "TTL low#4,TTL high#3,Button released#2,Button pressed#1" &&
    evtStream.crcFailures === 0 &&
    /LOSS\|?0\.0 %/i.test(evtStream.loss) &&
    evtStream.logs === 4,
  `${evtStream.rows.slice(0, 4).join(", ")} | crc failures ${evtStream.crcFailures}`,
);

/* The worked example in log-and-stream-common docs/SHIMMER3_EVENT_CHANNEL.md
   §5: a Shimmer3R on v1.01.025, both inputs on, a 64-byte header and 17
   records. */
const WORKED_EVENT_FILE = [
  "53 45 56 54 01 40 10 0A 00 20 12 37 72 35 00 00",
  "00 00 00 00 00 00 00 00 90 5C E4 6A 03 00 01 00",
  "01 19 00 00 01 03 00 00 00 00 00 00 00 00 00 00",
  "00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00",
  "01 00 00 00 A4 D0 11 37 72 35 00 00 00 01 00 00",
  "01 00 01 00 71 DD 11 37 72 35 00 00 00 00 00 00",
  "01 00 02 00 EC F1 11 37 72 35 00 00 00 01 00 00",
  "01 00 03 00 48 01 12 37 72 35 00 00 00 00 00 00",
  "02 00 04 00 00 20 12 37 72 35 00 00 FF 00 00 00",
  "01 00 05 00 33 53 18 37 72 35 00 00 00 01 00 00",
  "01 00 06 00 3D 6A 18 37 72 35 00 00 00 00 00 00",
  "01 01 07 00 04 20 21 37 72 35 00 00 01 02 00 00",
  "01 01 08 00 4C 21 21 37 72 35 00 00 01 00 00 00",
  "01 01 09 00 10 A0 28 37 72 35 00 00 01 02 00 00",
  "01 01 0A 00 58 A1 28 37 72 35 00 00 01 00 00 00",
  "03 00 0B 00 00 20 4E 37 72 35 00 00 FF 00 00 00",
  "01 00 0C 00 00 20 5D 37 72 35 00 00 00 01 00 00",
  "01 00 0D 00 14 2E 5D 37 72 35 00 00 00 00 00 00",
  "01 00 0E 00 66 46 5D 37 72 35 00 00 00 01 00 00",
  "01 00 0F 00 7B 54 5D 37 72 35 00 00 00 00 00 00",
  "03 80 10 00 AE 87 5D 37 72 35 00 00 FF 00 00 00",
].join(" ");
const evtFileView = await evaluate(`
  const bytes = new Uint8Array(${JSON.stringify(WORKED_EVENT_FILE)}.split(" ").map(h => parseInt(h, 16)));
  const ok = window.eventChannelPanel.loadFile(bytes, "NNN");
  return {
    ok,
    line: [...document.querySelectorAll('#eventCard .field-hint')].map(n => n.textContent).find(t => /^NNN:/.test(t)),
    rows: [...document.querySelectorAll('#eventTable tbody tr')].map(r => r.cells[1].textContent),
    kv: document.querySelector('#eventCard .kv').innerText,
    csv: !document.getElementById('btnEventCsv').disabled,
  };
`);
check(
  "an event file opens in the card: its header in words, its records in the table",
  evtFileView.ok &&
    /Shimmer3R, firmware 1\.01\.025/.test(evtFileView.line ?? "") &&
    /records button \+ TTL; 17 records\./.test(evtFileView.line ?? "") &&
    evtFileView.rows.length === 17 &&
    evtFileView.rows[0] === "End of file" &&
    evtFileView.rows.filter((r) => r === "TTL high").length === 2 &&
    /Button edges\s+10/.test(evtFileView.kv) &&
    /TTL edges\s+4/.test(evtFileView.kv) &&
    evtFileView.csv,
  evtFileView.line,
);

/* The SD tab, on firmware that writes events/ beside data/. The mock's card
   has two event files for the first session, none for the second, and one
   for a third session whose data files are gone. */
const evtSdList = await evaluate(
  MEMFS +
    `
  document.querySelector('.tabs [data-tab="tabSd"]').click();
  await window.sdBrowser.refresh();
  const rows = [...document.querySelectorAll('[data-sd-role="tree"] > ul > li')].map(li => ({
    path: li.querySelector('label').textContent.trim(),
    meta: li.querySelector(':scope > .sd-size').textContent,
    events: [...li.querySelectorAll('[data-sd-companion-file]')].map(f => f.dataset.sdCompanionFile),
  }));
  return { rows, stats: window.__sdStats(),
    cardEvents: window.mockTransport.sdCard.files.filter(f => f.path.startsWith('events/')).length };
`,
);
check(
  "the SD tab lists event files under their sessions, and one with no data files on its own row",
  evtSdList.rows.length === 3 &&
    /^data\/DefaultTrial_5f2c1a90\/Shimmer_\w+-000$/.test(
      evtSdList.rows[0].path,
    ) &&
    /^2 file\(s\), 327\.2 KB; 2 event file\(s\), /.test(
      evtSdList.rows[0].meta,
    ) &&
    evtSdList.rows[0].events.length === 2 &&
    evtSdList.rows[0].events.every((p) => /^events\/.*-000\/00[01]$/.test(p)) &&
    evtSdList.rows[1].events.length === 0 &&
    !/event/.test(evtSdList.rows[1].meta) &&
    /^events\/DefaultTrial_5f2c1a90\/Shimmer_\w+-002$/.test(
      evtSdList.rows[2].path,
    ) &&
    /^no data files; 1 event file\(s\), /.test(evtSdList.rows[2].meta) &&
    evtSdList.stats.files === "5 + 3 event file(s)" &&
    evtSdList.cardEvents === 3,
  evtSdList.rows.map((r) => `${r.path} [${r.meta}]`).join(" | ") +
    ` | files ${evtSdList.stats.files}`,
);

const evtSdConsensys = await evaluate(`
  window.sdBrowser.setLayout('consensysBackup');
  await window.__useFs('EvConsensys');
  const preview = window.__sdRole('preview').textContent;
  const orphan = [...document.querySelectorAll('[data-sd-path]')].map(b => b.dataset.sdPath)
    .find(p => p.startsWith('events/'));
  await window.sdBrowser.download([orphan], { deleteVerified: true });
  // The event log flushes on an animation frame.
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 60)));
  const said = [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
    .filter(l => /Consensys Backup layout leaves/.test(l)).join(' | ');
  return { preview, written: window.__fs.files.size, said,
    cardEvents: window.mockTransport.sdCard.files.filter(f => f.path.startsWith('events/')).length };
`);
check(
  "a Consensys Backup download leaves the event files on the card, and says so",
  /Event files stay on the card/.test(evtSdConsensys.preview) &&
    evtSdConsensys.written === 0 &&
    /Choose Mirror SD card structure to download them/.test(
      evtSdConsensys.said,
    ) &&
    evtSdConsensys.cardEvents === 3,
  `${evtSdConsensys.preview} | ${evtSdConsensys.said}`,
);

const evtSdMirror = await evaluate(`
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  window.sdBrowser.setLayout('card');
  await window.__useFs('EvMirror');
  const preview = window.__sdRole('preview').textContent;
  const session = [...document.querySelectorAll('[data-sd-path]')].map(b => b.dataset.sdPath)
    .find(p => p.endsWith('-000'));
  await window.sdBrowser.download([session], { deleteVerified: true });
  const got = [...window.__fs.files.entries()].map(([path, bytes]) => ({ path, size: bytes.length }));
  const decode = (suffix) => {
    const key = [...window.__fs.files.keys()].find(k => k.startsWith('events/') && k.endsWith(suffix));
    if (!key) return null;
    const f = sdk.parseEventFile(window.__fs.files.get(key));
    return { records: f.records.length, complete: f.complete, firstSeq: f.header.firstSeq,
      openReason: f.header.openReason, inputs: f.header.inputs };
  };
  return { preview, got, first: decode('-000/000'), split: decode('-000/001'),
    card: window.mockTransport.sdCard.files.map(f => f.path),
    dirs: window.mockTransport.sdCard.dirs };
`);
check(
  "a Mirror SD card structure download takes a session's event files with it, and they decode",
  /, and event files to EvMirror\/events\/…$/.test(evtSdMirror.preview) &&
    evtSdMirror.got
      .map((f) => f.path.split("/")[0])
      .sort()
      .join() === "data,data,events,events" &&
    evtSdMirror.first?.records === 8 &&
    evtSdMirror.first?.complete === true &&
    evtSdMirror.first?.openReason === 1 &&
    evtSdMirror.first?.inputs === 3 &&
    evtSdMirror.split?.records === 4 &&
    evtSdMirror.split?.firstSeq === 8 &&
    evtSdMirror.split?.openReason === 2,
  `${evtSdMirror.got.map((f) => `${f.path} ${f.size}B`).join(" | ")}`,
);
/* Only files: a session download leaves the session folder it was asked for,
   emptied, on both sides of the card -- as it always has under data/. */
check(
  "deleting after a verified download clears the session's event files as well as its data files",
  !evtSdMirror.card.some((p) => /-000\//.test(p)) &&
    evtSdMirror.card.filter((p) => p.startsWith("events/")).length === 1 &&
    evtSdMirror.dirs.some((d) => /^events\/.*-000$/.test(d)) ===
      evtSdMirror.dirs.some((d) => /^data\/.*-000$/.test(d)),
  `card now ${evtSdMirror.card.join(", ")}`,
);

// What the Download all button runs.
const evtSdAll = await evaluate(`
  await window.__useFs('EvAll');
  await window.sdBrowser.download(['data'], { deleteVerified: true });
  return { got: [...window.__fs.files.keys()],
    card: window.mockTransport.sdCard.files.map(f => f.path),
    dirs: window.mockTransport.sdCard.dirs };
`);
check(
  "Download all takes every event file, the one with no data files included, and clears the card",
  evtSdAll.got.filter((k) => k.startsWith("data/")).length === 3 &&
    evtSdAll.got.filter((k) => k.startsWith("events/")).length === 1 &&
    evtSdAll.got.some((k) => /^events\/.*-002\/000$/.test(k)) &&
    evtSdAll.card.length === 0 &&
    evtSdAll.dirs.join() === "data,events",
  `${evtSdAll.got.join(" | ")} | card dirs ${evtSdAll.dirs.join(", ")}`,
);

await goto(`${BASE}?mock=1&events=1&srBoard=48-6-0`);
await evaluate(CONNECT);
const evtBoard = await evaluate(`
  await new Promise(r => setTimeout(r, 300));
  return {
    press: document.getElementById('markerButton')?.disabled,
    ttl: document.getElementById('markerTtl')?.disabled,
    why: document.getElementById('markerTtlLabel')?.title,
  };
`);
check(
  "on an SR48-6-0 board both event markers are shown, disabled",
  evtBoard.press === true &&
    evtBoard.ttl === true &&
    /no TTL input/.test(evtBoard.why ?? ""),
  JSON.stringify(evtBoard),
);

/* Firmware that writes event files, on a card that has never had one: no
   events/ folder, so its listing is FatFs FR_NO_PATH. That is the normal state
   of such a card, and the SD tab lists the data files and says nothing about
   it. On the host-core engine the listing lost the firmware's status, so the
   tab logged a failed listing (DEV-1806). */
await goto(`${BASE}?mock=1&events=1&sdCompanions=0`);
check(
  "connect to a sensor with the event channel whose card has no events folder",
  (await evaluate(CONNECT)) === "connected via mock",
);
const evtSdNone = await evaluate(
  MEMFS +
    `
  document.querySelector('.tabs [data-tab="tabSd"]').click();
  await window.sdBrowser.refresh();
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 60)));
  const failed = [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
    .filter(l => /Listing the .* failed/.test(l));
  return {
    rows: document.querySelectorAll('[data-sd-role="tree"] > ul > li').length,
    stats: window.__sdStats(),
    failed,
    cardDirs: window.mockTransport.sdCard.dirs,
  };
`,
);
check(
  "a card with no events folder lists its data files and logs no failed listing",
  evtSdNone.rows === 2 &&
    evtSdNone.stats.files === "5" &&
    evtSdNone.failed.length === 0 &&
    !evtSdNone.cardDirs.some((d) => d.startsWith("events")),
  JSON.stringify(evtSdNone),
);

// ===========================================================================
// Shimmer3R audio recording and configuration byte 233 (DEV-99), on a mock
// whose firmware records audio (`&audio=1`, which reports v1.01.025 as those
// builds do). No release has it, so the SDK rules older firmware out by version
// and asks the rest with GET_AUDIO_STATUS (0xBC), which older firmware drops.
// ===========================================================================
console.log("\n--- audio recording (byte 233, audio status, audio/ files) ---");
const AUDIO_OPS = `
  const audioProbes = () => (window.mockTransport?.writes ?? [])
    .filter(w => (w.bytes ?? w.data)[0] === 0xbc).length;
`;

await goto(`${BASE}?mock=1`);
await evaluate(CONNECT);
const audOld = await evaluate(
  AUDIO_OPS +
    `
  return {
    probes: audioProbes(),
    hidden: document.getElementById('audioCard').hidden,
    field: !!document.querySelector('.field[data-field-key="audioMode"]'),
  };
`,
);
check(
  "firmware older than the builds with audio is not asked, and shows no audio",
  audOld.probes === 0 && audOld.hidden && !audOld.field,
  JSON.stringify(audOld),
);

await goto(`${BASE}?mock=1&fw=1.01.025`);
await evaluate(CONNECT);
const audSilent = await evaluate(
  AUDIO_OPS +
    `
  return {
    probes: audioProbes(),
    hidden: document.getElementById('audioCard').hidden,
    fields: document.querySelectorAll('#configForm .field').length,
    flags: document.getElementById('statusFlags').textContent,
    said: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /audio: /.test(l)).join(' | '),
  };
`,
);
check(
  "a v1.01.025 build without audio is asked once, its silence read as no, and the form is unchanged",
  audSilent.probes === 1 &&
    audSilent.hidden &&
    audSilent.fields === 39 + EXG_BLOCK_EXTRA_FIELDS + HC_EXTRA_FIELDS &&
    !/audio/i.test(audSilent.flags) &&
    /audio: not in this firmware/.test(audSilent.said),
  JSON.stringify(audSilent),
);

await goto(`${BASE}?mock=1&audio=1`);
check(
  "connect to a sensor whose firmware records audio",
  (await evaluate(CONNECT)) === "connected via mock",
);
const audUp = await evaluate(
  AUDIO_OPS +
    `
  await new Promise(r => setTimeout(r, 200));
  return {
    probes: audioProbes(),
    fields: document.querySelectorAll('#configForm .field').length,
    field: !!document.querySelector('.field[data-field-key="audioMode"]'),
    hidden: document.getElementById('audioCard').hidden,
    support: document.querySelector('#audioCard .muted').textContent,
    flags: document.getElementById('statusFlags').textContent,
    summary: document.getElementById('audioSummary')?.textContent ?? null,
    tile: document.querySelector('#microphoneGroup h3')?.textContent ?? null,
    boxes: [...document.querySelectorAll('#microphoneGroup label')].map(l => l.textContent.trim()),
    inSensors: !!document.querySelector('[data-group-body="sensors"] #microphoneGroup'),
    audioGroup: [...document.querySelectorAll('#configForm details > summary')].some(s => s.textContent.trim() === 'Audio Recording'),
    fieldShown: getComputedStyle(document.querySelector('.field[data-field-key="audioMode"]')).display !== 'none',
    levelFieldShown: getComputedStyle(document.querySelector('.field[data-field-key="soundLevel"]')).display !== 'none',
  };
`,
);
check(
  "the form gains byte 233's Audio Recording and Sound Level fields, and the audio card shows",
  audUp.probes === 1 &&
    audUp.field &&
    audUp.fields === 41 + EXG_BLOCK_EXTRA_FIELDS + HC_EXTRA_FIELDS &&
    !audUp.hidden &&
    /records audio while it logs to SD/.test(audUp.support),
  `${audUp.fields} fields | ${audUp.support}`,
);
check(
  "the status flags include the recorder's, and the summary says it records nothing",
  /Recording audio/.test(audUp.flags) &&
    audUp.summary === "The sensor records no audio.",
  `${audUp.flags} | ${audUp.summary}`,
);
check(
  "byte 233 is a Microphone tile in Sensor Enables, two boxes for the four modes and one for the sound level, with no group of its own",
  audUp.tile === "Microphone" &&
    audUp.inSensors &&
    audUp.boxes.join("|") ===
      "Audio fingerprint (no sound stored)|Raw audio (records speech)|Sound level (nominal dB(A), no sound stored)" &&
    !audUp.audioGroup &&
    !audUp.fieldShown &&
    !audUp.levelFieldShown,
  `${audUp.tile} | ${audUp.boxes.join(", ")} | group ${audUp.audioGroup}`,
);

/* Byte 233 through the Microphone tile: mode 1 is the fingerprint, 2 both,
   3 raw audio, 0 neither. */
const SET_AUDIO = (v) => `
  {
    const want = { micFingerprint: ${v} === 1 || ${v} === 2, micRaw: ${v} === 2 || ${v} === 3 };
    for (const [id, on] of Object.entries(want)) {
      const box = document.getElementById(id);
      if (box.checked !== on) box.click();
    }
  }
  await new Promise(r => setTimeout(r, 100));
`;
const APPLY_AUDIO = `
  document.getElementById('btnApply').click();
  for (let i = 0; i < 100 && document.getElementById('dirtyPill')?.textContent !== '0 changes'; i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 300));
`;

const audDecline = await evaluate(
  SET_AUDIO(3) +
    `
  const summary = document.getElementById('audioSummary').textContent;
  window.__asked = [];
  window.confirm = (m) => { window.__asked.push(m); return !/stores raw audio, which records speech/.test(m); };
  document.getElementById('btnApply').click();
  await new Promise(r => setTimeout(r, 600));
  const im = await window.mockClient.readInfoMemBytes();
  return { summary, asked: window.__asked, b233: im[233],
    said: [...document.querySelectorAll('#log .log-line')].map(l => l.textContent)
      .filter(l => /raw audio recording was not confirmed/.test(l)).length };
`,
);
check(
  "raw audio is spelled out as recording speech, and declining it writes nothing",
  /raw 16 kHz audio \(\.WAV\)/.test(audDecline.summary) &&
    /records speech: Apply asks you to confirm/.test(audDecline.summary) &&
    audDecline.asked.length === 1 &&
    /stores raw audio, which records speech/.test(audDecline.asked[0]) &&
    audDecline.b233 === 0 &&
    audDecline.said === 1,
  `${audDecline.asked.length} prompt(s) | byte 233 0x${audDecline.b233?.toString(16)}`,
);

const audAccept = await evaluate(
  `
  window.__asked = [];
  window.confirm = (m) => { window.__asked.push(m); return true; };
` +
    APPLY_AUDIO +
    `
  const im = await window.mockClient.readInfoMemBytes();
  return { asked: window.__asked.map(m => m.split('\\n')[0]), b233: im[233] };
`,
);
check(
  "confirming it writes mode 3, after its own prompt and then the usual one",
  audAccept.b233 === 3 &&
    audAccept.asked.length === 2 &&
    /stores raw audio, which records speech/.test(audAccept.asked[0]) &&
    /Write this configuration to the sensor\?/.test(audAccept.asked[1]),
  `${audAccept.asked.join(" / ")} | byte 233 0x${audAccept.b233?.toString(16)}`,
);

const audFingerprint = await evaluate(
  SET_AUDIO(1) +
    `
  window.__asked = [];
  window.confirm = (m) => { window.__asked.push(m); return true; };
` +
    APPLY_AUDIO +
    `
  const im = await window.mockClient.readInfoMemBytes();
  return { asked: window.__asked.length, speech: window.__asked.filter(m => /stores raw audio/.test(m)).length,
    b233: im[233], summary: document.getElementById('audioSummary').textContent,
    config: document.getElementById('audioConfigLine').textContent,
    boxes: [document.getElementById('micFingerprint').checked, document.getElementById('micRaw').checked] };
`,
);
check(
  "the fingerprint alone stores no sound, so it is written without the speech prompt",
  audFingerprint.b233 === 1 &&
    audFingerprint.asked === 1 &&
    audFingerprint.speech === 0 &&
    /fingerprint \(\.AFP: landmark hashes, no sound\)/.test(
      audFingerprint.summary,
    ) &&
    /records the audio fingerprint only/.test(audFingerprint.config) &&
    audFingerprint.boxes.join() === "true,false",
  `byte 233 0x${audFingerprint.b233?.toString(16)} | ${audFingerprint.asked} prompt(s), ${audFingerprint.speech} about speech | ${audFingerprint.summary}`,
);

const audRecording = await evaluate(`
  window.mockTransport.audio.setLogging(true);
  for (let i = 0; i < 40 && !/Recording now/.test(document.getElementById('audioStateLine').textContent); i++)
    await new Promise(r => setTimeout(r, 50));
  await new Promise(r => setTimeout(r, 1100));
  document.getElementById('btnAudioStatus').click();
  await new Promise(r => setTimeout(r, 600));
  const on = [...document.querySelectorAll('#statusFlags .flag.on')].map(f => f.textContent);
  return { on, state: document.getElementById('audioStateLine').textContent,
    status: document.getElementById('audioStatusLine').textContent };
`);
check(
  "the sensor's push turns Recording audio on, and Read audio status gives the recorder's own view",
  audRecording.on.includes("Recording audio") &&
    audRecording.state === "Recording now." &&
    /^Mode 1 \(Fingerprint\) · Recording · fault: None · [1-9]\d* s recorded/.test(
      audRecording.status,
    ),
  `${audRecording.state} | ${audRecording.status}`,
);

const audFault = await evaluate(`
  window.mockTransport.audio.fault(3);
  for (let i = 0; i < 40 && !document.querySelector('#statusFlags .flag.bad'); i++)
    await new Promise(r => setTimeout(r, 50));
  document.getElementById('btnAudioStatus').click();
  await new Promise(r => setTimeout(r, 600));
  const out = {
    bad: [...document.querySelectorAll('#statusFlags .flag.bad')].map(f => f.textContent),
    on: [...document.querySelectorAll('#statusFlags .flag.on')].map(f => f.textContent),
    state: document.getElementById('audioStateLine').textContent,
    status: document.getElementById('audioStatusLine').textContent,
  };
  window.mockTransport.audio.setLogging(false);
  await new Promise(r => setTimeout(r, 300));
  return out;
`);
check(
  "a write fault is pushed: Audio fault shows as bad, recording stops, and the status names the fault",
  audFault.bad.includes("Audio fault") &&
    !audFault.on.includes("Recording audio") &&
    /Not recording\. This session's audio failed/.test(audFault.state) &&
    /Stopped by a fault · fault: A write to the card failed/.test(
      audFault.status,
    ),
  `${audFault.bad.join(",")} | ${audFault.status}`,
);

/* Start stream + SD logging streams too, so the push that says recording
   started arrives between two stream packets, and the SDK has to take it from
   there. */
const audStream = await evaluate(`
  window.confirm = () => true;
  const flags = () => [...document.querySelectorAll('#statusFlags .flag')].map(f => ({
    text: f.textContent, on: f.classList.contains('on'), inferred: f.classList.contains('inferred') }));
  const recording = () => flags().some(f => f.text === 'Recording audio' && f.on);
  document.getElementById('btnSdStart').click();
  for (let i = 0; i < 60 && !recording(); i++) await new Promise(r => setTimeout(r, 50));
  const during = flags();
  document.getElementById('btnSdStop').click();
  /* The stop's push says recording stopped. It comes in the stop's tail, so
     before the stop returns, and the page has to keep it rather than put its
     own guess (marked *) over it. With no link CRC the SDK takes the push only
     once the link has been quiet for 300 ms (the stop drain), so wait for it
     rather than a fixed time. */
  const confirmedOff = () => flags().some(f => f.text === 'Recording audio' && !f.on);
  for (let i = 0; i < 80 && !confirmedOff(); i++) await new Promise(r => setTimeout(r, 50));
  return { during, after: flags() };
`);
check(
  "during Start stream + SD logging, the push mid-stream turns Recording audio on and replaces the inferred flags",
  audStream.during.some((f) => f.text === "Recording audio" && f.on) &&
    audStream.during.every((f) => !f.inferred),
  audStream.during
    .map((f) => `${f.text}${f.on ? "+" : ""}${f.inferred ? "*" : ""}`)
    .join(","),
);
check(
  "stopping it turns Recording audio off again",
  audStream.after.some((f) => f.text === "Recording audio" && !f.on),
  audStream.after.map((f) => `${f.text}${f.on ? "+" : ""}`).join(","),
);

/* The push that says recording stopped can be lost on the way, so the stop
   turns the flag off itself, as it does SD logging. */
const audStopNoPush = await evaluate(`
  window.confirm = () => true;
  const flags = () => [...document.querySelectorAll('#statusFlags .flag')].map(f => ({
    text: f.textContent, on: f.classList.contains('on'), inferred: f.classList.contains('inferred') }));
  const recording = () => flags().some(f => f.text === 'Recording audio' && f.on);
  // The last stop drains the stream's tail before the page is idle again.
  const sdStart = document.getElementById('btnSdStart');
  for (let i = 0; i < 60 && sdStart.disabled; i++) await new Promise(r => setTimeout(r, 50));
  sdStart.click();
  for (let i = 0; i < 60 && !recording(); i++) await new Promise(r => setTimeout(r, 50));
  const during = recording();
  window.mockTransport.audio.dropStopPush = true;
  document.getElementById('btnSdStop').click();
  /* Taken the moment the flag goes off: since DEV-1553 the page reads the
     status back shortly after a stop that closes the log, and that read then
     replaces the page's belief with the sensor's word. */
  const off = () => flags().some(f => /^Recording audio\\b/.test(f.text) && !f.on);
  for (let i = 0; i < 200 && !off(); i++) await new Promise(r => setTimeout(r, 10));
  const after = flags();
  await new Promise(r => setTimeout(r, 1000));
  window.mockTransport.audio.dropStopPush = false;
  return { during, after };
`);
check(
  "with the stop's push lost, the stop still turns Recording audio off, as the page's own belief",
  audStopNoPush.during &&
    audStopNoPush.after.some(
      (f) => /^Recording audio\b/.test(f.text) && !f.on && f.inferred,
    ),
  `recording ${audStopNoPush.during} → ` +
    audStopNoPush.after
      .map((f) => `${f.text}${f.on ? "+" : ""}${f.inferred ? "*" : ""}`)
      .join(","),
);

/* The SD tab, on firmware that writes audio/ beside data/. The mock's card has
   a WAV and a fingerprint for each of the first session's two data files. */
const audSdList = await evaluate(
  MEMFS +
    `
  document.querySelector('.tabs [data-tab="tabSd"]').click();
  await window.sdBrowser.refresh();
  const rows = [...document.querySelectorAll('[data-sd-role="tree"] > ul > li')].map(li => ({
    path: li.querySelector('label').textContent.trim(),
    meta: li.querySelector(':scope > .sd-size').textContent,
    audio: [...li.querySelectorAll('[data-sd-companion-file]')].map(f => f.dataset.sdCompanionFile),
  }));
  return { rows, stats: window.__sdStats() };
`,
);
check(
  "the SD tab lists each session's audio files under it",
  audSdList.rows.length === 2 &&
    /; 4 audio file\(s\), /.test(audSdList.rows[0].meta) &&
    audSdList.rows[0].audio.length === 4 &&
    audSdList.rows[0].audio.every((p) =>
      /^audio\/DefaultTrial_5f2c1a90\/Shimmer_\w+-000\/00[01]\.(WAV|AFP)$/.test(
        p,
      ),
    ) &&
    audSdList.rows[1].audio.length === 0 &&
    audSdList.stats.files === "5 + 4 audio file(s)",
  audSdList.rows.map((r) => `${r.path} [${r.meta}]`).join(" | ") +
    ` | files ${audSdList.stats.files}`,
);

const audSdMirror = await evaluate(`
  const sdk = await import('/vendor/shimmer-web-sdk.esm.js');
  window.sdBrowser.setLayout('card');
  await window.__useFs('AudMirror');
  const preview = window.__sdRole('preview').textContent;
  const session = [...document.querySelectorAll('[data-sd-path]')].map(b => b.dataset.sdPath)
    .find(p => p.endsWith('-000'));
  await window.sdBrowser.download([session], { deleteVerified: true });
  const keys = [...window.__fs.files.keys()];
  const file = (suffix) => window.__fs.files.get(keys.find(k => k.startsWith('audio/') && k.endsWith(suffix)));
  const wav = sdk.parseAudioWavHeader(file('-000/001.WAV'));
  const afp = sdk.parseAudioFingerprintFile(file('-000/000.AFP'));
  const dataTs = (path) => sdk.sdDataPathForCompanion(path);
  return { preview, keys,
    wav: { mode: wav.mode, closed: wav.closed, samples: wav.samples, fileNumber: wav.fileNumber,
      openReason: wav.openReason, fw: wav.firmwareVersion.internal },
    afp: { chunks: afp.chunks.length, records: afp.chunks.reduce((n, c) => n + c.records.length, 0),
      truncated: afp.lastChunkTruncated, first: afp.chunks[0]?.records[0]?.t1 },
    paired: keys.filter(k => k.startsWith('audio/')).map(dataTs).every(p => keys.includes(p)),
    card: window.mockTransport.sdCard.files.map(f => f.path) };
`);
check(
  "a Mirror SD card structure download takes a session's audio files with it, and they decode",
  /, and audio files to AudMirror\/audio\/…$/.test(audSdMirror.preview) &&
    audSdMirror.keys.filter((k) => k.startsWith("audio/")).length === 4 &&
    audSdMirror.wav.mode === 2 &&
    audSdMirror.wav.closed === true &&
    audSdMirror.wav.samples === 8000 &&
    audSdMirror.wav.fileNumber === 1 &&
    audSdMirror.wav.openReason === 1 &&
    audSdMirror.afp.chunks === 2 &&
    audSdMirror.afp.records === 5 &&
    audSdMirror.afp.truncated === false &&
    audSdMirror.afp.first === 12 &&
    audSdMirror.paired,
  `${audSdMirror.keys.join(" | ")}`,
);
check(
  "deleting after a verified download clears the session's audio files too",
  !audSdMirror.card.some((p) => p.startsWith("audio/")) &&
    !audSdMirror.card.some((p) => /-000\//.test(p)),
  `card now ${audSdMirror.card.join(", ")}`,
);

// ---- The sound level (DEV-1413): byte 233 bit 4, the Microphone tile's third
// box, and channel 0x38 in the stream and the CSV. First on firmware with the
// channel, then on firmware without it, which clears the bit when it takes the
// configuration: the image Apply reads back is how the page finds out.
const APPLY_AND_READ_233 = `
  window.__asked = [];
  window.confirm = (m) => { window.__asked.push(m); return true; };
  document.getElementById('btnApply').click();
  for (let i = 0; i < 100 && document.getElementById('dirtyPill')?.textContent !== '0 changes'; i++)
    await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 300));
  const im = await window.mockClient.readInfoMemBytes();
  const logLines = [...document.querySelectorAll('#log .log-line')].map(l => l.textContent);
`;

/* LN accel, GSR and the battery: the ADS7028's channels are there for the
   sound level to go in front of, as the firmware puts it. */
await goto(`${BASE}?mock=1&audio=1&soundlevel=1&sensors=0x2084`);
check(
  "connect to a sensor whose firmware has the sound-level channel",
  (await evaluate(CONNECT)) === "connected via mock",
);
const slSet = await evaluate(
  `
  await new Promise(r => setTimeout(r, 200));
  const box = document.getElementById('micSoundLevel');
  const before = box.checked;
  box.click();
  await new Promise(r => setTimeout(r, 100));
  const pending = document.getElementById('audioSummary').textContent;
  const modes = [document.getElementById('micFingerprint').checked, document.getElementById('micRaw').checked];
` +
    APPLY_AND_READ_233 +
    `
  return { before, pending, modes, asked: window.__asked.length,
    speech: window.__asked.filter(m => /stores raw audio/.test(m)).length,
    b233: im[233], checked: document.getElementById('micSoundLevel').checked,
    summary: document.getElementById('audioSummary').textContent,
    kept: logLines.filter(l => /sound level: the firmware kept byte 233 bit 4/.test(l)).length };
`,
);
check(
  "the Sound level box sets byte 233 bit 4 alone, without the speech prompt, and the read-back keeps it",
  slSet.before === false &&
    slSet.modes.join() === "false,false" &&
    /sound level, in nominal dB\(A\)/.test(slSet.pending) &&
    slSet.b233 === 0x10 &&
    slSet.asked === 1 &&
    slSet.speech === 0 &&
    slSet.checked &&
    slSet.kept === 1 &&
    !/no sound-level channel/.test(slSet.summary),
  `byte 233 0x${slSet.b233?.toString(16)} | ${slSet.asked} prompt(s) | ${slSet.summary}`,
);

const slStream = await evaluate(`
  const client = window.mockClient;
  const seen = [];
  let handler = client.onStreamFrame;
  Object.defineProperty(client, 'onStreamFrame', {
    configurable: true,
    get() { return handler; },
    set(f) {
      handler = f && ((oc) => {
        const raw = oc.get('SOUND_LEVEL', 'raw');
        const cal = oc.get('SOUND_LEVEL', 'cal');
        const order = oc.fields.filter(f => f.kind === 'raw').map(f => f.name);
        seen.push({ raw: raw?.value ?? null, cal: cal ? (Number.isNaN(cal.value) ? 'NaN' : cal.value) : null,
          unit: cal?.unit ?? null, last: order.at(-1),
          beforeGsr: order.indexOf('SOUND_LEVEL') === order.indexOf('GSR') - 1 });
        f(oc);
      });
    },
  });
  document.querySelector('.tabs [data-tab="tabStream"]').click();
  document.getElementById('btnStreamStart').click();
  for (let i = 0; i < 80 && document.getElementById('btnRecStart').disabled; i++)
    await new Promise(r => setTimeout(r, 25));
  document.getElementById('btnRecStart').click();
  await new Promise(r => setTimeout(r, 1500));
  document.getElementById('btnRecStop').click();
  await new Promise(r => setTimeout(r, 500));
  const charts = [...document.querySelectorAll('.plot-panel canvas')].map(c => {
    const ch = Chart.getChart(c);
    return { title: ch.options.plugins.title.text, traces: ch.data.datasets.map(d => d.label),
      axis: ch.options.scales.y.title?.display ? ch.options.scales.y.title.text : '' };
  });
  document.getElementById('btnStreamStop').click();
  await new Promise(r => setTimeout(r, 800));
  Object.defineProperty(client, 'onStreamFrame', { configurable: true, writable: true, enumerable: true, value: handler });
  let csv = null;
  if (window.__blobs.length) {
    const txt = await window.__blobs[window.__blobs.length - 1].text();
    const lines = txt.split(/\\r?\\n/).filter(Boolean);
    const head = lines[0].split(',');
    const at = head.indexOf('SOUND_LEVEL_CAL');
    csv = { rawAt: head.indexOf('SOUND_LEVEL_RAW'), at, unit: lines[1].split(',')[at],
      values: lines.slice(2).map(l => l.split(',')[at]), cols: head.length,
      widths: [...new Set(lines.map(l => l.split(',').length))] };
  }
  return { seen, charts, csv };
`);
const slNone = slStream.seen.filter((f) => f.raw === -32768);
const slLevels = slStream.seen.filter((f) => f.raw !== -32768);
check(
  "the stream carries SOUND_LEVEL: no level (0x8000) for its first 256 ms reads NaN, never -327.68 dB",
  slStream.seen.length > 30 &&
    slNone.length >= 10 &&
    slStream.seen.slice(0, slNone.length).every((f) => f.raw === -32768) &&
    slNone.every((f) => f.cal === "NaN" && f.unit === "dB(A)"),
  `${slStream.seen.length} frames, ${slNone.length} with no level: ${JSON.stringify(slStream.seen[0])}`,
);
check(
  "after that, a level in nominal dB(A), and the battery is still the last channel",
  slLevels.length > 20 &&
    slLevels.every(
      (f) =>
        typeof f.cal === "number" &&
        Math.abs(f.cal - f.raw / 100) < 1e-9 &&
        f.cal >= 47 &&
        f.cal <= 63,
    ) &&
    slStream.seen.every((f) => f.last === "BATTERY" && f.beforeGsr),
  JSON.stringify(slLevels.slice(0, 2)),
);
const slChart = slStream.charts.find((c) => c.title === "Sound level");
check(
  "the sound level is plotted in a panel of its own, its axis in dB(A)",
  slChart?.traces.length === 1 &&
    /^SOUND_LEVEL\b/.test(slChart.traces[0]) &&
    slChart.axis === "dB(A)" &&
    !slStream.charts.some(
      (c) => c !== slChart && c.traces.some((t) => /^SOUND_LEVEL\b/.test(t)),
    ),
  JSON.stringify(slChart ?? slStream.charts.map((c) => c.title)),
);
check(
  "the CSV has the SOUND_LEVEL columns, in dB(A), every row as wide as the header",
  slStream.csv &&
    slStream.csv.rawAt > 0 &&
    slStream.csv.at > 0 &&
    slStream.csv.unit === "dB(A)" &&
    slStream.csv.values.length > 20 &&
    slStream.csv.values.every(
      (v) => v === "NaN" || (Number(v) >= 47 && Number(v) <= 63),
    ) &&
    slStream.csv.widths.length === 1,
  slStream.csv
    ? `${slStream.csv.values.length} rows, unit ${slStream.csv.unit}, first ${slStream.csv.values.slice(0, 3).join(" ")}`
    : "no CSV",
);

await goto(`${BASE}?mock=1&audio=1`);
check(
  "connect to a sensor whose firmware records audio but has no sound-level channel",
  (await evaluate(CONNECT)) === "connected via mock",
);
const slAbsent = await evaluate(
  `
  await new Promise(r => setTimeout(r, 200));
  document.getElementById('micFingerprint').click();
  document.getElementById('micSoundLevel').click();
  await new Promise(r => setTimeout(r, 100));
` +
    APPLY_AND_READ_233 +
    `
  return { b233: im[233], checked: document.getElementById('micSoundLevel').checked,
    fingerprint: document.getElementById('micFingerprint').checked,
    summary: document.getElementById('audioSummary').textContent,
    cleared: logLines.filter(l => /sound level: the firmware cleared byte 233 bit 4/.test(l)).length };
`,
);
check(
  "firmware without the channel clears bit 4, keeps the mode, and the tile says it has no sound-level channel",
  slAbsent.b233 === 0x01 &&
    slAbsent.fingerprint &&
    !slAbsent.checked &&
    slAbsent.cleared === 1 &&
    /cleared Sound level when it took the configuration: it has no sound-level channel/.test(
      slAbsent.summary,
    ),
  `byte 233 0x${slAbsent.b233?.toString(16)} | ${slAbsent.summary}`,
);

// ===========================================================================
// Automatic reconnect (DEV-1483). The mock reconnects through the same code a
// BLE or Classic link does, short of the transport: a drop the page did not
// ask for, the tries, the stream put back, Cancel, and the setting off.
// `mockRefuseConnects` makes the next connects fail, as a sensor still out of
// range does.
// ===========================================================================
console.log("\n--- automatic reconnect (DEV-1483) ---");
await goto(`${BASE}?mock=1`);
const AR = `
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const until = async (cond, ms) => {
    for (let t = 0; t < ms; t += 100) { if (cond()) return true; await sleep(100); }
    return cond();
  };
  const connected = () => $('connPill').textContent !== 'disconnected' && !!$('rateHelper');
  const starts = () => (window.mockTransport?.writes ?? [])
    .filter(w => (w.bytes ?? w.data)[0] === 0x07).length;
  const logHas = (re) => [...document.querySelectorAll('#log .log-line')]
    .some(l => re.test(l.textContent));
  const toasts = () => [...document.querySelectorAll('.toast')].map(t => t.textContent);
`;

/* A first visit: nothing stored, so the setting is at its default. */
await evaluate(
  `try { localStorage.removeItem('shimmerCaptureAutoReconnect'); } catch {} return 1;`,
);
await goto(`${BASE}?mock=1`);
const arIdle = await evaluate(`${AR}
  return { checked: $('chkAutoReconnect').checked, bannerHidden: $('reconnectBanner').hidden };
`);
check(
  "the automatic reconnect is on by default, with no banner",
  arIdle.checked && arIdle.bannerHidden,
  JSON.stringify(arIdle),
);

const arResume = await evaluate(`${AR}
  const chk = $('chkAutoReconnect');
  chk.checked = true; chk.dispatchEvent(new Event('change'));
  $('btnMock').click();
  await until(connected, 8000);
  await sleep(400);
  $('btnStreamStart').click();
  await until(() => !$('btnStreamStop').disabled, 4000);
  await sleep(800);
  const first = window.mockTransport;
  first.emitDisconnect(new Error('walked out of range (mock)'));
  await sleep(300);
  const during = {
    bannerShown: !$('reconnectBanner').hidden,
    text: $('reconnectText').textContent,
    bleLocked: $('btnBle').disabled,
    disconnectText: $('btnDisconnect').textContent.trim(),
    disconnectLocked: $('btnDisconnect').disabled,
    pill: $('connPill').textContent,
  };
  await until(() => window.mockTransport !== first && starts() > 0
    && !$('btnStreamStop').disabled, 15000);
  await sleep(300);
  return {
    during,
    stored: localStorage.getItem('shimmerCaptureAutoReconnect'),
    newLink: window.mockTransport !== first,
    starts: starts(),
    streaming: !$('btnStreamStop').disabled,
    bannerHidden: $('reconnectBanner').hidden,
    pill: $('connPill').textContent,
    logged: logHas(/reconnected after 1 try/),
    restarting: logHas(/restarting the stream$/),
    toasts: toasts(),
    engine: window.__reconnectEngine,
  };
`);
check(
  "a drop mid-stream shows the reconnect banner, holds the connect buttons and offers Cancel",
  arResume.during.bannerShown &&
    /Reconnecting over the mock sensor/.test(arResume.during.text) &&
    arResume.during.bleLocked &&
    // DEV-1520: Disconnect is Cancel for the whole reconnect, as in the
    // Verisense console, and the pill is not "disconnected" while it tries.
    arResume.during.disconnectText === "Cancel" &&
    !arResume.during.disconnectLocked &&
    arResume.during.pill === "reconnecting via mock…",
  JSON.stringify(arResume.during),
);
check(
  "it reconnects with no click and starts the stream again",
  arResume.newLink &&
    arResume.starts === 1 &&
    arResume.streaming &&
    arResume.bannerHidden &&
    arResume.pill !== "disconnected" &&
    arResume.logged &&
    arResume.restarting &&
    arResume.toasts.some((t) => /Reconnected and streaming again/.test(t)),
  JSON.stringify({ ...arResume, during: undefined }),
);
check(
  "and the reconnect, with its stream resume, is run by the engine streaming",
  arResume.engine === (CORE ? "host-core" : "sdk"),
  String(arResume.engine),
);
check(
  "the setting is remembered in this browser",
  arResume.stored === "on",
  String(arResume.stored),
);

const arRetry = await evaluate(`${AR}
  const first = window.mockTransport;
  window.mockRefuseConnects = 1;
  first.emitDisconnect(new Error('walked out of range (mock)'));
  await until(() => /trying again in 2 s/.test($('reconnectText').textContent), 4000);
  const waiting = $('reconnectText').textContent;
  await until(() => window.mockTransport !== first && starts() > 0
    && !$('btnStreamStop').disabled, 15000);
  return {
    waiting,
    refusedLeft: window.mockRefuseConnects,
    newLink: window.mockTransport !== first,
    streaming: !$('btnStreamStop').disabled,
    logged: logHas(/reconnected after 2 tries/),
  };
`);
check(
  "a refused try is retried after the next wait, and the stream comes back",
  /Try 1 failed; trying again in 2 s/.test(arRetry.waiting) &&
    arRetry.refusedLeft === 0 &&
    arRetry.newLink &&
    arRetry.streaming &&
    arRetry.logged,
  JSON.stringify(arRetry),
);

const arCancel = await evaluate(`${AR}
  const first = window.mockTransport;
  window.mockRefuseConnects = 99;
  first.emitDisconnect(new Error('switched off (mock)'));
  await until(() => window.mockRefuseConnects === 98, 4000);
  await sleep(200);
  $('btnReconnectCancel').click();
  await sleep(300);
  const right = {
    bannerHidden: $('reconnectBanner').hidden,
    pill: $('connPill').textContent,
    bleFree: !$('btnBle').disabled || !navigator.bluetooth,
    disconnectOff: $('btnDisconnect').disabled,
    logged: logHas(/automatic reconnect cancelled/),
  };
  await sleep(5000);
  const later = { refusedLeft: window.mockRefuseConnects, sameLink: window.mockTransport === first };
  window.mockRefuseConnects = 0;
  return { right, later };
`);
check(
  "Cancel stops the reconnect at once and leaves the page disconnected",
  arCancel.right.bannerHidden &&
    arCancel.right.pill === "disconnected" &&
    arCancel.right.bleFree &&
    arCancel.right.disconnectOff &&
    arCancel.right.logged,
  JSON.stringify(arCancel.right),
);
check(
  "and no try follows it",
  arCancel.later.refusedLeft === 98 && arCancel.later.sameLink,
  JSON.stringify(arCancel.later),
);

/* DEV-1520: Disconnect reads Cancel for the whole reconnect, between tries as
   well as during one, and stops it as the banner's Cancel does. */
const arDiscCancel = await evaluate(`${AR}
  $('btnMock').click();
  await until(connected, 8000);
  await sleep(400);
  const first = window.mockTransport;
  window.mockRefuseConnects = 99;
  first.emitDisconnect(new Error('switched off (mock)'));
  await until(() => window.mockRefuseConnects === 98, 4000);
  await sleep(200);
  const cancelLines = () => [...document.querySelectorAll('#log .log-line')]
    .filter(l => /automatic reconnect cancelled/.test(l.textContent)).length;
  const cancelsBefore = cancelLines();
  const between = { text: $('btnDisconnect').textContent.trim(), off: $('btnDisconnect').disabled,
    title: $('btnDisconnect').title, pill: $('connPill').textContent,
    banner: $('reconnectText').textContent };
  $('btnDisconnect').click();
  await sleep(300);
  const right = {
    bannerHidden: $('reconnectBanner').hidden,
    pill: $('connPill').textContent,
    disc: $('btnDisconnect').textContent.trim(),
    disconnectOff: $('btnDisconnect').disabled,
    logged: cancelLines() === cancelsBefore + 1,
  };
  await sleep(5000);
  const later = { refusedLeft: window.mockRefuseConnects, sameLink: window.mockTransport === first };
  window.mockRefuseConnects = 0;
  return { between, right, later };
`);
check(
  "between reconnect tries Disconnect reads Cancel, is live, and says what it does",
  arDiscCancel.between.text === "Cancel" &&
    !arDiscCancel.between.off &&
    arDiscCancel.between.title === "Stop reconnecting" &&
    arDiscCancel.between.pill === "reconnecting via mock…" &&
    /trying again/.test(arDiscCancel.between.banner),
  JSON.stringify(arDiscCancel.between),
);
check(
  "and pressing it stops the reconnect like the banner's Cancel, with no try after",
  arDiscCancel.right.bannerHidden &&
    arDiscCancel.right.pill === "disconnected" &&
    arDiscCancel.right.disc === "Disconnect" &&
    arDiscCancel.right.disconnectOff &&
    arDiscCancel.right.logged &&
    arDiscCancel.later.refusedLeft === 98 &&
    arDiscCancel.later.sameLink,
  JSON.stringify({ ...arDiscCancel.right, ...arDiscCancel.later }),
);

const arUserDisconnect = await evaluate(`${AR}
  $('btnMock').click();
  await until(connected, 8000);
  await sleep(400);
  const link = window.mockTransport;
  $('btnDisconnect').click();
  await sleep(2500);
  return {
    bannerHidden: $('reconnectBanner').hidden,
    pill: $('connPill').textContent,
    sameLink: window.mockTransport === link,
  };
`);
check(
  "the user's own Disconnect is never reconnected",
  arUserDisconnect.bannerHidden &&
    arUserDisconnect.pill === "disconnected" &&
    arUserDisconnect.sameLink,
  JSON.stringify(arUserDisconnect),
);

const arOff = await evaluate(`${AR}
  const chk = $('chkAutoReconnect');
  chk.checked = false; chk.dispatchEvent(new Event('change'));
  $('btnMock').click();
  await until(connected, 8000);
  await sleep(400);
  const link = window.mockTransport;
  link.emitDisconnect(new Error('walked out of range (mock)'));
  await sleep(2500);
  const out = {
    bannerHidden: $('reconnectBanner').hidden,
    pill: $('connPill').textContent,
    sameLink: window.mockTransport === link,
    toast: toasts().some(t => /The sensor disconnected/.test(t)),
    stored: localStorage.getItem('shimmerCaptureAutoReconnect'),
  };
  try { localStorage.removeItem('shimmerCaptureAutoReconnect'); } catch {}
  return out;
`);
check(
  "with the setting off, a drop ends the session as before",
  arOff.bannerHidden &&
    arOff.pill === "disconnected" &&
    arOff.sameLink &&
    arOff.toast &&
    arOff.stored === "off",
  JSON.stringify(arOff),
);

/* Classic Bluetooth is the unframed link; the mock stands in for the port,
   so this proves the drop on that link is reconnected too, not that a real
   port reopens (that needs a sensor). */
await goto(`${BASE}?mock=1&framed=0`);
const arClassic = await evaluate(`${AR}
  const chk = $('chkAutoReconnect');
  chk.checked = true; chk.dispatchEvent(new Event('change'));
  $('btnMock').click();
  await until(connected, 8000);
  await sleep(400);
  $('btnStreamStart').click();
  await until(() => !$('btnStreamStop').disabled, 4000);
  await sleep(500);
  const first = window.mockTransport;
  first.emitDisconnect(new Error('RFCOMM link lost (mock)'));
  await sleep(300);
  const text = $('reconnectText').textContent;
  await until(() => window.mockTransport !== first && starts() > 0
    && !$('btnStreamStop').disabled, 15000);
  const out = { text, newLink: window.mockTransport !== first,
    streaming: !$('btnStreamStop').disabled };
  $('btnDisconnect').click();
  await sleep(800);
  try { localStorage.removeItem('shimmerCaptureAutoReconnect'); } catch {}
  return out;
`);
check(
  "the unframed (Classic Bluetooth) link is reconnected and streams again too",
  /Reconnecting/.test(arClassic.text) &&
    arClassic.newLink &&
    arClassic.streaming,
  JSON.stringify(arClassic),
);

// ===========================================================================
// The connection strip (DEV-1485): hidden while the link row is in view,
// slid in once it scrolls out, mirroring the link, the sensor, what it is
// doing and an automatic reconnect under way.
// ===========================================================================
console.log("\n--- connection strip (DEV-1485) ---");
await goto(`${BASE}?mock=1`);
const strip = await evaluate(`${AR}
  const S = $('connStrip');
  const shown = () => S.classList.contains('show') && getComputedStyle(S).visibility === 'visible';
  const read = () => ({
    shown: shown(),
    link: $('stripLink').textContent, linkOn: $('stripLink').classList.contains('on'),
    name: $('stripName').textContent, batt: $('stripBatt').textContent,
    activity: $('stripActivity').hidden ? null : $('stripActivity').textContent,
    note: $('stripReconnect').hidden ? null : $('stripReconnect').textContent,
  });
  window.scrollTo(0, 0);
  await sleep(200);
  const atTop = { ...read(), ariaHidden: S.getAttribute('aria-hidden') };
  const chk = $('chkAutoReconnect');
  chk.checked = true; chk.dispatchEvent(new Event('change'));
  $('btnMock').click();
  await until(connected, 8000);
  await sleep(400);
  $('btnStreamStart').click();
  await until(() => !$('btnStreamStop').disabled, 4000);
  document.querySelector('[data-tab="tabConfig"]').click();
  await sleep(200);
  window.scrollTo(0, document.documentElement.scrollHeight);
  // Shown, and done sliding in (0.15 s), before its position is read.
  await until(() => shown() && Math.round(S.getBoundingClientRect().top) === 0, 2000);
  const scrolled = { ...read(),
    pill: $('connPill').textContent, idName: $('idName').textContent, idBatt: $('idBatt').textContent,
    top: Math.round(S.getBoundingClientRect().top),
    wide: document.documentElement.scrollWidth <= innerWidth };
  const first = window.mockTransport;
  window.mockRefuseConnects = 1;
  first.emitDisconnect(new Error('walked out of range (mock)'));
  await until(() => /trying again/.test($('stripReconnect').textContent), 4000);
  const dropped = read();
  await until(() => window.mockTransport !== first && !$('btnStreamStop').disabled
    && $('reconnectBanner').hidden, 15000);
  await sleep(300);
  const back = read();
  window.scrollTo(0, 0);
  await until(() => !shown(), 2000);
  const upAgain = read();
  $('btnDisconnect').click();
  await sleep(800);
  try { localStorage.removeItem('shimmerCaptureAutoReconnect'); } catch {}
  return { atTop, scrolled, dropped, back, upAgain };
`);
check(
  "the connection strip stays hidden while the link row is in view",
  !strip.atTop.shown &&
    strip.atTop.ariaHidden === "true" &&
    strip.atTop.link === "disconnected",
  JSON.stringify(strip.atTop),
);
check(
  "scrolled past the link row, it slides in at the top and mirrors the link, sensor, battery and stream",
  strip.scrolled.shown &&
    strip.scrolled.top === 0 &&
    strip.scrolled.wide &&
    strip.scrolled.link === strip.scrolled.pill &&
    strip.scrolled.linkOn &&
    strip.scrolled.name === strip.scrolled.idName &&
    strip.scrolled.name.length > 0 &&
    strip.scrolled.batt === strip.scrolled.idBatt &&
    strip.scrolled.activity === "streaming" &&
    strip.scrolled.note === null,
  JSON.stringify(strip.scrolled),
);
check(
  "a drop shows the automatic reconnect's line in the strip",
  strip.dropped.shown &&
    strip.dropped.link === "reconnecting via mock…" &&
    !strip.dropped.linkOn &&
    strip.dropped.activity === null &&
    /Try 1 failed; trying again in 2 s/.test(strip.dropped.note ?? ""),
  JSON.stringify(strip.dropped),
);
check(
  "once reconnected the line goes and the stream shows again",
  strip.back.shown &&
    strip.back.linkOn &&
    strip.back.activity === "streaming" &&
    strip.back.note === null,
  JSON.stringify(strip.back),
);
check(
  "scrolled back up, the strip hides again",
  !strip.upAgain.shown,
  JSON.stringify(strip.upAgain),
);

// ===========================================================================
// Battery auto-refresh (DEV-1512). `&battMs=` stands in for the chosen
// interval, so a check waits a second or two rather than a minute; Off stays
// off. GET_VBATT is 0x95, counted on the wire. The setInterval spy tells a
// stopped timer from one that is still running and skipping every tick, which
// a write count alone cannot.
// ===========================================================================
console.log("\n--- battery auto-refresh (DEV-1512) ---");
const BATT_KEY = "shimmerCaptureBatteryRefresh";
const BATT_MS = 1500;
const BR = `${AR}
  const vbatt = () => (window.mockTransport?.writes ?? [])
    .filter(w => (w.bytes ?? w.data)[0] === 0x95).length;
  const logCount = (re) => [...document.querySelectorAll('#log .log-line')]
    .filter(l => re.test(l.textContent)).length;
  const setRefresh = (v) => {
    const s = $('selBatteryRefresh');
    s.value = v;
    s.dispatchEvent(new Event('change'));
  };
  const READ_AT = /^Read at \\d\\d:\\d\\d:\\d\\d$/;
`;

/* A first visit: nothing stored, so the setting is at its default. */
await evaluate(
  `try { localStorage.removeItem('${BATT_KEY}'); } catch {} return 1;`,
);
await goto(`${BASE}?mock=1&battMs=${BATT_MS}`);
const brIdle = await evaluate(`${BR}
  window.__battTimers = new Set();
  const realSI = window.setInterval.bind(window);
  const realCI = window.clearInterval.bind(window);
  window.setInterval = (fn, ms, ...rest) => {
    const id = realSI(fn, ms, ...rest);
    if (ms === ${BATT_MS}) window.__battTimers.add(id);
    return id;
  };
  window.clearInterval = (id) => { window.__battTimers.delete(id); return realCI(id); };
  const sel = $('selBatteryRefresh');
  const row = sel.closest('.device-panel-title');
  const refresh = $('btnRefreshDevice').getBoundingClientRect();
  const at = sel.getBoundingClientRect();
  const before = {
    value: sel.value,
    inTitleRow: !!row && row.contains($('btnRefreshDevice')),
    sameLine: Math.abs((at.top + at.bottom) / 2 - (refresh.top + refresh.bottom) / 2) < 4,
    leftOfRefresh: at.right <= refresh.left,
    requiresNothing: !sel.dataset.requires,
  };
  $('btnMock').click();
  await until(() => logHas(/mock sensor connected/), 8000);
  const t0 = performance.now();
  const atConnect = vbatt();
  const connectTitle = $('idBatt').title;
  const echoedAtConnect = logCount(/GET_VBATT/);
  $('idBatt').title = 'cleared by the test';
  /* The freshness note's longest form, which the list beside it left no room
     for on one line: it wraps inside the row rather than pushing Refresh out
     of the panel or making the row taller. */
  const fresh = $('statusFresh');
  const titleRow = fresh.closest('.device-panel-title');
  const freshWas = fresh.textContent;
  fresh.textContent = 'inferred 23:59:59, unconfirmed';
  /* Measured as laid out, and again with the row 40px narrower, which stands
     in for fonts wider than this machine's: CI's Linux fonts set this row
     about 17% wider than Windows does, and a check that only passes on the
     fonts it was written on is how it first failed there. */
  const measure = () => ({
    overflow: titleRow.scrollWidth - titleRow.clientWidth,
    rowH: Math.round(titleRow.getBoundingClientRect().height),
    noteH: Math.round(fresh.getBoundingClientRect().height),
    buttonH: Math.round($('btnRefreshDevice').getBoundingClientRect().height),
    shown: fresh.offsetParent !== null,
  });
  const crowded = { asLaidOut: measure() };
  titleRow.style.boxSizing = 'border-box';
  titleRow.style.width = (titleRow.getBoundingClientRect().width - 40) + 'px';
  crowded.narrower = measure();
  titleRow.style.width = '';
  titleRow.style.boxSizing = '';
  fresh.textContent = freshWas;
  await sleep(${BATT_MS} - 600);
  const early = vbatt() - atConnect;
  await until(() => vbatt() > atConnect, 4000);
  const elapsed = Math.round(performance.now() - t0);
  await until(() => READ_AT.test($('idBatt').title), 2000);
  await sleep(200);
  return {
    before,
    crowded,
    atConnect, connectTitle, early, elapsed,
    polled: vbatt() - atConnect,
    title: $('idBatt').title,
    timers: window.__battTimers.size,
    echoedAtConnect,
    echoedAfterPoll: logCount(/GET_VBATT/),
    changeLines: logCount(/battery now/),
  };
`);
check(
  "the battery auto-refresh defaults to every minute, in the Device title row beside Refresh",
  brIdle.before.value === "60000" &&
    brIdle.before.inTitleRow &&
    brIdle.before.sameLine &&
    brIdle.before.leftOfRefresh &&
    brIdle.before.requiresNothing,
  JSON.stringify(brIdle.before),
);
check(
  "and the freshness note at its longest wraps in that row instead of pushing Refresh out",
  [brIdle.crowded.asLaidOut, brIdle.crowded.narrower].every(
    (m) =>
      m.shown &&
      m.overflow === 0 &&
      m.rowH <= m.buttonH + 1 &&
      m.noteH <= m.rowH,
  ),
  JSON.stringify(brIdle.crowded),
);
check(
  "the connect read stamps the battery row with its time",
  brIdle.atConnect === 1 &&
    /^Read at \d\d:\d\d:\d\d$/.test(brIdle.connectTitle),
  `${brIdle.atConnect} read(s), title "${brIdle.connectTitle}"`,
);
check(
  "idle and connected, a read follows one interval after connect and updates the read time",
  brIdle.early === 0 &&
    brIdle.polled === 1 &&
    brIdle.elapsed >= BATT_MS - 300 &&
    /^Read at \d\d:\d\d:\d\d$/.test(brIdle.title) &&
    brIdle.timers === 1,
  `early ${brIdle.early}, read at +${brIdle.elapsed} ms, title "${brIdle.title}", ${brIdle.timers} timer(s)`,
);
/* The web SDK logs a GET_VBATT status line for the connect's read, which
   proves the pattern matches; host-core logs none for it (DEV-1647), so there
   the check is only that the poll adds none either. */
check(
  "the poll's read keeps the SDK's status lines out of the log, and an unchanged reading adds none",
  (ENGINE === "core" || brIdle.echoedAtConnect >= 1) &&
    brIdle.echoedAfterPoll === brIdle.echoedAtConnect &&
    brIdle.changeLines === 0,
  `GET_VBATT lines ${brIdle.echoedAtConnect} → ${brIdle.echoedAfterPoll}, "battery now" lines ${brIdle.changeLines}`,
);

const brStream = await evaluate(`${BR}
  await until(() => !$('btnStreamStart').disabled, 3000);
  $('btnStreamStart').click();
  await until(() => !$('btnStreamStop').disabled, 4000);
  const s0 = vbatt();
  await sleep(${BATT_MS * 3});
  const during = vbatt() - s0;
  const timers = window.__battTimers.size;
  const paused = logCount(/battery auto-refresh paused \\(the sensor is sensing\\)/);
  $('btnStreamStop').click();
  await until(() => !$('btnStreamStart').disabled, 4000);
  const s1 = vbatt();
  await until(() => vbatt() > s1, ${BATT_MS * 2 + 1000});
  return { during, timers, paused, resumed: vbatt() - s1 };
`);
check(
  "while streaming, no battery read is sent, and the pause is logged once",
  brStream.during === 0 && brStream.timers === 1 && brStream.paused === 1,
  JSON.stringify(brStream),
);
check(
  "once the stream stops, the reads resume",
  brStream.resumed >= 1,
  JSON.stringify(brStream),
);

const brOff = await evaluate(`${BR}
  await until(() => !$('btnStreamStart').disabled, 3000);
  setRefresh('off');
  const storedOff = localStorage.getItem('${BATT_KEY}');
  const o0 = vbatt();
  const timersOff = window.__battTimers.size;
  await sleep(${BATT_MS * 3});
  const whileOff = vbatt() - o0;
  setRefresh('300000');
  const o1 = vbatt();
  await until(() => vbatt() > o1, ${BATT_MS * 2 + 1000});
  return {
    storedOff, timersOff, whileOff,
    storedOn: localStorage.getItem('${BATT_KEY}'),
    timersOn: window.__battTimers.size,
    resumed: vbatt() - o1,
  };
`);
check(
  "set to Off while connected, the timer stops and no read is sent",
  brOff.storedOff === "off" && brOff.timersOff === 0 && brOff.whileOff === 0,
  JSON.stringify(brOff),
);
check(
  "set back on, it restarts at the new interval, which is remembered",
  brOff.storedOn === "300000" && brOff.timersOn === 1 && brOff.resumed >= 1,
  JSON.stringify(brOff),
);

const brDisconnect = await evaluate(`${BR}
  await until(() => !$('btnDisconnect').disabled, 3000);
  const link = window.mockTransport;
  $('btnDisconnect').click();
  await until(() => $('connPill').textContent === 'disconnected', 4000);
  const d0 = link.writes.filter(w => (w.bytes ?? w.data)[0] === 0x95).length;
  await sleep(${BATT_MS * 3});
  return {
    timers: window.__battTimers.size,
    after: link.writes.filter(w => (w.bytes ?? w.data)[0] === 0x95).length - d0,
    title: $('idBatt').hasAttribute('title'),
    skippedDisconnected: logHas(/battery auto-refresh paused \\(disconnected\\)/),
  };
`);
check(
  "Disconnect stops the timer, and the read time goes with the reading",
  brDisconnect.timers === 0 &&
    brDisconnect.after === 0 &&
    !brDisconnect.title &&
    !brDisconnect.skippedDisconnected,
  JSON.stringify(brDisconnect),
);

await goto(`${BASE}?mock=1&battMs=${BATT_MS}`);
const brRemembered = await evaluate(
  `return document.getElementById('selBatteryRefresh').value;`,
);
check(
  "the chosen interval is there again after a reload",
  brRemembered === "300000",
  brRemembered,
);

/* The reason the poll starts last in the connect sequence, and skips while a
   reconnect runs: the automatic reconnect restarts the stream straight after
   that sequence, through withDevice, which refuses while a read holds the link.
   A short interval, so a tick has every chance to land in that window. */
await goto(`${BASE}?mock=1&battMs=300`);
const brResume = await evaluate(`${BR}
  const chk = $('chkAutoReconnect');
  chk.checked = true; chk.dispatchEvent(new Event('change'));
  $('btnMock').click();
  await until(() => logHas(/mock sensor connected/), 8000);
  await until(() => vbatt() >= 2, 3000);
  const polled = vbatt();
  await until(() => !$('btnStreamStart').disabled, 2000);
  $('btnStreamStart').click();
  await until(() => !$('btnStreamStop').disabled, 4000);
  await sleep(500);
  const first = window.mockTransport;
  first.emitDisconnect(new Error('walked out of range (mock)'));
  await until(() => window.mockTransport !== first && starts() > 0
    && !$('btnStreamStop').disabled, 15000);
  await sleep(1500);
  const out = {
    polled,
    newLink: window.mockTransport !== first,
    starts: starts(),
    streaming: !$('btnStreamStop').disabled,
    vbattOnNewLink: vbatt(),
    restarted: toasts().some(t => /Reconnected and streaming again/.test(t)),
    busyToast: toasts().some(t => /busy with another request/.test(t)),
  };
  $('btnDisconnect').click();
  await sleep(800);
  try { localStorage.removeItem('shimmerCaptureAutoReconnect'); } catch {}
  try { localStorage.removeItem('${BATT_KEY}'); } catch {}
  return out;
`);
check(
  "with the poll on, an automatic reconnect still restarts the stream",
  brResume.polled >= 2 &&
    brResume.newLink &&
    brResume.starts === 1 &&
    brResume.streaming &&
    brResume.restarted &&
    !brResume.busyToast,
  JSON.stringify(brResume),
);
check(
  "and the new link carries only its connect read, none mid-stream",
  brResume.vbattOnNewLink === 1,
  JSON.stringify(brResume),
);

/* A link where every read fails: on the bench a Shimmer3 whose replies failed
   their link CRC gave one warning per poll for as long as it stayed
   connected. The poll logs the first failure only, until a read succeeds.
   The client's getBattery is shadowed to refuse, as the mock's own comment
   suggests for a link that cannot do something. */
await goto(`${BASE}?mock=1&battMs=400`);
const brFail = await evaluate(`${BR}
  $('btnMock').click();
  await until(() => logHas(/mock sensor connected/), 8000);
  await until(() => !$('btnRefreshDevice').disabled, 3000);
  const c = window.mockClient;
  const own = Object.prototype.hasOwnProperty.call(c, 'getBattery');
  const real = c.getBattery;
  let calls = 0;
  const fail = () => {
    c.getBattery = async () => { calls++; throw new Error('NACK (mock)'); };
  };
  const heal = () => { if (own) c.getBattery = real; else delete c.getBattery; };
  const refused = () => logCount(/refused "read the battery"/);
  const notes = () => logCount(/logs nothing more until a read succeeds/);
  const now = () => logCount(/battery now/);
  const snap = () => ({ calls, refused: refused(), notes: notes(), now: now() });

  fail();
  await until(() => calls >= 3, 4000);
  await sleep(100);
  const failing = snap();

  /* Refresh's read was asked for, so it warns every time, and its failure
     does not end the run: the polls stay quiet after it. */
  await until(() => !$('btnRefreshDevice').disabled, 2000);
  const r0 = calls;
  $('btnRefreshDevice').click();
  await until(() => calls > r0 && !$('btnRefreshDevice').disabled, 3000);
  const r1 = calls;
  await until(() => calls >= r1 + 2, 3000);
  await sleep(100);
  const afterRefresh = snap();

  heal();
  const v0 = vbatt();
  await until(() => vbatt() > v0, 3000);
  await sleep(100);
  const healed = snap();

  fail();
  const f0 = calls;
  await until(() => calls >= f0 + 2, 3000);
  await sleep(100);
  const again = snap();

  heal();
  $('btnDisconnect').click();
  await sleep(800);
  try { localStorage.removeItem('${BATT_KEY}'); } catch {}
  return { failing, afterRefresh, healed, again };
`);
check(
  "a poll's read that keeps failing is logged once, not once per poll",
  brFail.failing.calls >= 3 &&
    brFail.failing.refused === 1 &&
    brFail.failing.notes === 1,
  JSON.stringify(brFail.failing),
);
check(
  "Refresh's own failed read still warns, and the polls after it stay quiet",
  brFail.afterRefresh.refused === 2 && brFail.afterRefresh.notes === 1,
  JSON.stringify(brFail.afterRefresh),
);
check(
  "a read that succeeds logs the reading, and the next failure is logged again",
  brFail.healed.now === brFail.afterRefresh.now + 1 &&
    brFail.healed.notes === 1 &&
    brFail.again.calls >= brFail.healed.calls + 2 &&
    brFail.again.refused === 3 &&
    brFail.again.notes === 2,
  `${JSON.stringify(brFail.healed)} → ${JSON.stringify(brFail.again)}`,
);

// ===========================================================================
console.log("\n--- Disconnect during the connect sequence (DEV-1524) ---");

/* Disconnect goes live the moment the link opens, while the connect sequence
   still has a dozen reads to make; on the bench a Shimmer3R over BLE
   disconnected a second after connecting toasted "Reading the calibration
   failed: Not connected (RX missing)". Each case below holds the sensor's
   answer to one command with `holdReplies`, so the page is provably
   part-way through that read when the link goes, rather than racing a timer.

   The hold is taken synchronously after the click: the mock's transport
   exists as soon as the click handler runs, and nothing is sent until the
   client's connect has resolved. */
const DURING = `
  const $ = (id) => document.getElementById(id);
  const until = async (pred, ms) => {
    for (let t = 0; t < ms && !pred(); t += 20)
      await new Promise((r) => setTimeout(r, 20));
    return pred();
  };
  /* Every toast from here on, kept after it fades: an error toast lives 8 s,
     and a check that only looked at the stack at the end would pass a toast
     that came and went. */
  const toasts = [];
  new MutationObserver((ms) => {
    for (const m of ms)
      for (const n of m.addedNodes)
        if (n.classList?.contains('toast'))
          toasts.push({ err: n.classList.contains('err'), text: n.textContent });
  }).observe(document.body, { childList: true, subtree: true });
  const from = document.querySelectorAll('#log .log-line').length;
  const lines = () => [...document.querySelectorAll('#log .log-line')]
    .slice(from).map((l) => l.textContent);
  const settled = () => lines().some((l) => /connect sequence stopped/.test(l));
  const outcome = (extra) => ({
    ...extra,
    pill: $('connPill').textContent,
    errToasts: toasts.filter((t) => t.err).map((t) => t.text),
    banner: { err: $('configBanner').classList.contains('err'),
              text: $('configBanner').textContent.trim() },
    idFw: $('idFw').textContent,
    idMac: $('idMac').textContent,
    calStopped: lines().filter((l) =>
      /Reading the calibration stopped: the link was closed/.test(l)).length,
    seqStopped: lines().filter((l) => /connect sequence stopped/.test(l)).length,
    failures: lines().filter((l) => /failed|could not be read/i.test(l)),
    connectedLine: lines().some((l) => /mock sensor connected/.test(l)),
  });
`;
const holdAndEnd = (op, end) => `${DURING}
  $('btnMock').click();
  const hold = window.mockTransport.holdReplies(${op});
  const reached = await until(() => hold.held > 0, 8000);
  const pillAtEnd = $('connPill').textContent;
  ${end}
  await until(settled, 6000);
  await new Promise((r) => setTimeout(r, 300));
  return outcome({ reached, pillAtEnd });
`;
const freshMockPage = async () => {
  /* Both off: a dropped link must end the session rather than start the
     automatic reconnect, and no battery poll may be on the link. */
  await evaluate(
    `try { localStorage.setItem('shimmerCaptureAutoReconnect', 'off'); } catch {}
     try { localStorage.setItem('shimmerCaptureBatteryRefresh', 'off'); } catch {}
     return 1;`,
  );
  await goto(`${BASE}?mock=1`);
};

/* Where the calibration read happens differs by engine. The web SDK's
   connect resolves first and the page's connect sequence reads the dump, so
   the link is up ("connected") and the page's read is what stops. host-core
   reads the dump inside its handshake (DEV-1602), so the link is still
   "connecting" and the page has no calibration read of its own to stop. What
   both must do is the same: end disconnected, with no error toast, the
   sequence stopping once. */
const CAL_READ_AT =
  ENGINE === "core"
    ? { pill: "connecting via mock…", calStopped: 0 }
    : { pill: "connected via mock", calStopped: 1 };
await freshMockPage();
const discCal = await evaluate(holdAndEnd(0x9a, "$('btnDisconnect').click();"));
check(
  "Disconnect while the connect sequence reads the calibration raises no error toast",
  discCal.reached &&
    discCal.pillAtEnd === CAL_READ_AT.pill &&
    discCal.pill === "disconnected" &&
    discCal.errToasts.length === 0 &&
    discCal.calStopped === CAL_READ_AT.calStopped,
  JSON.stringify(discCal),
);
check(
  "…and the sequence stops there, saying so once, with nothing logged as failed",
  discCal.seqStopped === 1 &&
    discCal.failures.length === 0 &&
    !discCal.connectedLine &&
    discCal.idFw === "–",
  JSON.stringify(discCal.failures),
);

await freshMockPage();
const discEarly = await evaluate(
  holdAndEnd(0x01, "$('btnDisconnect').click();"),
);
check(
  "Disconnect during an earlier read paints nothing onto the disconnected page",
  /* The inquiry, which comes before the configuration image: reading on
     after it used to put an error banner ("could not be read") and the
     sensor's identity back on a page the teardown had cleared. */
  discEarly.reached &&
    discEarly.pill === "disconnected" &&
    discEarly.errToasts.length === 0 &&
    !discEarly.banner.err &&
    discEarly.idFw === "–" &&
    discEarly.idMac === "–" &&
    discEarly.seqStopped === 1 &&
    discEarly.failures.length === 0,
  JSON.stringify(discEarly),
);

await freshMockPage();
const dropCal = await evaluate(
  holdAndEnd(
    0x9a,
    "window.mockTransport.emitDisconnect(new Error('walked out of range (mock)'));",
  ),
);
check(
  "a drop during the connect sequence is reported once, by the drop, not again by the read",
  dropCal.reached &&
    dropCal.pill === "disconnected" &&
    dropCal.errToasts.length === 1 &&
    /The sensor disconnected/.test(dropCal.errToasts[0]) &&
    dropCal.calStopped === CAL_READ_AT.calStopped,
  JSON.stringify(dropCal.errToasts),
);

await freshMockPage();
const liveFail = await evaluate(`${DURING}
  $('btnMock').click();
  /* A calibration read that fails while the link is up, as a flash read
     error would: still a failure, and still reported. */
  window.mockClient.readCalibDump = async () => {
    throw new Error('flash read error (mock)');
  };
  await until(() => lines().some((l) => /mock sensor connected/.test(l)), 8000);
  const out = outcome({});
  $('btnDisconnect').click();
  await new Promise((r) => setTimeout(r, 300));
  return out;
`);
check(
  "a calibration read that fails on a live link still reports it",
  liveFail.pill === "connected via mock" &&
    liveFail.errToasts.some((t) =>
      /Reading the calibration failed: flash read error/.test(t),
    ) &&
    liveFail.calStopped === 0 &&
    liveFail.seqStopped === 0 &&
    liveFail.connectedLine,
  JSON.stringify(liveFail.errToasts),
);

// ===========================================================================
// The tail of a stop that closes the log (DEV-1553).
//
// Shimmer3R firmware pushes its status from inside the stop that closes an SD
// log, before it clears `sensing` (ShimSdDataFile_close → PlatAudio_sessionStop
// → notifyIfChanged), and sends nothing once it has. On the bench (24 Nov 2026)
// the page took that push for a stop that failed and a session somebody else
// started, and offered the clock set and Apply while the sensor still said it
// was sensing. The mock pushes the same status from the same place, and
// `status.stopTail` keeps a read saying sensing for as long as a test needs.
// ===========================================================================
console.log("\n--- the tail of a stop that closes the log (DEV-1553) ---");
await freshMockPage();
await goto(`${BASE}?mock=1&audio=1&stopLimitMs=4000`);
check(
  "connect for the stop-tail pass, to firmware that records audio",
  (await evaluate(CONNECT)) === "connected via mock",
);
await evaluate(SET_AUDIO(1) + APPLY_AUDIO + "return 1;");

const TAIL = `
  const $ = (id) => document.getElementById(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (pred, ms) => {
    for (let t = 0; t < ms && !pred(); t += 20) await wait(20);
    return pred();
  };
  const from = document.querySelectorAll('#log .log-line').length;
  const lines = () => [...document.querySelectorAll('#log .log-line')]
    .slice(from).map((l) => l.textContent);
  const falseWarnings = () => lines().filter((l) =>
    /did not take effect|its own button or by another host/.test(l));
  const flagOn = (label) => [...document.querySelectorAll('#statusFlags .flag.on')]
    .some((f) => f.textContent.replace(/ \\*$/, '') === label);
  const FINISHING = /still finishing the stop/;
  const look = () => ({
    applyNote: $('applyNote').textContent,
    setClock: !$('btnSetClock').disabled,
    setClockTitle: $('btnSetClock').title,
    sdTab: $('sdBanner').textContent.trim(),
    sensing: flagOn('Sensing'),
  });
  const held = () => FINISHING.test($('applyNote').textContent);
  const offered = () => $('applyNote').textContent === '' && !$('btnSetClock').disabled;
  const statusReads = () => window.mockTransport.writes.filter((w) => w.bytes[0] === 0x72).length;
  /* Start SD logging with no stream, as far as the sensor saying it records
     audio, and past the start's own read-back. */
  const startLog = async () => {
    await until(() => !$('btnLogStart').disabled, 4000);
    $('btnLogStart').click();
    await until(() => flagOn('Recording audio') && !$('btnLogStop').disabled, 4000);
    await wait(1500);
  };
`;

/* The bench case: the push from inside the stop says sensing, and a read
   straight after says the sensor has stopped. */
const tailBench = await evaluate(`${TAIL}
  await startLog();
  const t0 = performance.now();
  const reads0 = statusReads();
  $('btnLogStop').click();
  await until(() => lines().some((l) => FINISHING.test(l)), 3000);
  const during = look();
  const ok = await until(offered, 3000);
  const ms = Math.round(performance.now() - t0);
  const after = look();
  /* The page logs that the stop has finished before it lets the controls go,
     but the log draws its lines on the next frame, so the line can reach the
     DOM a frame after the controls do: wait for it rather than race it. */
  await until(() => lines().some((l) => /has finished the stop/.test(l)), 1000);
  return { during, ok, after, ms,
    reads: statusReads() - reads0, warned: falseWarnings(),
    said: lines().filter((l) => /finish/.test(l)) };
`);
check(
  "Stop SD logging: the push from inside the stop (sensing, the log closed) logs no false warning",
  tailBench.warned.length === 0 &&
    tailBench.said.some((l) => /still finishing the stop/.test(l)),
  JSON.stringify({ warned: tailBench.warned, said: tailBench.said }),
);
check(
  "…the clock set and Apply are held with the reason until the sensor says it has stopped",
  !tailBench.during.setClock &&
    /still finishing the stop/.test(tailBench.during.setClockTitle) &&
    /still finishing the stop/.test(tailBench.during.applyNote) &&
    /still finishing the stop/.test(tailBench.during.sdTab) &&
    tailBench.during.sensing,
  JSON.stringify(tailBench.during),
);
check(
  "…and a status read straight after the stop lets them go, with no push needed",
  tailBench.ok &&
    tailBench.ms < 2000 &&
    tailBench.reads >= 1 &&
    !tailBench.after.sensing &&
    tailBench.after.setClockTitle === "" &&
    tailBench.said.some((l) => /has finished the stop/.test(l)),
  `${tailBench.ms} ms, ${tailBench.reads} status read(s) | ${tailBench.said.join(" / ")}`,
);

/* A sensor that goes on saying it is sensing when asked, and pushes nothing
   to say it has stopped: the page keeps asking. */
const tailReads = await evaluate(`${TAIL}
  await startLog();
  window.mockTransport.status.stopTail(2500, { endPush: false });
  const t0 = performance.now();
  const reads0 = statusReads();
  $('btnLogStop').click();
  await until(held, 3000);
  await wait(1500);
  const during = { ...look(), held: held(), tail: window.mockTransport.status.stopTailRunning };
  const ok = await until(offered, 4000);
  const ms = Math.round(performance.now() - t0);
  window.mockTransport.status.stopTail(0);
  return { during, ok, ms, after: look(), reads: statusReads() - reads0,
    warned: falseWarnings() };
`);
check(
  "a sensor that still says it is sensing when read keeps the controls held, and they are offered once a read says it has stopped",
  tailReads.during.held &&
    tailReads.during.tail &&
    !tailReads.during.setClock &&
    tailReads.ok &&
    tailReads.ms >= 2500 &&
    tailReads.reads >= 3 &&
    !tailReads.after.sensing &&
    tailReads.warned.length === 0,
  `offered after ${tailReads.ms} ms, ${tailReads.reads} status reads, ` +
    `${tailReads.warned.length} false warning(s)`,
);

/* Stop stream + SD logging (0x97): the push comes in the stream's tail, before
   the stop returns, and an all-off push ends the wait, as the bench sensors'
   push did 5-9 s after the stop. */
const tailBoth = await evaluate(`${TAIL}
  window.mockTransport.status.stopTail(2000, { endPush: true });
  await until(() => !$('btnSdStart').disabled, 4000);
  $('btnSdStart').click();
  await until(() => flagOn('Recording audio') && !$('btnSdStop').disabled, 4000);
  await wait(800);
  $('btnSdStop').click();
  const sawHeld = await until(held, 3000);
  const during = look();
  const ok = await until(offered, 5000);
  window.mockTransport.status.stopTail(0);
  const after = look();
  // The finished line can reach the DOM a frame after the controls (above).
  await until(() => lines().some((l) => /has finished the stop/.test(l)), 1000);
  return { sawHeld, during, ok, after, warned: falseWarnings(),
    said: lines().filter((l) => /finish/.test(l)) };
`);
check(
  "Stop stream + SD logging holds the same controls through the tail, with no false warning, and lets them go",
  tailBoth.sawHeld &&
    !tailBoth.during.setClock &&
    tailBoth.ok &&
    tailBoth.warned.length === 0 &&
    tailBoth.said.some((l) => /has finished the stop/.test(l)),
  JSON.stringify({ warned: tailBoth.warned, said: tailBoth.said }),
);

/* A stop the sensor never says has finished: the page cannot hold the
   controls for good. This page was loaded with a 4 s limit. */
const tailStuck = await evaluate(`${TAIL}
  await startLog();
  window.mockTransport.status.stopTail(Infinity);
  const t0 = performance.now();
  $('btnLogStop').click();
  await until(held, 3000);
  const during = { held: held(), setClock: !$('btnSetClock').disabled };
  const ok = await until(offered, 8000);
  const ms = Math.round(performance.now() - t0);
  window.mockTransport.status.stopTail(0);
  return { during, ok, ms, warned: falseWarnings(),
    gaveUp: lines().filter((l) => /still reports it is sensing \\d+ s after/.test(l)) };
`);
check(
  "a stop the sensor never says has finished holds the controls only until the limit, then lets them go with a warning",
  tailStuck.during.held &&
    !tailStuck.during.setClock &&
    tailStuck.ok &&
    tailStuck.ms >= 3800 &&
    tailStuck.ms < 7000 &&
    tailStuck.gaveUp.length === 1 &&
    tailStuck.warned.length === 0,
  `offered after ${tailStuck.ms} ms | ${tailStuck.gaveUp[0]?.slice(21, 120) ?? "no warning"}`,
);

/* The user button: the firmware pushes from inside that stop too, then once
   more when sensing clears. Neither is a session somebody else started. */
const tailButton = await evaluate(`${TAIL}
  await wait(300);
  window.mockTransport.audio.setLogging(true);
  await until(() => flagOn('Recording audio'), 3000);
  await wait(500);
  const mark = lines().length;
  window.mockTransport.audio.setLogging(false);
  await until(() => !flagOn('Sensing'), 3000);
  await wait(300);
  return { warned: lines().slice(mark).filter((l) =>
      /did not take effect|its own button or by another host/.test(l)),
    after: look() };
`);
check(
  "a stop from the sensor's own button logs no warning for its push from inside the stop",
  tailButton.warned.length === 0 &&
    !tailButton.after.sensing &&
    tailButton.after.setClock,
  JSON.stringify(tailButton),
);

// ===========================================================================
// The wide-range accel (LIS2DW12), configured as Consensys configures it
// (DEV-1563)
//
// A Shimmer3R configured on this page at 256 Hz held ConfigSetupByte0 0x62:
// bit 0, high-performance mode, off, so the LIS2DW12 was in a low-power mode
// that cannot pass 200 Hz and about one packet in five carried no wide-range
// reading. Consensys writes 0x71 there. `cfg0=` seeds the mock's byte 6.
// ===========================================================================
console.log("\n--- wide-range accel (LIS2DW12) ---");

const WR = `
  const lines = () => [...document.querySelectorAll('#log .log-line')].map(l => l.textContent);
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const box = () => document.querySelector('[data-sensor-key="SENSOR_D_ACCEL"]');
  const byte6 = () => {
    const cell = [...document.querySelectorAll('.hexview-byte')].find(c => c.title === 'byte 6 (0x6)');
    return cell ? parseInt(cell.textContent, 16) : null;
  };
  const note = () => {
    const n = document.getElementById('rateCoverageNote');
    return n.hidden ? '' : n.textContent;
  };
  const field = (k) => document.querySelector('#configForm .field[data-field-key="' + k + '"]');
  const setField = async (k, v) => {
    const ctl = field(k).querySelector('select, input');
    ctl.value = String(v);
    ctl.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(100);
  };
  const setInfoMemWrites = () => window.mockTransport.writes.filter(w => (w.bytes ?? w.data)[0] === 0x8c).length;
`;
const hex = (b) => "0x" + (b ?? 0).toString(16).padStart(2, "0");

await goto(`${BASE}?mock=1&rate=256&sensors=0x0010e0&cfg0=0x62`);
check(
  "connect the unit as it was found: 256 Hz, wide-range accel on, byte 6 0x62",
  (await evaluate(CONNECT)) === "connected via mock",
);

/* The library's wording of the same warning, on host-core. */
const WR_LP = CORE
  ? "wide-range accel is in a low-power mode"
  : "wide-range accelerometer is in low-power mode";
const wrFound = await evaluate(`${WR}
  return { byte6: byte6(), note: note(),
    hpm: field('wrAccelHrm.lis2dw12')?.textContent ?? null,
    hrm: !!field('wrAccelHrm'),
    warned: lines().filter(l => l.includes(${JSON.stringify(WR_LP)})).length };
`);
check(
  "bit 0 is labelled for the chip, High-Performance Mode, not the Shimmer3's High-Resolution",
  /WR Accel High-Performance Mode/.test(wrFound.hpm ?? "") &&
    /200 Hz/.test(wrFound.hpm ?? "") &&
    !wrFound.hrm,
  `${wrFound.hpm?.slice(0, 60)} | Shimmer3 field shown: ${wrFound.hrm}`,
);
check(
  "a read of 0x62 at 256 Hz is flagged on the form and in the log, with the share of packets it costs",
  wrFound.byte6 === 0x62 &&
    wrFound.note.includes(WR_LP) &&
    (CORE ? /256 Hz/ : /256\.0 Hz/).test(wrFound.note) &&
    /about 22% of packets/i.test(wrFound.note) &&
    /high-performance mode/i.test(wrFound.note) &&
    wrFound.warned === 1,
  `${hex(wrFound.byte6)} | ${wrFound.note.slice(0, 120)}`,
);

const wrDecline = await evaluate(`${WR}
  await setField('wrAccelRange', 1);
  window.mockTransport.writes.length = 0;
  window.__asked = [];
  window.confirm = (m) => { window.__asked.push(m); return !/low-power mode/.test(m); };
  document.getElementById('btnApply').click();
  await wait(600);
  const writes = setInfoMemWrites();
  const im = await window.mockClient.readInfoMemBytes();
  return { asked: window.__asked, writes, device: im[6], form: byte6(),
    said: lines().filter(l => /Apply cancelled: the wide-range accelerometer was left in low-power mode above 200 Hz/.test(l)).length };
`);
check(
  "Apply asks before writing low-power above 200 Hz, and declining writes nothing",
  wrDecline.asked.length === 1 &&
    /low-power mode/.test(wrDecline.asked[0]) &&
    /OK: switch the wide-range accelerometer to high-performance mode, as Consensys does/.test(
      wrDecline.asked[0],
    ) &&
    wrDecline.writes === 0 &&
    wrDecline.device === 0x62 &&
    wrDecline.form === 0x66 &&
    wrDecline.said === 1,
  `${wrDecline.asked.length} prompt(s), ${wrDecline.writes} SET_INFOMEM | device ${hex(wrDecline.device)}, form ${hex(wrDecline.form)}`,
);

const wrAccept = await evaluate(`${WR}
  window.__asked = [];
  window.confirm = (m) => { window.__asked.push(m); return true; };
  document.getElementById('btnApply').click();
  for (let i = 0; i < 100 && !document.getElementById('dirtyPill').hidden; i++) await wait(100);
  await wait(300);
  const im = await window.mockClient.readInfoMemBytes();
  return { asked: window.__asked, device: im[6], note: note(),
    derived: lines().filter(l => /derived .*\\(wide-range accel enabled at 256\\.0 Hz\\)/.test(l)) };
`);
check(
  "accepting switches it to Consensys's high-performance setting first, and that is what is written (0x75 at ±4 g)",
  wrAccept.asked.length === 2 &&
    /low-power mode/.test(wrAccept.asked[0]) &&
    /Write this configuration to the sensor\?/.test(wrAccept.asked[1]) &&
    /WR Accel High-Performance Mode: Disabled → Enabled/.test(
      wrAccept.asked[1],
    ) &&
    wrAccept.device === 0x75 &&
    !/wide-range/.test(wrAccept.note) &&
    wrAccept.derived.length === 1,
  `device ${hex(wrAccept.device)} | ${wrAccept.derived[0]?.slice(21) ?? "no derivation logged"}`,
);

await goto(`${BASE}?mock=1&rate=256`);
check(
  "connect at 256 Hz with the wide-range accel off (Consensys's 0x02)",
  (await evaluate(CONNECT)) === "connected via mock",
);

const wrEnable = await evaluate(`${WR}
  const before = byte6();
  box().click();
  await wait(150);
  return { before, after: byte6(), note: note(),
    said: lines().filter(l => /^.*derived /.test(l)).map(l => l.slice(l.indexOf('derived'))) };
`);
check(
  "enabling it applies Consensys's enabled default: high performance, 400 Hz at 256 Hz (0x02 → 0x71)",
  wrEnable.before === 0x02 &&
    wrEnable.after === 0x71 &&
    !/wide-range/.test(wrEnable.note) &&
    wrEnable.said.some((l) =>
      /WR Accel Rate Power-down → 400\.0Hz.*WR Accel Low-Power Mode Enabled → Disabled.*WR Accel High-Performance Mode Disabled → Enabled.*\(wide-range accel enabled at 256\.0 Hz\)/.test(
        l,
      ),
    ),
  `${hex(wrEnable.before)} → ${hex(wrEnable.after)} | ${wrEnable.said.join(" / ")}`,
);

const wrRate = await evaluate(`${WR}
  const h = document.getElementById('rateHelper');
  h.value = '512'; h.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(150);
  return { after: byte6(),
    said: lines().filter(l => /derived WR Accel Rate/.test(l)).map(l => l.slice(l.indexOf('derived'))) };
`);
check(
  "a sampling-rate change re-derives its rate and keeps high performance (512 Hz → 800 Hz, 0x81)",
  wrRate.after === 0x81 &&
    wrRate.said.some((l) =>
      (CORE
        ? /WR Accel Rate 400\.0Hz → 800\.0Hz.*\(sampling rate 512\.0 Hz\)/
        : /WR Accel Rate 400\.0Hz → 800\.0Hz \(wide-range accel enabled at 512\.0 Hz\)/
      ).test(l),
    ),
  `${hex(wrRate.after)} | ${wrRate.said.at(-1)}`,
);

/* On host-core High-Performance Mode is read-only: the library sets it by
   Low-Power Mode, as the Java driver does (DEV-1797 decision A). So the low-
   power mode is reached by turning Low-Power Mode on, which also moves the
   rate as the library moves it (the byte is held to the library's own answer
   for the same edit), and the rate's options follow it to the low-power
   mode's 200 Hz ceiling. */
const wrImage = await evaluate(`${HC_REF}${WR}
  const before = imageNow();
  if (${CORE}) await setField('wrAccelLpm', 1);
  else await setField('wrAccelHrm.lis2dw12', 0);
  const libByte6 = ${CORE} ? (await hcRef(before, (c) => c.set('wr_accel_low_power', 1)))[6] : 0x80;
  const flagged = note();
  const rate8 = [...(field('wrAccelRate.lis2dw12')?.querySelector('select')?.options ?? [])]
    .find(o => o.value === '8')?.textContent ?? null;
  window.mockTransport.writes.length = 0;
  window.__asked = [];
  window.confirm = (m) => { window.__asked.push(m); return !/low-power mode/.test(m); };
  document.getElementById('btnImWrite').click();
  await wait(600);
  return { byte6: byte6(), libByte6, flagged, rate8, asked: window.__asked.length,
    first: window.__asked[0] ?? '', writes: setInfoMemWrites() };
`);
check(
  CORE
    ? "turning Low-Power Mode on at 512 Hz is flagged, the rate's options follow it, and the raw image write asks too and writes nothing when declined"
    : "turning High-Performance Mode off at 512 Hz is flagged, and the raw image write asks too and writes nothing when declined",
  wrImage.byte6 === wrImage.libByte6 &&
    (wrImage.byte6 & 0x03) === (CORE ? 0x02 : 0x00) &&
    (!CORE || wrImage.rate8 === "200.0Hz") &&
    /low-power mode/.test(wrImage.flagged) &&
    /about 61% of packets/i.test(wrImage.flagged) &&
    wrImage.asked === 1 &&
    /continue with the image write/.test(wrImage.first) &&
    wrImage.writes === 0,
  `${hex(wrImage.byte6)} (library ${hex(wrImage.libByte6)}) | rate code 8 reads ${wrImage.rate8} | ${wrImage.asked} prompt(s), ${wrImage.writes} SET_INFOMEM`,
);

const wrDisable = await evaluate(`${WR}
  box().click();
  await wait(150);
  return { after: byte6(), note: note(),
    said: lines().filter(l => /wide-range accel disabled at 512\\.0 Hz/.test(l)).length };
`);
check(
  "disabling it parks it as Consensys does: power-down, ±2 g, low-power (0x02), and the warning goes",
  wrDisable.after === 0x02 &&
    !/wide-range/.test(wrDisable.note) &&
    wrDisable.said === 1,
  `${hex(wrDisable.after)} | ${wrDisable.note.slice(0, 80)}`,
);

// ===========================================================================
// The Configure tab on each engine (DEV-1797): on host-core it edits through
// the library's Configuration; on the web SDK it derives a Shimmer3's MPU9x50
// rate and offers the pressure part's own resolutions.
// ===========================================================================
console.log("\n--- the Configure tab, by engine ---");

/* The pressure resolution is the fitted part's: a BMP390's six settings or a
   BMP581's eight, each in that part's words. On the web SDK by the part the
   sensor names in its pressure calibration reply; on host-core by the
   library's options, which follow the part its session read. */
const pressureOptions = {};
for (const part of ["390", "581"]) {
  await goto(`${BASE}?mock=1&pressure=${part}`);
  await evaluate(CONNECT_AND_WAIT);
  pressureOptions[part] = await evaluate(`
    await new Promise(r => setTimeout(r, 600));
    const f = document.querySelector('.field[data-field-key^="pressureOversampling"] select');
    return [...(f?.options ?? [])].map(o => o.textContent);
  `);
}
check(
  "a BMP390 offers its six pressure resolutions and a BMP581 its eight, each in its own words",
  pressureOptions["390"].length === 6 &&
    pressureOptions["390"][0] === "Ultra Low" &&
    pressureOptions["581"].length === 8 &&
    pressureOptions["581"][0] === "Lowest Power" &&
    pressureOptions["581"][7] === "Highest Res",
  `390: ${pressureOptions["390"].join(", ")} | 581: ${pressureOptions["581"].join(", ")}`,
);

if (CORE) {
  await goto(`${BASE}?mock=1`);
  check(
    "connect for the library's own settings",
    (await evaluate(CONNECT_AND_WAIT)) === "connected via mock",
  );
  const hcOwn = await evaluate(`${HC_REF}
    const where = (k) => {
      const f = document.querySelector('.field[data-field-key="' + k + '"]');
      return f ? (f.closest('[data-subgroup-id]')?.dataset.subgroupId
        ?? f.closest('[data-group-body]')?.dataset.groupBody ?? '?') : null;
    };
    /* The web SDK form's fields since 0.5.47, edited through the library.
       The tab's own copies (hc.*) must not appear as well. */
    const keys = ['showErrorLedsRtc', 'showErrorLedsSd', 'lowBatteryAutoStop'];
    const placed = Object.fromEntries(keys.map(k => [k, where(k)]));
    const copies = ['hc.rtcErrorLeds', 'hc.sdErrorLeds', 'hc.lowPowerAutostop']
      .filter(k => document.querySelector('.field[data-field-key="' + k + '"]'));
    const before = imageNow();
    const ctl = document.querySelector('.field[data-field-key="lowBatteryAutoStop"] select, .field[data-field-key="lowBatteryAutoStop"] input');
    const was = ctl.type === 'checkbox' ? (ctl.checked ? 1 : 0) : Number(ctl.value);
    if (ctl.type === 'checkbox') ctl.checked = !was; else ctl.value = String(was ? 0 : 1);
    ctl.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 150));
    const after = imageNow();
    const ref = await hcRef(before, (c) => c.set('low_power_autostop', was ? 0 : 1));
    const diff = (a, b) => [...a].map((v, i) => v === b[i] ? null : i).filter(i => i !== null);
    const ppg = document.querySelector('[data-sensor-key="hc:ppg"]');
    const hpm = document.querySelector('.field[data-field-key="wrAccelHrm.lis2dw12"] select, .field[data-field-key="wrAccelHrm.lis2dw12"] input');
    return { placed, copies, moved: diff(before, after), refMoved: diff(before, ref.slice(0, after.length)),
      same: diff(after, ref.slice(0, after.length)).length === 0,
      ppg: ppg ? { card: ppg.closest('.sensor-group, [data-group]')?.querySelector('h3, h4')?.textContent ?? '',
        label: ppg.closest('label')?.textContent.trim() } : null,
      hpm: hpm ? { disabled: hpm.disabled,
        title: [...(hpm.closest('.field')?.querySelectorAll('.field-hint') ?? [])].map(h => h.textContent.trim()).pop() ?? '' } : null };
  `);
  check(
    "the error-LED and low-battery settings are in SD Logging once each, and edit the bytes the library edits",
    hcOwn.placed.showErrorLedsRtc !== null &&
      hcOwn.placed.showErrorLedsSd !== null &&
      hcOwn.placed.lowBatteryAutoStop === "sdLogging.duration" &&
      hcOwn.copies.length === 0 &&
      hcOwn.moved.length > 0 &&
      hcOwn.same,
    `${JSON.stringify(hcOwn.placed)} | copies ${hcOwn.copies.join(",") || "none"} | moved ${hcOwn.moved.join(",")}, library ${hcOwn.refMoved.join(",")}`,
  );
  check(
    "PPG, which only the library offers, has a box of its own in the sensor grid",
    hcOwn.ppg !== null && /PPG/.test(hcOwn.ppg.label),
    JSON.stringify(hcOwn.ppg),
  );
  check(
    "High-Performance Mode is read-only, set by Low-Power Mode as the Java driver sets it, and says so",
    hcOwn.hpm?.disabled === true && /Low-Power Mode/.test(hcOwn.hpm.title),
    JSON.stringify(hcOwn.hpm),
  );
} else {
  /* A Shimmer3 with the MPU9x50 (an SR48-2): its gyro/accel rate byte is
     derived from the sampling rate and the gyro, as the Java driver's
     setDefaultMpu9x50AccelGyroRate does, rather than left behind. Connected
     with the link CRC off: the CRC is not what this tests. */
  await goto(`${BASE}?mock=1&hw=3&srBoard=48-2-0`);
  check(
    "connect a Shimmer3 with the MPU9x50",
    (await evaluate(
      CONNECT.replace(`sel.value = '${CRC_MODE}';`, "sel.value = '0';"),
    )) === "connected via mock",
  );
  const mpu = await evaluate(`
    for (let i = 0; i < 100 && !document.getElementById('rateHelper'); i++)
      await new Promise(r => setTimeout(r, 100));
    const lines = () => [...document.querySelectorAll('#log .log-line')].map(l => l.textContent);
    const n = lines().length;
    const h = document.getElementById('rateHelper');
    h.value = '512'; h.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 150));
    const g = document.querySelector('[data-sensor-key="SENSOR_GYRO"]');
    const gyroWas = g.checked;
    g.checked = !g.checked; g.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 150));
    return { gyroWas, field: !!document.querySelector('.field[data-field-key="imuRate.mpu9x50"]'),
      said: lines().slice(n).filter(l => /derived MPU9x50/.test(l)).map(l => l.slice(l.indexOf('derived'))) };
  `);
  check(
    "a Shimmer3's MPU9x50 rate follows the sampling rate, and the gyro turning off parks it in low power",
    mpu.field &&
      mpu.gyroWas === true &&
      mpu.said.some((l) =>
        /MPU9x50 Gyro\/Accel Rate 5 → 14 \(gyro on, MPU accel off at 512\.0 Hz\)/.test(l),
      ) &&
      mpu.said.some((l) => /14 → 255 \(gyro off, MPU accel off at 512\.0 Hz\)/.test(l)),
    mpu.said.join(" / "),
  );
}

// ===========================================================================
console.log("\n--- console ---");
check(
  "no console errors across the whole pass",
  consoleErrors.length === 0,
  JSON.stringify(consoleErrors),
);

const failed = results.filter((r) => !r.pass);
console.log(
  `\n${results.length - failed.length}/${results.length} checks passed on the ${ENGINE} engine`,
);
if (skipped.length) {
  console.log(`${skipped.length} skipped, by design on this engine:`);
  for (const s of skipped) console.log(`  - ${s.name}\n      ${s.why}`);
}
if (failed.length)
  console.log("FAILED:", failed.map((f) => f.name).join(" | "));

/* ---------------------------------------------------------------------------
   The known-failure baseline.

   This pass carries failures that predate it and that nobody has fixed, and
   for a long time nothing looked at the exit code, so they were invisible
   unless somebody ran the pass by hand and read the output. Two bad outcomes
   from that: a regression hides among them, and the list quietly grows.

   `common/dev/verify-known-failures.json` names each one with the reason it is
   still there. The exit code is then about CHANGE rather than about the total:

   - a failing check that is NOT in the file is a regression → exit 1
   - a check in the file that now PASSES is stale → exit 1, so the file shrinks
     as things are fixed rather than rotting
   - a failing check that is in the file is reported and tolerated

   `--update-baseline` rewrites the file from this run, which is how the list
   shrinks after a fix. Read the diff before committing it: adding a name here
   is a decision to ship a known-broken check, and it needs a reason.
   --------------------------------------------------------------------------- */
const baselineFile = new URL("./verify-known-failures.json", import.meta.url);
let baseline = { known: {} };
try {
  baseline = JSON.parse(await readFile(baselineFile, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
  console.log("\n(no known-failure baseline; every failure counts as new)");
}
const known = baseline.known ?? {};

if (process.argv.includes("--update-baseline")) {
  const next = {
    _comment:
      "Checks in common/dev/verify.mjs that are known to fail, each with why. " +
      "A failure NOT listed here fails CI; a listed check that starts passing " +
      "also fails CI, so this list has to shrink as things are fixed. " +
      "Regenerate with: node common/dev/verify.mjs --update-baseline",
    known: Object.fromEntries(
      failed.map((f) => [
        f.name,
        known[f.name] ?? "TODO: say why this is still failing",
      ]),
    ),
  };
  await writeFile(baselineFile, JSON.stringify(next, null, 2) + "\n", "utf8");
  console.log(`\nBaseline updated: ${failed.length} known failure(s).`);
  ws.close();
  process.exit(0);
}

const regressions = failed.filter((f) => !(f.name in known));
/* A baseline entry counts as fixed only when the check RAN and passed. A run
   that never reached it — the pass ends early on a page error — must not read
   as "fixed" and empty the list. */
const fixed = Object.keys(known).filter((name) =>
  results.some((r) => r.name === name && r.pass),
);
const stillKnown = failed.filter((f) => f.name in known);

if (stillKnown.length) {
  console.log(`\n${stillKnown.length} known failure(s), tolerated:`);
  for (const f of stillKnown)
    console.log(`  - ${f.name}\n      ${known[f.name]}`);
}
if (regressions.length) {
  console.log(
    `\nREGRESSION — ${regressions.length} failure(s) not in the baseline:`,
  );
  for (const f of regressions) console.log(`  - ${f.name}`);
}
/* A listed check that now passes has to be reported, or the list rots — but
   failing on it is only sound in ONE fixed environment. Some of these failures
   are environment-sensitive (a transfer that runs out of time on a loaded
   machine), so a developer's laptop and CI disagree about a couple of entries,
   and a hard failure there would mean nobody could run the pass locally
   without editing the baseline first. CI sets `VERIFY_STRICT_BASELINE=1` and
   is the authority; everywhere else this is a note to act on when convenient. */
const strict = process.env.VERIFY_STRICT_BASELINE === "1";
if (fixed.length) {
  console.log(
    `
${strict ? "FIXED" : "note"} — ${fixed.length} baseline ` +
      `entr${fixed.length === 1 ? "y" : "ies"} now passing` +
      (strict
        ? ". Remove them from common/dev/verify-known-failures.json:"
        : ":"),
  );
  for (const name of fixed) console.log(`  - ${name}`);
  if (!strict) {
    console.log(
      "  (not a failure here — regenerate the baseline from a CI run, which is" +
        "   the environment it describes: node common/dev/verify.mjs --update-baseline)",
    );
  }
}

ws.close();
process.exit(regressions.length || (strict && fixed.length) ? 1 : 0);
