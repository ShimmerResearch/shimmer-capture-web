/** The values NeuroLynQ's Span and nodes give, as the C ABI numbers them. */
import { EventType, eventValue } from "../types.js";
/** What a `SpanProtocol` call asked, by the C ABI's fixed codes (SHIMMER_NEUROLYNQ_SPAN_REQUEST_). */
export const SpanRequest = {
    READ_SETTINGS: 0,
    WRITE_SETTINGS: 1,
    SPECTRUM_SCAN: 2,
    SEND: 3,
    REQUEST_DATA: 4,
    REQUEST_STATUS: 5,
    START_RECORDING: 6,
    STOP_RECORDING: 7,
    STOP_ALL: 8,
    TEST_COMMAND: 9,
    SYNC: 10,
};
/** How it ended, by the C ABI's fixed codes (SHIMMER_NEUROLYNQ_SPAN_). */
export const SpanOutcome = {
    COMPLETE: 0,
    /** The Span answered BAD_CMD to the last try. */
    BAD_COMMAND: 1,
    /** The Span answered BAD_ARG to the last try. */
    BAD_ARGUMENT: 2,
    /** The Span answered BAD_CRC to the last try. */
    BAD_CRC: 3,
    /** No reply to the last try within 2000 ms, or no answer from the node within 2000 ms. */
    UNANSWERED: 4,
    /** Not used: a damaged frame ends no request. */
    DAMAGED_REPLY: 5,
    /** A reply that does not hold what its property holds. */
    MALFORMED_REPLY: 6,
    /** The link was lost, or the protocol failed, first. */
    UNFINISHED: 7,
    /** Called before READY, or with an argument the Span or the nodes do not take: nothing was sent. */
    NOT_SENT: 8,
    /** A settings write the Span acknowledged and read back otherwise. */
    NOT_APPLIED: 9,
};
/** A radio command's destination for every node at once. */
export const SPAN_BROADCAST = 0xffff;
export const SpanResult = {
    /** A SPAN_RESULT's result; null for any other event. */
    of: eventValue([EventType.SPAN_RESULT], (e) => spanResultFrom(e.values, e.message)),
};
/** From SPAN_RESULT's two values, in the C ABI's order. */
export function spanResultFrom(v, message) {
    const outcome = v[1];
    return { request: v[0], outcome, complete: outcome === SpanOutcome.COMPLETE, message };
}
/** Which kind of NeuroLynQ node answered, by the C ABI's fixed codes (SHIMMER_NEUROLYNQ_NODE_KIND_). */
export const NodeKind = {
    /** A ShimmerGQ (hardware 57, or 56 long range), in its dock. */
    SHIMMER_GQ: 1,
    /** A Verisense running NeuroLynQ's node firmware (hardware 61 to 68), over USB. */
    VERISENSE: 2,
};
/** What a `NodeProtocol` call asked, by the C ABI's fixed codes (SHIMMER_NEUROLYNQ_NODE_REQUEST_). */
export const NodeRequest = {
    READ_BATTERY: 0,
    READ_REAL_TIME_CLOCK: 1,
    SET_REAL_TIME_CLOCK: 2,
    READ_CLOCK_SET_TIME: 3,
    READ_INFOMEM: 4,
    WRITE_INFOMEM: 5,
    READ_RADIO_SETTINGS: 6,
    READ_LIVE_RADIO_SETTINGS: 7,
    WRITE_RADIO_SETTINGS: 8,
    SET_LED: 9,
    ENTER_BOOTLOADER: 10,
    READ_STORAGE_INFO: 11,
    READ_STORAGE_SESSION: 12,
    READ_STORAGE_FILES: 13,
    LIST_STORAGE: 14,
    READ_STORAGE_WINDOW: 15,
    READ_STORAGE_FILE: 16,
    DOWNLOAD_STORAGE: 17,
    ERASE_STORAGE: 18,
    FORMAT_STORAGE: 19,
};
/** How it ended, by the C ABI's fixed codes (SHIMMER_NEUROLYNQ_NODE_); 0 to 8 as a `SpanOutcome`. */
export const NodeOutcome = {
    COMPLETE: 0,
    /** The node answered BAD_CMD: it does not take that component and property. */
    BAD_COMMAND: 1,
    /** The node answered BAD_ARG: it takes that property with another length or argument. */
    BAD_ARGUMENT: 2,
    /** The node answered BAD_CRC: it received the request damaged. */
    BAD_CRC: 3,
    /** No reply within 500 ms. */
    UNANSWERED: 4,
    /** A frame whose CRC failed came while the reply was awaited. */
    DAMAGED_REPLY: 5,
    /** A reply that does not hold what its property holds. */
    MALFORMED_REPLY: 6,
    /** The link was lost, or the protocol failed, first. */
    UNFINISHED: 7,
    /** Called before READY, or with an argument the node does not take: nothing was sent. */
    NOT_SENT: 8,
    /** A write the node acknowledged and read back otherwise. */
    NOT_STORED: 9,
    /** A download that may not run, or a file it read that is not to be published (the storage's
     * state, a folder name the node gave, a file that fails its check); the message says which. */
    REFUSED: 10,
    /** A file that could not be read whole: the node sizes it otherwise, cannot read a page, or sent
     * nothing usable six windows running. */
    READ_FAILED: 11,
};
/** `NodeProtocol.setLed`'s states: bit 1 the host holds the LED, bit 0 its state. */
export const NodeLed = {
    /** Hands the LED back to the node's own indication. */
    RELEASE: 0,
    HOLD_OFF: 2,
    HOLD_ON: 3,
};
export const NodeResult = {
    /** A NODE_RESULT's result; null for any other event. */
    of: eventValue([EventType.NODE_RESULT], (e) => nodeResultFrom(e.values, e.message)),
};
/** `NodeProtocol.eraseStorage`'s scopes: session `handle`, every session up to and including it,
 * or every one. */
