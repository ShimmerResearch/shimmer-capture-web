/** SD sessions, a logging session's files read as one recording by the shimmer-host-core
 * library through its C ABI. */
import { check, ERROR_REFUSED } from "../core.js";
import { EventType, nameOf } from "../types.js";
import { Format } from "./types.js";
/**
 * Reads the files of one logging session (`000`, `001`, ...: the firmware opens a new one every
 * hour of sampling) one after another as one recording, as Consensys imports a session. `chooseSessionFiles`
 * chooses the files, in the order to read them, from the names in the session's folder.
 *
 * The host starts each file in turn (`startFile()`, with the name it was chosen by), passes its
 * bytes to `receive()` in order, in chunks of any size, ends it (`finishFile()`, or the next
 * start), and ends the session with `finish()`. Each call returns the events it produced, as an
 * `SdDataFile`'s: INITIALISED once, for the first file; a SAMPLE per record; DISCARDED for a
 * record the firmware never stamped. A file whose header is not the first's (its MAC address,
 * sampling rate, enabled sensors or trial ID), or one this library does not read, is refused: an
 * ERROR naming it and saying why, and the rest of it ignored. The ERROR is returned as an event,
 * not thrown, because a refused file does not end the session: the next file is read. `finish()`
 * gives an ERROR if no file held a sample. Which folder to read, and what to do about a file
 * refused, are the host's.
 *
 * Close it when done (or `using` it).
 */
export class SdSession {
    core;
    s;
    _channels = [];
    /** A reader for one logging session's files, read as one recording. Close it when done. */
    constructor(lib) {
        const core = lib.core;
        this.core = core;
        this.s = core.logandstreamSdSessionNew();
    }
    /** Starts the session's next file, by the name it was chosen by; a file still open is finished
     * first, and its last events returned. */
    startFile(name) {
        const s = this.handle();
        check(this.core.logandstreamSdSessionStartFile(s, name), "SdSession");
        return this.drain(s);
    }
    /** The open file's next bytes, in order. */
    receive(data) {
        const s = this.handle();
        check(this.core.logandstreamSdSessionReceive(s, data), "SdSession");
        return this.drain(s);
    }
    /** The end of the open file: reports what was left over. */
    finishFile() {
        const s = this.handle();
        check(this.core.logandstreamSdSessionFinishFile(s), "SdSession");
        return this.drain(s);
    }
    /** The end of the session: finishes the open file, then an ERROR if no file held a sample. */
    finish() {
        const s = this.handle();
        check(this.core.logandstreamSdSessionFinish(s), "SdSession");
        return this.drain(s);
    }
    /** The sampling rate in Hz, from the headers; NaN before. */
    get samplingRate() {
        return this.core.logandstreamSdSessionSamplingRate(this.handle());
    }
    /** Records read in the session's files so far, including those dropped. */
    get records() {
        return this.core.logandstreamSdSessionRecords(this.handle());
    }
    /** Records dropped because the firmware never stamped them, in all the session's files. */
    get droppedRecords() {
        return this.core.logandstreamSdSessionDroppedRecords(this.handle());
    }
    /** The header's byte 225 of the session's last file whose header was accepted, as
     * `SdDataFile.buttonLogMode` (C ABI 22); null before one. */
    get buttonLogMode() {
        const mode = this.core.logandstreamSdSessionButtonLogMode(this.handle());
        return mode < 0 ? null : mode;
    }
    /** A Shimmer3R's header's byte 226 of the session's last file whose header was accepted, as
     * `SdDataFile.audioMode` (C ABI 22); null before one, and for a Shimmer3. */
    get audioMode() {
        const mode = this.core.logandstreamSdSessionAudioMode(this.handle());
        return mode < 0 ? null : mode;
    }
    /** The columns of every sample, the same in every file: known from the INITIALISED event on.
     * Empty before. */
    get channels() {
        return this._channels;
    }
    /** Where a channel is in a SAMPLE's `values`; throws if there is none. */
    channelIndex(name, format = Format.CALIBRATED) {
        const i = this._channels.findIndex((c) => c.name === name && c.format === format);
        if (i < 0)
            throw new RangeError(`${name} (${nameOf(Format, format).toLowerCase()}) is not a channel`);
        return i;
    }
    /** Frees the core's reader. Further calls throw; closing again does nothing. */
    close() {
        if (this.s) {
            this.core.logandstreamSdSessionFree(this.s);
            this.s = 0;
        }
    }
    [Symbol.dispose]() {
        this.close();
    }
    // --- Internals -----------------------------------------------------------------------------
    handle() {
        if (!this.s)
            throw new Error("this SdSession is closed");
        return this.s;
    }
    /** Every event the last call produced, an ERROR among them. */
    drain(s) {
        const core = this.core;
        const events = [];
        for (let kind = core.logandstreamSdSessionNextEvent(s); kind !== 0; kind = core.logandstreamSdSessionNextEvent(s)) {
            if (kind === EventType.SAMPLE) {
                const values = core.logandstreamSdSessionEventValues(s);
                events.push({ type: kind, values, packet: core.logandstreamSdSessionEventPacket(s) ?? new Uint8Array(0) });
                continue;
            }
            const text = core.logandstreamSdSessionEventText(s) ?? "";
            if (kind === EventType.INITIALISED) {
                this._channels = this.readChannels(s);
                events.push({ type: kind, message: text });
            }
            else if (kind === EventType.DISCARDED || kind === EventType.ERROR) {
                events.push({ type: kind, message: text });
            }
            else {
                throw new Error(`unknown event kind ${kind} from the shimmer-host-core library`);
            }
        }
        return events;
    }
    readChannels(s) {
        const channels = [];
        for (let i = 0, n = this.core.logandstreamSdSessionChannelCount(s); i < n; i++) {
            channels.push({
                name: this.core.logandstreamSdSessionChannelName(s, i) ?? "",
                format: this.core.logandstreamSdSessionChannelFormat(s, i),
                units: this.core.logandstreamSdSessionChannelUnits(s, i) ?? "",
            });
        }
        return channels;
    }
}
/** A session's data files among the names in its folder, in the order to read them, which is by
 * number (`999` before `1000`): a name with a dot is left out. Throws, with why, for any other
 * name that is not a number, a number given twice, or no data file. */
export function chooseSessionFiles(lib, names) {
    const core = lib.core;
    if (names.some((n) => n.includes("\n")))
        throw new RangeError("a file name holds no line feed");
    const s = core.logandstreamSdSessionNew();
    try {
        const count = core.logandstreamSdSessionChooseFiles(s, names.join("\n"));
        if (count === ERROR_REFUSED)
            throw new Error(core.logandstreamSdSessionRefusal(s) ?? "refused");
        check(count, "SdSession");
        return Array.from({ length: count }, (_, i) => core.logandstreamSdSessionFileName(s, i) ?? "");
    }
    finally {
        core.logandstreamSdSessionFree(s);
    }
}
//# sourceMappingURL=sdSession.js.map