/**
 * A NeuroLynQ node's files (C ABI 42), from the shimmer-host-core library through its C ABI: the
 * GQ-format file a Verisense NeuroLynQ node writes (a ShimmerGQ's SD file, byte for byte), checked
 * from its bytes, with a node's records; the plan of a node's download into NeuroLynQ's Backup
 * tree, and each downloaded file checked against it before it is published; and the storage states
 * a download refuses: `checkGqFile`, `nodeRecords`, `planNodeBackup`, `verifyNodeBackupFile` and
 * `nodeStorageRefusal`, each over the library (a `HostCore`).
 *
 * The format is verisense-firmware's `docs/VERISENSE_NEUROLYNQ_STORAGE.md` section 3, after the
 * ShimmerGQ's own writer: a 256-byte header, then blocks of records, each block a 9-byte sync field
 * first when the header says so. A node's record size follows from its header; a ShimmerGQ's own
 * file's is the caller's (13, for GSR, ECG and the heart rate).
 */
import { ERROR_REFUSED, OK } from "../core.js";
/** The GQ-format file's constants (storage spec section 3). */
export const GQ_FILE = Object.freeze({
    HEADER_BYTES: 256,
    /** A sync field: a sign byte, then |node - PC| in ticks as a u64; nine 0xFF for none. */
    SYNC_BYTES: 9,
    /** A block's records and sync field fit in this. */
    BLOCK_LIMIT: 512,
    TIMESTAMP_BYTES: 3,
    CLOCK_HZ: 32768,
    /** Header bytes 30-31: a ShimmerGQ writes 57; a node its board, 61 or 68. */
    HW_ID: Object.freeze({ GQ_802154_NR: 57, SR61: 61, SR68: 68 }),
    /** Header bytes 34-35: GQ_802154, on a GQ and a node alike. */
    FW_ID: 9,
    /** Header bytes 3-5, as one little-endian 24-bit value. */
    SENSOR: Object.freeze({ GSR: 0x000004, FW_HR: 0x004000, PPG: 0x010000 }),
    /** Header byte 16 bit 2: blocks carry sync fields. */
    TIME_SYNC: 0x04,
    /** Header bytes 40-42 bit 15: what makes the host create the heart-rate channel. */
    DERIVED_ECG_TO_HR: 0x008000,
    /** Header byte 15: which PPG channels an SR68 logs, bit 0 green, 1 IR, 2 red. */
    PPG_MASK: 0x07,
});
/** `neurolynqGqFileRecords`'s columns (SHIMMER_NEUROLYNQ_GQ_RECORD_*): a PPG channel is PPG plus its place among the
 * file's channels. */
export const GQ_RECORD = Object.freeze({ TIMESTAMP: 0, GSR: 1, HEART_RATE: 2, PPG: 3 });
/** A node's storage that cannot be downloaded, a plan refused, or a downloaded file not to be
 * published. Nothing staged is to be published. */