export const NodeStorageErase = { ONE: 0, UP_TO: 1, ALL: 2 };
/** `NodeProtocol.formatStorage`'s modes: QUICK retires every session at once, FULL erases every
 * good block as well. */
export const NodeStorageFormat = { QUICK: 0, FULL: 1 };
export const NodeStorageInfo = {
    /** A NODE_STORAGE_INFO's storage; null for any other event. */
    of: eventValue([EventType.NODE_STORAGE_INFO], (e) => nodeStorageInfoFrom(e.values)),
};
export function nodeStorageInfoFrom(v) {
    const n = (i) => v[i];
    return {
        layoutVersion: n(0),
        state: n(1),
        flags: n(2),
        part: n(3),
        pageBytes: n(4),
        pagesPerBlock: n(5),
        blocks: n(6),
        badBlocks: n(7),
        capacityKib: n(8),
        usedKib: n(9),
        sessions: n(10),
        maxSessions: n(11),
        generation: n(12),
        formatPercent: n(13),
        readFrameMax: n(14),
        readMax: n(15),
        droppedRecords: n(16),
        nandErrors: n(17),
    };
}
export const NodeStorageSession = {
    /** A NODE_STORAGE_SESSION's session; null for any other event. */
    of: eventValue([EventType.NODE_STORAGE_SESSION], (e) => nodeStorageSessionFrom(e.values, e.message)),
};
export function nodeStorageSessionFrom(v, text) {
    const slash = text.indexOf("/");
    return {
        total: v[0],
        index: v[1],
        handle: v[2],
        state: v[3],
        flags: v[4],
        dbSession: v[5],
        folder: v[6],
        fileCount: v[7],
        totalBytes: v[8],
        trialFolder: text.slice(0, slash),
        sessionFolder: text.slice(slash + 1),
    };
}
export const NodeStorageFile = {
    /** A NODE_STORAGE_FILES's files, each its number and size; null for any other event. */
    of: eventValue([EventType.NODE_STORAGE_FILES], (e) => nodeStorageFilesFrom(e.values)),
};
export const NodeStorageWindow = {
    /** A NODE_STORAGE_WINDOW's window (its bytes are the event's); null for any other event. */
    of: eventValue([EventType.NODE_STORAGE_WINDOW], (e) => nodeStorageWindowFrom(e.values)),
};
export function nodeStorageWindowFrom(v) {
    return {
        handle: v[0],
        file: v[1],
        offset: v[2],
        complete: v[3] === 1,
        crcMismatch: v[4] === 1,
        duplicates: v[5],
        pastGap: v[6],
        badFrames: v[7],
        end: v[8] === 1 ? { bytesSent: v[9], fileSize: v[10], crc32: v[11], status: v[12] } : null,
    };
}
export const NodeStorageProgress = {
    /** A NODE_STORAGE_PROGRESS's progress; null for any other event. */
    of: eventValue([EventType.NODE_STORAGE_PROGRESS], (e) => nodeStorageProgressFrom(e.values)),
};
/** From NODE_RESULT's two values, in the C ABI's order. */
export function nodeResultFrom(v, message) {
    const outcome = v[1];
    return { request: v[0], outcome, complete: outcome === NodeOutcome.COMPLETE, message };
}
export const SpanSettings = {
    /** A SPAN_SETTINGS's or NODE_RADIO_SETTINGS's settings; null for any other event. */
    of: eventValue([EventType.SPAN_SETTINGS, EventType.NODE_RADIO_SETTINGS], (e) => spanSettingsFrom(e.values)),
};
/** From SPAN_SETTINGS's four values, in the C ABI's order. */
export function spanSettingsFrom(v) {
    return { channel: v[0], group: v[1], address: v[2], windowTicks: v[3] };
}
export const RadioFrame = {
    /** A RADIO_FRAME's, NODE_DATA's or NODE_STATUS's frame; null for any other event. */
    of: eventValue([EventType.RADIO_FRAME, EventType.NODE_DATA, EventType.NODE_STATUS], (e) => radioFrameFrom(e.values, e.bytes)),
};
/** From a radio event's first seven values and its bytes. */
export function radioFrameFrom(v, payload) {
    return {
        destination: v[0],
        source: v[1],
        am: v[2],
        rssiRaw: v[3],
        rssiDbm: v[4],
        monotonicMs: v[5],
        wallMs: v[6],
        payload,
    };
}
export const NodeData = {
    /** A NODE_DATA's reading; null for any other event. */
    of: eventValue([EventType.NODE_DATA], (e) => nodeDataFrom(e.values)),
};
/** From NODE_DATA's values after the frame's seven. */
export function nodeDataFrom(v) {
    const hr = v[9];
    return { gsrRange: v[7], gsrAdc: v[8], heartRate: hr < 0 ? null : hr };
}
export const NodeStatus = {
    /** A NODE_STATUS's status; null for any other event. */
    of: eventValue([EventType.NODE_STATUS], (e) => nodeStatusFrom(e.values)),
};
/** From NODE_STATUS's values after the frame's seven. */
export function nodeStatusFrom(v) {
    const used = v[10];
    return { status: v[7], batteryAdc: v[8], charger: v[9], usedKib: used < 0 ? null : used };
}
/** From NODE_STORAGE_FILES's values after its handle: each file's number and size. */
export function nodeStorageFilesFrom(v) {
    const files = [];
    for (let i = 1; i + 1 < v.length; i += 2)
        files.push({ file: v[i], size: v[i + 1] });
    return files;
}
/** From NODE_STORAGE_PROGRESS's six values, in the C ABI's order. */
export function nodeStorageProgressFrom(v) {
    return { handle: v[0], file: v[1], fileBytes: v[2], fileSize: v[3], bytes: v[4], total: v[5] };
}
//# sourceMappingURL=types.js.map