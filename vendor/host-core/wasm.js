/**
 * The core built as WebAssembly: its exports, `WasmCore`, the `Core` over them, and `loadWasm`, the
 * library on it. The package's `/wasm`, apart from what every platform shares, so that an app on an
 * engine without WebAssembly (React Native's Hermes) does not carry it.
 *
 *     const lib = await loadWasm(fetch("shimmer_host_core.wasm"));   // a browser
 *     const lib = await loadWasm(await readFile(path));                 // Node
 */
import { ABI_VERSION } from "./core.js";
import { HostCore } from "./library.js";
/** The library on the core built as WebAssembly: `new HostCore(await WasmCore.load(source))`. */
export async function loadWasm(source) {
    return new HostCore(await WasmCore.load(source));
}
const decoder = new TextDecoder();
const encoder = new TextEncoder();
/**
 * The core as WebAssembly, `shimmer_host_core.wasm`: the `Core` a browser, a worker or Node
 * runs. The module needs no imports. Here is all the work with its memory: arguments copied in and
 * freed after, results copied out, strings decoded.
 */
export class WasmCore {
    x;
    /** A uint32_t in the module's memory, for the length out-parameters. */
    scratch;
    constructor(x) {
        this.x = x;
        this.scratch = x.shimmer_host_core_buffer_alloc(4);
    }
    /** Loads the module, and checks it has the ABI version this binding is written for. */
    static async load(source) {
        const resolved = await source;
        let instance;
        if (resolved instanceof WebAssembly.Module) {
            instance = await WebAssembly.instantiate(resolved, {});
        }
        else if (typeof Response !== "undefined" && resolved instanceof Response) {
            if (!resolved.ok)
                throw new Error(`the module could not be fetched: ${resolved.status} ${resolved.statusText}`);
            instance = (await WebAssembly.instantiate(await resolved.arrayBuffer(), {})).instance;
        }
        else {
            instance = (await WebAssembly.instantiate(resolved, {})).instance;
        }
        const x = instance.exports;
        const abi = x.shimmer_host_core_abi_version();
        if (abi !== ABI_VERSION) {
            throw new Error(`the module has ABI version ${abi}; this binding needs ${ABI_VERSION}`);
        }
        return new WasmCore(x);
    }
    abiVersion() {
        return this.x.shimmer_host_core_abi_version();
    }
    version() {
        return this.text(this.x.shimmer_host_core_version()) ?? "";
    }
    // --- The protocol ----------------------------------------------------------------------------
    logandstreamNew() {
        return this.x.shimmer_host_core_logandstream_new();
    }
    logandstreamFree(p) {
        this.x.shimmer_host_core_logandstream_free(p);
    }
    logandstreamConnect(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_connect(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReceive(p, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_receive(p, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamTick(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_tick(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamStartStreaming(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_start_streaming(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamStopStreaming(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_stop_streaming(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamStartDataRateTest(p, durationMs, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_start_data_rate_test(p, durationMs, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamSetSamplingRate(p, rateHz, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_set_sampling_rate(p, rateHz, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReadBattery(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_battery(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReadStatus(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_status(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamLinkLost(p, reason, monotonicMs, wallMs) {
        return this.withText(reason, (ptr) => this.x.shimmer_host_core_logandstream_link_lost(p, ptr, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamWriteConfiguration(p, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_write_configuration(p, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamWriteExgRegisters(p, registers, monotonicMs, wallMs) {
        return this.withBytes(registers, (ptr, len) => this.x.shimmer_host_core_logandstream_write_exg_registers(p, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamWriteCalibration(p, sensorId, range, offset, sensitivity, alignment, monotonicMs, wallMs) {
        const values = [...Array.from(offset), ...Array.from(sensitivity), ...Array.from(alignment)];
        const [s, a] = [8 * offset.length, 8 * (offset.length + sensitivity.length)];
        return this.withDoubles(values, (ptr) => this.x.shimmer_host_core_logandstream_write_calibration(p, sensorId, range, ptr, ptr + s, ptr + a, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamReadRealTimeClock(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_real_time_clock(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamSetRealTimeClock(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_set_real_time_clock(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamSetRealTimeClockAt(p, atMs, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_set_real_time_clock_at(p, BigInt(atMs), BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamSetAutoClock(p, on) {
        return this.x.shimmer_host_core_logandstream_set_auto_clock(p, on ? 1 : 0);
    }
    logandstreamAutoClock(p) {
        return this.x.shimmer_host_core_logandstream_auto_clock(p);
    }
    logandstreamSetKeepAlive(p, on) {
        return this.x.shimmer_host_core_logandstream_set_keep_alive(p, on ? 1 : 0);
    }
    logandstreamKeepAlive(p) {
        return this.x.shimmer_host_core_logandstream_keep_alive(p);
    }
    logandstreamSetStreamKeepAlive(p, on) {
        return this.x.shimmer_host_core_logandstream_set_stream_keep_alive(p, on ? 1 : 0);
    }
    logandstreamStreamKeepAlive(p) {
        return this.x.shimmer_host_core_logandstream_stream_keep_alive(p);
    }
    logandstreamSetFirstStreamQuiet(p, on) {
        return this.x.shimmer_host_core_logandstream_set_first_stream_quiet(p, on ? 1 : 0);
    }
    logandstreamFirstStreamQuiet(p) {
        return this.x.shimmer_host_core_logandstream_first_stream_quiet(p);
    }
    logandstreamSetSensorClockTime(p, on) {
        return this.x.shimmer_host_core_logandstream_set_sensor_clock_time(p, on ? 1 : 0);
    }
    logandstreamSensorClockTime(p) {
        return this.x.shimmer_host_core_logandstream_sensor_clock_time(p);
    }
    logandstreamTimelineValues(p) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_timeline_values(p, this.scratch));
    }
    logandstreamStartLogging(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_start_logging(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamStopLogging(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_stop_logging(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamStartStreamingAndLogging(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_start_streaming_and_logging(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamStopStreamingAndLogging(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_stop_streaming_and_logging(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamStartFactoryTest(p, suite, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_start_factory_test(p, suite, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReadBluetoothModuleVersion(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_bluetooth_module_version(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamToggleLed(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_toggle_led(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamUpdateSdLogConfig(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_update_sd_log_config(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamSetCrcMode(p, mode, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_set_crc_mode(p, mode, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamCrcMode(p) {
        return this.x.shimmer_host_core_logandstream_crc_mode(p);
    }
    logandstreamSetHandshakeCrcMode(p, mode) {
        return this.x.shimmer_host_core_logandstream_set_handshake_crc_mode(p, mode);
    }
    logandstreamHandshakeCrcMode(p) {
        return this.x.shimmer_host_core_logandstream_handshake_crc_mode(p);
    }
    logandstreamWriteExpansionBoard(p, boardId, revision, specialRevision, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_write_expansion_board(p, boardId, revision, specialRevision, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamCrcFailures(p) {
        return Number(this.x.shimmer_host_core_logandstream_crc_failures(p));
    }
    logandstreamUpdateCalibrationDump(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_update_calibration_dump(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReadConfiguration(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_configuration(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamInquire(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_inquire(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReadCalibrationDump(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_calibration_dump(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamWriteRunningSettings(p, rateHz, sensors, gsrRange, internalExpPower, monotonicMs, wallMs) {
        return this.withBytes(sensors, (ptr, len) => this.x.shimmer_host_core_logandstream_write_running_settings(p, rateHz, ptr, len, gsrRange, internalExpPower, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamWriteCalibrationDump(p, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_write_calibration_dump(p, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamReadConfigurationMemory(p, offset, length, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_configuration_memory(p, offset, length, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamWriteConfigurationMemory(p, offset, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_write_configuration_memory(p, offset, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamReadExpansionBoardMemory(p, offset, length, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_expansion_board_memory(p, offset, length, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamWriteExpansionBoardMemory(p, offset, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_write_expansion_board_memory(p, offset, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamMemoryRead(p) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_memory_read(p, this.scratch));
    }
    logandstreamMemoryReadValues(p) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_memory_read_values(p, this.scratch));
    }
    logandstreamConfigure(p, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_configure(p, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamProbeEventChannel(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_probe_event_channel(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamSetEventStream(p, enabled, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_set_event_stream(p, enabled ? 1 : 0, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReadEventChannelStatus(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_event_channel_status(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamProbeAudio(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_probe_audio(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReadAudioStatus(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_audio_status(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamEventChannel(p) {
        return this.x.shimmer_host_core_logandstream_event_channel(p);
    }
    logandstreamAudio(p) {
        return this.x.shimmer_host_core_logandstream_audio(p);
    }
    logandstreamSdFreeSpace(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_sd_free_space(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamSdListDirectory(p, path, start, monotonicMs, wallMs) {
        return this.withText(path, (ptr) => this.x.shimmer_host_core_logandstream_sd_list_directory(p, ptr, start, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamSdFileInfo(p, path, monotonicMs, wallMs) {
        return this.withText(path, (ptr) => this.x.shimmer_host_core_logandstream_sd_file_info(p, ptr, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamSdDelete(p, path, monotonicMs, wallMs) {
        return this.withText(path, (ptr) => this.x.shimmer_host_core_logandstream_sd_delete(p, ptr, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamSdDownload(p, path, offset, monotonicMs, wallMs) {
        return this.withText(path, (ptr) => this.x.shimmer_host_core_logandstream_sd_download(p, ptr, BigInt(offset), BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamSdAbort(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_sd_abort(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamReadNames(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_read_names(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamWriteNames(p, btClassic, ble, usbProduct, usbManufacturer, monotonicMs, wallMs) {
        return this.withText(btClassic, (c) => this.withText(ble, (b) => this.withText(usbProduct, (u) => this.withText(usbManufacturer, (m) => this.x.shimmer_host_core_logandstream_write_names(p, c, b, u, m, BigInt(monotonicMs), BigInt(wallMs))))));
    }
    logandstreamRestoreStockNames(p, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_restore_stock_names(p, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamSetRebootOnDisconnect(p, arm, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_set_reboot_on_disconnect(p, arm ? 1 : 0, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamState(p) {
        return this.x.shimmer_host_core_logandstream_state(p);
    }
    logandstreamNextDeadline(p) {
        return Number(this.x.shimmer_host_core_logandstream_next_deadline(p));
    }
    logandstreamSamplingRate(p) {
        return this.x.shimmer_host_core_logandstream_sampling_rate(p);
    }
    logandstreamChannelCount(p) {
        return this.x.shimmer_host_core_logandstream_channel_count(p);
    }
    logandstreamChannelName(p, i) {
        return this.text(this.x.shimmer_host_core_logandstream_channel_name(p, i));
    }
    logandstreamChannelUnits(p, i) {
        return this.text(this.x.shimmer_host_core_logandstream_channel_units(p, i));
    }
    logandstreamChannelFormat(p, i) {
        return this.x.shimmer_host_core_logandstream_channel_format(p, i);
    }
    logandstreamConfiguration(p) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_configuration(p, this.scratch));
    }
    logandstreamCalibrationDump(p) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_calibration_dump(p, this.scratch));
    }
    logandstreamInquiryResponse(p) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_inquiry_response(p, this.scratch));
    }
    logandstreamInquiryChannelIds(p) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_inquiry_channel_ids(p, this.scratch));
    }
    logandstreamStatusBytes(p) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_status_bytes(p, this.scratch));
    }
    logandstreamStatusPushed(p) {
        return this.x.shimmer_host_core_logandstream_status_pushed(p);
    }
    logandstreamConfigRewrittenRangeCount(p) {
        return this.x.shimmer_host_core_logandstream_config_rewritten_range_count(p);
    }
    logandstreamConfigRewrittenRangeStart(p, i) {
        return this.x.shimmer_host_core_logandstream_config_rewritten_range_start(p, i);
    }
    logandstreamConfigRewrittenRangeLength(p, i) {
        return this.x.shimmer_host_core_logandstream_config_rewritten_range_length(p, i);
    }
    logandstreamConfigRewrittenRangeMask(p, i) {
        return this.x.shimmer_host_core_logandstream_config_rewritten_range_mask(p, i);
    }
    logandstreamDevice(p, item) {
        return this.x.shimmer_host_core_logandstream_device(p, item);
    }
    logandstreamMacAddress(p) {
        return this.text(this.x.shimmer_host_core_logandstream_mac_address(p));
    }
    logandstreamCalibrationCount(p) {
        return this.x.shimmer_host_core_logandstream_calibration_count(p);
    }
    logandstreamCalibrationSensorId(p, i) {
        return this.x.shimmer_host_core_logandstream_calibration_sensor_id(p, i);
    }
    logandstreamCalibrationRange(p, i) {
        return this.x.shimmer_host_core_logandstream_calibration_range(p, i);
    }
    logandstreamCalibrationSensorKey(p, i) {
        return this.text(this.x.shimmer_host_core_logandstream_calibration_sensor_key(p, i));
    }
    logandstreamCalibrationRangeLabel(p, i) {
        return this.text(this.x.shimmer_host_core_logandstream_calibration_range_label(p, i));
    }
    logandstreamCalibrationValues(p, i) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_calibration_values(p, i, this.scratch));
    }
    logandstreamCalibrationWarningCount(p) {
        return this.x.shimmer_host_core_logandstream_calibration_warning_count(p);
    }
    logandstreamCalibrationWarningKey(p, i) {
        return this.text(this.x.shimmer_host_core_logandstream_calibration_warning_key(p, i));
    }
    logandstreamCalibrationWarning(p, i) {
        return this.text(this.x.shimmer_host_core_logandstream_calibration_warning(p, i));
    }
    logandstreamSdEntryCount(p) {
        return this.x.shimmer_host_core_logandstream_sd_entry_count(p);
    }
    logandstreamSdEntryName(p, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_entry_name(p, i));
    }
    logandstreamSdEntryValues(p, i) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_sd_entry_values(p, i, this.scratch));
    }
    logandstreamNames(p, field) {
        return this.text(this.x.shimmer_host_core_logandstream_names(p, field));
    }
    logandstreamNamesValid(p) {
        return this.x.shimmer_host_core_logandstream_names_valid(p);
    }
    logandstreamNamesPlatform(p) {
        return this.x.shimmer_host_core_logandstream_names_platform(p);
    }
    logandstreamNameLimit(p, field) {
        return this.x.shimmer_host_core_logandstream_name_limit(p, field);
    }
    logandstreamNameProblem(p, field, text) {
        return this.withText(text, (t) => this.text(this.x.shimmer_host_core_logandstream_name_problem(p, field, t)));
    }
    logandstreamNamePreview(p, field, text) {
        return this.withText(text, (t) => this.text(this.x.shimmer_host_core_logandstream_name_preview(p, field, t)));
    }
    logandstreamStockName(p, field) {
        return this.text(this.x.shimmer_host_core_logandstream_stock_name(p, field));
    }
    logandstreamSdBackupPath(p, cardPath, importStamp) {
        return this.withText(cardPath, (card) => this.withText(importStamp, (stamp) => this.text(this.x.shimmer_host_core_logandstream_sd_backup_path(p, card, stamp))));
    }
    logandstreamSdCompanionKindCount() {
        return this.x.shimmer_host_core_logandstream_sd_companion_kind_count();
    }
    logandstreamSdCompanionKindName(kind) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_companion_kind_name(kind));
    }
    logandstreamSdCompanionExtensionCount(kind) {
        return this.x.shimmer_host_core_logandstream_sd_companion_extension_count(kind);
    }
    logandstreamSdCompanionExtension(kind, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_companion_extension(kind, i));
    }
    logandstreamSdCompanionPath(p, dataPath, kind, extension) {
        return this.withText(dataPath, (data) => this.text(this.x.shimmer_host_core_logandstream_sd_companion_path(p, data, kind, extension)));
    }
    logandstreamSdDataPathForCompanion(p, path) {
        return this.withText(path, (t) => this.text(this.x.shimmer_host_core_logandstream_sd_data_path_for_companion(p, t)));
    }
    logandstreamNextWrite(p) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_next_write(p, this.scratch));
    }
    logandstreamNextEvent(p) {
        return this.x.shimmer_host_core_logandstream_next_event(p);
    }
    logandstreamEventState(p) {
        return this.x.shimmer_host_core_logandstream_event_state(p);
    }
    logandstreamEventText(p) {
        return this.text(this.x.shimmer_host_core_logandstream_event_text(p));
    }
    logandstreamEventValues(p) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_event_values(p, this.scratch));
    }
    logandstreamEventPacket(p) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_event_packet(p, this.scratch));
    }
    // --- Configurations --------------------------------------------------------------------------
    logandstreamConfigNewFromDevice(p) {
        return this.x.shimmer_host_core_logandstream_config_new_from_device(p);
    }
    logandstreamConfigNewFromOlderDevice(p) {
        return this.x.shimmer_host_core_logandstream_config_new_from_older_device(p);
    }
    logandstreamConfigNew(hardware, firmwareMajor, firmwareMinor, firmwareInternal, boardId, boardRevision, boardSpecial, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_config_new(hardware, firmwareMajor, firmwareMinor, firmwareInternal, boardId, boardRevision, boardSpecial, ptr, len));
    }
    logandstreamConfigFree(c) {
        this.x.shimmer_host_core_logandstream_config_free(c);
    }
    logandstreamConfigBytes(c) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_config_bytes(c, this.scratch));
    }
    logandstreamConfigSamplingRate(c) {
        return this.x.shimmer_host_core_logandstream_config_sampling_rate(c);
    }
    logandstreamConfigSetSamplingRate(c, rateHz) {
        return this.x.shimmer_host_core_logandstream_config_set_sampling_rate(c, rateHz);
    }
    logandstreamConfigSettingCount(c) {
        return this.x.shimmer_host_core_logandstream_config_setting_count(c);
    }
    logandstreamConfigSettingKey(c, i) {
        return this.text(this.x.shimmer_host_core_logandstream_config_setting_key(c, i));
    }
    logandstreamConfigSettingLabel(c, i) {
        return this.text(this.x.shimmer_host_core_logandstream_config_setting_label(c, i));
    }
    logandstreamConfigSettingIsText(c, i) {
        return this.x.shimmer_host_core_logandstream_config_setting_is_text(c, i);
    }
    logandstreamConfigSettingReadOnly(c, i) {
        return this.text(this.x.shimmer_host_core_logandstream_config_setting_read_only(c, i));
    }
    logandstreamConfigSettingOptionCount(c, i) {
        return this.x.shimmer_host_core_logandstream_config_setting_option_count(c, i);
    }
    logandstreamConfigSettingOptionValue(c, i, j) {
        return Number(this.x.shimmer_host_core_logandstream_config_setting_option_value(c, i, j));
    }
    logandstreamConfigSettingOptionLabel(c, i, j) {
        return this.text(this.x.shimmer_host_core_logandstream_config_setting_option_label(c, i, j));
    }
    logandstreamConfigGet(c, key) {
        return this.withText(key, (k) => this.withBuffer(8, (out) => {
            const code = this.x.shimmer_host_core_logandstream_config_get(c, k, out);
            return [code, Number(new DataView(this.x.memory.buffer).getBigInt64(out, true))];
        }));
    }
    logandstreamConfigSet(c, key, value) {
        return this.withText(key, (k) => this.x.shimmer_host_core_logandstream_config_set(c, k, BigInt(value)));
    }
    logandstreamConfigGetText(c, key) {
        return this.withText(key, (k) => this.text(this.x.shimmer_host_core_logandstream_config_get_text(c, k)));
    }
    logandstreamConfigSetText(c, key, text) {
        return this.withText(key, (k) => this.withText(text, (t) => this.x.shimmer_host_core_logandstream_config_set_text(c, k, t)));
    }
    logandstreamConfigSensorCount(c) {
        return this.x.shimmer_host_core_logandstream_config_sensor_count(c);
    }
    logandstreamConfigSensorKey(c, i) {
        return this.text(this.x.shimmer_host_core_logandstream_config_sensor_key(c, i));
    }
    logandstreamConfigSensorEnabled(c, key) {
        return this.withText(key, (k) => this.x.shimmer_host_core_logandstream_config_sensor_enabled(c, k));
    }
    logandstreamConfigSetSensorEnabled(c, key, on) {
        return this.withText(key, (k) => this.x.shimmer_host_core_logandstream_config_set_sensor_enabled(c, k, on ? 1 : 0));
    }
    logandstreamConfigSensorUnavailable(c, key) {
        return this.withText(key, (k) => this.text(this.x.shimmer_host_core_logandstream_config_sensor_unavailable(c, k)));
    }
    logandstreamConfigExgModeCount(c) {
        return this.x.shimmer_host_core_logandstream_config_exg_mode_count(c);
    }
    logandstreamConfigExgModeLabel(c, i) {
        return this.text(this.x.shimmer_host_core_logandstream_config_exg_mode_label(c, i));
    }
    logandstreamConfigExgModeSensor(c, i) {
        return this.text(this.x.shimmer_host_core_logandstream_config_exg_mode_sensor(c, i));
    }
    logandstreamConfigExgMode(c) {
        return this.x.shimmer_host_core_logandstream_config_exg_mode(c);
    }
    logandstreamConfigSetExgMode(c, i) {
        return this.x.shimmer_host_core_logandstream_config_set_exg_mode(c, i);
    }
    logandstreamConfigSetExgRegisters(c, chip, registers) {
        return this.withBytes(registers, (ptr, len) => this.x.shimmer_host_core_logandstream_config_set_exg_registers(c, chip, ptr, len));
    }
    logandstreamConfigRateRowCount(c) {
        return this.x.shimmer_host_core_logandstream_config_rate_row_count(c);
    }
    logandstreamConfigRateRow(c, i) {
        return this.withBuffer(24, (out) => {
            const code = this.x.shimmer_host_core_logandstream_config_rate_row(c, i, out, out + 8, out + 16);
            const view = new DataView(this.x.memory.buffer);
            return [code, this.text(view.getUint32(out, true)), view.getFloat64(out + 8, true), view.getInt32(out + 16, true)];
        });
    }
    logandstreamConfigSettingGate(c, key) {
        return this.withText(key, (k) => this.text(this.x.shimmer_host_core_logandstream_config_setting_gate(c, k)));
    }
    logandstreamConfigNoteCount(c) {
        return this.x.shimmer_host_core_logandstream_config_note_count(c);
    }
    logandstreamConfigNote(c, i) {
        return this.text(this.x.shimmer_host_core_logandstream_config_note(c, i));
    }
    logandstreamConfigProblemCount(c) {
        return this.x.shimmer_host_core_logandstream_config_problem_count(c);
    }
    logandstreamConfigProblem(c, i) {
        return this.text(this.x.shimmer_host_core_logandstream_config_problem(c, i));
    }
    logandstreamConfigMessage(c) {
        return this.text(this.x.shimmer_host_core_logandstream_config_message(c));
    }
    logandstreamConfigSetEventChannel(c, on) {
        return this.x.shimmer_host_core_logandstream_config_set_event_channel(c, on ? 1 : 0);
    }
    logandstreamConfigSetAudio(c, on) {
        return this.x.shimmer_host_core_logandstream_config_set_audio(c, on ? 1 : 0);
    }
    logandstreamConfigApplyFirmwareRules(p, c) {
        return this.x.shimmer_host_core_logandstream_config_apply_firmware_rules(p, c);
    }
    logandstreamAudioModeRecordsSpeech(value) {
        return this.x.shimmer_host_core_logandstream_audio_mode_records_speech(value);
    }
    logandstreamConfigBoardSupport(c) {
        return this.x.shimmer_host_core_logandstream_config_board_support(c);
    }
    logandstreamConfigButtonLogModeBehaviour(c) {
        return this.x.shimmer_host_core_logandstream_config_button_log_mode_behaviour(c);
    }
    logandstreamSoundLevelSupportedByReadback(written, readBack) {
        return this.x.shimmer_host_core_logandstream_sound_level_supported_by_readback(written, readBack);
    }
    logandstreamConfigDefaultText(c, key) {
        return this.withText(key, (k) => this.text(this.x.shimmer_host_core_logandstream_config_default_text(c, k)));
    }
    logandstreamConfigBlank(c) {
        return this.x.shimmer_host_core_logandstream_config_blank(c);
    }
    logandstreamCalibrationCodecNew() {
        return this.x.shimmer_host_core_logandstream_calibration_codec_new();
    }
    logandstreamCalibrationCodecFree(c) {
        this.x.shimmer_host_core_logandstream_calibration_codec_free(c);
    }
    logandstreamCalibrationCodecParseDump(c, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_calibration_codec_parse_dump(c, ptr, len));
    }
    logandstreamCalibrationCodecStartDump(c, hardwareVersion, firmwareIdentifier, firmwareMajor, firmwareMinor, firmwareInternal) {
        return this.x.shimmer_host_core_logandstream_calibration_codec_start_dump(c, hardwareVersion, firmwareIdentifier, firmwareMajor, firmwareMinor, firmwareInternal);
    }
    logandstreamCalibrationCodecDumpHeader(c) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_calibration_codec_dump_header(c, this.scratch));
    }
    logandstreamCalibrationCodecRecordCount(c) {
        return this.x.shimmer_host_core_logandstream_calibration_codec_record_count(c);
    }
    logandstreamCalibrationCodecRecordSensorId(c, i) {
        return this.x.shimmer_host_core_logandstream_calibration_codec_record_sensor_id(c, i);
    }
    logandstreamCalibrationCodecRecordRange(c, i) {
        return this.x.shimmer_host_core_logandstream_calibration_codec_record_range(c, i);
    }
    logandstreamCalibrationCodecRecordTime(c, i) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_calibration_codec_record_time(c, i, this.scratch));
    }
    logandstreamCalibrationCodecRecordBytes(c, i) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_calibration_codec_record_bytes(c, i, this.scratch));
    }
    logandstreamCalibrationCodecAddRecord(c, sensorId, range, time, data) {
        return this.withBytes(time, (timePtr, timeLen) => this.withBytes(data, (dataPtr, dataLen) => this.x.shimmer_host_core_logandstream_calibration_codec_add_record(c, sensorId, range, timePtr, timeLen, dataPtr, dataLen)));
    }
    logandstreamCalibrationCodecDump(c) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_calibration_codec_dump(c, this.scratch));
    }
    logandstreamCalibrationCodecParseRecord(c, data, sensitivityScale) {
        return this.withBytes(data, (ptr, len) => this.doublesOut(this.x.shimmer_host_core_logandstream_calibration_codec_parse_record(c, ptr, len, sensitivityScale, this.scratch)));
    }
    logandstreamCalibrationCodecRecord(c, offset, sensitivity, alignment, sensitivityScale) {
        const values = [...Array.from(offset), ...Array.from(sensitivity), ...Array.from(alignment)];
        const [s, a] = [8 * offset.length, 8 * (offset.length + sensitivity.length)];
        return this.withDoubles(values, (ptr) => this.bytesOut(this.x.shimmer_host_core_logandstream_calibration_codec_record(c, ptr, ptr + s, ptr + a, sensitivityScale, this.scratch)));
    }
    logandstreamCalibrationCodecDefault(c, imu, sensorId, range) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_calibration_codec_default(c, imu, sensorId, range, this.scratch));
    }
    logandstreamDefaultCalibrationRanges(imu, sensorId) {
        return this.x.shimmer_host_core_logandstream_default_calibration_ranges(imu, sensorId) >>> 0;
    }
    logandstreamDefaultCalibrationRange(imu, sensorId, range) {
        return this.x.shimmer_host_core_logandstream_default_calibration_range(imu, sensorId, range);
    }
    logandstreamCalibrationSensitivityScale(sensorId) {
        return this.x.shimmer_host_core_logandstream_calibration_sensitivity_scale(sensorId);
    }
    logandstreamCalibrationUnit(sensorId) {
        return this.text(this.x.shimmer_host_core_logandstream_calibration_unit(sensorId));
    }
    logandstreamButtonModeRecordsPresses(raw) {
        return this.x.shimmer_host_core_logandstream_button_mode_records_presses(raw);
    }
    logandstreamButtonModeLogging(raw) {
        return this.x.shimmer_host_core_logandstream_button_mode_logging(raw);
    }
    logandstreamJoinButtonMode(recordsPresses, logging) {
        return this.x.shimmer_host_core_logandstream_join_button_mode(recordsPresses ? 1 : 0, logging);
    }
    logandstreamCanRecordPressesWith(logging) {
        return this.x.shimmer_host_core_logandstream_can_record_presses_with(logging);
    }
    logandstreamWithPressRecording(raw, userButtonEnable) {
        return this.x.shimmer_host_core_logandstream_with_press_recording(raw, userButtonEnable ? 1 : 0);
    }
    logandstreamButtonLoggingOptionCount() {
        return this.x.shimmer_host_core_logandstream_button_logging_option_count();
    }
    logandstreamButtonLoggingOptionValue(i) {
        return this.x.shimmer_host_core_logandstream_button_logging_option_value(i);
    }
    logandstreamButtonLoggingOptionLabel(i) {
        return this.text(this.x.shimmer_host_core_logandstream_button_logging_option_label(i));
    }
    logandstreamSrBoardCount(hardware) {
        return this.x.shimmer_host_core_logandstream_sr_board_count(hardware >>> 0);
    }
    logandstreamSrBoardId(hardware, i) {
        return this.x.shimmer_host_core_logandstream_sr_board_id(hardware >>> 0, i);
    }
    logandstreamSrBoardName(hardware, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sr_board_name(hardware >>> 0, i));
    }
    logandstreamSrBoardLabel(hardware, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sr_board_label(hardware >>> 0, i));
    }
    // --- A Verisense's messages ------------------------------------------------------------------
    verisenseNew() {
        return this.x.shimmer_host_core_verisense_new();
    }
    verisenseFree(m) {
        this.x.shimmer_host_core_verisense_free(m);
    }
    verisenseRequest(m, request, timeMs, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_verisense_request(m, request, BigInt(timeMs), ptr, len));
    }
    verisenseRequestBytes(m) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_request_bytes(m, this.scratch));
    }
    verisenseReceive(m, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_verisense_receive(m, ptr, len));
    }
    verisenseReset(m) {
        return this.x.shimmer_host_core_verisense_reset(m);
    }
    verisenseNextReceived(m) {
        return this.x.shimmer_host_core_verisense_next_received(m);
    }
    verisenseReceivedHeader(m) {
        return this.x.shimmer_host_core_verisense_received_header(m);
    }
    verisenseReceivedPayload(m) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_received_payload(m, this.scratch));
    }
    verisenseReceivedDropped(m) {
        return this.x.shimmer_host_core_verisense_received_dropped(m);
    }
    verisenseParsePayload(m, kind, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_verisense_parse_payload(m, kind, ptr, len));
    }
    verisensePayloadRecordCount(m) {
        return this.x.shimmer_host_core_verisense_payload_record_count(m);
    }
    verisensePayloadFieldCount(m, record) {
        return this.x.shimmer_host_core_verisense_payload_field_count(m, record);
    }
    verisensePayloadFieldKey(m, record, i) {
        return this.text(this.x.shimmer_host_core_verisense_payload_field_key(m, record, i));
    }
    verisensePayloadFieldNumber(m, record, i) {
        return this.x.shimmer_host_core_verisense_payload_field_number(m, record, i);
    }
    verisensePayloadFieldText(m, record, i) {
        return this.text(this.x.shimmer_host_core_verisense_payload_field_text(m, record, i));
    }
    verisenseRefusal(m) {
        return this.text(this.x.shimmer_host_core_verisense_refusal(m));
    }
    verisenseCrcCheck(data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_verisense_crc_check(ptr, len));
    }
    // --- A Verisense's operational configuration ------------------------------------------------
    verisenseConfigNew(hardwareMajor, hardwareMinor, firmwareMajor, firmwareMinor, firmwareInternal, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_verisense_config_new(hardwareMajor, hardwareMinor, firmwareMajor, firmwareMinor, firmwareInternal, ptr, len));
    }
    verisenseConfigFree(c) {
        this.x.shimmer_host_core_verisense_config_free(c);
    }
    verisenseConfigBytes(c) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_config_bytes(c, this.scratch));
    }
    verisenseConfigSettingCount(c) {
        return this.x.shimmer_host_core_verisense_config_setting_count(c);
    }
    verisenseConfigSettingKey(c, i) {
        return this.text(this.x.shimmer_host_core_verisense_config_setting_key(c, i));
    }
    verisenseConfigSettingLabel(c, i) {
        return this.text(this.x.shimmer_host_core_verisense_config_setting_label(c, i));
    }
    verisenseConfigSettingOptionCount(c, i) {
        return this.x.shimmer_host_core_verisense_config_setting_option_count(c, i);
    }
    verisenseConfigSettingOptionValue(c, i, j) {
        return Number(this.x.shimmer_host_core_verisense_config_setting_option_value(c, i, j));
    }
    verisenseConfigSettingOptionLabel(c, i, j) {
        return this.text(this.x.shimmer_host_core_verisense_config_setting_option_label(c, i, j));
    }
    verisenseConfigGet(c, key) {
        return this.withText(key, (k) => this.withBuffer(8, (out) => {
            const code = this.x.shimmer_host_core_verisense_config_get(c, k, out);
            return [code, Number(new DataView(this.x.memory.buffer).getBigInt64(out, true))];
        }));
    }
    verisenseConfigSet(c, key, value) {
        return this.withText(key, (k) => this.x.shimmer_host_core_verisense_config_set(c, k, BigInt(value)));
    }
    verisenseConfigSensorCount(c) {
        return this.x.shimmer_host_core_verisense_config_sensor_count(c);
    }
    verisenseConfigSensorKey(c, i) {
        return this.text(this.x.shimmer_host_core_verisense_config_sensor_key(c, i));
    }
    verisenseConfigSensorEnabled(c, key) {
        return this.withText(key, (k) => this.x.shimmer_host_core_verisense_config_sensor_enabled(c, k));
    }
    verisenseConfigSetSensorEnabled(c, key, on) {
        return this.withText(key, (k) => this.x.shimmer_host_core_verisense_config_set_sensor_enabled(c, k, on ? 1 : 0));
    }
    verisenseConfigNoteCount(c) {
        return this.x.shimmer_host_core_verisense_config_note_count(c);
    }
    verisenseConfigNote(c, i) {
        return this.text(this.x.shimmer_host_core_verisense_config_note(c, i));
    }
    verisenseConfigRefusal(c) {
        return this.text(this.x.shimmer_host_core_verisense_config_refusal(c));
    }
    verisenseConfigPpgNeedsAlgorithmHub(c) {
        return this.x.shimmer_host_core_verisense_config_ppg_needs_algorithm_hub(c);
    }
    verisenseConfigIssueCount(c) {
        return this.x.shimmer_host_core_verisense_config_issue_count(c);
    }
    verisenseConfigIssueKey(c, i) {
        return this.text(this.x.shimmer_host_core_verisense_config_issue_key(c, i));
    }
    verisenseConfigIssue(c, i) {
        return this.text(this.x.shimmer_host_core_verisense_config_issue(c, i));
    }
    // --- A Verisense's data: its stream, its files, their blocks ------------------------------------
    verisenseStreamNew(config) {
        return this.x.shimmer_host_core_verisense_stream_new(config);
    }
    verisenseStreamFree(s) {
        this.x.shimmer_host_core_verisense_stream_free(s);
    }
    verisenseStreamDecode(s, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_verisense_stream_decode(s, ptr, len));
    }
    verisenseStreamBlock(s) {
        return this.x.shimmer_host_core_verisense_stream_block(s);
    }
    verisenseStreamRefusal(s) {
        return this.text(this.x.shimmer_host_core_verisense_stream_refusal(s));
    }
    verisenseFilesNew() {
        return this.x.shimmer_host_core_verisense_files_new();
    }
    verisenseFilesFree(f) {
        this.x.shimmer_host_core_verisense_files_free(f);
    }
    verisenseFilesRead(f, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_verisense_files_read(f, ptr, len));
    }
    verisenseFilesRecoverRtc(f) {
        return this.x.shimmer_host_core_verisense_files_recover_rtc(f);
    }
    verisenseFilesCount(f) {
        return this.x.shimmer_host_core_verisense_files_count(f);
    }
    verisenseFilesPayloadCount(f, file) {
        return this.x.shimmer_host_core_verisense_files_payload_count(f, file);
    }
    verisenseFilesPayloadFieldCount(f, file, payload) {
        return this.x.shimmer_host_core_verisense_files_payload_field_count(f, file, payload);
    }
    verisenseFilesPayloadFieldKey(f, file, payload, i) {
        return this.text(this.x.shimmer_host_core_verisense_files_payload_field_key(f, file, payload, i));
    }
    verisenseFilesPayloadFieldNumber(f, file, payload, i) {
        return this.x.shimmer_host_core_verisense_files_payload_field_number(f, file, payload, i);
    }
    verisenseFilesPayloadFieldText(f, file, payload, i) {
        return this.text(this.x.shimmer_host_core_verisense_files_payload_field_text(f, file, payload, i));
    }
    verisenseFilesBlockCount(f, file, payload) {
        return this.x.shimmer_host_core_verisense_files_block_count(f, file, payload);
    }
    verisenseFilesBlock(f, file, payload, block) {
        return this.x.shimmer_host_core_verisense_files_block(f, file, payload, block);
    }
    verisenseFilesProblemCount(f, file) {
        return this.x.shimmer_host_core_verisense_files_problem_count(f, file);
    }
    verisenseFilesProblemFieldCount(f, file, problem) {
        return this.x.shimmer_host_core_verisense_files_problem_field_count(f, file, problem);
    }
    verisenseFilesProblemFieldKey(f, file, problem, i) {
        return this.text(this.x.shimmer_host_core_verisense_files_problem_field_key(f, file, problem, i));
    }
    verisenseFilesProblemFieldNumber(f, file, problem, i) {
        return this.x.shimmer_host_core_verisense_files_problem_field_number(f, file, problem, i);
    }
    verisenseFilesProblemFieldText(f, file, problem, i) {
        return this.text(this.x.shimmer_host_core_verisense_files_problem_field_text(f, file, problem, i));
    }
    verisenseBlockFieldCount(b) {
        return this.x.shimmer_host_core_verisense_block_field_count(b);
    }
    verisenseBlockFieldKey(b, i) {
        return this.text(this.x.shimmer_host_core_verisense_block_field_key(b, i));
    }
    verisenseBlockFieldNumber(b, i) {
        return this.x.shimmer_host_core_verisense_block_field_number(b, i);
    }
    verisenseBlockFieldText(b, i) {
        return this.text(this.x.shimmer_host_core_verisense_block_field_text(b, i));
    }
    verisenseBlockChannelCount(b) {
        return this.x.shimmer_host_core_verisense_block_channel_count(b);
    }
    verisenseBlockChannelName(b, i) {
        return this.text(this.x.shimmer_host_core_verisense_block_channel_name(b, i));
    }
    verisenseBlockChannelUnits(b, i) {
        return this.text(this.x.shimmer_host_core_verisense_block_channel_units(b, i));
    }
    verisenseBlockChannelHasRaw(b, i) {
        return this.x.shimmer_host_core_verisense_block_channel_has_raw(b, i);
    }
    verisenseBlockTimes(b) {
        return this.doublesOut(this.x.shimmer_host_core_verisense_block_times(b, this.scratch));
    }
    verisenseBlockCalibrated(b) {
        return this.doublesOut(this.x.shimmer_host_core_verisense_block_calibrated(b, this.scratch));
    }
    verisenseBlockRaw(b) {
        return this.doublesOut(this.x.shimmer_host_core_verisense_block_raw(b, this.scratch));
    }
    // --- SD data files ---------------------------------------------------------------------------
    logandstreamSdDataFileNew() {
        return this.x.shimmer_host_core_logandstream_sd_data_file_new();
    }
    logandstreamSdDataFileFree(f) {
        this.x.shimmer_host_core_logandstream_sd_data_file_free(f);
    }
    logandstreamSdDataFileReceive(f, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_sd_data_file_receive(f, ptr, len));
    }
    logandstreamSdDataFileFinish(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_finish(f);
    }
    logandstreamSdDataFileSamplingRate(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_sampling_rate(f);
    }
    logandstreamSdDataFileRecords(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_records(f);
    }
    logandstreamSdDataFileDroppedRecords(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_dropped_records(f);
    }
    logandstreamSdDataFileChannelCount(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_channel_count(f);
    }
    logandstreamSdDataFileChannelName(f, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_data_file_channel_name(f, i));
    }
    logandstreamSdDataFileChannelUnits(f, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_data_file_channel_units(f, i));
    }
    logandstreamSdDataFileChannelFormat(f, i) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_channel_format(f, i);
    }
    logandstreamSdDataFileNextEvent(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_next_event(f);
    }
    logandstreamSdDataFileEventText(f) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_data_file_event_text(f));
    }
    logandstreamSdDataFileEventValues(f) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_sd_data_file_event_values(f, this.scratch));
    }
    logandstreamSdDataFileEventPacket(f) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_sd_data_file_event_packet(f, this.scratch));
    }
    logandstreamSdDataFileButtonLogMode(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_button_log_mode(f);
    }
    logandstreamSdDataFileAudioMode(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_audio_mode(f);
    }
    logandstreamSdDataFileCalibrationWarningCount(f) {
        return this.x.shimmer_host_core_logandstream_sd_data_file_calibration_warning_count(f);
    }
    logandstreamSdDataFileCalibrationWarningKey(f, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_data_file_calibration_warning_key(f, i));
    }
    logandstreamSdDataFileCalibrationWarning(f, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_data_file_calibration_warning(f, i));
    }
    if820UpdateNew(image, firstChunk) {
        return this.withBytes(image, (ptr, len) => this.x.shimmer_host_core_if820_update_new(ptr, len, firstChunk));
    }
    if820UpdateFree(u) {
        this.x.shimmer_host_core_if820_update_free(u);
    }
    if820UpdateStart(u, monotonicMs) {
        return this.x.shimmer_host_core_if820_update_start(u, BigInt(monotonicMs));
    }
    if820UpdateOpened(u, attempt, secure, monotonicMs) {
        return this.x.shimmer_host_core_if820_update_opened(u, attempt, secure, BigInt(monotonicMs));
    }
    if820UpdateOpenFailed(u, attempt, why, transient, monotonicMs) {
        return this.withText(why, (w) => this.x.shimmer_host_core_if820_update_open_failed(u, attempt, w, transient, BigInt(monotonicMs)));
    }
    if820UpdateWritten(u, id, ok, monotonicMs) {
        return this.x.shimmer_host_core_if820_update_written(u, id, ok, BigInt(monotonicMs));
    }
    if820UpdateStatus(u, status, monotonicMs) {
        return this.x.shimmer_host_core_if820_update_status(u, status, BigInt(monotonicMs));
    }
    if820UpdateLinkLost(u, monotonicMs) {
        return this.x.shimmer_host_core_if820_update_link_lost(u, BigInt(monotonicMs));
    }
    if820UpdateCancel(u, monotonicMs) {
        return this.x.shimmer_host_core_if820_update_cancel(u, BigInt(monotonicMs));
    }
    if820UpdateTick(u, monotonicMs) {
        return this.x.shimmer_host_core_if820_update_tick(u, BigInt(monotonicMs));
    }
    if820UpdateNextDeadline(u) {
        return Number(this.x.shimmer_host_core_if820_update_next_deadline(u));
    }
    if820UpdateNextStep(u) {
        return this.x.shimmer_host_core_if820_update_next_step(u);
    }
    if820UpdateStepValues(u) {
        const ptr = this.x.shimmer_host_core_if820_update_step_values(u, this.scratch);
        return ptr ? this.doublesOut(ptr) : new Float64Array(0);
    }
    if820UpdateStepBytes(u) {
        return this.bytesOut(this.x.shimmer_host_core_if820_update_step_bytes(u, this.scratch));
    }
    if820UpdateStepText(u) {
        return this.text(this.x.shimmer_host_core_if820_update_step_text(u));
    }
    if820Unsupported(p) {
        return this.text(this.x.shimmer_host_core_if820_unsupported(p));
    }
    if820UnsupportedReason(p) {
        return this.x.shimmer_host_core_if820_unsupported_reason(p);
    }
    if820Crc32(data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_if820_crc32(ptr, len)) >>> 0;
    }
    if820ModuleVersion(p, banner) {
        return this.withText(banner, (b) => this.text(this.x.shimmer_host_core_if820_module_version(p, b)));
    }
    if820UpdateAvailable(banner, latest) {
        return this.withText(banner, (b) => this.withText(latest, (l) => this.x.shimmer_host_core_if820_update_available(b, l)));
    }
    if820UnsupportedReasonFor(p, testBuild) {
        return this.x.shimmer_host_core_if820_unsupported_reason_for(p, testBuild ? 1 : 0);
    }
    if820UnsupportedFor(p, testBuild) {
        return this.text(this.x.shimmer_host_core_if820_unsupported_for(p, testBuild ? 1 : 0));
    }
    if820ModuleBuild(p, banner) {
        return this.withText(banner, (b) => this.text(this.x.shimmer_host_core_if820_module_build(p, b)));
    }
    if820UpdateOffered(banner, version, build, replaces) {
        return this.withText(banner, (b) => this.withText(version, (v) => this.withText(build, (u) => this.withText(replaces, (r) => this.x.shimmer_host_core_if820_update_offered(b, v, u, r)))));
    }
    if820UpdateInstalled(banner, version, build) {
        return this.withText(banner, (b) => this.withText(version, (v) => this.withText(build, (u) => this.x.shimmer_host_core_if820_update_installed(b, v, u))));
    }
    logandstreamBluetoothModuleLabel(p, text) {
        return this.withText(text, (t) => this.text(this.x.shimmer_host_core_logandstream_bluetooth_module_label(p, t)));
    }
    // --- Reconnecting after a lost link (ABI 33) ---------------------------------------------------
    reconnectorNew(nowMs) {
        return this.x.shimmer_host_core_reconnector_new(BigInt(nowMs));
    }
    reconnectorNewWithPolicy(initialDelayMs, retryDelayMs, backoffFactor, maxDelayMs, attemptTimeoutMs, settleMs, maxAttempts, maxDurationMs, nowMs) {
        return this.x.shimmer_host_core_reconnector_new_with_policy(BigInt(initialDelayMs), BigInt(retryDelayMs), backoffFactor, BigInt(maxDelayMs), BigInt(attemptTimeoutMs), BigInt(settleMs), BigInt(maxAttempts), BigInt(maxDurationMs), BigInt(nowMs));
    }
    reconnectorFree(r) {
        this.x.shimmer_host_core_reconnector_free(r);
    }
    reconnectorNextDeadline(r) {
        return Number(this.x.shimmer_host_core_reconnector_next_deadline(r));
    }
    reconnectorTick(r, nowMs) {
        return this.x.shimmer_host_core_reconnector_tick(r, BigInt(nowMs));
    }
    reconnectorAttemptSucceeded(r, attempt, nowMs) {
        return this.x.shimmer_host_core_reconnector_attempt_succeeded(r, attempt, BigInt(nowMs));
    }
    reconnectorAttemptFailed(r, attempt, nowMs) {
        return this.x.shimmer_host_core_reconnector_attempt_failed(r, attempt, BigInt(nowMs));
    }
    reconnectorCancel(r) {
        return this.x.shimmer_host_core_reconnector_cancel(r);
    }
    reconnectorNextAction(r) {
        return this.x.shimmer_host_core_reconnector_next_action(r);
    }
    reconnectorActionValues(r) {
        const ptr = this.x.shimmer_host_core_reconnector_action_values(r, this.scratch);
        return ptr ? this.doublesOut(ptr) : new Float64Array(0);
    }
    logandstreamPlanStreamResume(streamingBefore, sdLoggingBefore, streamingAfter, sdLoggingAfter) {
        return this.x.shimmer_host_core_logandstream_plan_stream_resume(streamingBefore, sdLoggingBefore, streamingAfter, sdLoggingAfter);
    }
    // --- The dock protocol -----------------------------------------------------------------------
    logandstreamDockNew() {
        return this.x.shimmer_host_core_logandstream_dock_new();
    }
    logandstreamDockFree(d) {
        this.x.shimmer_host_core_logandstream_dock_free(d);
    }
    logandstreamDockConnect(d, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_connect(d, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockReceive(d, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_dock_receive(d, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamDockTick(d, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_tick(d, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockLinkLost(d, reason, monotonicMs, wallMs) {
        return this.withText(reason, (r) => this.x.shimmer_host_core_logandstream_dock_link_lost(d, r, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamDockReadBattery(d, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_read_battery(d, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockReadRealTimeClock(d, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_read_real_time_clock(d, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockSetRealTimeClock(d, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_set_real_time_clock(d, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockReadConfiguration(d, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_read_configuration(d, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockWriteConfiguration(d, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_dock_write_configuration(d, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamDockSetClockWithConfiguration(d, on) {
        return this.x.shimmer_host_core_logandstream_dock_set_clock_with_configuration(d, on ? 1 : 0);
    }
    logandstreamDockClockWithConfiguration(d) {
        return this.x.shimmer_host_core_logandstream_dock_clock_with_configuration(d);
    }
    logandstreamDockReadExpansionBoardMemory(d, offset, length, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_read_expansion_board_memory(d, offset, length, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockWriteExpansionBoardMemory(d, offset, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_dock_write_expansion_board_memory(d, offset, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamDockReadBluetoothModuleVersion(d, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_read_bluetooth_module_version(d, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockBluetoothModuleLabel(d, text) {
        return this.withText(text, (t) => this.text(this.x.shimmer_host_core_logandstream_dock_bluetooth_module_label(d, t)));
    }
    logandstreamDockStartFactoryTest(d, suite, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_start_factory_test(d, suite, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockReadClockSetTime(d, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_read_clock_set_time(d, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockClockSetTime(d) {
        return this.x.shimmer_host_core_logandstream_dock_clock_set_time(d);
    }
    logandstreamDockWriteExpansionBoardId(d, offset, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_dock_write_expansion_board_id(d, offset, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    logandstreamDockEnterBootloader(d, seconds, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_enter_bootloader(d, seconds, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockWriteExpansionBoard(d, boardId, revision, specialRevision, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_logandstream_dock_write_expansion_board(d, boardId, revision, specialRevision, BigInt(monotonicMs), BigInt(wallMs));
    }
    logandstreamDockState(d) {
        return this.x.shimmer_host_core_logandstream_dock_state(d);
    }
    logandstreamDockNextDeadline(d) {
        return Number(this.x.shimmer_host_core_logandstream_dock_next_deadline(d));
    }
    logandstreamDockMacAddress(d) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_mac_address(d));
    }
    logandstreamDockConfiguration(d) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_dock_configuration(d, this.scratch));
    }
    logandstreamDockDevice(d, item) {
        return this.x.shimmer_host_core_logandstream_dock_device(d, item);
    }
    logandstreamConfigNewFromDock(d) {
        return this.x.shimmer_host_core_logandstream_config_new_from_dock(d);
    }
    logandstreamDockCalibrationCount(d) {
        return this.x.shimmer_host_core_logandstream_dock_calibration_count(d);
    }
    logandstreamDockCalibrationSensorId(d, i) {
        return this.x.shimmer_host_core_logandstream_dock_calibration_sensor_id(d, i);
    }
    logandstreamDockCalibrationRange(d, i) {
        return this.x.shimmer_host_core_logandstream_dock_calibration_range(d, i);
    }
    logandstreamDockCalibrationSensorKey(d, i) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_calibration_sensor_key(d, i));
    }
    logandstreamDockCalibrationRangeLabel(d, i) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_calibration_range_label(d, i));
    }
    logandstreamDockCalibrationValues(d, i) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_dock_calibration_values(d, i, this.scratch));
    }
    logandstreamDockCalibrationWarningCount(d) {
        return this.x.shimmer_host_core_logandstream_dock_calibration_warning_count(d);
    }
    logandstreamDockCalibrationWarningKey(d, i) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_calibration_warning_key(d, i));
    }
    logandstreamDockCalibrationWarning(d, i) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_calibration_warning(d, i));
    }
    logandstreamDockConfigRewrittenRangeCount(d) {
        return this.x.shimmer_host_core_logandstream_dock_config_rewritten_range_count(d);
    }
    logandstreamDockConfigRewrittenRangeStart(d, i) {
        return this.x.shimmer_host_core_logandstream_dock_config_rewritten_range_start(d, i);
    }
    logandstreamDockConfigRewrittenRangeLength(d, i) {
        return this.x.shimmer_host_core_logandstream_dock_config_rewritten_range_length(d, i);
    }
    logandstreamDockConfigRewrittenRangeMask(d, i) {
        return this.x.shimmer_host_core_logandstream_dock_config_rewritten_range_mask(d, i);
    }
    logandstreamDockNextWrite(d) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_dock_next_write(d, this.scratch));
    }
    logandstreamDockNextEvent(d) {
        return this.x.shimmer_host_core_logandstream_dock_next_event(d);
    }
    logandstreamDockEventState(d) {
        return this.x.shimmer_host_core_logandstream_dock_event_state(d);
    }
    logandstreamDockEventText(d) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_event_text(d));
    }
    logandstreamDockEventValues(d) {
        const ptr = this.x.shimmer_host_core_logandstream_dock_event_values(d, this.scratch);
        return ptr ? this.doublesOut(ptr) : new Float64Array(0);
    }
    logandstreamDockEventBytes(d) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_dock_event_bytes(d, this.scratch));
    }
    logandstreamDockNamesUnsupported(d) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_names_unsupported(d));
    }
    logandstreamDockReadNames(d, record) {
        return this.withBytes(record, (ptr, len) => this.x.shimmer_host_core_logandstream_dock_read_names(d, ptr, len));
    }
    logandstreamDockNames(d, field) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_names(d, field));
    }
    logandstreamDockNamesProblem(d) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_names_problem(d));
    }
    logandstreamDockNamesPlatform(d) {
        return this.x.shimmer_host_core_logandstream_dock_names_platform(d);
    }
    logandstreamDockBuildNames(d, btClassic, ble, usbProduct, usbManufacturer) {
        return this.withText(btClassic, (c) => this.withText(ble, (b) => this.withText(usbProduct, (u) => this.withText(usbManufacturer, (m) => this.bytesOut(this.x.shimmer_host_core_logandstream_dock_build_names(d, c, b, u, m, this.scratch))))));
    }
    logandstreamDockNameLimit(d, field) {
        return this.x.shimmer_host_core_logandstream_dock_name_limit(d, field);
    }
    logandstreamDockNameProblem(d, field, text) {
        return this.withText(text, (t) => this.text(this.x.shimmer_host_core_logandstream_dock_name_problem(d, field, t)));
    }
    logandstreamDockNamePreview(d, field, text) {
        return this.withText(text, (t) => this.text(this.x.shimmer_host_core_logandstream_dock_name_preview(d, field, t)));
    }
    logandstreamDockStockName(d, field) {
        return this.text(this.x.shimmer_host_core_logandstream_dock_stock_name(d, field));
    }
    // --- A multi-slot dock's own protocol ----------------------------------------------------------
    smartdockNew() {
        return this.x.shimmer_host_core_smartdock_new();
    }
    smartdockFree(b) {
        this.x.shimmer_host_core_smartdock_free(b);
    }
    smartdockConnect(b, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_smartdock_connect(b, BigInt(monotonicMs), BigInt(wallMs));
    }
    smartdockReceive(b, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_smartdock_receive(b, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    smartdockTick(b, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_smartdock_tick(b, BigInt(monotonicMs), BigInt(wallMs));
    }
    smartdockLinkLost(b, reason, monotonicMs, wallMs) {
        return this.withText(reason, (r) => this.x.shimmer_host_core_smartdock_link_lost(b, r, BigInt(monotonicMs), BigInt(wallMs)));
    }
    smartdockReadOccupancy(b, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_smartdock_read_occupancy(b, BigInt(monotonicMs), BigInt(wallMs));
    }
    smartdockReadActiveSlot(b, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_smartdock_read_active_slot(b, BigInt(monotonicMs), BigInt(wallMs));
    }
    smartdockSelectSlot(b, slot, access, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_smartdock_select_slot(b, slot, access, BigInt(monotonicMs), BigInt(wallMs));
    }
    smartdockDisconnectAllSlots(b, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_smartdock_disconnect_all_slots(b, BigInt(monotonicMs), BigInt(wallMs));
    }
    smartdockState(b) {
        return this.x.shimmer_host_core_smartdock_state(b);
    }
    smartdockNextDeadline(b) {
        return Number(this.x.shimmer_host_core_smartdock_next_deadline(b));
    }
    smartdockBase(b, item) {
        return this.x.shimmer_host_core_smartdock_base(b, item);
    }
    smartdockSlotCount(b) {
        return this.x.shimmer_host_core_smartdock_slot_count(b);
    }
    smartdockNextWrite(b) {
        return this.bytesOut(this.x.shimmer_host_core_smartdock_next_write(b, this.scratch));
    }
    smartdockNextEvent(b) {
        return this.x.shimmer_host_core_smartdock_next_event(b);
    }
    smartdockEventState(b) {
        return this.x.shimmer_host_core_smartdock_event_state(b);
    }
    smartdockEventText(b) {
        return this.text(this.x.shimmer_host_core_smartdock_event_text(b));
    }
    smartdockEventValues(b) {
        const ptr = this.x.shimmer_host_core_smartdock_event_values(b, this.scratch);
        return ptr ? this.doublesOut(ptr) : new Float64Array(0);
    }
    // --- The NeuroLynQ Span ----------------------------------------------------------------------
    neurolynqSpanNew() {
        return this.x.shimmer_host_core_neurolynq_span_new();
    }
    neurolynqSpanFree(s) {
        this.x.shimmer_host_core_neurolynq_span_free(s);
    }
    neurolynqSpanConnect(s, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_connect(s, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanReceive(s, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_neurolynq_span_receive(s, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    neurolynqSpanTick(s, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_tick(s, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanLinkLost(s, reason, monotonicMs, wallMs) {
        return this.withText(reason, (r) => this.x.shimmer_host_core_neurolynq_span_link_lost(s, r, BigInt(monotonicMs), BigInt(wallMs)));
    }
    neurolynqSpanReadSettings(s, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_read_settings(s, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanWriteSettings(s, channel, group, address, windowTicks, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_write_settings(s, channel, group, address, windowTicks, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanSpectrumScan(s, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_spectrum_scan(s, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanSend(s, destination, payload, monotonicMs, wallMs) {
        return this.withBytes(payload, (ptr, len) => this.x.shimmer_host_core_neurolynq_span_send(s, destination, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    neurolynqSpanRequestData(s, destination, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_request_data(s, destination, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanRequestStatus(s, destination, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_request_status(s, destination, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanStartRecording(s, destination, session, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_start_recording(s, destination, session, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanStopRecording(s, destination, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_stop_recording(s, destination, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanStopAll(s, destination, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_stop_all(s, destination, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanTestCommand(s, destination, sub, led, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_test_command(s, destination, sub, led, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanSync(s, destination, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_span_sync(s, destination, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqSpanSetSweep(s, windowTicks, highestAddress) {
        return this.x.shimmer_host_core_neurolynq_span_set_sweep(s, windowTicks, highestAddress);
    }
    neurolynqSpanState(s) {
        return this.x.shimmer_host_core_neurolynq_span_state(s);
    }
    neurolynqSpanNextDeadline(s) {
        return Number(this.x.shimmer_host_core_neurolynq_span_next_deadline(s));
    }
    neurolynqSpanVersion(s, item) {
        return this.x.shimmer_host_core_neurolynq_span_version(s, item);
    }
    neurolynqSpanSettings(s, item) {
        return this.x.shimmer_host_core_neurolynq_span_settings(s, item);
    }
    neurolynqSpanNextWrite(s) {
        return this.bytesOut(this.x.shimmer_host_core_neurolynq_span_next_write(s, this.scratch));
    }
    neurolynqSpanNextEvent(s) {
        return this.x.shimmer_host_core_neurolynq_span_next_event(s);
    }
    neurolynqSpanEventState(s) {
        return this.x.shimmer_host_core_neurolynq_span_event_state(s);
    }
    neurolynqSpanEventText(s) {
        return this.text(this.x.shimmer_host_core_neurolynq_span_event_text(s));
    }
    neurolynqSpanEventValues(s) {
        const ptr = this.x.shimmer_host_core_neurolynq_span_event_values(s, this.scratch);
        return ptr ? this.doublesOut(ptr) : new Float64Array(0);
    }
    neurolynqSpanEventBytes(s) {
        return this.bytesOut(this.x.shimmer_host_core_neurolynq_span_event_bytes(s, this.scratch));
    }
    // --- A NeuroLynQ node over its own link ------------------------------------------------------
    neurolynqNodeNew() {
        return this.x.shimmer_host_core_neurolynq_node_new();
    }
    neurolynqNodeFree(n) {
        this.x.shimmer_host_core_neurolynq_node_free(n);
    }
    neurolynqNodeConnect(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_connect(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReceive(n, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_neurolynq_node_receive(n, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    neurolynqNodeTick(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_tick(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeLinkLost(n, reason, monotonicMs, wallMs) {
        return this.withText(reason, (r) => this.x.shimmer_host_core_neurolynq_node_link_lost(n, r, BigInt(monotonicMs), BigInt(wallMs)));
    }
    neurolynqNodeReadBattery(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_battery(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadRealTimeClock(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_real_time_clock(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeSetRealTimeClock(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_set_real_time_clock(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadClockSetTime(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_clock_set_time(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadInfomem(n, offset, length, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_infomem(n, offset, length, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeWriteInfomem(n, offset, data, monotonicMs, wallMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_neurolynq_node_write_infomem(n, offset, ptr, len, BigInt(monotonicMs), BigInt(wallMs)));
    }
    neurolynqNodeReadRadioSettings(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_radio_settings(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadLiveRadioSettings(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_live_radio_settings(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeWriteRadioSettings(n, channel, group, address, windowTicks, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_write_radio_settings(n, channel, group, address, windowTicks, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeSetLed(n, state, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_set_led(n, state, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeEnterBootloader(n, seconds, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_enter_bootloader(n, seconds, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadStorageInfo(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_storage_info(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadStorageSession(n, index, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_storage_session(n, index, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadStorageFiles(n, handle, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_storage_files(n, handle, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeListStorage(n, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_list_storage(n, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadStorageWindow(n, handle, file, offset, length, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_storage_window(n, handle, file, offset, length, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeReadStorageFile(n, handle, file, size, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_read_storage_file(n, handle, file, size, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeDownloadStorage(n, stamp, monotonicMs, wallMs) {
        return this.withText(stamp, (s) => this.x.shimmer_host_core_neurolynq_node_download_storage(n, s, BigInt(monotonicMs), BigInt(wallMs)));
    }
    neurolynqNodeEraseStorage(n, scope, handle, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_erase_storage(n, scope, handle, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeFormatStorage(n, mode, monotonicMs, wallMs) {
        return this.x.shimmer_host_core_neurolynq_node_format_storage(n, mode, BigInt(monotonicMs), BigInt(wallMs));
    }
    neurolynqNodeState(n) {
        return this.x.shimmer_host_core_neurolynq_node_state(n);
    }
    neurolynqNodeNextDeadline(n) {
        return Number(this.x.shimmer_host_core_neurolynq_node_next_deadline(n));
    }
    neurolynqNodeKind(n) {
        return this.x.shimmer_host_core_neurolynq_node_kind(n);
    }
    neurolynqNodeVersion(n, item) {
        return this.x.shimmer_host_core_neurolynq_node_version(n, item);
    }
    neurolynqNodeMac(n) {
        return this.text(this.x.shimmer_host_core_neurolynq_node_mac(n));
    }
    neurolynqNodeBoard(n, item) {
        return this.x.shimmer_host_core_neurolynq_node_board(n, item);
    }
    neurolynqNodeStoredSettings(n, item) {
        return this.x.shimmer_host_core_neurolynq_node_stored_settings(n, item);
    }
    neurolynqNodeClockSetTime(n) {
        return Number(this.x.shimmer_host_core_neurolynq_node_clock_set_time(n));
    }
    neurolynqNodeNextWrite(n) {
        return this.bytesOut(this.x.shimmer_host_core_neurolynq_node_next_write(n, this.scratch));
    }
    neurolynqNodeNextEvent(n) {
        return this.x.shimmer_host_core_neurolynq_node_next_event(n);
    }
    neurolynqNodeEventState(n) {
        return this.x.shimmer_host_core_neurolynq_node_event_state(n);
    }
    neurolynqNodeEventText(n) {
        return this.text(this.x.shimmer_host_core_neurolynq_node_event_text(n));
    }
    neurolynqNodeEventValues(n) {
        const ptr = this.x.shimmer_host_core_neurolynq_node_event_values(n, this.scratch);
        return ptr ? this.doublesOut(ptr) : new Float64Array(0);
    }
    neurolynqNodeEventBytes(n) {
        return this.bytesOut(this.x.shimmer_host_core_neurolynq_node_event_bytes(n, this.scratch));
    }
    // --- A NeuroLynQ node's files ----------------------------------------------------------------
    neurolynqGqFileCheck(data, recordBytes, mac) {
        return this.withBytes(data, (ptr, len) => this.withText(mac, (macPtr) => this.x.shimmer_host_core_neurolynq_gq_file_check(ptr, len, recordBytes, macPtr)));
    }
    neurolynqGqFileFree(file) {
        this.x.shimmer_host_core_neurolynq_gq_file_free(file);
    }
    neurolynqGqFileRefusal(file) {
        return this.text(this.x.shimmer_host_core_neurolynq_gq_file_refusal(file));
    }
    neurolynqGqFileFieldCount(file) {
        return this.x.shimmer_host_core_neurolynq_gq_file_field_count(file);
    }
    neurolynqGqFileFieldKey(file, i) {
        return this.text(this.x.shimmer_host_core_neurolynq_gq_file_field_key(file, i));
    }
    neurolynqGqFileFieldNumber(file, i) {
        return this.x.shimmer_host_core_neurolynq_gq_file_field_number(file, i);
    }
    neurolynqGqFileFieldText(file, i) {
        return this.text(this.x.shimmer_host_core_neurolynq_gq_file_field_text(file, i));
    }
    neurolynqGqFileProblemCount(file) {
        return this.x.shimmer_host_core_neurolynq_gq_file_problem_count(file);
    }
    neurolynqGqFileProblem(file, i) {
        return this.text(this.x.shimmer_host_core_neurolynq_gq_file_problem(file, i));
    }
    neurolynqGqFileRecordCount(file) {
        return this.x.shimmer_host_core_neurolynq_gq_file_record_count(file);
    }
    neurolynqGqFileRecords(file, column) {
        return this.doublesOut(this.x.shimmer_host_core_neurolynq_gq_file_records(file, column, this.scratch));
    }
    neurolynqNodeBackupPlanNew() {
        return this.x.shimmer_host_core_neurolynq_node_backup_plan_new();
    }
    neurolynqNodeBackupPlanFree(plan) {
        this.x.shimmer_host_core_neurolynq_node_backup_plan_free(plan);
    }
    neurolynqNodeBackupPlanAddSession(plan, handle, dbSession, trialFolder, sessionFolder) {
        return this.withText(trialFolder, (trial) => this.withText(sessionFolder, (session) => this.x.shimmer_host_core_neurolynq_node_backup_plan_add_session(plan, handle, dbSession, trial, session)));
    }
    neurolynqNodeBackupPlanAddFile(plan, file, size) {
        return this.x.shimmer_host_core_neurolynq_node_backup_plan_add_file(plan, file, size);
    }
    neurolynqNodeBackupPlanMake(plan, mac, stamp) {
        return this.withText(mac, (macPtr) => this.withText(stamp, (stampPtr) => this.x.shimmer_host_core_neurolynq_node_backup_plan_make(plan, macPtr, stampPtr)));
    }
    neurolynqNodeBackupPlanRefusal(plan) {
        return this.text(this.x.shimmer_host_core_neurolynq_node_backup_plan_refusal(plan));
    }
    neurolynqNodeBackupPlanMac(plan) {
        return this.text(this.x.shimmer_host_core_neurolynq_node_backup_plan_mac(plan));
    }
    neurolynqNodeBackupPlanStamp(plan) {
        return this.text(this.x.shimmer_host_core_neurolynq_node_backup_plan_stamp(plan));
    }
    neurolynqNodeBackupPlanBytes(plan) {
        return Number(this.x.shimmer_host_core_neurolynq_node_backup_plan_bytes(plan));
    }
    neurolynqNodeBackupPlanFileCount(plan) {
        return this.x.shimmer_host_core_neurolynq_node_backup_plan_file_count(plan);
    }
    neurolynqNodeBackupPlanFilePath(plan, i) {
        return this.text(this.x.shimmer_host_core_neurolynq_node_backup_plan_file_path(plan, i));
    }
    neurolynqNodeBackupPlanFileSession(plan, i) {
        return this.x.shimmer_host_core_neurolynq_node_backup_plan_file_session(plan, i);
    }
    neurolynqNodeBackupPlanFileHandle(plan, i) {
        return this.x.shimmer_host_core_neurolynq_node_backup_plan_file_handle(plan, i);
    }
    neurolynqNodeBackupPlanFileNumber(plan, i) {
        return this.x.shimmer_host_core_neurolynq_node_backup_plan_file_number(plan, i);
    }
    neurolynqNodeBackupPlanFileSize(plan, i) {
        return Number(this.x.shimmer_host_core_neurolynq_node_backup_plan_file_size(plan, i));
    }
    neurolynqNodeBackupPlanVerify(plan, i, data, deviceMac) {
        return this.withBytes(data, (ptr, len) => this.withText(deviceMac, (macPtr) => this.text(this.x.shimmer_host_core_neurolynq_node_backup_plan_verify(plan, i, ptr, len, macPtr))));
    }
    neurolynqNodeStorageRefusal(state, flags) {
        return this.text(this.x.shimmer_host_core_neurolynq_node_storage_refusal(state, flags));
    }
    // --- A NeuroLynQ trial's plan --------------------------------------------------------------
    neurolynqSlotIndex(address) {
        return this.x.shimmer_host_core_neurolynq_slot_index(address);
    }
    neurolynqAddressesCollide(a, b) {
        return this.x.shimmer_host_core_neurolynq_addresses_collide(a, b);
    }
    neurolynqWindowMs(ticks) {
        return this.x.shimmer_host_core_neurolynq_window_ms(ticks);
    }
    neurolynqWindowTicks(windowMs) {
        return this.x.shimmer_host_core_neurolynq_window_ticks(windowMs) >>> 0;
    }
    neurolynqSlotOffsetMs(address, windowMs) {
        return this.x.shimmer_host_core_neurolynq_slot_offset_ms(address, windowMs);
    }
    neurolynqSweepDurationMs(addresses, windowMs) {
        return this.withBytes(addresses, (ptr, len) => this.x.shimmer_host_core_neurolynq_sweep_duration_ms(ptr, len, windowMs));
    }
    neurolynqMaxNodesPerSpan(samplingHz, windowMs) {
        return this.x.shimmer_host_core_neurolynq_max_nodes_per_span(samplingHz, windowMs) >>> 0;
    }
    neurolynqSlotFitNew() {
        return this.x.shimmer_host_core_neurolynq_slot_fit_new();
    }
    neurolynqSlotFitFree(f) {
        this.x.shimmer_host_core_neurolynq_slot_fit_free(f);
    }
    neurolynqSlotFitAdd(f, address, offsetMs) {
        return this.x.shimmer_host_core_neurolynq_slot_fit_add(f, address, offsetMs);
    }
    neurolynqSlotFitValues(f) {
        return this.doublesOut(this.x.shimmer_host_core_neurolynq_slot_fit_values(f, this.scratch));
    }
    neurolynqChannelValue(spectrum, channel, item) {
        return this.withSpectrum(spectrum, (ptr) => this.x.shimmer_host_core_neurolynq_channel_value(ptr, channel, item));
    }
    neurolynqChannelRanked(spectrum, allowed, metric, place) {
        return this.withSpectrum(spectrum, (ptr) => this.x.shimmer_host_core_neurolynq_channel_ranked(ptr, allowed, metric, place));
    }
    neurolynqChannelRated(spectrum, metric) {
        return this.withSpectrum(spectrum, (ptr) => this.x.shimmer_host_core_neurolynq_channel_rated(ptr, metric));
    }
    neurolynqChannelAssigned(spectrum, allowed, metric, span) {
        return this.withSpectrum(spectrum, (ptr) => this.x.shimmer_host_core_neurolynq_channel_assigned(ptr, allowed, metric, span));
    }
    neurolynqSpectrumSurveyNew(samplesToGet, percentile) {
        return this.x.shimmer_host_core_neurolynq_spectrum_survey_new(samplesToGet, percentile);
    }
    neurolynqSpectrumSurveyFree(s) {
        this.x.shimmer_host_core_neurolynq_spectrum_survey_free(s);
    }
    neurolynqSpectrumSurveyAdd(s, spectrum) {
        return this.withSpectrum(spectrum, (ptr) => this.x.shimmer_host_core_neurolynq_spectrum_survey_add(s, ptr));
    }
    neurolynqSpectrumSurveySweeps(s) {
        return this.x.shimmer_host_core_neurolynq_spectrum_survey_sweeps(s) >>> 0;
    }
    neurolynqSpectrumSurveyComplete(s) {
        return this.x.shimmer_host_core_neurolynq_spectrum_survey_complete(s);
    }
    neurolynqSpectrumSurveyProgress(s) {
        return this.x.shimmer_host_core_neurolynq_spectrum_survey_progress(s);
    }
    neurolynqSpectrumSurveyReduce(s) {
        return this.doublesOut(this.x.shimmer_host_core_neurolynq_spectrum_survey_reduce(s, this.scratch));
    }
    neurolynqTrialPlanNew() {
        return this.x.shimmer_host_core_neurolynq_trial_plan_new();
    }
    neurolynqTrialPlanFree(p) {
        this.x.shimmer_host_core_neurolynq_trial_plan_free(p);
    }
    neurolynqTrialPlanSet(p, option, value) {
        return this.x.shimmer_host_core_neurolynq_trial_plan_set(p, option, value);
    }
    neurolynqTrialPlanAddIdInUse(p, channel, id) {
        return this.x.shimmer_host_core_neurolynq_trial_plan_add_id_in_use(p, channel, id);
    }
    neurolynqTrialPlanPair(p, channels, nodes) {
        return this.withBytes(channels, (ptr, len) => this.x.shimmer_host_core_neurolynq_trial_plan_pair(p, ptr, len, nodes));
    }
    neurolynqTrialPlanPlan(p, spectrum, allowed, metric, spans, nodes) {
        return this.withSpectrum(spectrum, (ptr) => this.x.shimmer_host_core_neurolynq_trial_plan_plan(p, ptr, allowed, metric, spans, nodes));
    }
    neurolynqTrialPlanValue(p, item) {
        return this.x.shimmer_host_core_neurolynq_trial_plan_value(p, item);
    }
    neurolynqTrialPlanSpan(p, span, item) {
        return this.x.shimmer_host_core_neurolynq_trial_plan_span(p, span, item);
    }
    neurolynqTrialPlanNode(p, node, item) {
        return this.x.shimmer_host_core_neurolynq_trial_plan_node(p, node, item);
    }
    neurolynqTrialPlanNodeText(p, node) {
        return this.text(this.x.shimmer_host_core_neurolynq_trial_plan_node_text(p, node));
    }
    // --- A serial port's probe -----------------------------------------------------------------
    neurolynqUsbPortKind(vendor, product) {
        return this.x.shimmer_host_core_neurolynq_usb_port_kind(vendor, product);
    }
    neurolynqPortProbeNew(usbVendor, usbProduct, timeoutMs, nativeFirst) {
        return this.x.shimmer_host_core_neurolynq_port_probe_new(usbVendor, usbProduct, timeoutMs, nativeFirst);
    }
    neurolynqPortProbeFree(p) {
        this.x.shimmer_host_core_neurolynq_port_probe_free(p);
    }
    neurolynqPortProbeStart(p, monotonicMs) {
        return this.x.shimmer_host_core_neurolynq_port_probe_start(p, BigInt(monotonicMs));
    }
    neurolynqPortProbeReceive(p, data, monotonicMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_neurolynq_port_probe_receive(p, ptr, len, BigInt(monotonicMs)));
    }
    neurolynqPortProbeTick(p, monotonicMs) {
        return this.x.shimmer_host_core_neurolynq_port_probe_tick(p, BigInt(monotonicMs));
    }
    neurolynqPortProbeNextDeadline(p) {
        return Number(this.x.shimmer_host_core_neurolynq_port_probe_next_deadline(p));
    }
    neurolynqPortProbeNextWrite(p) {
        return this.bytesOut(this.x.shimmer_host_core_neurolynq_port_probe_next_write(p, this.scratch));
    }
    neurolynqPortProbeRole(p) {
        return this.x.shimmer_host_core_neurolynq_port_probe_role(p);
    }
    neurolynqPortProbeVersion(p, item) {
        return this.x.shimmer_host_core_neurolynq_port_probe_version(p, item);
    }
    neurolynqPortProbeStepCount(p) {
        return this.x.shimmer_host_core_neurolynq_port_probe_step_count(p) >>> 0;
    }
    neurolynqPortProbeStepText(p, step, item) {
        return this.text(this.x.shimmer_host_core_neurolynq_port_probe_step_text(p, step, item));
    }
    // --- SD sessions ---------------------------------------------------------------------------
    logandstreamSdSessionNew() {
        return this.x.shimmer_host_core_logandstream_sd_session_new();
    }
    logandstreamSdSessionFree(s) {
        this.x.shimmer_host_core_logandstream_sd_session_free(s);
    }
    logandstreamSdSessionChooseFiles(s, names) {
        return this.withText(names, (t) => this.x.shimmer_host_core_logandstream_sd_session_choose_files(s, t));
    }
    logandstreamSdSessionFileName(s, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_session_file_name(s, i));
    }
    logandstreamSdSessionRefusal(s) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_session_refusal(s));
    }
    logandstreamSdSessionStartFile(s, name) {
        return this.withText(name, (t) => this.x.shimmer_host_core_logandstream_sd_session_start_file(s, t));
    }
    logandstreamSdSessionReceive(s, data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_sd_session_receive(s, ptr, len));
    }
    logandstreamSdSessionFinishFile(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_finish_file(s);
    }
    logandstreamSdSessionFinish(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_finish(s);
    }
    logandstreamSdSessionSamplingRate(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_sampling_rate(s);
    }
    logandstreamSdSessionRecords(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_records(s);
    }
    logandstreamSdSessionDroppedRecords(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_dropped_records(s);
    }
    logandstreamSdSessionChannelCount(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_channel_count(s);
    }
    logandstreamSdSessionChannelName(s, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_session_channel_name(s, i));
    }
    logandstreamSdSessionChannelUnits(s, i) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_session_channel_units(s, i));
    }
    logandstreamSdSessionChannelFormat(s, i) {
        return this.x.shimmer_host_core_logandstream_sd_session_channel_format(s, i);
    }
    logandstreamSdSessionNextEvent(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_next_event(s);
    }
    logandstreamSdSessionEventText(s) {
        return this.text(this.x.shimmer_host_core_logandstream_sd_session_event_text(s));
    }
    logandstreamSdSessionEventValues(s) {
        return this.doublesOut(this.x.shimmer_host_core_logandstream_sd_session_event_values(s, this.scratch));
    }
    logandstreamSdSessionEventPacket(s) {
        return this.bytesOut(this.x.shimmer_host_core_logandstream_sd_session_event_packet(s, this.scratch));
    }
    logandstreamSdSessionButtonLogMode(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_button_log_mode(s);
    }
    logandstreamSdSessionAudioMode(s) {
        return this.x.shimmer_host_core_logandstream_sd_session_audio_mode(s);
    }
    // --- The factory test report -----------------------------------------------------------------
    logandstreamFactoryTestReportParse(text) {
        return this.withText(text, (t) => this.x.shimmer_host_core_logandstream_factory_test_report_parse(t));
    }
    factoryTestReportFree(r) {
        this.x.shimmer_host_core_factory_test_report_free(r);
    }
    factoryTestReportRecordCount(r) {
        return this.x.shimmer_host_core_factory_test_report_record_count(r);
    }
    factoryTestReportFieldCount(r, record) {
        return this.x.shimmer_host_core_factory_test_report_field_count(r, record);
    }
    factoryTestReportFieldKey(r, record, i) {
        return this.text(this.x.shimmer_host_core_factory_test_report_field_key(r, record, i));
    }
    factoryTestReportFieldNumber(r, record, i) {
        return this.x.shimmer_host_core_factory_test_report_field_number(r, record, i);
    }
    factoryTestReportFieldText(r, record, i) {
        return this.text(this.x.shimmer_host_core_factory_test_report_field_text(r, record, i));
    }
    factoryTestReportFailedCount(r) {
        return this.x.shimmer_host_core_factory_test_report_failed_count(r);
    }
    factoryTestReportFailedNumber(r, i) {
        return this.x.shimmer_host_core_factory_test_report_failed_number(r, i);
    }
    factoryTestReportFailedTest(r, i) {
        return this.text(this.x.shimmer_host_core_factory_test_report_failed_test(r, i));
    }
    // --- A Verisense on one link, its firmware update, its calibration blob and its report ------
    verisenseSessionNew() {
        return this.x.shimmer_host_core_verisense_session_new();
    }
    verisenseSessionFree(s) {
        this.x.shimmer_host_core_verisense_session_free(s);
    }
    verisenseSessionConnect(s, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_connect(s, BigInt(monotonicMs));
    }
    verisenseSessionReceive(s, data, monotonicMs) {
        return this.withBytes(data, (dataPtr, dataLen) => this.x.shimmer_host_core_verisense_session_receive(s, dataPtr, dataLen, BigInt(monotonicMs)));
    }
    verisenseSessionTick(s, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_tick(s, BigInt(monotonicMs));
    }
    verisenseSessionLinkLost(s, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_link_lost(s, BigInt(monotonicMs));
    }
    verisenseSessionStartStreaming(s, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_start_streaming(s, BigInt(monotonicMs));
    }
    verisenseSessionStopStreaming(s, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_stop_streaming(s, BigInt(monotonicMs));
    }
    verisenseSessionWriteOperationalConfig(s, data, monotonicMs) {
        return this.withBytes(data, (dataPtr, dataLen) => this.x.shimmer_host_core_verisense_session_write_operational_config(s, dataPtr, dataLen, BigInt(monotonicMs)));
    }
    verisenseSessionSync(s, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_sync(s, BigInt(monotonicMs));
    }
    verisenseSessionState(s) {
        return this.x.shimmer_host_core_verisense_session_state(s);
    }
    verisenseSessionNextDeadline(s) {
        return Number(this.x.shimmer_host_core_verisense_session_next_deadline(s));
    }
    verisenseSessionProductionFieldCount(s) {
        return this.x.shimmer_host_core_verisense_session_production_field_count(s);
    }
    verisenseSessionProductionFieldKey(s, i) {
        return this.text(this.x.shimmer_host_core_verisense_session_production_field_key(s, i));
    }
    verisenseSessionProductionFieldNumber(s, i) {
        return this.x.shimmer_host_core_verisense_session_production_field_number(s, i);
    }
    verisenseSessionProductionFieldText(s, i) {
        return this.text(this.x.shimmer_host_core_verisense_session_production_field_text(s, i));
    }
    verisenseSessionOperational(s) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_session_operational(s, this.scratch));
    }
    verisenseSessionNextWrite(s) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_session_next_write(s, this.scratch));
    }
    verisenseSessionWriteWithResponse(s) {
        return this.x.shimmer_host_core_verisense_session_write_with_response(s);
    }
    verisenseSessionNextEvent(s) {
        return this.x.shimmer_host_core_verisense_session_next_event(s);
    }
    verisenseSessionEventState(s) {
        return this.x.shimmer_host_core_verisense_session_event_state(s);
    }
    verisenseSessionEventText(s) {
        return this.text(this.x.shimmer_host_core_verisense_session_event_text(s));
    }
    verisenseSessionEventValues(s) {
        return this.doublesOut(this.x.shimmer_host_core_verisense_session_event_values(s, this.scratch));
    }
    verisenseSessionEventBytes(s) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_session_event_bytes(s, this.scratch));
    }
    verisenseSessionReadCalibration(s, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_read_calibration(s, BigInt(monotonicMs));
    }
    verisenseSessionWriteCalibration(s, data, monotonicMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_verisense_session_write_calibration(s, ptr, len, BigInt(monotonicMs)));
    }
    verisenseSessionMax86xxxLedTest(s, start, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_max86xxx_led_test(s, start ? 1 : 0, BigInt(monotonicMs));
    }
    verisenseSessionDebugCommand(s, command, arg0, arg1, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_debug_command(s, command, arg0, arg1, BigInt(monotonicMs));
    }
    verisenseSessionRunFactoryTestReport(s, hardwareMajor, hardwareMinor, hardwareInternal, suite, quietMs, monotonicMs) {
        return this.x.shimmer_host_core_verisense_session_run_factory_test_report(s, hardwareMajor, hardwareMinor, hardwareInternal, suite, BigInt(quietMs), BigInt(monotonicMs));
    }
    verisenseConnectRetryNew(retries) {
        return this.x.shimmer_host_core_verisense_connect_retry_new(retries);
    }
    verisenseConnectRetryFree(r) {
        this.x.shimmer_host_core_verisense_connect_retry_free(r);
    }
    verisenseConnectRetryBegin(r) {
        return this.x.shimmer_host_core_verisense_connect_retry_begin(r);
    }
    verisenseConnectRetryCancel(r) {
        return this.x.shimmer_host_core_verisense_connect_retry_cancel(r);
    }
    verisenseConnectRetryFailed(r, cause) {
        return this.x.shimmer_host_core_verisense_connect_retry_failed(r, cause);
    }
    verisenseConnectRetryAgain(r) {
        return this.x.shimmer_host_core_verisense_connect_retry_again(r);
    }
    verisenseConnectRetryReason(r) {
        return this.text(this.x.shimmer_host_core_verisense_connect_retry_reason(r));
    }
    verisenseDfuNew(transport, writeSize, packetGapMs, init, image, pingId, objectAttempts, requestTimeoutMs) {
        return this.withBytes(init, (initPtr, initLen) => this.withBytes(image, (imagePtr, imageLen) => this.x.shimmer_host_core_verisense_dfu_new(transport, writeSize, packetGapMs, initPtr, initLen, imagePtr, imageLen, pingId, objectAttempts, requestTimeoutMs)));
    }
    verisenseDfuNewButtonless() {
        return this.x.shimmer_host_core_verisense_dfu_new_buttonless();
    }
    verisenseDfuFree(d) {
        this.x.shimmer_host_core_verisense_dfu_free(d);
    }
    verisenseDfuStart(d, monotonicMs) {
        return this.x.shimmer_host_core_verisense_dfu_start(d, BigInt(monotonicMs));
    }
    verisenseDfuReceived(d, data, monotonicMs) {
        return this.withBytes(data, (dataPtr, dataLen) => this.x.shimmer_host_core_verisense_dfu_received(d, dataPtr, dataLen, BigInt(monotonicMs)));
    }
    verisenseDfuWritten(d, id, ok, monotonicMs) {
        return this.x.shimmer_host_core_verisense_dfu_written(d, id, ok, BigInt(monotonicMs));
    }
    verisenseDfuLinkLost(d, monotonicMs) {
        return this.x.shimmer_host_core_verisense_dfu_link_lost(d, BigInt(monotonicMs));
    }
    verisenseDfuCancel(d, monotonicMs) {
        return this.x.shimmer_host_core_verisense_dfu_cancel(d, BigInt(monotonicMs));
    }
    verisenseDfuTick(d, monotonicMs) {
        return this.x.shimmer_host_core_verisense_dfu_tick(d, BigInt(monotonicMs));
    }
    verisenseDfuNextDeadline(d) {
        return Number(this.x.shimmer_host_core_verisense_dfu_next_deadline(d));
    }
    verisenseDfuWriteSize(d) {
        return this.x.shimmer_host_core_verisense_dfu_write_size(d);
    }
    verisenseDfuNextStep(d) {
        return this.x.shimmer_host_core_verisense_dfu_next_step(d);
    }
    verisenseDfuStepValues(d) {
        return this.doublesOut(this.x.shimmer_host_core_verisense_dfu_step_values(d, this.scratch));
    }
    verisenseDfuStepBytes(d) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_dfu_step_bytes(d, this.scratch));
    }
    verisenseDfuStepText(d) {
        return this.text(this.x.shimmer_host_core_verisense_dfu_step_text(d));
    }
    verisenseDfuAttemptsNew(stage, total) {
        return this.x.shimmer_host_core_verisense_dfu_attempts_new(stage, total);
    }
    verisenseDfuAttemptsFree(a) {
        this.x.shimmer_host_core_verisense_dfu_attempts_free(a);
    }
    verisenseDfuAttemptsTotal(a) {
        return this.x.shimmer_host_core_verisense_dfu_attempts_total(a);
    }
    verisenseDfuAttemptsAttempt(a) {
        return this.x.shimmer_host_core_verisense_dfu_attempts_attempt(a);
    }
    verisenseDfuAttemptsFailed(a, complete, cancelled, transient) {
        return this.x.shimmer_host_core_verisense_dfu_attempts_failed(a, complete, cancelled, transient);
    }
    verisenseDfuAttemptsStatus(a) {
        return this.text(this.x.shimmer_host_core_verisense_dfu_attempts_status(a));
    }
    verisenseUsbDfuRefused(header) {
        return this.x.shimmer_host_core_verisense_usb_dfu_refused(header);
    }
    verisenseCalibrationNew() {
        return this.x.shimmer_host_core_verisense_calibration_new();
    }
    verisenseCalibrationFree(c) {
        this.x.shimmer_host_core_verisense_calibration_free(c);
    }
    verisenseCalibrationParse(c, data) {
        return this.withBytes(data, (dataPtr, dataLen) => this.x.shimmer_host_core_verisense_calibration_parse(c, dataPtr, dataLen));
    }
    verisenseCalibrationSeed(c, hardwareMajor, hardwareMinor, firmwareMajor, firmwareMinor, firmwareInternal) {
        return this.x.shimmer_host_core_verisense_calibration_seed(c, hardwareMajor, hardwareMinor, firmwareMajor, firmwareMinor, firmwareInternal);
    }
    verisenseCalibrationRefusal(c) {
        return this.text(this.x.shimmer_host_core_verisense_calibration_refusal(c));
    }
    verisenseCalibrationBytes(c) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_calibration_bytes(c, this.scratch));
    }
    verisenseCalibrationValues(c) {
        return this.doublesOut(this.x.shimmer_host_core_verisense_calibration_values(c, this.scratch));
    }
    verisenseCalibrationBlockCount(c) {
        return this.x.shimmer_host_core_verisense_calibration_block_count(c);
    }
    verisenseCalibrationBlockValues(c, i) {
        return this.doublesOut(this.x.shimmer_host_core_verisense_calibration_block_values(c, i, this.scratch));
    }
    verisenseCalibrationBlockData(c, i) {
        return this.bytesOut(this.x.shimmer_host_core_verisense_calibration_block_data(c, i, this.scratch));
    }
    verisenseCalibrationImu(c, sensorId, range) {
        return this.doublesOut(this.x.shimmer_host_core_verisense_calibration_imu(c, sensorId, range, this.scratch));
    }
    verisenseCalibrationCrc(data) {
        return this.withBytes(data, (dataPtr, dataLen) => this.x.shimmer_host_core_verisense_calibration_crc(dataPtr, dataLen));
    }
    verisenseCalibrationSensorCount(hardwareMajor, hardwareMinor) {
        return this.x.shimmer_host_core_verisense_calibration_sensor_count(hardwareMajor, hardwareMinor);
    }
    verisenseCalibrationSensor(hardwareMajor, hardwareMinor, i) {
        return this.x.shimmer_host_core_verisense_calibration_sensor(hardwareMajor, hardwareMinor, i);
    }
    verisenseCalibrationFirmwareHasBlob(firmwareMajor, firmwareMinor, firmwareInternal) {
        return this.x.shimmer_host_core_verisense_calibration_firmware_has_blob(firmwareMajor, firmwareMinor, firmwareInternal);
    }
    verisenseStreamSetCalibration(s, c) {
        return this.x.shimmer_host_core_verisense_stream_set_calibration(s, c);
    }
    verisenseFilesSetCalibration(f, c) {
        return this.x.shimmer_host_core_verisense_files_set_calibration(f, c);
    }
    verisenseFactoryTestReportParse(text) {
        return this.withText(text, (textPtr) => this.x.shimmer_host_core_verisense_factory_test_report_parse(textPtr));
    }
    // --- The files written beside a data file ----------------------------------------------------
    logandstreamEventFileParse(data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_event_file_parse(ptr, len));
    }
    logandstreamAudioWavHeaderParse(data, fileLength) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_audio_wav_header_parse(ptr, len, BigInt(fileLength)));
    }
    logandstreamAudioFingerprintFileParse(data) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_logandstream_audio_fingerprint_file_parse(ptr, len));
    }
    fileRecordsFree(r) {
        this.x.shimmer_host_core_file_records_free(r);
    }
    fileRecordsRefusal(r) {
        return this.text(this.x.shimmer_host_core_file_records_refusal(r));
    }
    fileRecordsRecordCount(r) {
        return this.x.shimmer_host_core_file_records_record_count(r);
    }
    fileRecordsFieldCount(r, record) {
        return this.x.shimmer_host_core_file_records_field_count(r, record);
    }
    fileRecordsFieldKey(r, record, i) {
        return this.text(this.x.shimmer_host_core_file_records_field_key(r, record, i));
    }
    fileRecordsFieldNumber(r, record, i) {
        return this.x.shimmer_host_core_file_records_field_number(r, record, i);
    }
    fileRecordsFieldText(r, record, i) {
        return this.text(this.x.shimmer_host_core_file_records_field_text(r, record, i));
    }
    // --- A Verisense host's utilities ------------------------------------------------------------
    verisensePairingPin(m, uniqueId) {
        return this.withText(uniqueId, (id) => this.text(this.x.shimmer_host_core_verisense_pairing_pin(m, id)));
    }
    verisenseDefaultPasskey(passkeyId) {
        return this.withText(passkeyId, (id) => this.text(this.x.shimmer_host_core_verisense_default_passkey(id)));
    }
    verisenseAdvertisedNamePart(m, name, part) {
        return this.withText(name, (n) => this.text(this.x.shimmer_host_core_verisense_advertised_name_part(m, n, part)));
    }
    verisenseBuildAdvertisedName(m, prefix, passkeyId, uniqueId) {
        return this.withText(prefix, (a) => this.withText(passkeyId, (b) => this.withText(uniqueId, (c) => this.text(this.x.shimmer_host_core_verisense_build_advertised_name(m, a, b, c)))));
    }
    verisenseMacIdFromName(m, name) {
        return this.withText(name, (n) => this.text(this.x.shimmer_host_core_verisense_mac_id_from_name(m, n)));
    }
    verisenseDeviceFileTag(m, idOrName) {
        return this.withText(idOrName, (n) => this.text(this.x.shimmer_host_core_verisense_device_file_tag(m, n)));
    }
    verisenseBinaryFileName(m, uploadTimeMs, firstPayloadIndex) {
        return this.text(this.x.shimmer_host_core_verisense_binary_file_name(m, BigInt(uploadTimeMs), firstPayloadIndex));
    }
    verisenseCalibrationFileName(m, readTimeMs, calibrationCrc) {
        return this.text(this.x.shimmer_host_core_verisense_calibration_file_name(m, BigInt(readTimeMs), calibrationCrc));
    }
    verisenseParsedCsvFileName(m, startTimeMs, dataSource, firstPayloadIndex) {
        return this.withText(dataSource, (source) => this.text(this.x.shimmer_host_core_verisense_parsed_csv_file_name(m, BigInt(startTimeMs), source, firstPayloadIndex)));
    }
    verisenseSensorFolder(m, trialId, participantId, sensorUniqueId, i) {
        return this.withText(trialId, (a) => this.withText(participantId, (b) => this.withText(sensorUniqueId, (c) => this.text(this.x.shimmer_host_core_verisense_sensor_folder(m, a, b, c, i)))));
    }
    verisenseDuplicateFileName(m, fileName, duplicateIndex) {
        return this.withText(fileName, (n) => this.text(this.x.shimmer_host_core_verisense_duplicate_file_name(m, n, duplicateIndex)));
    }
    verisenseNextAvailableFileName(m, fileName, existing) {
        return this.withText(fileName, (n) => this.withBytes(existing, (ptr, len) => this.text(this.x.shimmer_host_core_verisense_next_available_file_name(m, n, ptr, len))));
    }
    verisenseChargerStatusText(hardwareMajor, hardwareMinor, hardwareInternal, statusValue) {
        return this.text(this.x.shimmer_host_core_verisense_charger_status_text(hardwareMajor, hardwareMinor, hardwareInternal, statusValue));
    }
    verisenseFirmwareVersionText(m, major, minor, internal) {
        return this.text(this.x.shimmer_host_core_verisense_firmware_version_text(m, major, minor, internal));
    }
    // --- The recorded sensor (ABI 25) --------------------------------------------------------------
    recordedNew() {
        return this.x.shimmer_host_core_recorded_new();
    }
    recordedFree(r) {
        this.x.shimmer_host_core_recorded_free(r);
    }
    recordedAddTrace(r, text) {
        return this.withText(text, (t) => this.x.shimmer_host_core_recorded_add_trace(r, t));
    }
    recordedAnswers(r) {
        return this.x.shimmer_host_core_recorded_answers(r);
    }
    recordedSetOption(r, option, value) {
        return this.x.shimmer_host_core_recorded_set_option(r, option, BigInt(value));
    }
    recordedSetVersionAfterUpdate(r, text) {
        return this.withText(text, (t) => this.x.shimmer_host_core_recorded_set_version_after_update(r, t));
    }
    recordedOpen(r, monotonicMs) {
        return this.x.shimmer_host_core_recorded_open(r, BigInt(monotonicMs));
    }
    recordedIsOpen(r) {
        return this.x.shimmer_host_core_recorded_is_open(r);
    }
    recordedWrite(r, data, monotonicMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_recorded_write(r, ptr, len, BigInt(monotonicMs)));
    }
    recordedSent(r, id) {
        return this.x.shimmer_host_core_recorded_sent(r, id);
    }
    recordedClose(r) {
        return this.x.shimmer_host_core_recorded_close(r);
    }
    recordedDrop(r, reason) {
        return this.withText(reason, (t) => this.x.shimmer_host_core_recorded_drop(r, t));
    }
    recordedHold(r, prefix) {
        return this.withBytes(prefix, (ptr, len) => this.x.shimmer_host_core_recorded_hold(r, ptr, len)) >>> 0;
    }
    recordedHeld(r, hold) {
        return this.x.shimmer_host_core_recorded_held(r, hold) >>> 0;
    }
    recordedRelease(r, hold, monotonicMs) {
        return this.x.shimmer_host_core_recorded_release(r, hold, BigInt(monotonicMs));
    }
    recordedFailNext(r, prefix, reply) {
        return this.withBytes(prefix, (p, pl) => this.withBytes(reply, (q, ql) => this.x.shimmer_host_core_recorded_fail_next(r, p, pl, q, ql)));
    }
    recordedPush(r, data, monotonicMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_recorded_push(r, ptr, len, BigInt(monotonicMs)));
    }
    recordedUpdateOpen(r, monotonicMs) {
        return this.x.shimmer_host_core_recorded_update_open(r, BigInt(monotonicMs));
    }
    recordedUpdateReconnect(r, monotonicMs) {
        return this.x.shimmer_host_core_recorded_update_reconnect(r, BigInt(monotonicMs));
    }
    recordedUpdateWrite(r, toData, data, monotonicMs) {
        return this.withBytes(data, (ptr, len) => this.x.shimmer_host_core_recorded_update_write(r, toData, ptr, len, BigInt(monotonicMs)));
    }
    recordedUpdateClose(r) {
        return this.x.shimmer_host_core_recorded_update_close(r);
    }
    recordedNextAction(r) {
        return this.x.shimmer_host_core_recorded_next_action(r);
    }
    recordedActionId(r) {
        return this.x.shimmer_host_core_recorded_action_id(r) >>> 0;
    }
    recordedActionAfterMs(r) {
        return Number(this.x.shimmer_host_core_recorded_action_after_ms(r));
    }
    recordedActionBytes(r) {
        return this.bytesOut(this.x.shimmer_host_core_recorded_action_bytes(r, this.scratch));
    }
    recordedActionText(r) {
        return this.text(this.x.shimmer_host_core_recorded_action_text(r));
    }
    recordedActionStatus(r) {
        return this.x.shimmer_host_core_recorded_action_status(r);
    }
    // --- Memory. Views are made afresh each time: the memory can grow during a call. ------------
    /** A copy of the bytes at `ptr`, as long as the length the call wrote to `scratch`; null for NULL. */
    bytesOut(ptr) {
        if (!ptr)
            return null;
        const p = ptr >>> 0;
        const len = new DataView(this.x.memory.buffer).getUint32(this.scratch, true);
        return new Uint8Array(this.x.memory.buffer).slice(p, p + len);
    }
    /** A copy of the doubles at `ptr`, as many as the count the call wrote to `scratch`. */
    doublesOut(ptr) {
        if (!ptr)
            return new Float64Array(0);
        const p = ptr >>> 0;
        const view = new DataView(this.x.memory.buffer);
        const count = view.getUint32(this.scratch, true);
        const out = new Float64Array(count);
        for (let i = 0; i < count; i++)
            out[i] = view.getFloat64(p + 8 * i, true);
        return out;
    }
    /** The NUL-terminated UTF-8 string at `ptr`, or null for NULL. */
    text(ptr) {
        if (!ptr)
            return null;
        const p = ptr >>> 0;
        const m = new Uint8Array(this.x.memory.buffer);
        let end = p;
        while (end < m.length && m[end] !== 0)
            end++;
        return decoder.decode(m.subarray(p, end));
    }
    /** Copies `data` into the module, runs `f` with its address and length, and frees it. */
    withBytes(data, f) {
        if (data.length > 0xffffffff)
            throw new RangeError("buffer exceeds 4 GiB WASM address space");
        const ptr = this.x.shimmer_host_core_buffer_alloc(data.length) >>> 0;
        try {
            if (!ptr)
                throw new Error("WASM buffer allocation failed");
            new Uint8Array(this.x.memory.buffer).set(data, ptr);
            return f(ptr, data.length);
        }
        finally {
            if (ptr)
                this.x.shimmer_host_core_buffer_free(ptr, data.length);
        }
    }
    /** As `withBytes`, for a string passed NUL-terminated. */
    withText(text, f) {
        return this.withBytes(encoder.encode(text + "\0"), (ptr) => f(ptr));
    }
    /** `len` zeroed bytes in the module, aligned for a double or an int64, for `f`; freed after. */
    withBuffer(len, f) {
        return this.withBytes(new Uint8Array(len + 7), (ptr) => f(Math.ceil(ptr / 8) * 8));
    }
    /** As `withDoubles`, for a NeuroLynQ spectrum: 86 points, or a RangeError. */
    withSpectrum(values, f) {
        if (values.length !== 86)
            throw new RangeError(`a spectrum is 86 points, not ${values.length}`);
        return this.withDoubles(values, f);
    }
    /** As `withBytes`, for doubles: `f` gets their address. */
    withDoubles(values, f) {
        return this.withBuffer(8 * values.length, (ptr) => {
            const view = new DataView(this.x.memory.buffer);
            for (let i = 0; i < values.length; i++)
                view.setFloat64(ptr + 8 * i, values[i], true);
            return f(ptr);
        });
    }
}
//# sourceMappingURL=wasm.js.map