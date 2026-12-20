# shimmer-capture-web

Shimmer Capture: one static page that configures, streams, plots and records a single
Shimmer3R from a browser. No native app, no build step, no bundler, no `npm install` —
the browser loads what is checked in. Published to GitHub Pages at
`shimmerresearch.github.io/shimmer-capture-web/`.

## Layout

`index.html` is the whole page and sits at the repository root, so it is the site root.
`common/` is the UI library behind it — framework-free ES modules and one stylesheet,
one module per panel. `vendor/` is the vendored SDK build.

The page imports as `./common/x.js` and `./vendor/shimmer-web-sdk.esm.js`; modules in
`common/` import each other as `./x.js` and reach the SDK at `../vendor/…`. Write the
leading `./` — a bare `common/x.js` is a bare specifier and the browser goes looking
for an import map.

## The SDK is vendored, never hand-copied

`vendor/` holds a build of [`shimmer-web-sdk`](https://github.com/ShimmerResearch/shimmer-web-sdk).
Update it with the scripts, which stamp `sdk-source.json`:

```
./sync-local-sdk.ps1      # sync only
./update-local-sdk.ps1    # build the SDK first, then sync
./sync-local-sdk.ps1 -SdkRepoPath C:\wt\<ticket>-sdk   # from an SDK worktree
```

`-SdkRepoPath` defaults to `..\shimmer-web-sdk`. A relative path is taken from this
repository's root, not the current directory; an absolute path is used as given.

`C:\dev\web\sync-all-vendors.ps1` does every consumer repo in one pass and is the
better habit — the same bundle is vendored into `verisense-device-console` and
`webBLEDemos`, and they are not allowed to drift.

## The host-core engine (`?engine=core`, DEV-1602 and DEV-1647)

The page can run its links (BLE, Classic, USB-C and the mock) on shimmer-host-core's
library, its TypeScript binding over the core built as WebAssembly, instead of the
web SDK's `Shimmer3RClient` and `WiredShimmerClient`. `DEFAULT_ENGINE` in
`common/host-core/load.js` says which engine a page opened with no choice gets:
host-core, since its build was committed here, pinned by `EXPECTED_DEFAULT` in
`verify.mjs`. `?engine=sdk` runs the web SDK's engine, and the page falls back to
it, saying so, when the library won't load.
`common/host-core/client.js` is the client's
surface on the library's `ShimmerSession`, `dock-client.js` the dock client's on
its `DockSession`, and anything they cannot do throws a `HostCoreGapError` that
`window.__hostCoreGaps()` counts.

On host-core the Configure tab edits through the library's `Configuration`
(DEV-1797). `common/host-core/config-edit.js` joins the form's fields and sensor
boxes to the library's settings and sensors, keeps the page's own labels, and
names the fields that stay on the web SDK's codec and why (`NOT_ON_HOST_CORE`).
`node common/dev/config-parity.mjs <cdpPort>` makes every edit the tab offers on
eight device shapes and fails on any image that differs from the library's for
the same edit; run it after changing that join or the tab's rules.

The header's engine indicator reads `Engine:` and the running engine's own
version (DEV-1782). On host-core its tooltip adds the ABI version, read from the
library, and the commit from `vendor/host-core/source.json`. The web SDK has no
header pill of its own. The switch beside the indicator reloads the page on the
other engine.

```
./sync-host-core.ps1 -HostCorePath C:\dev\shimmer-host-core -Build
```

That fills `vendor/host-core/` from a clean checkout of a commit on
shimmer-host-core's `main`, and it is committed, as the web SDK's build is: Pages
serves it. The script refuses a checkout with uncommitted changes, a commit that
isn't on `main` on GitHub, or a copy of `dist/` it didn't build. `-Local` lets a
branch or working tree through for a trial, stamped `"published": false`, which
CI's `host-core build is from main` job refuses, so it can't land. The library's
`LICENSE` goes with the build (its binary redistribution clause).

The library has a module per product family. `load.js` imports the root, the
Shimmer3/3R family (`logandstream.js`) and the Bluetooth module's (`if820.js`) and
gives the adapters their names together as `api`. Events carry the C ABI's values:
decode them with the family's `X.of(event)` (`DeviceStatus.of`, `EventRecord.of`,
`DataRate.of`), never by reading a field the event doesn't have.

