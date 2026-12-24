# Shimmer Capture

An example of configuring, streaming, plotting and recording **one** Shimmer3R
from a web browser, with no installer and no driver.

It is a worked example, not a replacement for **Consensys**, Shimmer's desktop
application — which is where configuring, streaming, recording and analysing
data across your devices belongs. This page says so on its Sensor link card,
because somebody who arrived from a search should not have to work it out. There
is no device list, no trial management, no multi-sensor synchronisation and no
analysis: one sensor, one connection, one recording at a time. What it does
show is that everything a Shimmer3R can be told over its Bluetooth or USB link
is reachable from a page you can read in an afternoon.

- Live demo: [https://shimmerresearch.github.io/shimmer-capture-web/](https://shimmerresearch.github.io/shimmer-capture-web/)

## Running and verifying it locally

No build step, no bundler, no `npm install` — the browser loads what is checked
in. It does need to be _served_, though, because Web Bluetooth and Web Serial
are refused on a `file://` page:

```bash
npx http-server . -p 8129 -c-1
```

Then open <http://localhost:8129/>. Append `?mock=1` to drive the whole page
against a scripted sensor with no hardware on the desk.

`common/dev/verify.mjs` is the verification pass — around 290 checks driving
the real page in a real browser over CDP against that mock. It runs in CI on
every pull request, and gates on _change_ rather than on the total: see
[`common/README.md`](./common/README.md) for how the known-failures baseline
works before you add to it.

```bash
npx http-server . -p 8129 -c-1
chrome --headless=new --remote-debugging-port=9333 --user-data-dir=<scratch dir>
node common/dev/verify.mjs 9333
```

The SDK is vendored in `vendor/` and updated with `./sync-local-sdk.ps1` — see
[`vendor/README.md`](./vendor/README.md). Never hand-copy it.

## Which engine runs the page

Two engines can sit under the same page. **shimmer-host-core**, Shimmer's one
implementation of the LogAndStream protocol and device model, built as
WebAssembly, is the default. Its build ships with the page in
[`vendor/host-core/`](./vendor/host-core/), under its own licence (`LICENSE`
there). The **web SDK**'s own protocol code runs with `?engine=sdk`, and the page
falls back to it if the library won't load. Either way the web SDK still supplies
the Web Bluetooth and Web Serial links and the configuration schema. The CSV
recorder is the page's own, and each engine lays out its columns (see
[The recording](#the-recording)).

- The header says which engine runs, with that engine's own version:
  `Engine: shimmer-host-core 0.1.0` or `Engine: web SDK 0.5.46`. Hover over it
  for the details. On host-core that is the library's ABI version, the commit
  it was built from (and whether it was built with uncommitted changes), when
  it was synced, and the web SDK build that supplies the links.
- The log repeats it at startup, with why that engine runs: the default, the
  address, or this browser's saved choice.
- The button beside it switches: `Switch to web SDK` or `Switch to host-core`.
  Switching reloads the page, and so closes any link, after asking.
  `?engine=sdk` and `?engine=core` choose in the URL, and so do `?engine-sdk`
  and `?engine-core`.
- Before switching to host-core the button asks the server for its build.
  Where there is none, as on a copy of the page served without `vendor/`, it
  says so and stays on the web SDK.
- Opened with `?engine=core` where there is no build, the page runs on the web
  SDK, the header reads `Engine: web SDK … · host-core not available`, and
  there is no switch. If the build is there but won't load, it reads
  `host-core failed` and the button reads `Retry host-core`. Either way the log
  says why.

## Where this came from

This page was one demo among many in
[`webBLEDemos`](https://github.com/ShimmerResearch/webBLEDemos), served from
`…/webBLEDemos/ShimmerCapture/`, which now redirects here. Its history came
with it, along with `common/` — the shared UI library that, by the time of the
split, no other demo imported. The other demos, and the Chrome extension,
stayed behind.

## The three ways to connect

| Link                  | Configure | Read / write the configuration image | Set the clock | Status flags | Calibration dump | Stream to the host | Log to the SD card | Browse / download the card | Set device names | Throughput test | Factory self-test | Clock drift | Red LED |
| --------------------- | :-------: | :----------------------------------: | :-----------: | :----------: | :--------------: | :----------------: | :----------------: | :------------------------: | :--------------: | :-------------: | :---------------: | :---------: | :-----: |
| **BLE**               |    yes    |                 yes                  |      yes      |     yes      |       yes        |        yes         |        yes         |            yes             |       yes        |       yes       |        yes        |     yes     |   yes   |
| **Classic Bluetooth** |    yes    |                 yes                  |      yes      |     yes      |       yes        |        yes         |        yes         |            yes             |       yes        |       yes       |        yes        |     yes     |   yes   |
| **USB-C**             |    yes    |                 yes                  |      yes      | battery only |        no        |      **no**\*      |      **no**\*      |          **no**\*          |       yes        |  **no**\*\*\*   |      yes\*\*      |     yes     | **no**  |

\* **The Shimmer3R's USB-C port speaks the dock protocol, not the Bluetooth
one** — the firmware routes the bytes arriving on the USB serial port to the
same parser a docked sensor talks to, which is a configuration and
file-transfer channel with no sample stream on it at all. So over USB the page
configures the sensor, sets its clock and reads and writes its configuration
image, and it closes the Stream tab off with a note saying streaming needs a
Bluetooth link. That is a property of the firmware, not a limitation of the
page.

The dock protocol is a different command set, not a subset, which is why the
last few columns differ: it has no `STATUS_RESPONSE` (it reports the battery
instead of the status bits) and no calibration-dump command, so the page greys
those controls out rather than guessing. It does have a clock write, so
setting the clock works over all three links, and it has a test command, so the
self-test runs over all three too.

\*\* **On a Shimmer3 only**, the ExG chip test reports FAIL over the dock,
because on that board the dock connection and the chip share pins, and the
firmware says so in the report itself instead of running the test. That is the
docked test, not the board — run the self-test over Bluetooth to judge a
Shimmer3's ExG expansion board. A Shimmer3R has no such limit: its ExG test
runs normally over USB-C and over the dock, so an ExG FAIL from a Shimmer3R is
a real result. The page's note beside the self-test says which applies once
the sensor has identified itself.

\*\*\* **The throughput test is Bluetooth-only**, and for the same command-set
reason: the dock protocol has no data-rate test in it, so there is nothing over USB-C for the
page to call. Which Bluetooth link it runs over is the sensor's business — a
Shimmer3R offers both, while the older RN42 Shimmer3 fleet has no BLE radio at
all — which is why the page's own wording asks for Bluetooth rather than
naming BLE.

The two Bluetooth links reach the same command set by different routes. **BLE**
uses Web Bluetooth and its own device picker. **Classic Bluetooth** uses Web
Serial against a COM port the operating system created when the sensor was
paired, so the sensor must already be paired with this host and you pick the
port rather than the device. A Shimmer3R pairs as two separate entries — one
classic, one BLE — and only the classic one answers on this path; the page says
so if you pick the wrong one.

### Connecting, disconnecting and the link pill

The connect buttons, Disconnect and the link pill beside the card's title work
the same way, and say the same words, as in the Verisense console (DEV-1520):

- **No preferred link.** The three connect buttons carry the same weight. The
  one for the link in use is marked instead: amber while it connects, green
  while connected. A button that stayed highlighted read as "connected over
  BLE" when the sensor was on Classic Bluetooth or USB.
- **The pill says the state and the link**: `disconnected`,
  `connecting via BLE…`, `connected via Classic Bluetooth`,
  `reconnecting via BLE…` (while an automatic reconnect runs, between its tries
  too). The strip at the top repeats it.
- **Cancel.** While a connect or an automatic reconnect is in progress,
  Disconnect reads **Cancel** and stops it. On Windows a BLE connect to a
  sensor that does not answer can otherwise wait forever (DEV-845). During a
  reconnect the link's button stays amber between tries, not only during one.
- **A button the browser cannot use** is greyed out, and its tooltip says why
  (no Web Bluetooth, no Web Serial, not a secure origin).
- **A toast** confirms a connect, and reports a link the sensor dropped.

The pill names the link, not the port. A web page is never told the COM port:
Web Serial gives it a USB vendor/product pair or a Bluetooth service class,
and the browser's picker keeps the port name to itself. Which sensor it is
shows in the Device card once the connect sequence has read it.

### Reconnecting automatically

**Reconnect automatically**, at the end of the Link CRC row (its tooltip says
what it does), is on by default; turning it off is remembered in this browser
(DEV-1483). With it on, a BLE or Classic Bluetooth link that the sensor drops (out of range,
switched off) is reconnected without the device or port picker, and a stream
that was running starts again:

- **No picker.** The page keeps the `BluetoothDevice` (BLE) or the serial port
  (Classic) it was given and connects to the same one again. Reopening the
  port is what brings the RFCOMM link back.
- **When.** 1 s after the drop, then after 2, 4, 8 and 15 s, and every 15 s
  after that, until it connects or you press **Cancel** on the banner, or
  Disconnect, which reads Cancel meanwhile. Each try has 30 s; on Windows a
  BLE connect to a sensor out of range can otherwise wait forever. The connect
  buttons are held meanwhile.
- **On Windows it can take longer over BLE.** Windows sometimes opens a dropped
  link again by itself and holds it. The page then waits for that link to end:
  mostly a few seconds, and close to a minute at worst on a paired sensor
  (DEV-1848, DEV-1878). A Connect soon after your own Disconnect waits in the
  same way.
- **What comes back.** The page runs its usual connect sequence, then restarts
  the stream. The firmware stops the stream when the link drops but keeps an SD
  log going, so a stream with SD logging comes back as a plain stream while the
  log is still running, and as stream and log only if the sensor says the log
  ended too (it was switched off and on). The engine's `planStreamResume`
  makes that call.
- **What doesn't.** Samples sent while the link was down are lost; the card has
  them if it was logging. A CSV recording is closed when the link drops, as
  before, and a new one needs a click, because the file picker does. A page
  reload loses the device, so there is no reconnect across one.
- **What it leaves alone.** USB, your own Disconnect, and the drops the
  Bluetooth module update causes and handles itself.

Checked against the mock (below); a real sensor walked out of range has not
been run yet. On a Shimmer3 with an RN4678 at v1.23, a Classic reconnect while
it logs can leave it ignoring Bluetooth until it is power-cycled (DEV-1384).


**The engine runs the reconnect.** On the host-core engine the tries, their
waits and the stream's resume are shimmer-host-core's `startAutoReconnect` and
`planStreamResume` (`common/host-core/reconnect.js`, DEV-1804); on
`?engine=sdk`, the web SDK's. Both keep the same timings and the same resume
rule. Both ignore a throw from the page's own handlers, and both give a try
that connects late the reason it was given up for. The page closes such a link
only after your Cancel, which it knows itself, never when another try has
already reconnected.

`common/dev/reconnect-parity.mjs` runs both loops on one fake clock over eleven
scenarios and the resume rule over 40 statuses, and CI runs it too.

### The strip at the top

Scroll the connect buttons and the Device card out of view and a slim strip
slides in at the top of the window, as in the Verisense console (DEV-1485). It
repeats what they say:

- the link, in the same colour as the pill under the buttons;
- the sensor's name and battery;
- what it is doing for this page: streaming, SD logging, recording;
- while an automatic reconnect runs, its line, with the wait before the next try.

On a phone it keeps the link, the name and a reconnect, and drops the rest.
It is for looking at only, and screen readers skip it, since it repeats the
fields above.

### Battery auto-refresh

The battery in the Device card is re-read every minute while the sensor is
connected (DEV-1512). It used to be read only at connect and on **Refresh**,
so a sensor left connected, on charge above all, showed a value that had gone
stale with nothing to say so. Hover over the reading to see when it was read.

- **The setting.** The **↻** list beside Refresh offers off, 30 s, 1 min and
  5 min. It is 1 min by default, and the choice is remembered in this browser.
  A change while connected takes effect at once, and the next read is one new
  interval later.
- **When it waits.** Nothing is read while the sensor streams or logs to its
  SD card, while another panel is using the link (a transfer, the self-test, a
  write) or while an automatic reconnect runs. Over Bluetooth a battery read
  sent mid-stream can lose its reply, and a Shimmer3 drops a sample for one
  (DEV-1297). Reads carry on once the link is free; the log says once when
  they pause.
- **What it reads.** The battery only, which over Bluetooth is one GET_VBATT.
  Refresh still reads the status flags and the clock as well. The first read
  comes one interval after connecting, because connecting has just read it.
- **The log.** A read adds a line only when the percentage or the charger state
  changes. A failed read adds a warning, and further failures add nothing
  until a read succeeds, which logs the reading. So a link that keeps failing
  is not reported every interval. Refresh's own read still warns every time.

Checked against the mock; a real sensor docked and undocked over a minute has
not been run yet.

## General

The first tab, as in the Verisense device console, and for the same reason: the
one-shot commands somebody reaches for straight after connecting come before
the tabs that are a task in themselves.

The **clock** is here rather than with the configuration because it is a device
command and not a stored setting — the real-world clock is not part of the
configuration image. Set it from this host, or read it back on its own; reading
it alone is deliberately not the Device panel's **Refresh**, which also reads
the battery and the status bytes, because three round trips to answer one
question is three chances for one of the others to put an error on screen about
something nobody asked about.

The **LEDs** are here rather than on the Test tab because nothing about them is
a test. They drive the firmware's red-LED override, which holds the lower LED
solid red on top of the sensor's own indications: a "which sensor is this one"
aid, not a health check. The firmware never clears the flag, so it stays lit
across a disconnect until it is toggled again or the sensor is power-cycled,
and the pill shows what the sensor's own status byte says rather than what this
page last asked for. Bluetooth only — the dock protocol has no LED command. The
sequence that exercises every LED _colour_ is part of the factory self-test,
which is on **Test**.

**Device commands** is the general place for the rest. **Re-inquire channel
list** asks the firmware what it is set to send and at what rate — the page
does this on connect and after an Apply, so this is for the case where
something else reconfigured the sensor meanwhile. **Reboot on next disconnect**
arms the firmware's one-shot soft reboot: it cannot reboot while the link is
up, and it skips the reboot entirely while the sensor is recording so that it
can never truncate a trial. Reach for it after writing advertising names, which
the Bluetooth module only re-reads at boot.

## Configuring

The configuration editor is generated from the SDK's description of the
Shimmer3/Shimmer3R InfoMem, so it covers the **whole LogAndStream option set**
rather than a hand-picked subset: sampling rate, every sensor's range, rate,
low-power and high-resolution mode, GSR range, expansion-board power, the
pressure sensor's oversampling, the Bluetooth baud rate, the SD-logging
start-up and duration settings, the trial and experiment identifiers, the
multi-sensor sync settings and the stored calibration blocks. Every control
carries the byte and bit it lives in, on hover. The TCXO setting is not
offered: no firmware supports it, and the sensor clears it, so Apply clears it
too.

The **Calibration** group in that form is the six 21-byte kinematic blocks the
image holds, and they are laid out the way the Calibration tab lays out the
dump: an offset vector, a sensitivity vector and a 3x3 alignment matrix, each
labelled with its unit, and a chip naming the range the image is configured for
— which is what makes the numbers mean anything, since the image holds one
block per sensor rather than one per range. Forty-two hex characters in a text
box was what the bytes are and unreadable with it.

They are editable here, and read-only on the Calibration tab when that tab
falls back to showing the image: the configuration image belongs to this form,
and two panels writing one image would silently drop whichever change lost. A
value the 21-byte format cannot hold is refused with the box named, never
clamped, and a block holding no calibration at all — every byte 0x00 or 0xFF —
shows the factory defaults the firmware would fall back to, greyed, so nobody
reads them as measurements.

Two things the page owns rather than the schema:

- **The sensor checkboxes.** The enable bitmaps are per-channel maps rather
  than scalar settings, so they get a checkbox grid instead of a spinner.
- **The ExG settings** (DEV-1651). Nobody configures an ADS1292R front end by
  typing register values, so Sensor Enables has an ECG/EMG (ExG) group with
  what Consensys's ECG/EMG tile offers: a mode (Off, ECG, EMG, ExG Test, Respiration on an SR47
  board, or Three Unipolar Inputs, DEV-1683), a gain for all four channels, a resolution (16- or 24-bit, 24 by
  default as in Consensys), and the mode's advanced settings: reference
  electrode, lead-off detection, current and threshold, and respiration
  detection frequency and phase. Picking a mode installs that mode's default
  registers, its gain included, as the Java driver does. It shows what the
  sensor holds, read from the two register banks and the ExG bits of the sensor
  bitmap, and every edit goes straight back into those bytes, so the raw banks
  in the ExG group and the block always agree, and it owns the ExG bits so two controls
  can never fight over them. Off clears the ExG bits and, on the web SDK engine, keeps the registers.
  On a Shimmer3 with an ExG board, changing the sampling rate moves both chips'
  data rate with it, as the Java driver and shimmer-host-core do.
  Apply writes the image, then the banks to the chips again, so the stream is
  calibrated at the new gain. While streaming, the plot names the ExG traces by
  mode (ECG LL-RA, LA-RA, Vx-RL, Respiration; EMG CH1 and CH2; the test chips'
  channels; ExG1 CH1, ExG1 CH2 and ExG2 CH2 for three unipolar inputs), and
  leaves out chip 2's first channel in ECG and with three unipolar inputs,
  which carries nothing there. A recording keeps the SDK's column names (`Exg1_CH1_24Bit`).
- **The sensor rules.** A Shimmer3R has more sensors than it has ADC inputs, so
  some combinations are impossible; see below.

### The Configure tab on host-core

On the host-core engine every edit in the tab goes through the library's own
configuration editor (DEV-1797), so the bytes Apply writes are the library's.
The tab looks the same on both engines: the same groups, labels, sensor boxes
and ExG panel. Underneath, these follow the library's rules, which are the Java
driver's (Consensys):

- **What moves with what.** A range, rate or sensor change can move other
  bytes, as Consensys moves them: the IMU rate after the sampling rate, the
  wide-range accel's mode, the expansion power a sensor needs, the ExG
  registers. Each such change is logged as a `derived …` line naming the
  setting, the old and new value and the edit that caused it.
- **Which sensors a board carries.** A sensor the board lacks stays in the
  grid, greyed, with the library's reason and the board's SR number. On a
  Shimmer3R an ExG board before SR47 revision 3 has no ExG or respiration, and
  the GSR+ board offers PPG (on internal ADC A1) in place of INT A2 and INT A3.
- **ExG Off** writes the registers the Java driver writes for off, rather than
  keeping the last mode's.
- **A range change** writes the calibration the sensor holds for the new range
  into the image, as Consensys does. A calibration typed into the image's
  calibration block is kept until that sensor's range changes (or, for the
  wide-range accel, until it is turned off): the library has no way to take a
  typed calibration, so the new range's comes from the sensor. Docked or on USB-C the
  sensor sends no calibration, so the new range gets the library's default.
- **High-Performance Mode** of the wide-range accel is read-only: Low-Power
  Mode sets it, as in the Java driver.
- **RTC Error LEDs, SD Error LEDs and Stop Logging On Low Battery**, in SD
  Logging, go through the library like every other setting. The web SDK engine
  has them too, since web SDK 0.5.47.
- **The pressure resolutions** are the fitted part's own, on both engines: a
  BMP390's six or a BMP581's eight.

The sampling rate, the register banks, the calibration blocks and the
multi-sensor sync settings stay on the web SDK's codec, because the library
edits them only through its own controls. On the web SDK engine the tab keeps
its own rules, and a Shimmer3 with the MPU9x50 gets its gyro/accel rate
derived from the sampling rate as the Java driver derives it.

**A range change moves the calibration block on the web SDK engine too**
(DEV-1818), by the web SDK's `applyCalibrationRules`. The firmware stores the
block a configuration write carries under the range it selects, so a block
left as it was would file the old range's calibration under the new range, in
the sensor's own calibration. The new range gets the sensor's calibration for
it from the dump the Calibration tab read from the sensor (never a file's),
else the default, and a calibration typed for the old range is replaced, as
on host-core. A range set back to the one the sensor is on gets the sensor's
own block back, docked or on USB-C too, where there is no dump to read.

### Which sensors can be enabled together

The page behaves as Consensys does: **the newest choice wins.** Tick a sensor
that conflicts with one already on and the other is unticked, with a line in the
banner and the log saying which and why. Nothing is ever refused — a box you
click ticks, and being told what else moved is friendlier than being told no.

Every message distinguishes two kinds of rule, because they mean different
things to you:

- **The firmware enforces it.** GSR, the bridge amplifier and ExG each share an
  ADC input with an internal ADC channel, and the firmware clears the loser
  itself at its next configuration write whatever the page sends. Reporting
  these is predicting the device, not overruling it.
- **Only Consensys enforces it.** GSR, the bridge amplifier and ExG are three
  different expansion boards and only one board can be fitted, so the firmware
  will accept the combination, stream it, and give you nothing usable. These
  come from the desktop driver's own conflict tables.

**Expansion-board power is derived, not left to you.** GSR, the bridge amplifier
and ExG run off the internal expansion rail, and the firmware never switches it
on for them: the bit defaults to off, is read once when sensing starts, and
appears nowhere in the firmware's own configuration correction. So a sensor can
accept your configuration, hand it straight back unchanged, and stream a
perfectly well-formed packet from an unpowered front end. The page turns the
rail on whenever something needs it and off when nothing does — except when an
internal ADC channel is enabled, where it leaves the bit alone, because that
line may be wired to something the page cannot know about. (On a Shimmer3R the
bit does not in fact power the ExG board, which comes up through its own reset
line; Consensys sets it for ExG on every platform, a Shimmer3 genuinely needs
it, and matching Consensys keeps the two tools' images identical.)

**The IMU's and the wide-range accelerometer's own rates are derived too.**
Setting the sampling rate re-derives each one's output rate, and ticking or
unticking the sensor applies the defaults Consensys applies, each with a line in
the log. On a Shimmer3R the wide-range accelerometer is a LIS2DW12, and its
**High-Performance Mode** bit (byte 6 bit 0, the Shimmer3's high-resolution bit)
alone decides between high performance and low power. No low-power mode goes
faster than 200 Hz. A sensor found at 256 Hz with that bit off missed about one
wide-range reading in five (DEV-1563). So:

- **Ticking it** turns high performance on and sets the rate for the sampling
  rate, as Consensys does: byte 6 is `0x71` at 256 Hz and ±2 g.
- **Unticking it** parks it at power-down, ±2 g, low-power: `0x02`.
- **Low-power mode above 200 Hz** is flagged above the form. Apply and the raw
  image write ask before writing it: OK switches it to high performance first,
  and Cancel writes nothing.

**A sensor this hardware does not have is greyed out**, with the board it needs
in its tooltip: GSR wants a GSR+ board, ExG an ECG/EMG board, and the bridge
amplifier an SR8 or SR49 **on a Shimmer3** — the Shimmer3R firmware has no
bridge-amplifier channel at all. The internal ADC lines only warn rather than
refuse, because the desktop driver's board lists for them are
revision-specific and name boards this page's table does not carry. A board
whose ID page is blank or unreadable is taken to carry none of them: GSR, ExG,
the bridge amplifier and the internal ADC lines are all refused, as Consensys
does. And a box that is already ticked is never
disabled, whatever the board says: a configuration read off a device can contain
anything, and you have to be able to untick it.

**An image that arrives already broken** — read from the device, or loaded from
a `.bin` — cannot be corrected by "newest wins", because nothing was newest. It
gets the same banner with a **Fix** button, which edits the form the way
Consensys would and leaves the writing to you.

**On required channels: there are none**, in the enable-bitmap sense, and it is
worth saying so rather than leaving a gap. The desktop driver declares a
required-sensor list on every sensor and populates it nowhere, so the code that
reads it never does anything. The real dependencies are the expansion rail
above; the firmware's own rule that forces an internal ADC channel on for the
skin-temperature and resistance-amplifier probes, which are derived channels
this page does not model; and the algorithm layer, which this page does not
have. Pressure and temperature are one enable bit and one checkbox, which is
the closest thing to a required pair here.

**The working document is the 384-byte image.** Every control reads and writes
those bytes directly, so the reserved bits and the regions no field on the page
models survive a read, an edit and a write untouched — which is what makes it
safe to edit one setting on a sensor configured by something else. A hex view
shows the whole image with the changed bytes highlighted, and it can be saved
to a `.bin` and loaded back, so a configuration can be captured from one sensor
and applied to another.

**Apply** shows you what it is about to write, and then the steps it will take.
The order is the firmware's, not a preference: the stored image first, then the
SD-card configuration file, then the settings that also have an
immediate-effect command (sensors, then sampling rate, then ranges, then
expansion power) and the ExG bank last, because its oversampling ratio is
derived from the sampling rate that was just set. It finishes by asking the
sensor what it now says rather than trusting what was written. **The firmware
refuses configuration commands while the sensor is sensing**, so Apply is
greyed out with that reason while a stream or a recording is running.

## Device identity, on every tab

The panel beside the Sensor link card carries what is true of the sensor
whatever tab you are on: its name, MAC, hardware, firmware, Bluetooth module,
the battery voltage, charge and charger state, which link it is on, and — over
a Bluetooth link — the decoded device status flags: docked, sensing, streaming,
logging, SD card present, SD file error, clock set, USB plugged in.

Three of those rows say more than their labels suggest.

**Name** is the sensor's own configured name, out of its configuration image,
which is the name it answers to everywhere else — in its recordings' file
names, in Consensys, on the naming tab. When that has not been read yet, or
was never set, the panel falls back to the name the link reported and says so:
`(advertising name)`. The two can differ, because a Bluetooth module only
re-reads its name at boot, so a rename that has not been followed by a
power-cycle still advertises the old one. A serial link — classic Bluetooth or
USB-C — reports no device name at all, so there the configured name is the only
one there is.

**Hardware** is the platform, the board and its SR code: `Shimmer3R GSR+
(SR48-3-0)`. The SR code comes from the board's own id page, and each part is
dropped if it is not known — a board newer than this page's name table still
shows as `Shimmer3R (SR52-1-0)`, and a sensor whose id page was never written
as `Shimmer3R`.

**Bluetooth** is what the radio module says about _itself_, which is not the
same thing as the sensor's firmware version on the row above. A Shimmer3
reports its RN module's own banner (`RN4678 v1.23`); a Shimmer3R reports the
CYW20820 in the Vela module (`CYW20820 v1.4.18.18`). It reads `not reported`
when the module has not answered the firmware's version query — which is a
real state on a sensor asked early enough, not an error.

When a Shimmer3R's module is older than the Bluetooth firmware this site
carries, the panel offers an update under the identity rows. The site carries
exactly one image, so there is nothing to choose. Over BLE it is one click:
the page sends the image to the module's own update service, waits for the
sensor to restart, reconnects without the device picker and confirms the new
version. Over Classic Bluetooth or USB-C the module's update service is out of
reach, so the panel offers to reconnect over BLE first. An update that fails
or is cancelled leaves the module on its old firmware, and the offer comes
back. `common/README.md` has the details; `firmware/if820/README.md` says how
to replace the image.

It sits there rather than on the Configure tab because two of those facts gate
work everywhere else. Whether the sensor is sensing decides both an SD download
and a name write, and the battery is the thing to check before starting a long
download. The flags are also the only way to learn that the sensor was started
from its own button, or that its firmware could not open its SD file; the page
says so in the log when it sees them.

## The clock

On the **General** tab. The sensor keeps its clock in **UTC**, which is what
desktop Consensys and the dock software write, so setting it from this host
writes a plain epoch and both the sensor's clock and the host's are shown in
this host's local time — they should read the same.

It reads and writes over **every** link, USB-C included. There is no dock
equivalent of the Bluetooth GET_RWC command, but the dock protocol has a
read-only `CURR_LOCAL_TIME` property that answers with the same eight bytes in
the same unit, so the two paths are interchangeable — `common/device-clock.js`
picks whichever the current link has. The page reads it when it connects, over
USB-C as over Bluetooth. (An earlier version of this page said
the clock could be set but not read back over USB. That was true of the page,
not of the link: it tested for the Bluetooth method and gave up, while the
capability it gated the button on already counted the dock property. So the
button was enabled and always refused.)

(An earlier version of this page wrote and displayed the clock as local civil
time, a convention belonging to the Verisense console. It made a sensor set by
Consensys read a whole time-zone offset adrift, and a sensor set here read
adrift in Consensys.) The **Test** tab measures how far the sensor's clock
drifts from this host's over time.

**Set device clock from host waits for the end of a session.** It is held
back, with the reason beside it, while the sensor streams or logs to its SD
card. Released firmware up to v1.01.027 applies a set at once, and on a
Shimmer3R the sample stamps _are_ that clock, so a set mid-session steps every
stamp after it. Newer firmware accepts the set but holds it until streaming and
logging have both stopped, and reads back the old clock until then, which would
look like a set that failed. The two cannot be told apart by version yet, so
the page waits for the stop on every firmware. Set the clock before a session
starts. If the sensor was logging without the page knowing (started from its
button, or before the page connected), the status read after the set finds
it, and the page says the set may be waiting for the stop instead of saying it
was set.

## Calibration

Its own tab, because calibration is per-sensor and per-range rather than a
device setting, and because reading nine numbers off a hex dump is not a way to
check whether a sensor is calibrated.

Each sensor gets a card: an offset per axis, a sensitivity per axis in that
sensor's own units, and a 3x3 alignment matrix, with the range the values apply
to and the date they were written. Sensitivity is three numbers rather than a
matrix because that is what the 21-byte block holds — a 3x3 grid would offer
six cells that cannot be saved. Alignment entries are signed bytes scaled by a
hundredth, so they are bounded, and a value the format cannot hold is refused
rather than quietly clamped on the way out.

A sensor the hardware does not have is not offered: a Shimmer3 has neither the
high-g accelerometer nor the second magnetometer a Shimmer3R carries. Where the
sensor never said what hardware it is, the panel takes the hardware identity
from the dump's own version header rather than from the page's default, so it
cannot invite edits to sensors that may not exist.

Three states are worth telling apart, and the panel does: values written for
this particular device, values that are still the factory seed, and no record
at all. The last is not zero — an unwritten block reads back as all ones or all
zeros, and showing that as a calibration of zero would be a lie about a sensor
that has never been calibrated. A per-sensor restore puts the factory seed back
for the selected range.

A fourth state exists on a Shimmer3's low-noise accelerometer (DEV-1528).
Firmware before February 2025 seeded it with offset 2253 and sensitivity 92,
the KXTC9-2050's 3.3 V figures, but every Shimmer3 runs the part at 3.0 V, so
those numbers read about 17 % high. The card marks the record **pre-2025
default** and says so in the SDK's own words. It still shows the values as
stored, and the stream still uses them, because a sensor's output should not
change under someone partway through using it. Recalibrating corrects it. The
log says the same once per connection, and the stream's calibration summary
marks the group.

The calibration is read **as part of the connect handshake**, along with the
configuration image, so the tab is populated before anybody opens it — a page
that showed a sensor's settings without showing what it is calibrated to had
told half the story, and the tab otherwise sat empty until somebody thought to
press Read. It goes last in the handshake, because it needs the generation and
the configured ranges the earlier reads establish, and it is tolerated rather
than required: an older firmware NACKs the command, and a tab that could not
be filled is not a connection that failed.

Every card carries its date line whenever anything has been read, saying "no
date" where there is none. A line that appeared on three sensors and not on the
others read as those three being the only ones with a calibration date, when
what it meant was that the rest have no calibration at all — a different fact,
and one the pill beside each title already makes.

The dump read on connect is also handed to the streaming conversion, so a
stream started afterwards reports this sensor's own numbers rather than its
part's factory seed — see **Streaming**.

Reads, writes and the raw dump's save and load all work over a Bluetooth link.
The dock protocol has no calibration-dump command, so the controls are greyed
out over USB. One ordering the firmware imposes and the tab says out loud:
writing a configuration image regenerates the dump from the configuration
bytes, so a calibration must be written **after** a configuration, never
before.

## Streaming, plotting and recording

Start a stream on its own, an SD log on its own, or both together. The plot
draws one panel per sensor group from the channels the sensor is actually
sending, in raw or calibrated units, over a 5, 10 or 30 second window, and can
be paused or cleared without interrupting the stream. **Clear plots** drops
what is on screen and keeps going, which is how you get a clean view of what
happens next; it leaves the recording alone, and it leaves the time axis
counting from the stream's first sample, so the plot and the CSV never
disagree about when something happened. Alongside it a statistics strip
reads the achieved rate, the configured rate, packet loss — measured against
gaps in the _device_ clock, not host arrival times, so host Bluetooth buffering
cannot invent losses — the link CRC's verdict, throughput, frame count and
elapsed time.

Each engine supplies the strip's figures with the same rules:

- **On the web SDK** they come from its `StreamStatsTracker`.
- **On host-core** they come from the library's `StreamFigures`, with two
  additions:

  - **Received** is the library's share of the device's packets that arrived.
    The web SDK has no such figure, and the cell reads `–` there.
  - **CRC** counts the packets the library dropped for failing the link CRC.
    It drops them before the page sees them.

  The rate and throughput are the library's window figures (`deviceRateHz`,
  `throughputBps`), with the tracker's rules: a two-second window, and the
  rate taken over the samples' span on the sensor's clock.

### SD logging, with or without a stream

On a Shimmer3R over Bluetooth, the stream and the sensor's SD log have
controls of their own:

- **Start stream** and **Stop stream** run the stream alone. Stop stream
  leaves a log running, and its tooltip says so while one is.
- **Start SD logging** and **Stop SD logging** run the log alone, with no
  stream or added to the one running. A log started this way goes on after the
  page disconnects, until Stop SD logging, the sensor's button, the dock or the
  configured duration ends it, and the page says so while it runs without a
  stream.
- **Start stream + SD logging** and **Stop stream + SD logging** do both at
  once.

The SD logging controls follow the sensor's own status, so a log started from
its button, by another host or before the page connected shows, and can be
stopped. The firmware will not start a log while the sensor is docked or on USB
power, without a card, with an SD file error, or with logging turned off in its
configuration. Both log starts are disabled while the sensor's last status or
configuration says so, with the reason under them. Released firmware still
acknowledges such a start and does nothing, so after a log-only start the page
reads the status back. Firmware that refuses the start says so, and the page
shows why.

### Every channel, in its own units

**Calibrated means calibrated, for all of them.** Battery, the external and
internal ADC lines, PPG and the bridge amplifier read in millivolts; GSR in
microsiemens, with its resistance in kΩ and the resistor it used alongside;
pressure in kilopascals and temperature in degrees Celsius; ExG in millivolts;
and the six inertial groups in m/(s^2), deg/s and local flux. Until now
nineteen of the thirty-eight channels a sensor can send reached the plot as bare
ADC counts while the selector said "Calibrated", because only the inertial
groups and GSR had a conversion.

Only the inertial sensors carry calibration **on the device**; everything else
is a fixed conversion the host has to know, which is why this was worth doing
once and properly. Pressure sits between the two: nothing per-device is stored,
but the part's own factory trim has to be fetched, so the page reads it on
connect over Bluetooth. Firmware that does not serve that command leaves
pressure and temperature raw-only, and the log says so rather than inventing a
number.

The inertial values use **this sensor's own calibration**, from the dump read on
connect, falling back to its part's factory seed where the dump has nothing for
the configured range. Which of the two is in force appears in the log at stream
start, because the difference is a percent or so and invisible otherwise.

Each quantity gets its own plot panel and its own axis label — battery,
pressure, temperature, the ADC lines and the bridge amplifier used to share one
axis with everything unrecognised, which stops working the moment they are
millivolts, kilopascals and degrees Celsius at the same time.

### One y-axis, or one for each trace

A panel with more than one trace has a small icon at its top right, and its
tooltip says what a click does. **Show each signal on its own y-axis** splits
the panel into a lane per trace, stacked in legend order, each autoscaled on
an axis of its own, so a small signal is not a flat line beside a large one;
the panel grows a lane at a time. **Show all signals on one shared y-axis**
puts them back. A trace hidden from the legend leaves the autoscale, and its
lane. The choice is remembered per panel in this browser (DEV-1669). The
Verisense Device Console's plots have the same toggle.

### The time axis

The x axis reads the **local time of day**. Two things can anchor it:

- **The sensor's own real-world clock**, which is exact on a Shimmer3R: its
  packet timestamp is the low 24 bits of the very counter its clock is kept in,
  so one reading pins every later sample to the tick. On a Shimmer3 the counter
  cannot be set and the clock is that counter plus an offset the firmware keeps
  to itself, so the anchor is estimated from the request's round trip and the
  log says by how much.
- **This host's clock**, if the sensor's is unset or its firmware has no clock
  command. That is what Consensys does for every device, and it means the times
  carry your computer's clock error rather than the sensor's.

Switch the **Time axis** control to _Elapsed_ for seconds since the stream
started. Either way the counter is unwrapped first, so the axis no longer jumps
back to zero every 512 seconds — and a duplicated packet no longer adds 512
seconds permanently, which the desktop driver's own rule does.

The page does not set the sensor's clock mid-session (see [The clock](#the-clock)).
On released firmware up to v1.01.027 a set would step the counter the samples
are timed by, so any clock set re-reads the anchor rather than carrying a stale
one.

### The recording

Recording writes a CSV named `<family>_<last 4 of MAC>_<yyyymmdd_hhmmss>.csv`,
where the family is the one the sensor reports: `Shimmer3R` or `Shimmer3`, or
`Shimmer` when it doesn't say. The self-test report, the clock-drift export and
the calibration dump start their names the same way. Before DEV-1780 every one
of these files was named `Shimmer3R_…`, a Shimmer3's included.
Its columns are derived from the first frame that arrives, so they are the
channels the sensor is sending rather than the ones the page expected, and rows
stream straight to the file you pick instead of being held in memory — a long
session is not lost if the tab closes. If the link drops mid-recording the file
is closed properly and what was captured is kept.

Every channel appears twice, `_RAW` and `_CAL`, with the unit in the second row
— `mV`, `uS`, `kOhms`, `kPa`, `Degrees Celsius`, `m/(s^2)`, `deg/s`,
`local_flux`, and `no_units` for a raw column, which are the words Consensys
writes so one script can read either tool's files. Alongside them:
`HostTime_ms` when each frame reached this computer, `TIMESTAMP` as the raw
counter in ticks, `TIMESTAMP_CAL` as the device's own clock in milliseconds
(unwrapped), and `Timestamp_Unix_CAL` as wall-clock milliseconds whenever the
axis has an anchor.

**On the host-core engine the library writes the file's lines.** It uses its
`recordingLayout`, `recordingHeader` and `recordingRow`, over each sample's
values (`common/host-core/recording.js`). The file matches the web SDK engine's
in header, units and values:

- **Columns in packet order.** The `_RAW` columns, and the calibrated ADC and
  ExG columns, are in the order the sensor sends them. The page gives the
  library the inquiry's channel IDs, which set that order.
- **`GSR_RAW`.** The column holds the GSR counts.

`common/dev/recording-parity.mjs` holds the two engines' files to each other.
It runs eleven stream shapes, each with the link CRC off and on, and CI runs it
too. Before DEV-1803 the host-core engine's file put its calibrated columns in
another order, and named a Shimmer3R's PPG channel `INT_EXP_ADC_A1`.

### Button and TTL events

A Shimmer3R whose firmware has the **event channel** records the user button's
presses and releases, and the TTL input's edges, each with its own time: in an
event file beside every SD data file, and live to a host that asks. No firmware
release has it yet, and the builds that do report the version of the release
before them, so the page asks the sensor when it connects (a `SET_FEATURE`
opt-out that only such firmware acknowledges).

Where it does, three things change:

- **Configure** shows configuration byte 232 in two places.
  - **Sensor Enables** gains an **Event markers** tile: **Button presses**
    and **TTL input**. They are recorded as time-stamped events beside the
    data file, not sampled, so they add no columns and do not change the rate.
    On an SR48-6-0 board both are disabled: its button is used for dock
    detection and it has no TTL input.
  - **SD Logging → Start-up** holds how a log starts: **Button Starts and
    Stops Logging** (as before, no, a single press or a double press), **Start
    Logging On Button Press** and **What Else Starts Logging** (a host command,
    an undock, or nothing). It opens with what the sensor will do, in words,
    worked out by the firmware's own rules.
  - **The two depend on each other.** With **Button presses** recorded, a
    single press cannot start or stop logging, so that a marker can never stop
    a recording, and as before has no setting that records. Those two choices
    stay in the list, disabled. Ticking **Button presses** moves the button to
    the nearest choice that can go with it and says so in the log.
  - **A setting the sensor does not read is greyed out:** What Else Starts
    Logging while the button is as before, and Start Logging On Button Press
    while it is not, since the sensor then holds it at the nearest equivalent.
  - Apply makes the checks the firmware makes on the byte, so what is written
    is what reads back.
- **Stream & record** gains a **Button and TTL events** card. The page opts in
  for the connection, so records arrive whether or not the sensor is streaming
  or logging: the inputs' state at the opt-in first, then every edge. Each is
  listed with its time and sequence number, and while streaming it is also
  marked on the plot - orange for the button, blue for the TTL input - placed
  by the sensor's own clock, so it lines up with the samples. A gap in the
  sequence numbers is records the link had no room for; the event file still
  has them. **Read status** asks the sensor what it is recording and whether
  anything was lost.
- **Open event file…** decodes an event file copied off the card
  (`events/<experiment>/<session>/<NNN>`, the partner of the data file with the
  same path under `data/`): its header in words and every record in the table.
  **Save as CSV** writes what the table holds.
- **SD card** lists the event files with the data files: each under the
  session it belongs to, and one whose data files are gone on a row of its
  own. A **Mirror SD card structure** download takes them with their session
  (see [The SD card](#the-sd-card)).

Over USB the dock protocol cannot ask, so the group and the live records are
Bluetooth-only; an event file opens from any link.

### Audio recording

A Shimmer3R whose firmware records audio can record from its microphone while
it logs to SD, into `audio/` beside each data file: `<NNN>.WAV`, the raw 16 kHz
audio, and `<NNN>.AFP`, its fingerprint (landmark hashes, which store no
sound). No firmware release has it yet, and the builds that do report the
release they were cut from, v1.01.025. So the page sends nothing to older
firmware, and asks the rest when it connects with the audio status command,
which firmware without audio leaves unanswered: a second's wait on such a
sensor, once per connection.

Where it does, four things change:

- **Configure → Sensor Enables** gains a **Microphone** tile, configuration
  byte 233: **Audio fingerprint** (landmark hashes, no sound stored) and **Raw
  audio** (records speech). Every combination of the two is one of the
  firmware's four modes. The tile says what the chosen combination keeps, and
  that it is recorded only while logging to SD, into `audio/`, never into the
  stream or the data file. Raw audio records speech, so **Apply asks for that
  on its own** before the usual prompt, and writes nothing if you decline. It
  does not ask again for the mode the sensor already has.

  A third box, **Sound level** (byte 233 bit 4), is a channel in the data
  instead: the A-weighted level of the most recent 128 ms of audio, streamed
  and logged, plotted, and a `SOUND_LEVEL` column in the CSV, with any
  combination of the other two or none. It is **nominal** dB(A): the firmware
  adds the microphone's datasheet sensitivity, and no unit has been checked
  against a calibrated sound level meter. The sensor sends no level for its
  first quarter-second or so, while capture settles, and the page shows that
  as a gap (`NaN` in the CSV), never as -327.68 dB. A value describes the 128
  ms that ended up to 128 ms before its sample's timestamp, later still (up to
  about 0.2 s) while an SD card is slow. No command says whether a sensor has
  the channel; firmware without it clears the bit when it takes the
  configuration, so the image Apply reads back answers, and the tile says so.

- **General** gains an **Audio recording** card: what the configuration
  records, whether the sensor is recording now, and **Read audio status**, the
  recorder's own account: its state, the session's first fault, seconds
  recorded, silence written after an overrun, write errors and fingerprint
  chunks. The card is hidden for any other sensor.
- The **Device** flags gain **Recording audio** and **Audio fault**. The sensor
  pushes its status whenever either changes, so they follow a recording without
  polling. **Stop stream + SD logging** turns Recording audio off itself, marked
  as the page's own belief, in case the sensor's push is lost. A fault stays
  shown until the next session starts.
- A recording needs a log, and the sensor won't start one while it is docked or
  on USB power, without a card, with an SD file error, or with logging turned
  off in its configuration. It still accepts **Start stream + SD logging** then
  and only streams, so the log starts are disabled while the sensor's last
  status or configuration says so, with the reason under them (see
  [SD logging, with or without a stream](#sd-logging-with-or-without-a-stream)).
  **Stop SD logging** turns Recording audio off as Stop stream + SD logging
  does.
- **SD card** lists the audio files with the data files, each under its
  session, and a **Mirror SD card structure** download takes them with it (see
  [The SD card](#the-sd-card)).

Over USB the dock protocol cannot ask, so the group and the card are
Bluetooth-only.

## The event log

A drawer docked to the bottom of the viewport carries every command, reply and
status message, filterable by text and severity, and downloadable — which is
the first thing to attach to a support request.

Collapsed it is a single bar showing the newest line, with a badge counting the
errors and warnings you have not seen — anything that arrived while the drawer
was closed, or while it was open but scrolled back through history. Opening it,
or scrolling back to the newest line, clears the badge.
Expanded it keeps the full page width, and whether it is open is remembered per
browser. The page reserves the space it occupies in either state, so it never
covers what is underneath it.

**Copy** puts the whole log on the clipboard — every line, not just the ones
the filter is showing, which is the same text **Download** saves. It reports
what happened either way: the clipboard API is refused outside a secure context
and on an unfocused document, and a log is exactly what somebody wants to copy
when something has gone wrong, so a copy that silently did nothing would be the
worst possible failure.

**Log raw TX/RX bytes** adds the bytes themselves, in both directions, on any
of the three links — the diagnostic to reach for when a sensor answers
something unexpected, or answers nothing. It is off until asked, and it leaves
out the streaming data packets unless you tick the second box, because a sensor
at 1024 Hz sends one every millisecond. Either way it is capped at 100 lines a
second, with one line saying what was held back. The severity filter's
**TX / RX** option shows exactly these lines; if the two controls are set so
that nothing can appear, the drawer says which one to change.

## The SD card

Browses the sensor's card and pulls logged sessions off it. Sizes and free
space come from the card itself; pick whole sessions or individual files.

Files can be written either as the card lays them out or into the folder
structure Consensys imports, which is the default — the layout matters, because
Consensys will not find a session filed the other way. That structure is

    <destination>/<import date and time>/<MAC id>/data/<trial>/<session>/<file>

and the second level is the sensor's **MAC address**, twelve lowercase hex
digits, not its name: a name folder produces a tree the Consensys importer
walks straight past, so the download looks complete and cannot be imported.
The panel shows the path it is about to write before it writes anything, with
the real MAC in it, and says so plainly if the address could not be read.

The destination folder is remembered between visits, so a long download does
not start with a file dialog every time. A browser can never preselect an
absolute path, so the first download of a session asks once.

A transfer shows its throughput and an estimate of the time left, and can be
aborted. Aborting keeps what has already been written and the folder it went
into, so pressing Download again resumes rather than starting a second copy
alongside the first. A file can optionally be deleted from the card once its
download has been verified — only verified files, and it says how many before
it does it.

On firmware with the event channel (see
[Button and TTL events](#button-and-ttl-events)) the card also has an
`events/` folder beside `data/`, with an event file per data file at the same
path. The tree shows each under its session. A session whose data files are
gone, but whose event files are not, gets a row of its own. A **Mirror SD card
structure** download takes a session's event files with it, into
`<destination>/events/…`, and deletes them after it when asked. The **Consensys
Backup** layout leaves them on the card and says so, because Consensys'
importer would read an `events/` folder anywhere in that tree as data.

Firmware that records audio (see [Audio recording](#audio-recording)) writes
an `audio/` folder beside `data/` in the same way, with a `.WAV` and an `.AFP`
per data file, and the tab treats it exactly as it treats `events/`.

This needs a Bluetooth link and **firmware v1.01.011 or later**. Earlier
firmware either has no SD file-transfer commands at all or, on v1.01.009 and
v1.01.010, has them and corrupts every 512-byte block in transit, so the tab
refuses to start rather than hand back a file that looks fine and is not.

## Device names

Reads and writes the record in the sensor's EEPROM that decides the names it
advertises over Classic Bluetooth and BLE, and presents over USB, so a sensor
can carry a customer's branding instead of the Shimmer defaults.

Type one Classic-Bluetooth name and the BLE and USB product names follow it
unless you set them yourself; the USB manufacturer string is used verbatim by
the descriptor and is never derived. The name lengths a sensor can carry differ
by hardware and by field, and the editor holds you to them rather than letting
the firmware truncate a name on air — where a sensor will not say what hardware
it is, it applies the shorter limit rather than assuming the roomier one.

A write is CRC-protected, read back and compared, and shows what is changing
before it goes. **A new name only takes effect after the sensor restarts.** Over
a Bluetooth link the tab can arm the restart and trigger it by disconnecting;
over the dock it walks you through a power-cycle, because the dock protocol has
no restart command. "Restore stock defaults" returns the sensor to its factory
names.

Works over all three links: the record lives in the same place and is reached
the same way whether the sensor is on a radio or in a dock.

## Test

Three things that take the sensor's link exclusively for a while. (The red LED
used to be here too; it is on **General** now, because nothing about it is a
test.) A page opened with `?factory=1` has a fourth, the SR number, described
at the end of this section.

**Throughput** free-runs the firmware's data-rate test for five seconds and
counts what arrives, which is the only honest way to know a link's throughput:
BLE negotiates its connection interval with the host's own Bluetooth stack, so
two hosts and the same sensor can differ severalfold. It is named for what it
measures rather than for a link, but on this sensor only the Bluetooth ones can
run it — the dock command set has no data-rate test at all. It is refused
while the sensor is sensing or a transfer is running, because it saturates the
link on purpose. The figure lands in the
SD card tab's stats and drives its download estimates, so measuring once after
connecting makes those estimates worth reading.

It used to sit beside the connect buttons. It is here now because it is a test
that holds the link, which is what everything else on this tab does, and it
shares their gating.

**The factory self-test** is the same suite the firmware runs on the
production line, and it prints the same report: pick one of its four suites
(everything, LEDs only, chips only, or the LED operating states), press Run,
and the report appears line by line as the sensor prints it, with PASS, FAIL
and WARNING picked out. When it finishes, the parsed verdict appears above it
— including the failing test names decoded from the report's own fail mask —
and the report can be copied, saved as text, or saved as a CSV row.

Two things are worth knowing before pressing Run. The sensor stops everything
else while it runs, and answers no other command until the report ends, so the
rest of the page is refused with that reason meanwhile — up to about a minute
for the LED-state walk-through. And **the firmware has no way to be
interrupted**: Cancel stops this page listening, but the sensor keeps printing
to its own end, so the page stays busy until then and says so. Disconnecting
is the only way out early. The LED suites are meant to be watched — each line
names the LED that should be lit at that moment.

**Give up after** is how long the page waits for the report's end before it
stops listening, as Cancel does; it can't be set below the suite's own running
time. The firmware refuses a self-test while the sensor is sensing (and, with
SD sync on, refuses it with nearly every other command). If the page didn't
know, say for a log just started from the sensor's button, the page says the
sensor refused the test rather than showing an empty report. Both engines
treat the give-up time and a refusal the same way.

Over the USB-C/dock link the test runs through the dock protocol's own test
command. On a Shimmer3 one line comes out differently there: the ExG chip test
reports FAIL from the dock, because on that board the dock connection and the
chip share pins. That is the docked test, not the board. A Shimmer3R runs the
ExG test normally over USB-C and over the dock, so there a FAIL is real.

**The clock-drift monitor** samples the sensor's real-world clock against this
host's on an interval and least-squares fits the slope in ppm, with a plot, a
seconds-per-day readout, and CSV export carrying the fit and its metadata. The
sensor's clock is driven by its 32 kHz crystal, so the crystal's error shows up
here directly — the absolute figure the self-test's own crystal check cannot
give, because that one measures the 32 kHz crystal against the 16 MHz one and
reports only the difference. A wired link is the better one for this: its round
trips jitter less than Bluetooth. Expect a usable figure within an hour or two.
If this host's clock is stepped (by NTP, or by a daylight-saving change) the
fit rebaselines itself rather than fitting across the discontinuity, and a
sensor whose clock was set on a whole-quarter-hour offset — by a tool using a
different convention — is recognised as such and reported, rather than shown
as an hour of error. A clock that is genuinely wrong still shows as wrong.

First measurements on hardware, docked: a stock Shimmer3R read about −9 ppm,
and a unit reworked to 22 pF crystal load capacitors about −98 ppm. Docked
sensors read a few ppm low from charge self-heating, so a battery run at room
temperature gives the comparable figure.

### SR number (factory only)

Open the page with **`?factory=1`** and the Test tab gains a fourth card that
programs the sensor's SR number: the board, revision and special revision
printed on the board, such as `SR47-8-1`. The firmware decides the sensor's
hardware from it — which sensors are fitted, which pressure chip, whether ExG
is there — so a wrong one changes how the sensor behaves, and a misprogrammed
GSR+ has been left stuck at boot by one (DEV-629). That is why the public page
does not show the card. The flag is the counterpart of Consensys's internal
build, and it guards against accidents, not against someone who means to do it.
(DEV-1493)

- **What it writes** is what Consensys's factory build writes from Manage
  Devices → _Program Exp. Board ID_: the whole 16-byte identity page,
  `[SR, revision, special revision, 0xFF × 13]`. It works over every link here,
  not just the dock: SET_DAUGHTER_CARD_ID (0x64) over BLE and Classic
  Bluetooth, and the dock protocol's WRITE of `CARD_ID` over USB-C. The page
  then reads it back. A number that does not read back as written is reported
  as a failure, because the firmware acknowledges an out-of-range write without
  writing anything.
- **The board list** names each board with its SR number, as Consensys's does:
  `ECG/EMG/Resp (SR47)`. A Shimmer3R is offered its five boards (SR31, SR38,
  SR47, SR48, SR49), and a Shimmer3 its sensor boards, with the docks and the
  Span left out. Changing the board id, not just the revision, is called out
  before the write.
- **The SR number box goes with the list.** It always shows the number that
  will be written. Choosing a board fills it with that board's number, read-only.
  _Other SR number…_ makes it editable, keeps the number already there and
  focuses it, for a board id the list does not have; the page warns that the
  firmware will not recognise its sensors. A number typed there that the list
  has selects that board once you leave the box, but not while you type, so 140
  is not cut off at 14.
- **The last number programmed is remembered** on this computer (in the
  browser's local storage) and preselected for the next sensor, so a
  production run of one board picks it once. With nothing remembered, the form
  starts from the number the sensor reports.
- **Restart afterwards.** The firmware chooses its sensors when it starts, so
  the sensor still runs as its old board until it restarts. Over Bluetooth,
  _Restart now_ arms the firmware's one-shot restart-on-disconnect and drops the
  link, as the device-naming tab does. Over USB-C, power-cycle it by hand.

## Requirements

- A **Shimmer3R**. Firmware v1.0.22 or later for BLE streaming; the
  configuration and calibration paths need firmware that serves the InfoMem
  commands. Calibrated pressure and temperature need firmware that serves
  `GET_PRESSURE_CALIBRATION_COEFFICIENTS`; without it those two channels stream
  raw-only and the log says so.
- A **Chromium browser** — Chrome or Edge. BLE needs Web Bluetooth; classic
  Bluetooth and USB-C need Web Serial. Neither is available in iOS browsers,
  and Android has Web Serial for paired Bluetooth ports only.
- A **secure origin**: `https://` or `localhost`. Opening the file directly
  from disk will not do — the browser refuses both APIs on a `file://` page.
- Streaming a CSV straight to disk uses the File System Access API. Without it
  the page buffers the recording in memory and downloads it when you stop.

## `?mock=1` — developing without a sensor

Append `?mock=1` to the URL and a **Connect (mock)** button appears, which
connects the page to a scripted Shimmer3R that answers on a loopback link. It
is a development aid, not a firmware simulator: it answers the commands this
page sends with plausible values and correct framing, and emits synthetic sine
data at the configured rate. It models a small synthetic card, but not timing, power or
error paths, and it deliberately does not implement every command — a refused
one is a useful thing to be able to see.

| Parameter          | Effect                                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `?mock=1`          | Framed replies, one per notification — how BLE behaves.                                                                                                                                                                            |
| `&framed=0`        | Replies dribbled three bytes at a time — how a Classic-Bluetooth or USB byte stream behaves, and what re-framing is for.                                                                                                           |
| `&link=usb`        | Run the mock as the USB-C link, unframed: the page takes it as a USB connection, and its client has no channel inquiry, as neither dock client has. Its commands are still the Bluetooth ones: it tests the page, not the dock.    |
| `&rate=<Hz>`       | Sampling rate, default 51.2.                                                                                                                                                                                                       |
| `&sdKBps=`         | Throttle the synthetic card's transfer rate, so progress and abort have something to act on.                                                                                                                                       |
| `&fw=`             | Report a different firmware version, to see the SD tab refuse an unsupported one.                                                                                                                                                  |
| `&hw=none`         | Refuse to say what hardware it is, to see the conservative name limits apply.                                                                                                                                                      |
| `&testMs=`         | Shorten the self-test's per-LED dwell (2000 ms on real hardware, so a full LED test really is 18 seconds).                                                                                                                         |
| `&testFail=1`      | A failing self-test: a FAIL line, a line long enough for the firmware to truncate, and the fail mask that goes with it.                                                                                                            |
| `&ppm=`            | Run the mock sensor's clock at this error, so the drift monitor has a slope to find.                                                                                                                                               |
| `&clockBase=local` | Start the sensor's clock on this host's civil time rather than UTC — what a sensor set by a tool using the other convention looks like.                                                                                            |
| `&srBoard=`        | The board's SR identity, as `id-rev-special` (default `48-3-0`, a GSR+). `none` fills the id page with 0xFF, an erased chip; `0-0-0` leaves it all zeroes, a page never written. Both read as no board.                            |
| `&btVersion=`      | What the Bluetooth module replied. Defaults to a CYW20820 line, or an RN4678 banner with `&hw=3`. Empty models a module that never answered.                                                                                       |
| `&sensors=`        | Preload the enabled-sensor bitmap, `0x0422E6` or decimal — how a calibrated multi-channel stream, or an image that already breaks a sensor rule, is reachable from a URL.                                                          |
| `&pressure=`       | Which pressure part the mock claims: `390`, `581`, `180`, or `nack` / `silent` for the two ways real firmware fails to serve the coefficients.                                                                                     |
| `&cfg0=`           | Preload byte 6, the wide-range accel's rate, range and mode bits, `0x62` or decimal. Default `0x02`, Consensys's setting for the sensor off. `0x62` is the low-power setting a Shimmer3R was found holding at 256 Hz (DEV-1563).   |
| `&events=1`        | Firmware with the event channel: byte 232 in the form, and button and TTL records to a host that opts in. `mockTransport.events.button(true/false)` and `.ttl(true/false)` produce them from the console.                          |
| `&audio=1`         | Firmware that records audio: byte 233 in the form, the audio status command, audio files on the card. `mockTransport.audio` starts and stops logging and raises faults.                                                            |
| `&soundlevel=1`    | With `&audio=1`, firmware with the sound-level channel: byte 233 bit 4 survives a write, and while it is set the stream carries channel 0x38, no level for 256 ms. Without it the sensor clears the bit, as older firmware does.   |
| `&rtcWrapIn=<s>`   | Put the sensor's clock this many seconds short of the point where the 24-bit stream counter rolls over, so a short stream crosses a wrap. It moves the clock, not the counter, because on a Shimmer3R the two are the same number. |
| `&rwcDefer=1`      | Firmware that holds a clock set made while it streams or logs until both have stopped, as firmware newer than v1.01.027 does. Without it the mock applies a set at once, as released firmware does.                                |
| `&rwcSet=0`        | A clock never set since the sensor lost power: the status says so, and it reads 1970 plus the time since the reset. Streams are placed on this host's clock instead (DEV-1646).                                                    |
| `&debug=1`         | Log every command and reply to the browser console.                                                                                                                                                                                |

While the mock is connected, `mockTransport.writes` in the console is every
command the page has sent, and `mockTransport.emitDisconnect()` simulates a
dropped link. `mockTransport.factoryTest` reports how many self-tests have run,
whether one is still printing and exactly what text it printed, and
`mockTransport.factoryTest.refuse = true` makes it refuse them while its status
still says idle;
`mockTransport.rtc` exposes the sensor's own running clock.
`mockTransport.status` docks and undocks it (`setDocked`) and says whether it
logs (`logging`). `window.mockRefuseConnects = n` makes the next n connects
fail, as a sensor still out of range does, so the automatic reconnect's retries
can be watched. Setting `nackRefusedLogStart` makes it refuse a log start it
cannot carry out, as firmware that says so does, and `setQuietly({ sdBadFile })`
changes the card without telling the page. `logQuietly(true)` starts a log the
page is not told about, as one begun before it connected is;
`mockTransport.rtc.setPending` says whether a clock set is being held for the
stop. `mockTransport.holdReplies(op)`
holds the answers to one command until its `release()`, so the page can be
caught part-way through a read: pressing Disconnect while the connect sequence
reads the calibration, for one. The panels
themselves are `factoryTestPanel` and `rtcDriftPanel`, beside `sdBrowser`,
`brandEditor` and `calibrationEditor`.

It is opt-in from the URL only, and deliberately so: a page that reached for
the mock on its own would quietly show fake data to somebody debugging real
hardware.

## Status

This is an early example. It has been exercised end to end against the mock
link; the paths that only a real sensor can prove — that a configuration write
is accepted and applied, that a calibration dump round-trips, that a long
recording holds up at high rates, that the self-test report arrives whole over
a real link, that the red LED really lights — want confirming on hardware
before anyone relies on them for real work. Check a recording before it
matters.

The calibrated values are the newest part and the least proven. Worth checking
against Consensys reading the same sensor, in this order:

- **Pressure and temperature.** The whole conversion is host-side and none of it
  has met a real BMP390 or BMP581. A Shimmer3 with a BMP280 is worth its own
  look: its 20-bit registers are reassembled from a 16-bit temperature and a
  24-bit pressure, and getting that wrong is not subtle.
- **GSR in µS and kΩ**, and the battery in mV — both against Consensys, and the
  battery against a meter.
- **ExG in mV** with the test-signal preset, whose amplitude is known.
- **The time axis.** That a Shimmer3R's packet timestamp really is the low bits
  of its real-world clock is read out of the firmware, not measured; if it is
  wrong the axis will be out by a whole multiple of 512 seconds, which is
  obvious the moment you compare it with the Device panel's clock.
- **The sensor rules**, by writing an image that breaks one and reading it back:
  the device should correct exactly what the banner predicted.
- **The Bluetooth module update.** Run end to end on a Shimmer3R from Chrome on
  Windows: v1.4.16.16 to v1.4.18.18 in 31 s, confirmed on the first reconnect,
  with sensor firmware that reboots itself after the module restarts
  (shimmer3r-firmware DEV-1164). Not yet seen on hardware from Chrome: the
  fallback that reconnects and carries on with 63-byte writes when the link
  stalls on 512-byte ones (the mock and the SDK's tests cover it). Offered
  only to a Shimmer3R on LogAndStream v1.01.022 or later. No module image is
  bundled yet, so the deployed page offers no update.
