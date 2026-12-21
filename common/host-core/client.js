/**
 * The web SDK's `Shimmer3RClient`, as far as this page calls it, on
 * shimmer-host-core's library (DEV-1602).
 *
 * The page talks to one object with the client's surface: `connect`,
 * `inquiry`, `getStatus`, `startStreaming`, `onStreamFrame` and the rest. This
 * is that object with shimmer-host-core's `ShimmerSession` behind it: the
 * protocol, the handshake, the decoding and the calibration are the
 * library's, built as WebAssembly; the transport is still the web SDK's (see
 * `transport-link.js`).
 *
 * Three kinds of member:
 *
 *  - **Mapped:** the library does it, and this translates the call and the
 *    answer. Several of the page's reads (versions, MAC, board, battery,
 *    status, configuration) are answered from the library's handshake, which
 *    has already read them, rather than asked of the device again.
 *  - **Through the session's internals:** the protocol has the call
 *    (`setCrcMode`, `startStreamingAndLogging`, memory by address, the SR
 *    number) but `ShimmerSession` has no promise for it, so this drives the
 *    session's own `step` with the result it waits for. Each is a gap in the
 *    TypeScript binding's session, listed in `GAPS.session`.
 *  - **Gaps:** nothing in the library, or nothing this adapter maps yet. They
 *    throw a `HostCoreGapError` saying so, and are counted in
 *    `hostCoreGaps()`, so the page shows what does not work rather than
 *    quietly doing something else.
 */

import { TransportLink } from "./transport-link.js";
import { createFrameBuilder, createTimeline } from "./frames.js";
import { hostCoreCalibrationCodecs } from "./calibration-codecs.js";

export class HostCoreGapError extends Error {
  constructor(member, why) {
    super(`host-core engine: ${member} is not covered yet — ${why}`);
    this.name = "HostCoreGapError";
    this.member = member;
  }
}

/** Every gap met this page load: member -> {why, count}. */
const metGaps = new Map();

/** What the adapter has met that it could not do, for the page and for tests. */
export function hostCoreGaps() {
  return [...metGaps.entries()].map(([member, g]) => ({ member, ...g }));
}

function gap(member, why) {
  const g = metGaps.get(member) ?? { why, count: 0 };
  g.count++;
  metGaps.set(member, g);
  return new HostCoreGapError(member, why);
}

/**
 * Why the firmware would not run this factory test suite, or null when it
 * does. The library ends the session on a suite the firmware does not run
 * (its `runs_factory_test_suite`, which the C ABI does not offer), so the
 * clients ask first: 0 to 2 on every release the library takes, and 3, the LED
 * states, from Shimmer3R LogAndStream v1.00.031 and Shimmer3 v1.00.005
 * (log-and-stream-common `Test/shimmer_test.c`).
 *
 * @param {object} id the library's deviceIdentity
 * @param {number} suite
 */
export function factoryTestSuiteProblem(id, suite) {
  if (!Number.isInteger(suite) || suite < 0 || suite > 3) {
    return `suite ${suite} is not a factory test suite (0 to 3)`;
  }
  if (suite < 3) return null;
  const v = [id.firmwareMajor, id.firmwareMinor, id.firmwareInternal];
  const need = id.hardwareVersion === 10 ? [1, 0, 31] : [1, 0, 5];
  const atLeast =
    v[0] !== need[0]
      ? v[0] > need[0]
      : v[1] !== need[1]
        ? v[1] > need[1]
        : v[2] >= need[2];
  return atLeast
    ? null
    : `the LED states suite came with LogAndStream v${need[0]}.${String(need[1]).padStart(2, "0")}.${String(need[2]).padStart(3, "0")}`;
}

/**
 * A factory test that failed, as the panel tells failures apart: by
 * `reason`, the web SDK's FactoryTestError's ("nack", "no-response",
 * "timeout").
 */
export class FactoryTestRunError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = "FactoryTestError";
    this.reason = reason;
  }
}

/**
 * The panel's "Give up after" for a factory test the library runs (DEV-1808).
 * The library waits its own fixed time for the report; this stops that wait
 * once `opts.timeoutMs` has passed, or when `opts.signal` aborts, through the
 * one `signal` the library takes. The sensor goes on printing either way,
 * and the library swallows the rest (`whenFactoryTestIdle`).
 *
 * @param {{timeoutMs?: number, signal?: AbortSignal}} opts
 */
