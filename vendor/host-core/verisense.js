/**
 * Verisense: its own protocol over BLE, its data and its files. The package's `/verisense`.
 *
 *     const m = new VerisenseMessages(lib);   // lib: a HostCore
 *
 * `VerisenseMessages` builds a Verisense's requests, joins the messages it sends from its
 * notifications, and reads their payloads as named fields; `VerisenseOperationalConfig` edits its
 * operational configuration. Its data is decoded into `VerisenseDataBlock`s of samples: streamed,
 * by `VerisenseDataStream`; logged, in the files `readVerisenseFile` and `recoverVerisenseRtc`
 * read. `VerisenseSession` runs one on a link, `VerisenseDfu` updates its firmware, and
 * `VerisenseUtilities` does what a host does around one: its advertised name, its pairing PIN, the
 * names of the files it syncs. Its calibration blob is a `VerisenseCalibration`, and its factory
 * test report is read by `FactoryTestReport.parseVerisense`.
 */
export { VerisenseDataStream, VerisenseMessages, VerisenseOperationalConfig, VerisensePayloadKind, VerisenseRequest, readVerisenseFile, recoverVerisenseRtc, } from "./verisense/messages.js";
export { VERISENSE_CONNECT_RETRIES, VERISENSE_PAYLOAD_CRC_CHECK_MOST, VERISENSE_REPORT_QUIET_MIN_MS, VERISENSE_REPORT_QUIET_MS, VerisenseCause, VerisenseConnectRetry, VerisenseDebugCommand, VerisenseOperation, VerisensePpgLedTestFailure, VerisenseSession, VerisenseSessionRequest, verisenseDebugCommandName, verisenseOperationName, verisensePpgLedTestFailureName, } from "./verisense/session.js";
export { VerisenseUtilities } from "./verisense/utilities.js";
export { VERISENSE_DFU_ATTEMPTS, VERISENSE_DFU_BLE_PACKET_GAP_MS, VERISENSE_DFU_RETRY_DELAY_MS, VerisenseDfu, VerisenseDfuAttempts, verisenseUsbDfuRefused, } from "./verisense/dfu.js";
export { VerisenseCalibration, VerisenseCalibrationSensor, parseVerisenseCalibration, seedVerisenseCalibration, verisenseCalibrationCrc, verisenseCalibrationSensors, verisenseFirmwareHasCalibration, } from "./verisense/calibration.js";
//# sourceMappingURL=verisense.js.map