export class NodeStorageError extends Error {
    constructor(message) {
        super(message);
        this.name = "NodeStorageError";
    }
}
const p2 = (n) => String(n).padStart(2, "0");
/** This host's local time as NeuroLynQ and Consensys name an import's folder: 2026-09-25_09.30.00. */
export function backupStamp(ms = Date.now()) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}.${p2(d.getMinutes())}.${p2(d.getSeconds())}`;
}
/** The field record of a checked file's handle, by key. */
function fieldsOf(core, f) {
    const out = new Map();
    for (let i = 0, n = core.neurolynqGqFileFieldCount(f); i < n; i++) {
        out.set(core.neurolynqGqFileFieldKey(f, i) ?? "", core.neurolynqGqFileFieldText(f, i) ?? core.neurolynqGqFileFieldNumber(f, i));
    }
    return out;
}
/** Runs `read` on a checked file's handle, freed after; throws the refusal of a file that could
 * not be checked. */
function withGqFile(core, bytes, opts, read) {
    const recordBytes = opts.recordBytes ?? 0;
    if (!Number.isInteger(recordBytes) || recordBytes < 0 || recordBytes > 0xffffffff) {
        throw new RangeError(`a record size is a whole number of bytes, not ${recordBytes}`);
    }
    const f = core.neurolynqGqFileCheck(bytes, recordBytes, opts.mac ?? "");
    if (!f)
        throw new Error("the shimmer-host-core library checked no file");
    try {
        const refusal = core.neurolynqGqFileRefusal(f);
        if (refusal !== null)
            throw new Error(refusal);
        return read(f);
    }
    finally {
        core.neurolynqGqFileFree(f);
    }
}
/** A GQ-format file, whole, checked from its bytes (C ABI 42): a NeuroLynQ node's, or a
 * ShimmerGQ's SD file. Its header against itself and against `mac`, the MAC the device answered
 * over `$`; its length against its blocks; every record's timestamp against the one before.
 * `recordBytes` is the record size for a file whose header does not give it (a ShimmerGQ's: 13
 * with GSR, ECG and the heart rate); a node's is taken from its header. What is wrong with the file is
 * in `problems`; throws only for a file shorter than its header, or a record size no block can
 * hold. */
export function checkGqFile(lib, bytes, opts = {}) {
    const core = lib.core;
    return withGqFile(core, bytes, opts, (f) => {
        const v = fieldsOf(core, f);
        const n = (key) => v.get(key);
        const maybe = (key) => (v.has(key) ? n(key) : null);
        const header = {
            periodTicks: n("period_ticks"),
            rateHz: n("rate_hz"),
            sensors: n("sensors"),
            gsrRange: n("gsr_range"),
            ppgMask: n("ppg_mask"),
            trialConfig0: n("trial_config0"),
            timeSync: n("time_sync") === 1,
            mac: v.get("mac"),
            hardwareId: n("hardware_id"),
            trialId: n("trial_id"),
            units: n("units"),
            firmwareId: n("firmware_id"),
            firmwareVersion: { major: n("firmware_major"), minor: n("firmware_minor"), internal: n("firmware_internal") },
            derivedChannels: n("derived_channels"),
            rtcDifferenceTicks: n("rtc_difference_ticks"),
            configTime: n("config_time"),
            daughterCard: {
                id: n("daughter_card_id"),
                revision: n("daughter_card_revision"),
                special: n("daughter_card_special"),
            },
            sessionNumber: n("session_number"),
            initialTimestamp: n("initial_timestamp"),
        };
        return {
            header,
            isNodeFile: n("is_node_file") === 1,
            ppgChannels: n("ppg_channels"),
            layout: v.has("record_bytes")
                ? {
                    recordBytes: n("record_bytes"),
                    syncBytes: n("sync_bytes"),
                    recordsPerBlock: n("records_per_block"),
                    blockBytes: n("block_bytes"),
                }
                : null,
            blocks: n("blocks"),
            records: n("records"),
            syncedBlocks: n("synced_blocks"),
            firstTimestamp: maybe("first_timestamp"),
            lastTimestamp: maybe("last_timestamp"),
            wraps: n("wraps"),
            minSpacingTicks: maybe("min_spacing_ticks"),
            maxSpacingTicks: maybe("max_spacing_ticks"),
            problems: Array.from({ length: core.neurolynqGqFileProblemCount(f) }, (_, i) => core.neurolynqGqFileProblem(f, i) ?? ""),
        };
    });
}
/** Every record of a node's file, each whole block's in order (C ABI 42). Throws for a file that
 * is not a node's, a ShimmerGQ's own included, or that `checkGqFile` would throw for. */
export function nodeRecords(lib, bytes, opts = {}) {
    const core = lib.core;
    return withGqFile(core, bytes, opts, (f) => {
        const count = core.neurolynqGqFileRecordCount(f);
        if (count === 0)
            throw new Error("GQ file: not a node's file with records");
        const timestamp = core.neurolynqGqFileRecords(f, GQ_RECORD.TIMESTAMP);
        const gsr = core.neurolynqGqFileRecords(f, GQ_RECORD.GSR);
        const heartRate = core.neurolynqGqFileRecords(f, GQ_RECORD.HEART_RATE);
        const ppg = [];
        for (let c = 0;; c++) {
            const column = core.neurolynqGqFileRecords(f, GQ_RECORD.PPG + c);
            if (column.length === 0)
                break;
            ppg.push(column);
        }
        return Array.from({ length: count }, (_, i) => {
            const hr = heartRate[i];
            return {
                timestamp: timestamp[i],
                gsr: gsr[i],
                ppg: ppg.map((column) => column[i]),
                heartRate: Number.isNaN(hr) ? null : hr,
            };
        });
    });
}
/** A plan's handle for `listed`, made for `mac` and `stamp`, and `read` run on it; freed after. */
function withPlan(core, mac, listed, stamp, read) {
    const p = core.neurolynqNodeBackupPlanNew();
    if (!p)
        throw new Error("the shimmer-host-core library made no plan");
    try {
        for (const { session, files } of listed) {
            if (core.neurolynqNodeBackupPlanAddSession(p, session.handle, session.dbSession, session.trialFolder, session.sessionFolder) !== OK) {
                throw new RangeError(`a session's handle and number are 0 to 65535, not ${session.handle} and ${session.dbSession}`);
            }
            for (const e of files) {
                if (core.neurolynqNodeBackupPlanAddFile(p, e.file, e.size) !== OK) {
                    throw new RangeError(`a file's number is 0 to 65535 and its size 0 to 2^32 - 1, not ${e.file} and ${e.size}`);
                }
            }
        }
        const made = core.neurolynqNodeBackupPlanMake(p, mac, stamp);
        if (made === ERROR_REFUSED)
            throw new NodeStorageError(core.neurolynqNodeBackupPlanRefusal(p) ?? "the plan was refused");
        if (made !== OK)
            throw new Error(`the shimmer-host-core library refused the plan (${made})`);
        return read(p);
    }
    finally {
        core.neurolynqNodeBackupPlanFree(p);
    }
}
/** Where each file a NeuroLynQ node listed goes below NeuroLynQ's Backup root (C ABI 42):
 * `<stamp>/<mac>/data/<trialName>_<configTime>/<shimmerName>-<NNN>/<NNN>`, for the device whose
 * MAC is `macId` (as `$ MAC` answered it) and the import stamp `stamp` (this host's local time,
 * yyyy-MM-dd_HH.mm.ss, by default now). Throws `NodeStorageError` for a MAC that is not six bytes
 * of hex; a stamp that is not one folder's name; a folder name the node should never have sent:
 * one a host's folder cannot have, one longer than 24 bytes, or one that is not
 * `<trialName>_<n>` and `<shimmerName>-<NNN>`; and two files with one path, case aside. */
