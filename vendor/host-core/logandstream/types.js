/** The values a LogAndStream device's protocol, dock protocol, SD data files and configuration give (a
 * Shimmer3's or a Shimmer3R's), as the C ABI numbers them. */
import { EventType, FactoryTestOutcome, FactoryTestVerdict, eventValue } from "../types.js";
/** What a `DockProtocol` call asked, by the C ABI's fixed codes (SHIMMER_DOCK_REQUEST_). */
export const DockRequest = {
    READ_BATTERY: 0,
    READ_REAL_TIME_CLOCK: 1,
    SET_REAL_TIME_CLOCK: 2,
    READ_CONFIGURATION: 3,
    WRITE_CONFIGURATION: 4,
    READ_EXPANSION_BOARD_MEMORY: 5,
    WRITE_EXPANSION_BOARD_MEMORY: 6,
    READ_BLUETOOTH_MODULE_VERSION: 7,
    READ_CLOCK_SET_TIME: 8,
    WRITE_EXPANSION_BOARD_ID: 9,
    ENTER_BOOTLOADER: 10,
};
/** How it ended, by the C ABI's fixed codes (SHIMMER_DOCK_). */
export const DockOutcome = {
    COMPLETE: 0,
    /** BAD_CMD: the device does not take that component and property. */
    BAD_COMMAND: 1,
    /** BAD_ARG: it takes that property with another length or argument. */
    BAD_ARGUMENT: 2,
    /** BAD_CRC: it received the request damaged; asking again may work. */
    BAD_CRC: 3,
    /** No reply within 500 ms. */
    UNANSWERED: 4,
    /** The reply's own CRC failed. */
    DAMAGED_REPLY: 5,
    /** The reply does not hold what its property holds. */
    MALFORMED_REPLY: 6,
    /** The link was lost, or the protocol failed, first. */
    UNFINISHED: 7,
};
export const DockResult = {
    /** A DOCK_RESULT's result; null for any other event. */
    of: eventValue([EventType.DOCK_RESULT], (e) => dockResultFrom(e.values, e.message)),
};
/** From DOCK_RESULT's two values, in the C ABI's order. */
export function dockResultFrom(v, message) {
    const outcome = v[1];
    return { request: v[0], outcome, complete: outcome === DockOutcome.COMPLETE, message };
}
/** The device's four names, as the C ABI numbers them (SHIMMER_NAME_). */
export const NameField = {
    /** The Bluetooth Classic name's prefix. */
    BT_CLASSIC: 0,
    /** The BLE name's prefix. */
    BLE: 1,
    /** The USB product name's prefix. */
    USB_PRODUCT: 2,
    /** The USB manufacturer, as it is. */
    USB_MANUFACTURER: 3,
};
/** The platform that wrote a name record, as its flags give it (C ABI 47): recorded by the firmware
 * that wrote the names, never enforced. `protocol.namesPlatform`. */
export const NamePlatform = {
    UNKNOWN: 0,
    SHIMMER3: 1,
    SHIMMER3R: 2,
    SHIMMER4_SDK: 3,
};
export const NamesResult = {
    /** A NAMES_RESULT's result; null for any other event. */
    of: eventValue([EventType.NAMES_RESULT], (e) => namesResultFrom(e.values, e.message)),
};
/** The SD card's commands: an SD result's `command`. */
export const SdCommand = {
    FREE_SPACE: 0xc8,
    LIST_DIRECTORY: 0xcc,
    FILE_INFO: 0xc2,
    DELETE: 0xca,
    DOWNLOAD: 0xc4,
};
export const SdResult = {
    /** An SD_RESULT's result, with its entries; null for any other event. */
    of: eventValue([EventType.SD_RESULT], (e) => sdResultFrom(e.values, e.entries.map((x) => sdEntryFrom(x.name, x.values)), e.message)),
};
/** An entry from its name and the C ABI's four values. */
export function sdEntryFrom(name, v) {
    return { name, directory: v[0] !== 0, nameTruncated: v[1] !== 0, size: v[2], modifiedMs: v[3] };
}
/** A result from SD_RESULT's values, its entries and its message. */
export function sdResultFrom(values, entries, message) {
    const v = Array.from(values);
    return {
        command: v[1],
        complete: v[0] !== 0,
        status: v[2] < 0 ? null : v[2],
        figures: v.slice(3),
        entries,
        message,
    };
}
/** A channel's format: `Channel.format`. */
export const Format = {
    /** Calibrated: the Java driver's CAL. */
    CALIBRATED: 0,
    /** As the device sent it: the Java driver's UNCAL. */
    RAW: 1,
};
export const DataRate = {
    /** A DATA_RATE_PROGRESS's or DATA_RATE_RESULT's figures; null for any other event. */
    of: eventValue([EventType.DATA_RATE_PROGRESS, EventType.DATA_RATE_RESULT], (e) => dataRateFrom(e.values)),
};
export const FactoryTestResult = {
    /** A FACTORY_TEST_RESULT's result and report; null for any other event. */
    of: eventValue([EventType.FACTORY_TEST_RESULT], (e) => factoryTestFrom(e.values, e.message)),
};
/**
 * What the handshake read of the device: its hardware, firmware and expansion board. A host that
 * builds configuration bytes needs these to read the device's own (the Java driver's
 * configBytesParse depends on them).
 */