export function factoryTestDeadline(opts) {
  const ctl = new AbortController();
  const caller = opts.signal ?? null;
  const onAbort = () => ctl.abort(caller.reason);
  if (caller?.aborted) ctl.abort(caller.reason);
  else caller?.addEventListener("abort", onAbort, { once: true });
  const ms = Number(opts.timeoutMs);
  let timedOut = false;
  const timer =
    ms > 0
      ? setTimeout(() => {
          timedOut = true;
          ctl.abort(
            new DOMException("the give-up time passed", "TimeoutError"),
          );
        }, ms)
      : null;
  return {
    signal: ctl.signal,
    get timedOut() {
      return timedOut;
    },
    /** The timeout as the panel reports one. */
    error: () =>
      new FactoryTestRunError(
        "timeout",
        `No TEST END line within ${Math.round(ms / 1000)} s. The sensor may still be printing its report.`,
      ),
    done() {
      if (timer !== null) clearTimeout(timer);
      caller?.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * The error for a factory test the library says did not run (DEV-1808), or
 * null for one that ran, whole or cut short: refused with a NACK (the sensor
 * is sensing, or SD sync is on) or never acknowledged.
 *
 * @param {object} api the library's binding (its FactoryTestOutcome)
 * @param {{outcome: number}} r the library's FactoryTestResult
 */
export function factoryTestOutcomeError(api, r) {
  const outcomes = api?.FactoryTestOutcome;
  if (!outcomes) return null;
  if (r.outcome === outcomes.REFUSED) {
    return new FactoryTestRunError(
      "nack",
      "The sensor refused the factory self-test (a NACK): its firmware refuses one while it is sensing, or while SD sync is on.",
    );
  }
  if (r.outcome === outcomes.UNANSWERED) {
    return new FactoryTestRunError(
      "no-response",
      "The sensor did not acknowledge the factory self-test within 2 s.",
    );
  }
  return null;
}

/** Counts a gap met by another host-core client (dock-client.js). */
export function hostCoreGapNote(member, why) {
  gap(member, why);
}

/** The members this adapter leaves as gaps, and why: listed so they can be
 * reported before anything calls them. */
export const GAPS = Object.freeze({
  library: {
    readCalibDump:
      "the C ABI on main reads the calibrations (parsed) but not the dump's bytes",
    writeCalibDump:
      "the C ABI on main writes one sensor's calibration, not a dump",
    updateBtModuleFirmware:
      "the library on this page has no ShimmerSession.updateModule, or no Web Bluetooth update channel (its /web BleLink)",
    setRtcTime:
      "the library sets the device's clock to this host's now, not to a given time",
    "status bytes":
      "the library reports the status's flags, not the bytes they came from (the page logs them)",
    "status pushed":
      "a STATUS event does not say whether the firmware pushed it or the library's 5 s keep-alive read asked for it",
  },
  adapter: {},
  /* Reached through the session's internal step on a library before ABI 26,
     whose session has public promises for them; writeConfigurationMemory has
     none yet. */
  session: [
    "setCrcMode",
    "startStreamingAndLogging",
    "stopStreamingAndLogging",
    "readConfigurationMemory",
    "readExpansionBoardMemory",
    "writeExpansionBoardMemory",
    "writeExpansionBoard",
    "writeConfigurationMemory",
  ],
});

/** One of the library's SD entries as the web SDK's SdDirEntry: the FAT date
 * and time fields from the modification time (which the library gives as the
 * FAT fields read as UTC). */
function sdDirEntry(e) {
  const mtime = e.modifiedMs > 0 ? new Date(e.modifiedMs) : null;
  const fdate = mtime
    ? ((mtime.getUTCFullYear() - 1980) << 9) |
      ((mtime.getUTCMonth() + 1) << 5) |
      mtime.getUTCDate()
    : 0;
  const ftime = mtime
    ? (mtime.getUTCHours() << 11) |
      (mtime.getUTCMinutes() << 5) |
      (mtime.getUTCSeconds() >> 1)
    : 0;
  return {
    name: e.name,
    isDir: e.directory,
    nameTruncated: e.nameTruncated,
    size: e.size,
    fdate,
    ftime,
    mtime,
  };
}

/** The web SDK's inertial groups, as the library names the sensor and the
 * configuration's range setting (calibration.rs, sensor_of). */
const IMU_GROUPS = [
  ["lnAccel", "accel_ln", "accel_ln_range"],
  ["wrAccel", "accel_wr", "wr_accel_range"],
  ["gyro", "gyro", "gyro_range"],
  ["mag", "mag", "mag_range"],
  ["altAccel", "alt_accel", "alt_accel_range"],
  ["altMag", "alt_mag", "alt_mag_range"],
];

/** The web SDK's ExG presets, as the library names the ExG sensor each turns
 * on (exg.rs, EXG_SENSORS). */
const EXG_PRESETS = {
  ecg: "ecg",
  emg: "emg",
  "test-signal": "exg_test",
  respiration: "exg_respiration",
  "three-unipolar": "exg_three_unipolar",
};
const EXG_SENSORS = new Set([
  "ecg",
  "emg",
  "exg_test",
  "exg_respiration",
  "exg_three_unipolar",
  "exg_custom",
]);

/** How long the link is left quiet after an SD abort (see sdAbortTransfer). */
const SD_ABORT_QUIET_MS = 250;
const TICKS_PER_MS = 32.768;
const STEP_MS = 10000;

/** The web SDK's charging-status names, by the status byte's top bits. */
function chargingStatusName(byte) {
  switch (byte & 0xc0) {
    case 0xc0:
      return "SUSPENDED";
    case 0x40:
      return "FULLY_CHARGED";
    case 0x80:
      return "CHARGING";
    default:
      return "BAD_BATTERY";
  }
}

/** How long a module update waits for the session's calls under way (a
 * battery read the page's timer sent) to end, since the library refuses to
 * start one beside them. */
const MODULE_UPDATE_IDLE_WAIT_MS = 5000;

/** The IF820 update's control-point commands, for the update's log. */
const OTA_PREPARE_DOWNLOAD = 1;
const OTA_VERIFY = 3;
const OTA_COMMAND_NAMES = {
  1: "PREPARE_DOWNLOAD",
  2: "DOWNLOAD",
  3: "VERIFY",
  4: "FINISH",
  5: "GET_STATUS",
  6: "CLEAR_STATUS",
  7: "ABORT",
};

function otaCommandText(bytes) {
  const name = OTA_COMMAND_NAMES[bytes[0]] ?? `command ${bytes[0]}`;
  if (bytes.length < 5) return name;
  const param = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).getUint32(1, true);
  return bytes[0] === OTA_VERIFY
    ? `${name} (crc32 0x${param.toString(16).padStart(8, "0")})`
    : `${name} (${param} bytes)`;
}

/** The web SDK's cancelled update, which the update panel reads by name. */
function moduleUpdateCancelled() {
  return new DOMException("Bluetooth module update cancelled", "AbortError");
}

/** A data write: the first of a pass (after PREPARE_DOWNLOAD) at a smaller
 * size than the last pass's first is the library's retry at the next size,
 * which the web SDK reports through `onRetry`. */
function noteModuleDataWrite(run, length) {
  if (!run.newPass) return;
  run.newPass = false;
  const from = run.passFirst;
  run.passFirst = length;
  const reconnecting = run.dropped;
  run.dropped = false;
  if (from === null || length >= from) return;
  try {
    run.opts.onRetry?.({
      fromChunkSize: from,
      toChunkSize: length,
      reconnecting,
      /* The library reconnects only the update's channel, so where the drop
         took the serial link with it the session has ended, unlike the web
         SDK's, which reconnects the whole client. */
      sessionEnded: run.linkLost,
    });
  } catch {
    /* the page's handler */
  }
}

/**
 * The library's update channel, with what goes through it told to the page
 * as the web SDK tells it: each control-point command and status to `onLog`,
 * and a retry at a smaller size to `onRetry` (noteModuleDataWrite). The
 * library reports neither itself. Nothing is changed on the way through.
 */
function watchedUpdateChannel(channel, run) {
  const log = (m) => {
    try {
      run.opts.onLog?.(m);
    } catch {
      /* the page's handler */
    }
  };
  const opened = (service) => {
    log(`update service open (${service})`);
    return service;
  };
  return {
    open(onStatus, onLost) {
      return channel
        .open(
          (status) => {
            log(`control point ← status ${status} (${run.statusText(status)})`);
            onStatus(status);
          },
          () => {
            log("the update's connection was lost");
            onLost();
          },
        )
        .then(opened);
    },
    write(toData, bytes) {
      if (toData) {
        noteModuleDataWrite(run, bytes.length);
      } else {
        if (bytes[0] === OTA_PREPARE_DOWNLOAD) run.newPass = true;
        log(`control point → ${otaCommandText(bytes)}`);
      }
      return channel.write(toData, bytes);
    },
    drop() {
      run.dropped = true;
      log("dropping the link");
      channel.drop();
    },
    reconnect() {
      log("reconnecting to the device");
      return channel.reconnect().then(opened);
    },
    close() {
      return channel.close();
    },
  };
}

export class HostCoreShimmerClient {
  /**
   * @param {object} opts
   * @param {object} opts.transport the web SDK transport, tapped
   * @param {object} opts.core what `loadHostCore()` resolves with
   * @param {object} opts.sdk the web SDK namespace, for its display helpers
   * @param {object} [opts.meter] the engine meter (`engine-meter.js`)
   * @param {string} [opts.description] the link, for the library: "BLE", "Classic"
   * @param {number} [opts.crcMode] the link CRC the page asks for once
   *   connected (its "Link CRC"): 0 off, 1 or 2 bytes
   */
  constructor(opts) {
    this.transport = opts.transport;
    this._core = opts.core;
    this._api = opts.core.api;
    this._sdk = opts.sdk ?? {};
    this._meter = opts.meter ?? null;
    this._description = opts.description ?? "BLE";
    this.session = null;
    this.engine = "host-core";

    // Callback slots, as own properties: connect-ui tells a callback slot
    // from a subscribe method by own-property.
    this.onStatus = null;
    this.onDisconnect = null;
    this.onStreamFrame = null;
    this.onDeviceStatus = null;
    this.onEventRecord = null;
    this.onInquiry = null;
    this.onExpPowerChanged = null;
    this.onFactoryTestStateChange = null;

    this._frames = null;
    this._framesFor = null;
    /* The stream's wall clock: outlives a channel list, and a clock read
       stands across stream restarts (frames.js, createTimeline). */
    this._timeline = createTimeline();
    this._statusReads = 0;
    this._configFresh = false;
    this._batteryFresh = false;
    this._handshakeCopiesStale();
    this._factoryTest = null;
    this._closing = false;
    /* The page's link CRC, which the handshake turns on itself (ABI 28), so
       that the page's SET_CRC straight after it is not a second one, and "off"
       leaves the link off rather than at the handshake's 1 byte. */
    this._crcChoice = [0, 1, 2].includes(opts.crcMode) ? opts.crcMode : null;
    this._crcFresh = false;
  }

  /* What the handshake read moments ago, which the page's connect sequence
     reads again straight after: the first read of each is answered from the
     handshake's, so the connect sends each command once, as on the web SDK.
     A write, or a stream or log started or stopped, makes them stale, and
     every read after the first goes to the device. The battery and the
     configuration have their own flags (_batteryFresh, _configFresh). */
  _handshakeCopiesStale() {
    this._dumpFresh = false;
    this._inquiryFresh = false;
    this._statusFresh = false;
  }

  // --- The link --------------------------------------------------------------------------------

  get device() {
    return this.transport?.device ?? null;
  }

  get generation() {
    return this.session?.deviceIdentity?.hardwareVersion === 3
      ? "shimmer3"
      : "shimmer3r";
  }

  get samplingRateHz() {
    return this.session?.samplingRate ?? 0;
  }

  async connect() {
    const { ShimmerSession } = this._api;
    const link = new TransportLink(this.transport, {
      description: this._description,
      moduleUpdate: () => this._moduleUpdateChannel(),
    });
    // A new link starts with no clock reading.
    this._timeline = createTimeline();
    this._framesFor = null;
    this.session = new ShimmerSession(this._core.lib, link, {
      onEvent: (e) => this._onEvent(e),
      onSample: (values) => this._onSample(values),
      onEnded: (reason) => this._onEnded(reason),
      /* The page leaves the device's clock alone unless its user presses
         "Set device clock", as the web SDK does. The library otherwise sets
         it in the handshake and before a log start, as the Java driver does
         (ABI 27; an older library ignores this). */
      autoClock: false,
      // The page's link CRC from the handshake on (ABI 28; above).
      ...(this._crcChoice !== null && { handshakeCrcMode: this._crcChoice }),
    });
    this._status("connecting (host-core engine)…");
    const t0 = performance.now();
    this._inHandshake = true;
    try {
      await this.session.start();
    } finally {
      this._inHandshake = false;
    }
    /* The handshake's status, in case it came before the session passed
       events on: whether the device's clock was ever set (createTimeline). */
    if (typeof this.session.status?.rtcSet === "boolean") {
      this._timeline.setClockSet(this.session.status.rtcSet);
    }
    this._handshakeMs = performance.now() - t0;
    this._configFresh = true;
    this._batteryFresh = true;
    this._dumpFresh = true;
    this._inquiryFresh = true;
    this._statusFresh = true;
    /* A library before ABI 28 ignores handshakeCrcMode and turns on 1 byte,
       and then the page's own setCrcMode goes to the device as before. */
    this._crcFresh =
      this._crcChoice !== null &&
      this.session.protocol.handshakeCrcMode === this._crcChoice;
    this._staleLnAccelWarned = false;
    this._status(
      `host-core handshake ${this._handshakeMs.toFixed(0)} ms: ${this.session.identity}`,
    );
    this._warnIfStaleLnAccel();
  }

  async disconnect() {
    this._closing = true;
    const s = this.session;
    if (!s) return;
    await s.close();
    this._status("Disconnected");
  }

  // --- Identity, answered from the handshake ----------------------------------------------------

  /** How long the library's handshake took, ms. */
  get handshakeMs() {
    return this._handshakeMs ?? null;
  }

  async readFwVersion() {
    const id = this._identity();
    return {
      fwId: id.firmwareIdentifier,
      major: id.firmwareMajor,
      minor: id.firmwareMinor,
      patch: id.firmwareInternal,
    };
  }

  async readDeviceVersion() {
    return { hardwareVersion: this._identity().hardwareVersion };
  }

  async getMacAddress() {
    return this.session?.macAddress ?? "";
  }

  /** The board's SR identity from the handshake; null for an id page that is
   * erased (0xFF) or all zero, which is no board, as the web SDK reads it. */
  async readSrBoard() {
    const id = this._identity();
    const b = id.expansionBoardId;
    if (b === 0 || b === 0xff) return null;
    return {
      boardId: b,
      boardRev: id.expansionBoardRevision,
      specialRev: id.expansionBoardSpecial,
    };
  }

  async readBtModuleVersion() {
    const text = (await this.session.readBluetoothModuleVersion()).trim();
    return this._sdk.parseBluetoothModuleVersion
      ? this._sdk.parseBluetoothModuleVersion(text)
      : { raw: text, label: text };
  }

  async identify() {
    const fw = await this.readFwVersion();
    const hw = await this.readDeviceVersion();
    return { ...fw, ...hw };
  }

  /** The pressure sensor's coefficients are read by the library's handshake. */
  async readPressureCalibration() {
    const ch = this.session.channels.find((c) => /^Pressure_/.test(c.name));
    if (!ch) return null;
    return {
      sensor: ch.name.replace(/^Pressure_/, ""),
      calibrated: true,
      source: "read by the library's handshake",
    };
  }

  // --- The stream ------------------------------------------------------------------------------

  async inquiry() {
    const s = this.session;
    /* A library with a re-inquiry sends INQUIRY again, except for the first
       call after the handshake, which inquired moments ago. Otherwise this
       answers from the inquiry the handshake, or the last configuration
       write, made. */
    const fresh = this._inquiryFresh;
    this._inquiryFresh = false;
    if (!fresh && typeof s.inquire === "function") await s.inquire();
    const fb = this._frameBuilder();
    const p = s.protocol;
    const packet = /packet size (\d+)/.exec(s.identity ?? "");
    const cfg = s.configuration;
    const enabledSensors =
      cfg.length > 5 ? cfg[3] | (cfg[4] << 8) | (cfg[5] << 16) : 0;
    /* The reply's payload (inquiryResponse: after the 0x02 opcode, without
       the checksum) ends with the channel count, the buffer size and the
       channel IDs in packet order (inquiryChannelIds), from ABI 26. */
    const reply = p.inquiryResponse ?? null;
    const ids = p.inquiryChannelIds ?? null;
    const info = {
      opcode: 0x02,
      adcRaw: 0,
      samplingRateHz: s.samplingRate,
      numChannels: ids ? ids.length : fb.schemaFields.length,
      bufferSize: reply && ids ? reply[reply.length - ids.length - 1] : 1,
      channelIds: ids ?? [],
      schema: {
        fields: fb.schemaFields,
        // The library's packet size leaves out the 0x00 header byte, which
        // the web SDK's frame size (the stats strip's throughput) counts.
        frameBytes: packet ? Number(packet[1]) + 1 : 0,
        enabledSensors,
      },
      // As the web SDK's: the reply with its opcode.
      bytes: reply ? Uint8Array.of(0x02, ...reply) : new Uint8Array(0),
    };
    this.onInquiry?.(info);
    return info;
  }

  async startStreaming() {
    this._handshakeCopiesStale();
    this._frameBuilder().resetTimeline();
    await this.session.startStreaming();
  }

  async stopStreaming() {
    this._handshakeCopiesStale();
    await this.session.stopStreaming();
  }

  async startStreamingAndLogging() {
    this._handshakeCopiesStale();
    this._frameBuilder().resetTimeline();
    if (typeof this.session.startStreamingAndLogging === "function") {
      // ABI 26's session: resolves once STREAMING, rejects with a refusal's
      // message at once.
      try {
        await this.session.startStreamingAndLogging();
      } catch (e) {
        throw this._logStartError("START_SDBT", e?.message);
      }
      return;
    }
    const { State, EventType } = this._api;
    /* Started once STREAMING; refused (NACK) with a LOGGING_RESULT that is
       not complete, the device staying READY. */
    const refused = await this._step(
      () =>
        this.session.wait(
          STEP_MS,
          "the stream and log to start",
          (event, resolve) => {
            if (
              event?.type === EventType.LOGGING_RESULT &&
              event.values?.[0] === 0
            ) {
              resolve(event);
              return true;
            }
            if (this.session.state !== State.STREAMING) return false;
            resolve(null);
            return true;
          },
        ),
      () => this.session.protocol.startStreamingAndLogging(),
    );
    if (refused) throw this._logStartError("START_SDBT", refused.message);
  }

  async stopStreamingAndLogging() {
    this._handshakeCopiesStale();
    if (typeof this.session.stopStreamingAndLogging === "function") {
      await this.session.stopStreamingAndLogging();
      return;
    }
    const { State } = this._api;
    await this._step(
      () => this._waitForState([State.READY], "the stream and log to stop"),
      () => this.session.protocol.stopStreamingAndLogging(),
    );
  }

  async startLogging() {
    this._handshakeCopiesStale();
    const r = await this.session.startLogging();
    if (!r.complete) throw this._logStartError("START_LOGGING", r.message);
  }

  /** A log start that did not happen: a refusal (NACK, which the firmware
   * sends for a log it cannot carry out) as the web SDK's
   * LogStartRefusedError, which the page words as such; anything else (no
   * ACK) as it came. */
  _logStartError(command, message) {
    if (/\bNACK\b/.test(message ?? "")) {
      const Refused = this._sdk.LogStartRefusedError;
      if (Refused) return new Refused(command);
      const e = new Error(
        `The sensor refused to start an SD log (${command} NACKed).`,
      );
      e.name = "LogStartRefusedError";
      return e;
    }
    return new Error(message || "the device did not acknowledge the log start");
  }

  async stopLogging() {
    this._handshakeCopiesStale();
    const r = await this.session.stopLogging();
    if (!r.complete)
      throw new Error(r.message || "the device refused the log stop");
  }

  get crcMode() {
    return this.session?.protocol.crcMode ?? 0;
  }

  get crcFailures() {
    return this.session?.protocol.crcFailures ?? 0;
  }

  async setCrcMode(mode) {
    /* The page sets its link CRC once, straight after connecting. The
       handshake turned that mode on already (connect): answered from it, so
       SET_CRC is sent once, as on the web SDK. Only the first call, and only
       if the link is in that mode: where the firmware took 1 byte for the 2
       asked, the call goes on and is refused, as it was. */
    const fresh = this._crcFresh;
    this._crcFresh = false;
    if (fresh && this.crcMode === mode) return;
    if (typeof this.session.setCrcMode === "function") {
      const r = await this.session.setCrcMode(mode);
      if (!r.complete) throw new Error(r.message || "the CRC mode was refused");
      return;
    }
    const { EventType } = this._api;
    const r = await this._step(
      () => this._waitForEvent(EventType.COMMAND_RESULT, "the link CRC"),
      () => this.session.protocol.setCrcMode(mode),
    );
    if (r.values?.[0] === 0)
      throw new Error(r.message || "the CRC mode was refused");
  }

  async runDataRateTest(durationMs = 5000, onProgress) {
    const { EventType, DataRate } = this._api;
    const off = this._listen((e) => {
      if (e.type === EventType.DATA_RATE_PROGRESS) {
        const rate = DataRate.of(e);
        onProgress?.(rate.bytes, rate.elapsedMs);
      }
    });
    try {
      const r = await this.session.dataRateTest(durationMs);
      return {
        bytesReceived: r.bytes,
        durationMs: r.elapsedMs,
        kBps: r.kibPerS,
        missingPackets: r.missingPackets,
        droppedBytes: r.droppedBytes,
        message: r.message,
      };
    } finally {
      off();
    }
  }

  // --- Status and battery ----------------------------------------------------------------------

  async getStatus() {
    /* The handshake read the status moments ago: the first read after it is
       answered from that, as the first battery read is. */
    const fresh = this._statusFresh ? this.session.status : null;
    this._statusFresh = false;
    if (fresh) return { ...fresh, raw: this._statusBytes() };
    this._statusReads++;
    try {
      const st = await this.session.readStatus();
      return { ...st, raw: this._statusBytes() };
    } finally {
      this._statusReads--;
    }
  }

  /* The bytes of the last status the device sent, which the page logs: the
     library's statusBytes (ABI 26). A library without it reports the flags
     alone, so an empty array, and the gap counted, rather than bytes made up
     from the flags. */
  _statusBytes() {
    const p = this.session?.protocol;
    if (p && "statusBytes" in p) return p.statusBytes ?? new Uint8Array(0);
    gap("status bytes", GAPS.library["status bytes"]);
    return new Uint8Array(0);
  }

  async getBattery() {
    /* The handshake read the battery moments ago: the first read after it is
       answered from that, as readInfoMemBytes is, so the connect costs one
       GET_VBATT as it does on the web SDK. */
    let b = null;
    if (this._batteryFresh) {
      this._batteryFresh = false;
      b = this.session.battery;
    }
    b ??= await this.session.readBattery();
    return {
      adcValue: null,
      voltage: b.volts,
      percentage: b.percent,
      chargingStatusRaw: b.chargerStatus,
      chargingStatus: chargingStatusName(b.chargerStatus),
    };
  }

  async toggleLed() {
    const r = await this.session.toggleLed();
    if (!r.complete)
      throw new Error(r.message || "the LED toggle was not acknowledged");
  }

  async setRedLed(on) {
    const st = await this.getStatus();
    if (!!st.redLedOn !== !!on) await this.toggleLed();
  }

  // --- The clock -------------------------------------------------------------------------------

  async getRtcTime() {
    const before = Date.now();
    const unixMs = await this.session.readRealTimeClock();
    const after = Date.now();
    /* Anchors the stream's wall clock on the way past, as the web SDK's
       getRtcTime does: exactly on a Shimmer3R, whose packet timestamp is the
       low 24 bits of this clock; on a Shimmer3 to within half the round trip. */
    this._timeline.anchorToRwc(unixMs, (before + after) / 2, {
      aligned: this.generation === "shimmer3r",
      rttMs: after - before,
    });
    return { ticks: BigInt(Math.round(unixMs * TICKS_PER_MS)), unixMs };
  }

  /** What places the stream's samples in real-world time (frames.js,
   * createTimeline): the web SDK's `timelineState`. */
  get timelineState() {
    return this._timeline.state;
  }

  /**
   * Which calibration each inertial sensor's calibrated values use, at the
   * range the configuration sets: the web SDK's `calibrationInfo`, which the
   * page logs as each stream starts. From the library's calibrations, which
   * are the handshake's (its dump, and the configuration's blocks for the
   * ranges in use) over each sensor's defaults. `source` names where the
   * values in force came from: "radio-dump" the calibration dump,
   * "configuration" the configuration's calibration blocks, "default" none.
   */
  get calibrationInfo() {
    const s = this.session;
    if (!s?.deviceIdentity) return null;
    const { CalibrationSource: CS } = this._api;
    const sourceName = new Map([
      [CS.DUMP, "radio-dump"],
      [CS.CONFIGURATION, "configuration"],
      [CS.SD_HEADER, "sd-header"],
      [CS.NONE, "default"],
    ]);
    let cfg = null;
    try {
      cfg = s.editConfiguration();
    } catch {
      return null;
    }
    if (!cfg) return null;
    try {
      const has = new Set(cfg.settings.map((x) => x.key));
      const calibrations = s.calibrations;
      const inertial = {};
      for (const [group, sensor, rangeKey] of IMU_GROUPS) {
        if (!cfg.sensors.includes(sensor)) continue;
        /* A sensor with one range has no range setting (the Shimmer3's
           analog accel): its one calibration range is the one in use. */
        const ranged = has.has(rangeKey);
        const only = calibrations.filter((x) => x.sensor === sensor);
        if (!ranged && only.length !== 1) continue;
        const range = ranged ? cfg.get(rangeKey) : only[0].range;
        const c = calibrations.find(
          (x) => x.sensor === sensor && x.range === range,
        );
        const source = c ? (sourceName.get(c.source) ?? "default") : "default";
        inertial[group] = {
          range,
          source,
          usingDefaultCalibration: source === "default" || !c?.own,
          /* A Shimmer3's low-noise accel on the pre-2025 KXTC9-2050 default
             (2253/92), which reads about 17 % high (DEV-1528): the web SDK's
             own test, on the values the library has in force. */
          staleDefault:
            group === "lnAccel" &&
            this.generation === "shimmer3" &&
            !!this._sdk.isStaleKxtc9DefaultCalibration?.(c?.inForce),
        };
      }
      return {
        inertial,
        gsr: has.has("gsr_range") ? { range: cfg.get("gsr_range") } : null,
      };
    } finally {
      cfg.close();
    }
  }

  /** Sets the device's clock to `unixMs`: SET_RWC with that time, as the Java
   * driver writes one (ABI 27's setRealTimeClock(atMs)). An older library
   * sets only this host's now, so a time far from it is a gap there. */
  async setRtcTime(unixMs) {
    if (typeof this.session.protocol.setRealTimeClockAt === "function") {
      await this.session.setRealTimeClock(Math.round(unixMs));
    } else if (Math.abs(unixMs - Date.now()) > 1000) {
      throw gap("setRtcTime", GAPS.library.setRtcTime);
    } else {
      await this.session.setRealTimeClock();
    }
    // The stream clock waits for the next clock read (createTimeline).
    this._timeline.forget();
    /* And the clock is set now, whatever the last status said, as the web
       SDK takes it after a clock set. */
    this._timeline.setClockSet(true);
  }

  async writeRtcFromHostTime(unixMs) {
    if (Number.isFinite(unixMs)) await this.setRtcTime(unixMs);
    else await this.session.setRealTimeClock();
  }

  // --- The configuration -----------------------------------------------------------------------

  async readInfoMemBytes() {
    /* The handshake read the whole configuration moments ago: the first read
       after it is answered from that, the rest are read from the device. */
    if (this._configFresh) {
      this._configFresh = false;
      return this.session.configuration.slice();
    }
    return this.readInfoMem(0, this.session.configuration.length || 384);
  }

  /** `data` put into the configuration at `address` and written as a whole
   * configuration write is (the library's writeConfigurationMemory). */
  async writeInfoMem(address, data) {
    this._handshakeCopiesStale();
    const { EventType } = this._api;
    const r = await this._step(
      () =>
        this._waitForEvent(
          EventType.CONFIGURATION_RESULT,
          "the configuration write",
        ),
      () => this.session.protocol.writeConfigurationMemory(address, data),
    );
    this._framesFor = null;
    if (r.values?.[0] === 0)
      throw new Error(r.message || "the configuration write was not complete");
    this._warnIfStaleLnAccel();
  }

  /** `length` bytes of the configuration memory from `address`, read from the
   * device (GET_INFOMEM), as the raw byte log's long-reply check reads them. */
  async readInfoMem(address, length) {
    if (typeof this.session.readConfigurationMemory === "function") {
      return this.session.readConfigurationMemory(address, length);
    }
    const { EventType } = this._api;
    const r = await this._step(
      () =>
        this._waitForEvent(EventType.COMMAND_RESULT, "the configuration read"),
      () => this.session.protocol.readConfigurationMemory(address, length),
    );
    const m = this.session.protocol.memoryRead;
    if (r.values?.[0] === 0 || !m)
      throw new Error(r.message || "the configuration read failed");
    return m.bytes.slice();
  }

  /**
   * What a configuration write does on this engine, for the Apply plan's
   * first step (buildApplyPlan, DEV-1647). The library writes the pages that
   * changed and reads the configuration and the calibration dump back, as
   * the Java driver's writeConfigBytes does. `live: false` because no live
   * setters follow: the firmware puts a SET_INFOMEM into the same running
   * configuration SET_SENSORS, SET_SAMPLING_RATE and the range setters write
   * (ShimConfig_storedConfigSet, log-and-stream-common shimmer_bt_uart.c).
   */
  get configurationWrite() {
    return {
      label:
        "Write the configuration pages that changed, then read the configuration, calibration dump and channel list back",
      live: false,
    };
  }

  async writeInfoMemBytes(bytes) {
    this._handshakeCopiesStale();
    const r = await this.session.writeConfiguration(bytes);
    this._framesFor = null;
    if (!r.complete)
      throw new Error(r.message || "the configuration write was not complete");
    this._warnIfStaleLnAccel();
  }

  // --- ExG ------------------------------------------------------------------------------------

  /** The two chips' register banks, ten bytes each (configuration bytes
   * 10-29), as the library last read the configuration. The web SDK reads them
   * from the chips (GET_EXG_REGS); the firmware answers that from the same
   * stored bytes. */
  async readExgConfig() {
    const cfg = this.session.configuration;
    if (cfg.length < 30) throw new Error("the configuration has not been read");
    return { exg1: cfg.slice(10, 20), exg2: cfg.slice(20, 30) };
  }

  /** Both banks, through the library's writeExgRegisters: SET_EXG_REGS for
   * each chip that differs from the device's, then everything read back, as
   * the Java driver's writeEXGConfiguration. */
  async writeExgConfig(exg1, exg2) {
    if (exg1?.length !== 10 || exg2?.length !== 10) {
      throw new RangeError(
        `ExG register banks must be exactly 10 bytes each, got ${exg1?.length}/${exg2?.length}.`,
      );
    }
    const regs = new Uint8Array(20);
    regs.set(exg1, 0);
    regs.set(exg2, 10);
    this._handshakeCopiesStale();
    const r = await this.session.writeExgRegisters(regs);
    this._framesFor = null;
    if (!r.complete)
      throw new Error(r.message || "the ExG registers were not written");
  }

  /**
   * An ExG preset, live: the library's ExG sensor turned on with its defaults
   * (the Java driver's SensorEXG presets, with the data rate from the sampling
   * rate) at the resolution asked for, its registers written first, then the
   * configuration with the enabled sensors, which the Java driver's write flow
   * always sends last. "off" turns the ExG sensors off, which drops their
   * enable bits; the registers are left as they are, as the web SDK leaves
   * them.
   */
  async applyExgPresetLive(preset, resolution = "16bit") {
    const s = this.session;
    const cfg = s.editConfiguration();
    if (!cfg) throw new Error("the configuration has not been read");
    let bytes;
    try {
      const exg = cfg.sensors.filter((k) => EXG_SENSORS.has(k));
      if (!exg.length) throw new Error("this device has no ExG board");
      if (preset === "off") {
        for (const k of exg)
          if (cfg.sensorEnabled(k)) cfg.setSensorEnabled(k, false);
      } else {
        const sensor = EXG_PRESETS[preset];
        if (!sensor) throw new RangeError(`no ExG preset "${preset}"`);
        if (!exg.includes(sensor))
          throw new Error(`this device's ExG board has no ${preset} preset`);
        cfg.setSensorEnabled(sensor, true);
        cfg.set("exg_resolution", resolution === "24bit" ? 1 : 0);
      }
      cfg.applyFirmwareRules(s.protocol);
      bytes = cfg.bytes;
    } finally {
      cfg.close();
    }
    if (preset !== "off") {
      await this.writeExgConfig(bytes.slice(10, 20), bytes.slice(20, 30));
    }
    await this.writeInfoMemBytes(bytes);
    this._status(
      `ExG preset '${preset}'${preset === "off" ? "" : ` (${resolution})`} applied.`,
    );
  }

  async enableEMG16Bit() {
    await this.applyExgPresetLive("emg", "16bit");
  }

  async enableECG16Bit() {
    await this.applyExgPresetLive("ecg", "16bit");
  }

  async enableEXGTestSignal16Bit() {
    await this.applyExgPresetLive("test-signal", "16bit");
  }

  async updateSdLogConfig() {
    const r = await this.session.updateSdLogConfig();
    if (!r.complete)
      throw new Error(r.message || "the device refused the update");
  }

  async setRebootOnDisconnect(enabled) {
    const r = await this.session.setRebootOnDisconnect(!!enabled);
    if (!r.complete) throw new Error(r.message || "the device refused it");
  }

  async readDaughterCardMem(offset, length) {
    if (typeof this.session.readExpansionBoardMemory === "function") {
      return this.session.readExpansionBoardMemory(offset, length);
    }
    const { EventType } = this._api;
    const r = await this._step(
      () =>
        this._waitForEvent(
          EventType.COMMAND_RESULT,
          "the expansion board read",
        ),
      () => this.session.protocol.readExpansionBoardMemory(offset, length),
    );
    const m = this.session.protocol.memoryRead;
    if (r.values?.[0] === 0 || !m)
      throw new Error(r.message || "the expansion board read failed");
    return m.bytes.slice();
  }

  async writeDaughterCardMem(offset, data) {
    const s = this.session;
    if (typeof s.writeExpansionBoardMemory === "function") {
      const r = await s.writeExpansionBoardMemory(offset, data);
      if (!r.complete)
        throw new Error(r.message || "the expansion board write was refused");
      return;
    }
    const { EventType } = this._api;
    const r = await this._step(
      () =>
        this._waitForEvent(
          EventType.COMMAND_RESULT,
          "the expansion board write",
        ),
      () => s.protocol.writeExpansionBoardMemory(offset, data),
    );
    if (r.values?.[0] === 0)
      throw new Error(r.message || "the expansion board write was refused");
  }

  async writeSrBoard(board) {
    const s = this.session;
    const args = [board.boardId, board.boardRev, board.specialRev ?? 0];
    let complete;
    let message;
    if (typeof s.writeExpansionBoard === "function") {
      ({ complete, message } = await s.writeExpansionBoard(...args));
    } else {
      const { EventType } = this._api;
      const r = await this._step(
        () =>
          this._waitForEvent(EventType.COMMAND_RESULT, "the SR number write"),
        () => s.protocol.writeExpansionBoard(...args),
      );
      complete = r.values?.[0] !== 0;
      message = r.message;
    }
    if (!complete) throw new Error(message || "the SR number was not written");
    return this.readSrBoard();
  }

  // --- Calibration -----------------------------------------------------------------------------

  /**
   * The device's calibration dump, `{bytes, dump}` as the web SDK gives it.
   * Read from the device each time, as the web SDK does, where the library
   * can (ABI 27's readCalibrationDump), except the first time after the
   * handshake (_handshakeCopiesStale). Otherwise it is the library's
   * calibrationDump (ABI 26): the dump as the library last read it, at the
   * handshake or in the read-back after a dump or configuration write.
   * `dump` is the library's parse of the bytes (parseCalibrationDump, ABI
   * 46), in the web SDK's shape, which the calibration editor renders
   * (calibration-codecs.js, DEV-1802).
   */
  async readCalibDump() {
    const s = this.session;
    const p = s?.protocol;
    if (!p || !("calibrationDump" in p)) {
      throw gap("readCalibDump", GAPS.library.readCalibDump);
    }
    /* The handshake read the dump moments ago: the first read after it is
       answered from that, as the first battery and configuration reads are,
       so the connect reads it once, as it does on the web SDK. */
    const fresh = this._dumpFresh ? p.calibrationDump : null;
    this._dumpFresh = false;
    const bytes =
      fresh ??
      (typeof s.readCalibrationDump === "function"
        ? await s.readCalibrationDump()
        : p.calibrationDump);
    if (!bytes) {
      throw new Error(
        "the device gave no calibration dump: none was read, or its length is unusable (an erased dump)",
      );
    }
    this._calibrationCodecs ??= hostCoreCalibrationCodecs(this._core);
    return { bytes, dump: this._calibrationCodecs.parseCalibDump(bytes) };
  }

  /**
   * Writes a whole calibration dump through the library's
   * writeCalibrationDump (ABI 26): chunks of 128 bytes from offset 0, then the
   * dump and the configuration read back. The firmware applies a dump once
   * its last chunk is in (log-and-stream-common ShimCalib_ramWrite), so no
   * UPD_CALIB_DUMP follows: `opts.update` changes nothing here.
   */
  async writeCalibDump(bytes) {
    const s = this.session;
    if (typeof s?.writeCalibrationDump !== "function") {
      throw gap("writeCalibDump", GAPS.library.writeCalibDump);
    }
    this._handshakeCopiesStale();
    const r = await s.writeCalibrationDump(new Uint8Array(bytes));
    if (!r.complete) {
      throw new Error(
        r.message || "the calibration dump write was not complete",
      );
    }
    this._warnIfStaleLnAccel();
  }

  /**
   * Says so, once per link, when a Shimmer3's low-noise accel calibration in
   * force is the pre-2025 KXTC9-2050 default (DEV-1528), in the web SDK's
   * words. It stays in force: replacing it would change the customer's
   * calibrated output after nothing more than an update. Checked after the
   * handshake and after each write that can change the calibrations.
   */
  _warnIfStaleLnAccel() {
    if (this._staleLnAccelWarned) return;
    let stale = false;
    try {
      stale = this.calibrationInfo?.inertial?.lnAccel?.staleDefault === true;
    } catch {
      return;
    }
    if (!stale) return;
    this._staleLnAccelWarned = true;
    this._status(
      this._sdk.STALE_LN_ACCEL_DEFAULT_WARNING ??
        "This sensor's low-noise accelerometer still has the pre-2025 default calibration (offset 2253, sensitivity 92), which reads about 17 % high on a Shimmer3. Raw data is unaffected. Recalibrate the low-noise accelerometer in Consensys to correct it.",
    );
  }

  /**
   * The web SDK takes a dump into its streaming conversion here. The library
   * applies the dump itself as it reads it, so this changes nothing. It
   * returns the inertial groups whose calibration in force came from the dump,
   * as the web SDK returns the groups the dump supplied.
   */
  applyCalibDump() {
    const info = this.calibrationInfo;
    return Object.entries(info?.inertial ?? {})
      .filter(([, v]) => v.source === "radio-dump")
      .map(([group]) => group);
  }

  // --- The event channel and audio -------------------------------------------------------------

  async supportsEventChannel() {
    const known = this.session.eventChannel;
    if (known !== null) return known;
    const r = await this.session.probeEventChannel();
    return r.complete && this.session.eventChannel === true;
  }

  async setEventStream(enabled) {
    const r = await this.session.setEventStream(!!enabled);
    return r.complete && r.enabled === !!enabled;
  }

  async getEventChannelStatus() {
    return this.session.readEventChannelStatus();
  }

  async supportsAudio() {
    const known = this.session.audio;
    if (known !== null) return known;
    const r = await this.session.probeAudio();
    return r.supported === true;
  }

  async getAudioStatus() {
    return this.session.readAudioStatus();
  }

  // --- SD card over Bluetooth ------------------------------------------------------------------

  async supportsSdTransfer() {
    const id = this._identity();
    const v =
      (id.firmwareMajor << 16) | (id.firmwareMinor << 8) | id.firmwareInternal;
    return id.hardwareVersion === 10 && v >= ((1 << 16) | (1 << 8) | 11);
  }

  /* The SD card over Bluetooth, as the SD panel and the web SDK's tree helpers
     (enumerateSdTree, downloadSdTree) call it, on the library's SD calls. A
     call the library reports as not complete throws the web SDK's
     SdTransferError with the firmware's status, which the panel reads. */

  _sdError(r, what) {
    const msg = r.message || `${what} was not complete`;
    const Err = this._sdk.SdTransferError;
    return typeof Err === "function"
      ? new Err(msg, r.status ?? -1)
      : new Error(msg);
  }

  async sdGetFreeSpace() {
    const r = await this.session.sdFreeSpace();
    if (!r.complete) throw this._sdError(r, "the SD free space");
    return { freeKB: r.figures[0], totalKB: r.figures[1] };
  }

  /* A folder, 16 entries at a time. Not the library's sdListAll: it throws a
     plain Error for a listing that is not complete, without the firmware's
     status, and the SD panel tells a folder the card does not have (FatFs
     FR_NO_FILE, FR_NO_PATH) from a failure by that status (DEV-1806). */
  async sdListDir(path) {
    const entries = [];
    for (;;) {
      const r = await this.session.sdListDirectory(path, entries.length);
      if (!r.complete) throw this._sdError(r, `the SD listing of ${path}`);
      entries.push(...r.entries);
      if (r.figures[1] !== 1 || r.entries.length === 0) break;
    }
    return entries.map((e) => sdDirEntry(e));
  }

  async sdStatFile(path) {
    const r = await this.session.sdFileInfo(path);
    if (!r.complete) throw this._sdError(r, `the SD stat of ${path}`);
    const e = r.entries[0];
    if (e) {
      const { size, isDir, fdate, ftime, mtime } = sdDirEntry(e);
      return { size, isDir, fdate, ftime, mtime };
    }
    return {
      size: r.figures[0] ?? 0,
      isDir: false,
      fdate: 0,
      ftime: 0,
      mtime: null,
    };
  }

  async sdDeletePath(path) {
    const r = await this.session.sdDelete(path);
    if (!r.complete) throw this._sdError(r, `the SD delete of ${path}`);
  }

  /**
   * Stops the download under way, once. The library sends SD_TRANSFER_ABORT
   * for every call while a download is open, and goes READY on the window's
   * closing frame without waiting for the abort's ACK. When that ACK comes
   * after the frame, the next command takes it for its reply, fails the
   * protocol, and the session ends. So the abort is sent once, and the link is
   * left quiet for a moment afterwards, for that ACK to arrive while nothing
   * is waiting and be dropped as unasked.
   */
  async sdAbortTransfer() {
    const dl = this._sdDl;
    if (!dl || dl.done) return;
    await this._sdStopDownload(dl);
  }

  async _sdStopDownload(dl) {
    if (!dl.aborting) {
      dl.aborting = true;
      this.session.sdAbort();
    }
    await dl.ended;
    await new Promise((r) => setTimeout(r, SD_ABORT_QUIET_MS));
  }

  /**
   * `windowLen` bytes of a file from `offset`, as the web SDK reads a file one
   * window at a time. The library downloads from an offset to the file's end
   * instead, so one download serves consecutive windows of the same file: the
   * bytes past a window wait for the next one. A window anywhere else stops
   * the download under way and starts another from its offset.
   */
  async sdReadFileWindow(path, offset, windowLen, opts = {}) {
    const signal = opts.signal;
    if (signal?.aborted)
      throw new DOMException("SD read aborted", "AbortError");
    let dl = this._sdDl;
    if (
      dl &&
      (dl.path !== path ||
        dl.delivered !== offset ||
        (dl.done && !dl.chunks.length))
    ) {
      if (!dl.done) await this._sdStopDownload(dl);
      dl = null;
    }
    if (!dl) dl = this._sdStartDownload(path, offset);
    let got = 0;
    const onAbort = () => dl.wake?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      while (got < windowLen) {
        if (signal?.aborted) {
          await this._sdStopDownload(dl);
          throw new DOMException("SD read aborted", "AbortError");
        }
        const chunk = dl.chunks[0];
        if (chunk) {
          const room = windowLen - got;
          const part =
            chunk.bytes.length > room
              ? chunk.bytes.subarray(0, room)
              : chunk.bytes;
          opts.onBlock?.(part, chunk.at);
          got += part.length;
          dl.delivered += part.length;
          if (part.length === chunk.bytes.length) dl.chunks.shift();
          else
            dl.chunks[0] = {
              at: chunk.at + part.length,
              bytes: chunk.bytes.subarray(part.length),
            };
          continue;
        }
        if (dl.done) break;
        await new Promise((r) => (dl.wake = r));
        dl.wake = null;
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (got === 0 && dl.done && dl.result && !dl.result.complete) {
      throw this._sdError(dl.result, `the SD read of ${path}`);
    }
    return { status: 0, nextOffset: offset + got, bytesReceived: got };
  }

  _sdStartDownload(path, offset) {
    const dl = {
      path,
      delivered: offset,
      chunks: [],
      done: false,
      aborting: false,
      result: null,
      wake: null,
      ended: null,
    };
    dl.ended = this.session
      .sdDownload(path, {
        offset,
        onData: (at, bytes) => {
          dl.chunks.push({ at, bytes });
          dl.wake?.();
        },
      })
      .then(
        (r) => {
          dl.result = r;
        },
        (e) => {
          dl.result = {
            complete: false,
            status: -1,
            message: e?.message ?? String(e),
          };
        },
      )
      .finally(() => {
        dl.done = true;
        dl.wake?.();
      });
    this._sdDl = dl;
    return dl;
  }

  // --- The factory test ------------------------------------------------------------------------

  /**
   * The firmware's factory test, as the web SDK's runFactoryTest: resolves
   * with the report. With ABI 27 its text reaches `opts.onChunk` as it
   * prints, and `opts.signal` stops the wait at once: the sensor goes on
   * printing, the library swallows the rest, and `whenFactoryTestIdle()`
   * resolves once it is READY again. `opts.timeoutMs` stops it the same way
   * and rejects as a timeout; a refused or unanswered run rejects with the
   * panel's reason (DEV-1808). An older library gives the report in one
   * piece at the end, and cannot stop waiting.
   */
  async runFactoryTest(type, opts = {}) {
    const { EventType } = this._api;
    const problem = factoryTestSuiteProblem(this._identity(), type);
    if (problem) throw new Error(`the factory test was not run: ${problem}`);
    if (EventType.FACTORY_TEST_REPORT_TEXT !== undefined) {
      let aggregate = "";
      const deadline = factoryTestDeadline(opts);
      try {
        const r = await this.session.factoryTest(type, {
          onText: (text) => {
            aggregate += text;
            opts.onChunk?.(text, aggregate);
          },
          signal: deadline.signal,
        });
        const notRun = factoryTestOutcomeError(this._api, r);
        if (notRun) throw notRun;
        return r.report;
      } catch (e) {
        if (deadline.timedOut) throw deadline.error();
        if (opts.signal?.aborted) {
          throw new DOMException(
            "the factory test was cancelled",
            "AbortError",
          );
        }
        throw e;
      } finally {
        deadline.done();
      }
    }
    let seen = "";
    const off = this._listen((e) => {
      if (e.type === EventType.FACTORY_TEST_RESULT && e.factoryTest?.report) {
        const text = e.factoryTest.report;
        if (text.length > seen.length) {
          opts.onChunk?.(text.slice(seen.length), text);
          seen = text;
        }
      }
    });
    const run = this.session.factoryTest(type);
    this._factoryTest = run.catch(() => {});
    try {
      const r = await run;
      const notRun = factoryTestOutcomeError(this._api, r);
      if (notRun) throw notRun;
      return r.report;
    } finally {
      off();
      this._factoryTest = null;
    }
  }

  async whenFactoryTestIdle() {
    if (typeof this.session?.whenFactoryTestIdle === "function") {
      await this.session.whenFactoryTestIdle();
      return;
    }
    await this._factoryTest;
  }

  // --- The Bluetooth module update -------------------------------------------------------------

  /**
   * The BLE device the module update runs over: this link's
   * `BluetoothDevice`; on a link that is not Web Bluetooth, a stand-in with
   * the same GATT shape where the page sets one (its mock's scripted OTA
   * service); else null, and there is no update.
   */
  get moduleUpdateDevice() {
    return this._moduleUpdateStandIn ?? this.device ?? null;
  }

  set moduleUpdateDevice(device) {
    this._moduleUpdateStandIn = device ?? null;
  }

  /**
   * The web SDK's `updateBtModuleFirmware`, on the library's
   * `ShimmerSession.updateModule` (bindings/HOST.md in shimmer-host-core).
   * The library decides every write and wait. The channel it runs over is
   * its own too, its `BleLink`'s over Web Bluetooth, on the BluetoothDevice
   * this link's transport already holds, so the GATT rules are the library's:
   * one update at a time per device, and nothing from a dropped connection
   * reaching a later one.
   *
   * Given to the page as the web SDK gives it:
   *  - progress as `{object, totalBytes, currentBytes}`;
   *  - the library's status texts, as sentences;
   *  - each control-point command and status to `onLog`, and a retry at a
   *    smaller write size to `onRetry`;
   *  - a cancel through `opts.signal` as an AbortError: before VERIFY the
   *    module keeps its firmware, after it the update runs to its end;
   *  - an update that did not complete as the web SDK's If820OtaError, with
   *    the module's status and whether it is worth another try;
   *  - one that did as `{bytes, crc32, chunkSize, serviceUuid, durationMs}`.
   *    The module then restarts, which drops the link, and the session ends
   *    with it.
   *
   * Where the engines differ: after dropping a link that stalled on large
   * writes, the web SDK reconnects this whole client and its session goes
   * on. The library reconnects only the update's channel, and the session
   * ends with the drop (HOST.md: the session ends after it). `onRetry` says
   * so (`sessionEnded`), and the page lets the session go as it does at the
   * module's restart.
   */
  async updateBtModuleFirmware(image, opts = {}) {
    const s = this.session;
    if (!s) throw new Error("Not connected");
    if (
      typeof s.updateModule !== "function" ||
      typeof this._core.web?.BleLink !== "function"
    ) {
      throw gap("updateBtModuleFirmware", GAPS.library.updateBtModuleFirmware);
    }
    const device = this.moduleUpdateDevice;
    if (!device?.gatt) {
      throw new Error(
        "The Bluetooth module can only be updated over a BLE (Web Bluetooth) connection.",
      );
    }
    if (this._moduleUpdate) {
      throw new Error(
        "A Bluetooth module update is already running on this device",
      );
    }
    if (opts.signal?.aborted) throw moduleUpdateCancelled();
    const sdkStatusText = this._sdk.if820OtaStatusText;
    const run = {
      device,
      opts,
      statusText: (st) =>
        typeof sdkStatusText === "function"
          ? sdkStatusText(st)
          : `status ${st}`,
      /* For onRetry: each pass's first write size, whether the update has
         dropped the link since the last, and whether the serial link went. */
      passFirst: null,
      newPass: false,
      dropped: false,
      linkLost: false,
    };
    this._moduleUpdate = run;
    this._moduleUpdateLastDevice = device;
    let offDrop = null;
    try {
      offDrop = this.transport?.onDisconnect?.(() => {
        run.linkLost = true;
      });
    } catch {
      /* a transport that cannot say: the session's end still does */
    }
    let r;
    try {
      await this._whenSessionCallsEnd(MODULE_UPDATE_IDLE_WAIT_MS);
      if (opts.signal?.aborted) throw moduleUpdateCancelled();
      r = await s.updateModule(image, {
        signal: opts.signal,
        onProgress: (sent, total) =>
          opts.onProgress?.({
            object: "firmware",
            totalBytes: total,
            currentBytes: sent,
          }),
        onStatus: (text) =>
          opts.onStatus?.(text ? text[0].toUpperCase() + text.slice(1) : text),
      });
    } finally {
      this._moduleUpdate = null;
      try {
        offDrop?.();
      } catch {
        /* nothing to undo */
      }
    }
    if (r.complete) {
      const G = this._api.IF820_UPDATE_GATT;
      return {
        bytes: r.bytes,
        crc32: r.crc32 >>> 0,
        chunkSize: r.chunk,
        serviceUuid: r.service === "secure" ? G.secureService : G.service,
        durationMs: r.durationMs,
      };
    }
    /* The update dropped the link (one that stalled), the session ended
       with it, and the connection the update reconnected for its channel is
       held by nothing now. A sensor held connected does not advertise, so
       the page could not find it again: let it go. */
    if (run.linkLost && device.gatt.connected) {
      opts.onLog?.("disconnecting the connection the update reconnected");
      try {
        device.gatt.disconnect();
      } catch {
        /* already going */
      }
    }
    if (r.cancelled) throw moduleUpdateCancelled();
    const Err = this._sdk.If820OtaError;
    if (typeof Err === "function") {
      throw new Err(r.message, { status: r.status, transient: r.transient });
    }
    throw Object.assign(new Error(r.message), {
      name: "If820OtaError",
      status: r.status,
      transient: r.transient,
    });
  }

  /**
   * Resolves once no module update holds the device: none running, and no
   * link work it gave up on still settling (the library's lease, per
   * device). The device the last update ran on as well as this link's, as
   * the web SDK's does.
   */
  whenBtModuleUpdateIdle() {
    const idle = this._core.web?.whenModuleUpdateIdle;
    if (typeof idle !== "function") return Promise.resolve();
    const devices = new Set(
      [this._moduleUpdateLastDevice, this.moduleUpdateDevice].filter(
        (d) => d?.gatt,
      ),
    );
    return Promise.all([...devices].map((d) => idle(d))).then(() => {});
  }

  /** The services the Web Bluetooth chooser must grant: the Shimmer3R's
   * serial service, and the module update's two, which are not advertised. */
  requestedOptionalServices() {
    const { SHIMMER3R_GATT, IF820_UPDATE_GATT } = this._api;
    return [
      SHIMMER3R_GATT.service,
      IF820_UPDATE_GATT.service,
      IF820_UPDATE_GATT.secureService,
    ];
  }

  /** The update channel for `TransportLink.moduleUpdate()`: the library's
   * own on the device's GATT (its BleLink's), watched for the update that
   * asks for it. */
  _moduleUpdateChannel() {
    const device = this.moduleUpdateDevice;
    const BleLink = this._core.web?.BleLink;
    if (!device?.gatt || typeof BleLink !== "function") return null;
    const channel = new BleLink(device).moduleUpdate();
    const run = this._moduleUpdate;
    return run ? watchedUpdateChannel(channel, run) : channel;
  }

  /* The library refuses an update while any call is under way; the web SDK
     queues it behind them instead. So wait, a while, for the session's calls
     to end. Its waiters are private in TypeScript, a plain Set in the built
     JavaScript (GAPS.session's kind). */
  async _whenSessionCallsEnd(ms) {
    const waiters = this.session?.waiters;
    if (!(waiters instanceof Set)) return;
    const until = performance.now() + ms;
    while (waiters.size > 0 && performance.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  // --- Internals -------------------------------------------------------------------------------

  _identity() {
    const id = this.session?.deviceIdentity;
    if (!id) throw new Error("not connected");
    return id;
  }

  _status(msg) {
    try {
      this.onStatus?.(msg);
    } catch {
      /* the page's handler */
    }
  }

  /** The packet's channels in inquiry order, by the web SDK's names: the
   * library's channel IDs (inquiryChannelIds, ABI 26) named by the web SDK's
   * own schema builder. Null when either is missing. */
  _packetOrder() {
    const ids = this.session.protocol.inquiryChannelIds;
    const build = this._sdk.buildStreamSchema;
    if (!ids?.length || typeof build !== "function") return null;
    try {
      return build(ids, "u24", { generation: this.generation }).fields.map(
        (f) => f.name,
      );
    } catch {
      return null;
    }
  }

  _frameBuilder() {
    const ch = this.session.channels;
    if (this._framesFor !== ch) {
      this._frames = createFrameBuilder(
        ch,
        this._api.Format,
        this._timeline,
        this._packetOrder(),
        this.generation,
        this.session.protocol.inquiryChannelIds ?? null,
      );
      this._framesFor = ch;
      if (this._frames.unmapped.length) {
        this._status(
          `host-core engine: channels with no web SDK name, passed through as the library names them: ${this._frames.unmapped.join(", ")}`,
        );
      }
    }
    return this._frames;
  }

  _onSample(values) {
    const cb = this.onStreamFrame;
    if (!cb) return;
    const t0 = this._meter ? performance.now() : 0;
    const oc = this._frameBuilder().build(
      values,
      this.device?.name ?? "Shimmer3R",
    );
    /* The library drops a frame whose checksum fails (and counts it in
       crcFailures), so every sample it delivers on a checked link passed. */
    oc.crcOk = this.session.protocol.crcMode > 0 ? true : null;
    if (this._meter) this._meter.frameBuilt(performance.now() - t0);
    cb(oc);
  }

  _onEvent(e) {
    /* An event carries the C ABI's values; the family's decoders read them
       (DeviceStatus.of, EventRecord.of), as the library's own session does. */
    const { EventType, DeviceStatus, EventRecord } = this._api;
    if (this._listeners) for (const l of this._listeners) l(e);
    if (e.type === EventType.DISCARDED && this._inHandshake) {
      /* What the handshake went on without, such as the pressure sensor's
         coefficients from a firmware that will not serve them (pressure and
         temperature then stream raw only), as the web SDK reports it. */
      this._status(`host-core: ${e.message}`);
    } else if (e.type === EventType.STATUS) {
      /* Every status, the handshake's and the keep-alive reads' included,
         says whether the device's clock was ever set. A clock never set
         anchors no stream (frames.js, createTimeline), as in the web SDK and
         the library's own timeline. */
      const status = DeviceStatus.of(e);
      if (typeof status?.rtcSet === "boolean") {
        this._timeline.setClockSet(status.rtcSet);
      }
      /* The page's handler is for news, as the web SDK's is: a status the
         firmware pushed unasked, or a keep-alive read's that changed. Not the
         answer to getStatus, which goes to its own caller. The library reads
         the status every 5 s while READY, to keep the link awake (the Java
         driver's TIMER_READ_STATUS_PERIOD), and says which statuses were
         pushed (statusPushed, ABI 26). A library that cannot say leaves the
         change alone to go by. */
      const p = this.session.protocol;
      const pushed = "statusPushed" in p ? p.statusPushed : null;
      const key = JSON.stringify(status);
      const changed =
        this._lastStatusKey !== undefined && key !== this._lastStatusKey;
      this._lastStatusKey = key;
      const news = pushed === true || (changed && this._statusReads === 0);
      if (news) {
        try {
          this.onDeviceStatus?.({ ...status, raw: this._statusBytes() });
        } catch {
          /* the page's handler */
        }
      }
    } else if (e.type === EventType.EVENT_RECORD && this.onEventRecord) {
      const r = EventRecord.of(e);
      const IN = this._sdk.EVENT_INPUT ?? { BUTTON: 0x01, TTL: 0x02 };
      this.onEventRecord({
        type: r.kind,
        flags: r.flags,
        seq: r.seq,
        ticks: BigInt(Math.round(r.ticks)),
        channel: r.channel,
        state: r.state,
        buttonDown: (r.state & IN.BUTTON) !== 0,
        ttlHigh: (r.state & IN.TTL) !== 0,
        dropped: r.dropped,
      });
    }
  }

  _onEnded(reason) {
    if (this._closing) return;
    this._status(`host-core session ended: ${reason}`);
    try {
      this.onDisconnect?.(new Error(reason));
    } catch {
      /* the page's handler */
    }
  }

  _listen(fn) {
    (this._listeners ??= new Set()).add(fn);
    return () => this._listeners.delete(fn);
  }

  /* ShimmerSession has no promise for some of the protocol's calls; these use
     its own step and waits, which are private in TypeScript but plain methods
     in the built JavaScript. A gap in the binding's session: GAPS.session. */
  _step(waitFor, call) {
    return this.session.step(waitFor, call);
  }

  _waitForState(states, what) {
    return this.session.waitForState(states, STEP_MS, what);
  }

  _waitForEvent(type, what) {
    return this.session.waitForEvent(type, STEP_MS, what, (e) => e);
  }
}
