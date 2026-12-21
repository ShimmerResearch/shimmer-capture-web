/**
 * The page's USB-C / dock link on shimmer-host-core (DEV-1602): the web SDK's
 * `WiredShimmerClient` surface, as the page calls it, built on the library's
 * `DockSession`.
 *
 * The dock protocol has no streaming and no SD transfer, so this client has
 * neither, as the web SDK's has not. The library identifies the device and
 * reads its configuration while connecting (`DockSession.start`), so the
 * first identity and configuration reads after it are answered from that.
 *
 * The library's dock session answers through the same calls as its Bluetooth
 * session: the configuration read again, the expansion board memory, the SR
 * number, the clock set and the factory test with its report and cancel. With
 * an older library that lacks them, the reads and writes go through its own
 * request step instead, which is private in TypeScript and a plain method in
 * the built JavaScript, and each use is counted as a gap (`GAPS.session`).
 */

import { TransportLink } from "./transport-link.js";
import {
  factoryTestDeadline,
  factoryTestOutcomeError,
  factoryTestSuiteProblem,
  HostCoreGapError,
  hostCoreGapNote,
} from "./client.js";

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

/** The expansion board memory as the web SDK addresses it: host offsets
 * 0..2031, past the ID page. */
const CARD_MEM_MAX = 2032;

export class HostCoreDockClient {
  /**
   * @param {object} opts
   * @param {object} opts.transport the web SDK serial transport, tapped
   * @param {object} opts.core what `loadHostCore()` resolves with
   * @param {object} opts.sdk the web SDK namespace, for its display helpers
   */
  constructor(opts) {
    this.transport = opts.transport;
    this._core = opts.core;
    this._api = opts.core.api;
    this._sdk = opts.sdk ?? {};
    this.session = null;
    this.engine = "host-core";
    this.identity = null;

    // Callback slots, as own properties (connect-ui tells a callback slot from
    // a subscribe method by own-property).
    this.onStatus = null;
    this.onDisconnect = null;
    this.onFactoryTestStateChange = null;

    this._configFresh = false;
    this._batteryFresh = false;
    this._factoryTest = null;
    this._closing = false;
    this._memory = null;
  }

  get device() {
    return this.transport?.device ?? null;
  }

  // --- The link --------------------------------------------------------------------------------

  async connect() {
    const { DockSession, EventType } = this._api;
    if (typeof DockSession !== "function") {
      throw new HostCoreGapError(
        "USB link",
        "this shimmer-host-core build has no DockSession",
      );
    }
    const link = new TransportLink(this.transport, { description: "USB" });
    this.session = new DockSession(this._core.lib, link, {
      onEvent: (e) => {
        if (e.type === EventType.EXPANSION_BOARD_MEMORY) {
          this._memory = e.bytes ?? null;
        }
      },
      onEnded: (reason) => this._onEnded(reason),
    });
    /* The page leaves the device's clock alone unless its user presses "Set
       device clock": the Bluetooth link runs with autoClock off, and the web
       SDK's byte write sets no clock either. The library would otherwise set
       it before every configuration write, as Consensys does (C ABI 31). */
    this.session.setClockWithConfiguration?.(false);
    this._status("connecting over USB (host-core engine)…");
    const t0 = performance.now();
    await this.session.start();
    this._handshakeMs = performance.now() - t0;
    this._configFresh = true;
    this._batteryFresh = this.session.battery !== null;
    this._status(
      `host-core dock handshake ${this._handshakeMs.toFixed(0)} ms: ${this.session.identity}`,
    );
  }

  async disconnect() {
    this._closing = true;
    const s = this.session;
    if (!s) return;
    await s.close();
    this._status("Disconnected");
  }

  /** How long the library's identify-and-read took, ms. */
  get handshakeMs() {
    return this._handshakeMs ?? null;
  }

  /** The dock link has no stream to resync; kept for the web SDK's surface. */
  resyncStream() {}

  // --- Identity, from the library's connect -----------------------------------------------------