/** Where a calibration was read: calibration values' 32nd (`Calibration.source`). */
export const CalibrationSource = {
    /** Not read: the defaults. */
    NONE: 0,
    /** An SD data file's header. */
    SD_HEADER: 1,
    /** The configuration's calibration blocks. */
    CONFIGURATION: 3,
    /** The calibration dump. */
    DUMP: 4,
};
/** Where a stream's RealTime values come from (C ABI 32): `Timeline.source`. log-and-stream-common's
 * docs/SHIMMER3_TIMEKEEPING.md §7.1 places a stream on an absolute timeline this way. */
export const TimelineSource = {
    /** No clock read since the clock was last set, or a status saying it was never set: the first
     * packet's arrival on the host's clock, as the Java driver's System_Timestamp_Plot. */
    HOST: 1,
    /** A Shimmer3: the clock is the counter plus an offset the firmware never sends over Bluetooth,
     * taken from the clock read's midpoint against the arrival of the packet with the least delay
     * in the stream's first 500 ms, its samples held until then. */
    ESTIMATED: 2,
    /** A Shimmer3R: the packet timestamp is the low 24 bits of the clock the read returned. */
    EXACT: 3,
};
/** `timeline_values`' 6 values as a `Timeline`; null when the stream is not placed yet (source 0)
 * or there are no values. */
export function timelineFrom(v) {
    if (v.length < 6 || v[0] === 0)
        return null;
    return {
        source: v[0],
        firstSampleMs: v[1],
        uncertaintyMs: v[2],
        recoveredWraps: v[3],
        wrapMarginMs: v[4],
        skewMs: v[5],
    };
}
/** A calibration's 15 values, write_calibration's order, as `CalibrationValues`. */
export function calibrationValuesFrom(v, at = 0) {
    const a = (from, n) => Array.from({ length: n }, (_, k) => v[at + from + k]);
    return {
        offset: a(0, 3),
        sensitivity: a(3, 3),
        alignment: a(6, 9),
    };
}
export const DeviceStatus = {
    /** A STATUS event's status; null for any other event. */
    of: eventValue([EventType.STATUS], (e) => deviceStatusFrom(e.values)),
};
export const EventStreamResult = {
    /** An EVENT_STREAM_RESULT's result; null for any other event. */
    of: eventValue([EventType.EVENT_STREAM_RESULT], (e) => eventStreamResultFrom(e.values, e.message)),
};
export const EventRecord = {
    /** An EVENT_RECORD's record; null for any other event. */
    of: eventValue([EventType.EVENT_RECORD], (e) => eventRecordFrom(e.values, e.message)),
};
export const EventChannelStatus = {
    /** An EVENT_CHANNEL_STATUS's status; null for any other event. */
    of: eventValue([EventType.EVENT_CHANNEL_STATUS], (e) => eventChannelStatusFrom(e.values, e.message)),
};
export const AudioSupport = {
    /** An AUDIO_SUPPORT's answer; null for any other event. */
    of: eventValue([EventType.AUDIO_SUPPORT], (e) => audioSupportFrom(e.values, e.message)),
};
export const AudioStatus = {
    /** An AUDIO_STATUS's status; null for any other event. */
    of: eventValue([EventType.AUDIO_STATUS], (e) => audioStatusFrom(e.values, e.message)),
};
/** Configuration byte 232's button mode (bits 0-2), as the firmware acts on it
 * (SHIMMER_BUTTON_MODE_): what a press does to logging, and whether every press and release is
 * recorded. `joinButtonMode` makes one from its two parts (C ABI 23). */
