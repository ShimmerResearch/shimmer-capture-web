/**
 * LogAndStream: a Shimmer3 or Shimmer3R, over Bluetooth or in its dock, as every LogAndStream
 * release speaks to a host. The package's `/logandstream`; what every family shares is the
 * package's own.
 *
 *     const p = new LogAndStreamProtocol(lib);       // lib: a HostCore
 *     const session = new ShimmerSession(lib, link); // the protocol, driven over a Link
 *
 * `ShimmerSession` drives the protocol over a `Link`; `ReconnectingSession` keeps one device
 * connected across lost links, a new session on a new link each time, timed by the library's
 * `Reconnector`, and puts back the stream as `planStreamResume` says. A device's configuration is
 * edited with `Configuration`, as the Java driver changes it: a connected device's from
 * `LogAndStreamProtocol.editConfiguration()`, other bytes' with `Configuration.fromBytes()`.
 *
 * A Shimmer3R's USB-C port, and a Shimmer3 in its dock, speak the dock protocol: `DockProtocol`,
 * which `DockSession` drives over a serial port's link (`UsbSerialLink`, from the package's `/web`,
 * in a browser).
 *
 * The files the firmware logs to its SD card are read by `SdDataFile`, as Consensys imports them;
 * a file it does not read (one logged with SD sync, for one) throws `SdDataFileError`. A logging
 * session's files are read as one recording by `SdSession`, after `chooseSessionFiles`. The files
 * the firmware writes beside a data file (the event file, the audio WAV and fingerprint) are where
 * `sdCompanionKinds` says, and read by `FileRecords`; the factory test's report by
 * `FactoryTestReport.parse` (both shared by every family).
 *
 * An event's LogAndStream values are read from it here: `DeviceStatus.of(e)` for a STATUS,
 * `SdResult.of(e)`, `DataRate.of(e)` and the rest, each null for an event that does not carry it.
 * A Shimmer3 or Shimmer3R is found over BLE by its serial services (`SHIMMER3R_GATT`,
 * `SHIMMER3_GATT`) and its names (`isShimmer`).
 */
export { LogAndStreamProtocol } from "./logandstream/protocol.js";
export { Configuration, audioModeRecordsSpeech, buttonLoggingOptions, canRecordPressesWith, joinButtonMode, soundLevelSupportedByReadback, splitButtonMode, withPressRecording, } from "./logandstream/configuration.js";
export { Imu, calibrationDefaults, calibrationDumpBytes, calibrationRecord, defaultCalibration, parseCalibrationDump, parseCalibrationRecord, } from "./logandstream/calibrationCodecs.js";
export { DockProtocol, EXPANSION_BOARD_MEMORY_SIZE, NAME_RECORD_OFFSET, NAME_RECORD_SIZE } from "./logandstream/dock.js";
export { DockSession } from "./logandstream/dockSession.js";
export { srBoards } from "./logandstream/expansionBoard.js";
export { SdListingError, ShimmerSession, } from "./logandstream/session.js";
export { ReconnectingSession, } from "./logandstream/reconnectingSession.js";
export { planStreamResume } from "./logandstream/streamResume.js";
export { SdDataFile, SdDataFileError } from "./logandstream/sdDataFile.js";
export { SdSession, chooseSessionFiles } from "./logandstream/sdSession.js";
export { sdCompanionKinds } from "./logandstream/sdCompanions.js";
export { SHIMMER3R_GATT, SHIMMER3_GATT, SHIMMER_NAME_PREFIXES, isShimmer, matchesShimmerName, shownShimmerName, } from "./logandstream/gatt.js";
export { AudioStatus, AudioSupport, ButtonLogging, ButtonMode, CalibrationSource, DataRate, DeviceStatus, DockOutcome, DockRequest, DockResult, EventChannelStatus, EventRecord, EventStreamResult, FactoryTestResult, Format, NameField, NamePlatform, NamesResult, SdCommand, SdResult, TimelineSource, } from "./logandstream/types.js";
//# sourceMappingURL=logandstream.js.map