export function planNodeBackup(lib, macId, listed, stamp = backupStamp()) {
    const core = lib.core;
    return withPlan(core, macId, listed, stamp, (p) => {
        const files = Array.from({ length: core.neurolynqNodeBackupPlanFileCount(p) }, (_, i) => {
            const sessionIndex = core.neurolynqNodeBackupPlanFileSession(p, i);
            return {
                session: listed[sessionIndex].session,
                sessionIndex,
                file: core.neurolynqNodeBackupPlanFileNumber(p, i),
                size: core.neurolynqNodeBackupPlanFileSize(p, i),
                segments: (core.neurolynqNodeBackupPlanFilePath(p, i) ?? "").split("/"),
            };
        });
        return {
            stamp: core.neurolynqNodeBackupPlanStamp(p) ?? stamp,
            mac: core.neurolynqNodeBackupPlanMac(p) ?? "",
            sessions: listed.map((l) => l.session),
            files,
            bytes: core.neurolynqNodeBackupPlanBytes(p),
        };
    });
}
/** Checks file `index` of a plan, downloaded whole, before it is staged for publishing (C ABI
 * 42): its own header and blocks, the device it came off (`deviceMac`, as `$ MAC` answered it),
 * and the trial and session it was listed under. Throws `NodeStorageError`, its path from
 * `data/` on and every problem, for a file that is not to be published; then nothing staged is
 * to be published. */
export function verifyNodeBackupFile(lib, plan, index, data, deviceMac) {
    const core = lib.core;
    if (!Number.isInteger(index) || index < 0 || index >= plan.files.length) {
        throw new RangeError(`the plan has no file ${index}`);
    }
    const listed = plan.sessions.map((session, s) => ({
        session,
        files: plan.files.filter((f) => f.sessionIndex === s),
    }));
    // The plan's files are listed session by session, so file `index` keeps its place.
    const why = withPlan(core, plan.mac, listed, plan.stamp, (p) => core.neurolynqNodeBackupPlanVerify(p, index, data, deviceMac));
    if (why !== null)
        throw new NodeStorageError(why);
}
/** Why a NeuroLynQ node's storage cannot be downloaded in the state and flags its INFO gives (C
 * ABI 42): the orphaned flag, stock Verisense data, logging, formatting or checking, or any state
 * but READY and UNFORMATTED; null for a state a download runs in. */
export function nodeStorageRefusal(lib, state, flags) {
    return lib.core.neurolynqNodeStorageRefusal(state, flags);
}
//# sourceMappingURL=files.js.map