export const ButtonMode = {
    /** As before: Start Logging On Button Press (byte 217 bit 5) decides. */
    LEGACY: 0,
    DISABLED: 1,
    /** A press starts and stops logging. */
    SINGLE_PRESS: 2,
    /** A double press starts and stops logging. */
    DOUBLE_PRESS: 3,
    /** A double press, and every press recorded. */
    DOUBLE_RECORDED: 4,
    /** Every press recorded, logging untouched. */
    RECORDED: 5,
};
/** What a press does to logging, the button mode's second part (SHIMMER_BUTTON_LOGGING_, C ABI 23). */
export const ButtonLogging = {
    /** Start Logging On Button Press decides (mode 0). */
    AS_BEFORE: 0,
    /** Nothing (modes 1 and 5). */
    NONE: 1,
    /** A press starts and stops logging (mode 2). */
    SINGLE_PRESS: 2,
    /** A double press does (modes 3 and 4). */
    DOUBLE_PRESS: 3,
};
/** From DATA_RATE_PROGRESS's or DATA_RATE_RESULT's seven values, in the C ABI's order. */
export function dataRateFrom(v) {
    return {
        bytes: v[0],
        elapsedMs: v[1],
        kibPerS: v[2],
        packets: v[3],
        missingPackets: v[4],
        droppedBytes: v[5],
        complete: v[6] !== 0,
    };
}
/** From FACTORY_TEST_RESULT's five values, in the C ABI's order, and its report. */
export function factoryTestFrom(v, report) {
    return {
        complete: v[0] !== 0,
        outcome: v[1],
        suite: v[2],
        verdict: v[3],
        failureMask: v[4],
        report,
    };
}
/** From STATUS's eleven values, in the C ABI's order. */
export function deviceStatusFrom(v) {
    return {
        docked: v[0] !== 0,
        sensing: v[1] !== 0,
        rtcSet: v[2] !== 0,
        sdLogging: v[3] !== 0,
        streaming: v[4] !== 0,
        sdPresent: v[5] !== 0,
        sdError: v[6] !== 0,
        redLedOn: v[7] !== 0,
        usbPluggedIn: v[8] < 0 ? null : v[8] !== 0,
        audioRecording: v[9] < 0 ? null : v[9] !== 0,
        audioFault: v[10] < 0 ? null : v[10] !== 0,
    };
}
/** From EVENT_STREAM_RESULT's two values, in the C ABI's order, and its text. */
export function eventStreamResultFrom(v, message) {
    return { complete: v[0] !== 0, enabled: v[1] !== 0, message };
}
/** From EVENT_RECORD's seven values, in the C ABI's order, and its text. */
export function eventRecordFrom(v, message) {
    return { kind: v[0], flags: v[1], seq: v[2], ticks: v[3], channel: v[4], state: v[5], dropped: v[6], message };
}
/** From EVENT_CHANNEL_STATUS's ten values, in the C ABI's order, and its text. */
export function eventChannelStatusFrom(v, message) {
    return {
        inputsEnabled: v[0],
        streaming: v[1] !== 0,
        fileOpen: v[2] !== 0,
        fileError: v[3] !== 0,
        ttlArmed: v[4] !== 0,
        ttlThrottled: v[5] !== 0,
        state: v[6],
        nextSeq: v[7],
        sessionDropped: v[8],
        linkLost: v[9],
        message,
    };
}
/** From AUDIO_SUPPORT's one value and its text. */
export function audioSupportFrom(v, message) {
    return { supported: v[0] < 0 ? null : v[0] !== 0, message };
}
/** From AUDIO_STATUS's twelve values, in the C ABI's order, and its text. */
export function audioStatusFrom(v, message) {
    return {
        version: v[0],
        mode: v[1],
        state: v[2],
        fault: v[3],
        seconds: v[4],
        silenceSamples: v[5],
        escapeDrains: v[6],
        writeErrors: v[7],
        adfErrors: v[8],
        adfSaturation: v[9],
        fingerprintChunks: v[10],
        fingerprintChunksSkipped: v[11],
        message,
    };
}
/** From NAMES_RESULT's three values, in the C ABI's order, and its text. */
export function namesResultFrom(v, message) {
    return { command: v[1], complete: v[0] !== 0, valid: v[2] < 0 ? null : v[2] === 1, message };
}
//# sourceMappingURL=types.js.map