  /** As the web SDK's identify(): the MAC, the versions and the expansion board. */
  async identify() {
    const id = this._identity();
    const firmwareVersion = {
      hardwareVersion: id.hardwareVersion,
      firmwareIdentifier: id.firmwareIdentifier,
      firmwareVersionMajor: id.firmwareMajor,
      firmwareVersionMinor: id.firmwareMinor,
      firmwareVersionInternal: id.firmwareInternal,
    };
    this.identity = {
      mac: this.session.macAddress ?? "",
      hardwareVersion: id.hardwareVersion,
      firmwareVersion,
      expansionBoard: this._board(id),
    };
    return this.identity;
  }

  async readMac() {
    return this.session?.macAddress ?? "";
  }

  async readVersion() {
    return (await this.identify()).firmwareVersion;
  }

  async readExpansionBoard() {
    return this._board(this._identity());
  }

  /**
   * Programs the SR identity and reads it back, as the web SDK's
   * writeExpansionBoard: resolves with the board read back, and fails when the
   * write is refused or does not read back as written.
   */
  async writeExpansionBoard(board) {
    const args = [board.boardId, board.boardRev, board.specialRev ?? 0];
    const r =
      typeof this.session?.writeExpansionBoard === "function"
        ? await this.session.writeExpansionBoard(...args)
        : await this._request("the SR number write", () =>
            this.session.protocol.writeExpansionBoard(...args),
          );
    if (!r.complete) throw new Error(r.message);
    const readBack = this._board(this._identity());
    if (this.identity)
      this.identity = { ...this.identity, expansionBoard: readBack };
    this._status(`SR number programmed: ${r.message}`);
    return readBack;
  }

  async readBtModuleVersion() {
    const text = (await this.session.readBluetoothModuleVersion()).trim();
    const parsed = this._sdk.parseBluetoothModuleVersion
      ? this._sdk.parseBluetoothModuleVersion(text)
      : { raw: text, label: text || "not reported" };
    this._status(`Bluetooth module: ${parsed.label}`);
    return parsed;
  }

  // --- Battery ---------------------------------------------------------------------------------