Where the engines differ by design, the library's behaviour is not a gap:

- It reads the calibration dump, status and battery inside the handshake.
- It writes a configuration as the changed pages, then reads everything back.
- It turns an ExG sensor on only on a board that has ExG.

The device's clock is not one of them: on both engines the page leaves it alone
unless its user presses "Set device clock". The library would set it in the
Bluetooth handshake and before every USB configuration write, as the Java driver
and Consensys do; the adapters turn both off (`autoClock: false`,
`setClockWithConfiguration(false)`).

`verify.mjs` runs on the engine `VERIFY_ENGINE` names (`sdk`, the default, or
`core`), never on the page's default, and stops if the page isn't on it: a page
that fell back to the web SDK must not pass as host-core. CI runs both engines,
each with the link CRC on and off.

- `?engine=core` or `?engine=sdk` (or `?engine-core`, `?engine-sdk`) picks one for
  one load. `hostCoreAvailable()` asks the server for the build with one HEAD
  request; a 404 is `HostCoreMissingError` ("no host-core here"), told apart from a
  build that fails to load. `verify.mjs` tests the missing case with a stubbed
  fetch, so it runs in CI without the build.
- `localStorage["shimmerCapture.engine"]` makes the choice standing, for a harness
  that builds its own URLs. The URL wins, then the standing choice, then
  `DEFAULT_ENGINE`, and the header always says which engine runs.
- `common/engine-meter.js` times each engine's share of the main thread the same way
  for both; the figures show under the stats strip and are logged at stop.
- `node common/dev/engine-bench.mjs` runs both engines on the same packets in Node.
- `node common/dev/engine-hil.mjs --unit Shimmer3R-XXXX` runs the page on a real unit
  over Web Bluetooth, once per engine, the chooser answered over CDP (`--mock
"rate=1024"` for the mock). The PC's Bluetooth adapter is shared with the HILs:
  claim it first.

## Verify before you push

`common/dev/verify.mjs` drives the real page in a real browser over CDP against the
`?mock=1` transport — around 290 checks. It runs in CI on every pull request and on
main, and it gates on **change**: `common/dev/verify-known-failures.json` is empty and
is meant to stay that way. A failure not in that list fails the build, and a listed
check that starts passing fails it too.

```bash
npx http-server . -p 8129 -c-1
chrome --headless=new --remote-debugging-port=9333 --user-data-dir=<scratch dir>
node common/dev/verify.mjs 9333
```

Adding a panel means adding its busy flag to the refusal-text matrix in that file, and
adding an SDK importer means adding it to `SDK_CONSUMERS`.

## Requirements to keep stated on the page

Shimmer3R, firmware ≥ v1.0.22, Chrome/Edge — Web Bluetooth for BLE, Web Serial for
Classic Bluetooth and USB, and a secure origin (`https://` or `localhost`).

## Formatting

`html-format.yml` runs prettier 3.3.3 over `**/*.html` only and auto-commits. It does
not touch `.js`, `.css` or `.md` — format those yourself, with that exact version:

```bash
npx --yes prettier@3.3.3 --write "common/**/*.{js,css,md}"
```

Do not run prettier across the whole repo from a Windows checkout: CRLF here makes
`--list-different "**/*.html"` flag files CI sees as clean.

## Lineage

This page lived in [`webBLEDemos`](https://github.com/ShimmerResearch/webBLEDemos)
until it split out, and `…/webBLEDemos/ShimmerCapture/` now redirects here. `common/`
came with it — no other demo imported it. The other demos and the Chrome extension
stayed behind, which is why `sync-local-sdk.ps1` has one vendor target here and two
there. A fix to `common/` no longer reaches anything in webBLEDemos.