  /** The battery, as the web SDK reads it. The first read after connecting is
   * answered from the library's connect, which read it. */
  async getBattery() {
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

  /** The web SDK's wired getStatus() is the battery. */
  async getStatus() {
    return this.getBattery();
  }

  // --- The clock -------------------------------------------------------------------------------

  /** Sets the device's clock from this host's, as the web SDK's
   * writeRtcFromHostTime. The library takes the time when it sends it. */
  async writeRtcFromHostTime() {
    await this.session.setRealTimeClock();
    this._status("RTC set from host time");
  }

  /**
   * A dock property read, as the web SDK's wired getConfig. The page reads one,
   * the real-world clock (`MAIN_PROCESSOR.CURR_LOCAL_TIME`), for the clock row
   * and the drift panel (common/device-clock.js), and takes its eight bytes as
   * 32768 Hz ticks. The library reads it as `readRealTimeClock`, in whole
   * milliseconds (the Java driver's rule), so the ticks are rebuilt from those,
   * to within a millisecond. Any other property is a gap.
   */
  async getConfig(arg) {
    const clock = this._sdk.UART_PROP?.MAIN_PROCESSOR?.CURR_LOCAL_TIME;
    if (!(arg === clock || (arg?.name === "CURR_LOCAL_TIME" && clock))) {
      throw new HostCoreGapError(
        `getConfig(${arg?.name ?? "?"})`,
        "the dock client reads only the real-world clock property",
      );
    }
    if (!this.session) throw new Error("not connected");
    const ms = await this.session.readRealTimeClock();
    if (typeof ms !== "number" || !Number.isFinite(ms)) {
      throw new Error("the device did not give its clock");
    }
    hostCoreGapNote(
      "dock: the clock's ticks",
      "the library gives the clock in whole milliseconds, so its 32768 Hz ticks are rebuilt to within 1 ms",
    );
    let ticks = BigInt(Math.round(ms * 32.768));
    const raw = new Uint8Array(8);
    for (let i = 0; i < 8; i++) {
      raw[i] = Number(ticks & 0xffn);
      ticks >>= 8n;
    }
    return raw;
  }

  // --- The configuration -----------------------------------------------------------------------

  /** The 384 configuration bytes. The first read after connecting, or after a
   * write (which the library reads back), is answered from that read. */
  async readInfoMemBytes() {
    if (!this._configFresh) {
      if (typeof this.session?.readConfigurationMemory === "function") {
        const length = this.session.configuration.length;
        this._configFresh = false;
        return Uint8Array.from(
          await this.session.readConfigurationMemory(0, length),
        );
      }
      const r = await this._request("the configuration read", () =>
        this.session.protocol.readConfiguration(),
      );
      if (!r.complete) throw new Error(r.message);
    }
    this._configFresh = false;
    return Uint8Array.from(this.session.configuration);
  }

  /**
   * What a configuration write does on this engine, for the Apply plan's
   * first step (buildApplyPlan, DEV-1647): the library sends the changed
   * chunks and reads them back. It would set the device's clock to this
   * host's first, as Consensys does (DEV-1642), but connect() turns that off,
   * so the label says what the session will actually do. The dock protocol
   * has no live setters, so none follow.
   */
  get configurationWrite() {
    /* A library before C ABI 31 has no such setting, and sets no clock. */
    const clock = this.session?.clockWithConfiguration === true;
    return {
      label:
        (clock
          ? "Set the sensor's clock to this computer's, then write"
          : "Write") +
        " the configuration chunks that changed, then read them back",
      live: false,
    };
  }

  /** Writes the 384 configuration bytes: the library sends the changed
   * chunks, then reads them back. Fails when it was refused or not read back
   * as written. */
  async writeInfoMemBytes(bytes) {
    if (bytes.length !== 384) {
      throw new Error(
        `writeInfoMemBytes expects 384 bytes, got ${bytes.length}`,
      );
    }
    const r = await this.session.writeConfiguration(bytes);
    if (!r.complete) throw new Error(r.message);
    this._configFresh = true;
    this._status(r.message);
  }

  // --- The expansion board memory --------------------------------------------------------------

  /** Reads expansion board memory at a host offset (0..2031, past the ID page),
   * as the web SDK's readDaughterCardMem. */
  async readDaughterCardMem(address, size) {
    if (!Number.isInteger(address) || address < 0 || address >= CARD_MEM_MAX) {
      throw new Error(
        "Daughter-card mem address must be an integer in 0..2031.",
      );
    }
    if (
      !Number.isInteger(size) ||
      size < 1 ||
      size > 128 ||
      address + size > CARD_MEM_MAX
    ) {
      throw new Error(
        "Daughter-card mem read must be 1..128 bytes within 0..2031.",
      );
    }
    if (typeof this.session?.readExpansionBoardMemory === "function") {
      return Uint8Array.from(
        await this.session.readExpansionBoardMemory(address, size),
      );
    }
    this._memory = null;
    const r = await this._request("the expansion board memory read", () =>
      this.session.protocol.readExpansionBoardMemory(address, size),
    );
    if (!r.complete) throw new Error(r.message);
    return Uint8Array.from(this._memory ?? []);
  }

  /** Writes expansion board memory at a host offset, as the web SDK's
   * writeDaughterCardMem. */
  async writeDaughterCardMem(address, data) {
    if (!Number.isInteger(address) || address < 0 || address >= CARD_MEM_MAX) {
      throw new Error(
        "Daughter-card mem address must be an integer in 0..2031.",
      );
    }
    if (
      data.length < 1 ||
      data.length > 128 ||
      address + data.length > CARD_MEM_MAX
    ) {
      throw new Error(
        "Daughter-card mem write must be 1..128 bytes within 0..2031.",
      );
    }
    const bytes = Uint8Array.from(data);
    const r =
      typeof this.session?.writeExpansionBoardMemory === "function"
        ? await this.session.writeExpansionBoardMemory(address, bytes)
        : await this._request("the expansion board memory write", () =>
            this.session.protocol.writeExpansionBoardMemory(address, bytes),
          );
    if (!r.complete) throw new Error(r.message);
    this._status(
      `Daughter-card mem write ACKed (${data.length}B @ ${address})`,
    );
  }

  // --- The factory test ------------------------------------------------------------------------

  get factoryTestState() {
    return this._factoryTest ? "running" : "idle";
  }

  /**
   * The firmware's factory test, as the web SDK's runFactoryTest: resolves
   * with the report. The dock gives the report in one piece when the test
   * ends, so `opts.onChunk` gets it once. `opts.signal` stops the wait, as
   * over Bluetooth: the sensor finishes its report, and calls made meanwhile
   * wait for it (`whenFactoryTestIdle`). `opts.timeoutMs` stops it the same
   * way and rejects as a timeout; a refused or unanswered run rejects with the
   * panel's reason (DEV-1808). An older library, whose dock session takes no
   * options, cannot stop the wait.
   */
  async runFactoryTest(type, opts = {}) {
    const problem = factoryTestSuiteProblem(this._identity(), type);
    if (problem) throw new Error(`the factory test was not run: ${problem}`);
    const s = this.session;
    const takesOptions = typeof s.whenFactoryTestIdle === "function";
    if (opts.signal && !takesOptions) {
      hostCoreGapNote(
        "dock factory test cancel",
        "the library's dock session has no cancel for the factory test",
      );
    }
    let delivered = false;
    const onText = (text) => {
      delivered = true;
      opts.onChunk?.(text, text);
    };
    const deadline = factoryTestDeadline(opts);
    const run = takesOptions
      ? s.factoryTest(type, { onText, signal: deadline.signal })
      : s.factoryTest(type);
    this._factoryTest = run.catch(() => {});
    this.onFactoryTestStateChange?.("running");
    try {
      const r = await run.catch((e) => {
        throw deadline.timedOut ? deadline.error() : e;
      });
      const notRun = factoryTestOutcomeError(this._api, r);
      if (notRun) throw notRun;
      if (r.report && !delivered) opts.onChunk?.(r.report, r.report);
      /* Refused, unanswered or cut off with nothing printed: a failure, as
         the web SDK's rejects, rather than an empty report. */
      if (!r.complete && !r.report) {
        const { FactoryTestOutcome, nameOf } = this._api;
        const why =
          FactoryTestOutcome && nameOf
            ? nameOf(FactoryTestOutcome, r.outcome)
                .toLowerCase()
                .replace("_", " ")
            : `outcome ${r.outcome}`;
        throw new Error(`the factory test did not run: ${why}`);
      }
      return r.report;
    } finally {
      deadline.done();
      this._factoryTest = null;
      this.onFactoryTestStateChange?.("idle");
    }
  }

  async whenFactoryTestIdle() {
    await this._factoryTest;
    if (typeof this.session?.whenFactoryTestIdle === "function") {
      await this.session.whenFactoryTestIdle();
    }
  }

  // --- Internals -------------------------------------------------------------------------------

  _identity() {
    const id = this.session?.protocol?.deviceIdentity;
    if (!id) throw new Error("not connected");
    return id;
  }

  /** The SR identity, as the web SDK reads it; null for an ID page that is
   * erased (0xFF) or all zero, which is no board. */
  _board(id) {
    const b = id.expansionBoardId;
    if (b === 0 || b === 0xff || b === undefined) return null;
    return {
      boardId: b,
      boardRev: id.expansionBoardRevision,
      specialRev: id.expansionBoardSpecial,
    };
  }

  /** One of the protocol's requests through the session's own request step,
   * which resolves with its DOCK_RESULT (`GAPS.session`). */
  _request(what, call) {
    const s = this.session;
    if (!s) return Promise.reject(new Error("not connected"));
    if (typeof s.request !== "function") {
      return Promise.reject(
        new HostCoreGapError(
          what,
          "the library's dock session has no request step",
        ),
      );
    }
    hostCoreGapNote(
      `dock: ${what}`,
      "the library's DockSession has no promise for it; its private request step is used",
    );
    return s.request(call);
  }

  _onEnded(reason) {
    if (this._closing) return;
    this._status(`host-core dock session ended: ${reason}`);
    try {
      this.onDisconnect?.(new Error(reason));
    } catch {
      /* the page's handler */
    }
  }

  _status(msg) {
    try {
      this.onStatus?.(msg);
    } catch {
      /* the page's handler */
    }
  }
}
