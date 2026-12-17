/** A serial port's probe (C ABI 42), from the shimmer-host-core library through its C ABI. */
import { check } from "../core.js";
import { monotonicMs } from "../types.js";
/** The roles as the C ABI numbers them (SHIMMER_NEUROLYNQ_PROBE_). */
export const PortProbeRole = {
    SPAN: 0,
    GQ: 1,
    VERISENSE_NEUROLYNQ: 2,
    UNKNOWN: 3,
    VERISENSE_NATIVE: 4,
    VERISENSE_DFU: 5,
    SILENT: 6,
};
/** What a port's USB ids alone say about it, as the C ABI numbers them (SHIMMER_NEUROLYNQ_USB_PORT_). */
export const UsbPortKind = {
    UNKNOWN: 0,
    /** An FTDI bridge: 0403:6010, a Span's or a dock's; 0403:6011, a base's. */
    SHIMMER_BRIDGE: 1,
    /** 1915:521F, a Verisense's bootloader. */
    VERISENSE_DFU: 2,
    /** Another on Nordic's vendor ID (a Verisense or NeuroLynQ node is 1915:520F): it may speak the
     * Verisense protocol. */
    NORDIC: 3,
};
/** How long a probe waits for each answer by default (SHIMMER_NEUROLYNQ_PROBE_TIMEOUT_MS). */
export const PROBE_TIMEOUT_MS = 600;
const ROLES = [
    "span",
    "gq",
    "verisense-neurolynq",
    "unknown",
    "verisense-native",
    "verisense-dfu",
    "silent",
];
/** `neurolynqPortProbeStepText`'s items (SHIMMER_NEUROLYNQ_PROBE_STEP_). */
const Step = { SENT: 0, RECEIVED: 1, NOTE: 2 };
/** A serial port's USB ids, for `ProbeOptions.usb`: a Web Serial port's (`getInfo()`), as `/web`'s
 * `SerialPortLike` gives them. */
export function usbHintOf(port) {
    const info = port.getInfo?.() ?? {};
    return { vendorId: info.usbVendorId, productId: info.usbProductId };
}
/** What a port's USB ids alone say about it. */
export function usbPortKind(lib, usb) {
    return lib.core.neurolynqUsbPortKind(usb?.vendorId ?? 0, usb?.productId ?? 0);
}
/** Whether the ids are a Verisense's bootloader's, which is sent nothing. */
export function isVerisenseDfu(lib, usb) {
    return usbPortKind(lib, usb) === UsbPortKind.VERISENSE_DFU;
}
/** Whether the vendor is Nordic's: a device that may speak the Verisense protocol. */
export function isNordicVid(lib, usb) {
    const kind = usbPortKind(lib, usb);
    return kind === UsbPortKind.NORDIC || kind === UsbPortKind.VERISENSE_DFU;
}
/** Whether the ids are one of the FTDI bridges a Span, a dock or a base sits behind. */
export function isShimmerBridge(lib, usb) {
    return usbPortKind(lib, usb) === UsbPortKind.SHIMMER_BRIDGE;
}
/** How long the port may take each of the probe's writes. One that has not taken it by then may
 * never: the probe fails rather than wait on it. */
export const PROBE_WRITE_MS = 2000;
/** `promise`, or a rejection with `why` once `ms` have passed. */
function within(promise, ms, why) {
    let timer;
    const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(why)), ms);
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
/**
 * @internal The library's probe (C ABI 42) on a port the host has opened, started at once: its
 * writes go through `write`, each given `PROBE_WRITE_MS`, and the host passes every chunk it reads
 * to `receive`. The probe's handle is freed once it settles. `probePort` and `/web`'s
 * `NodeSerialLink` run their probes through this.
 */
export function startProbe(lib, write, options = {}) {
    const core = lib.core;
    const usb = options.usb ?? null;
    const nativeFirst = options.nativeFirst === undefined ? -1 : options.nativeFirst ? 1 : 0;
    const p = core.neurolynqPortProbeNew(usb?.vendorId ?? 0, usb?.productId ?? 0, options.timeoutMs ?? 0, nativeFirst);
    let timer;
    let done = false;
    let writes = Promise.resolve();
    let decide;
    let fail;
    const decided = new Promise((resolve, reject) => {
        decide = (role) => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            writes.then(() => resolve(role), reject);
        };
        fail = (e) => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            reject(e instanceof Error ? e : new Error(String(e)));
        };
    });
    const step = (input) => {
        if (done)
            return;
        try {
            check(input(monotonicMs()), "port probe");
            for (let w = core.neurolynqPortProbeNextWrite(p); w !== null; w = core.neurolynqPortProbeNextWrite(p)) {
                const bytes = w;
                writes = writes.then(() => within(write(bytes), PROBE_WRITE_MS, `the port did not take a write within ${PROBE_WRITE_MS / 1000} s`));
                writes.catch(fail);
            }
            clearTimeout(timer);
            const r = core.neurolynqPortProbeRole(p);
            if (r >= 0) {
                decide(r);
                return;
            }
            const deadline = core.neurolynqPortProbeNextDeadline(p);
            if (deadline >= 0) {
                timer = setTimeout(() => step((now) => core.neurolynqPortProbeTick(p, now)), Math.max(0, deadline - monotonicMs()));
            }
        }
        catch (e) {
            fail(e);
        }
    };
    const result = decided
        .then((role) => {
        const version = [1, 2, 3, 4, 5].map((item) => core.neurolynqPortProbeVersion(p, item));
        const [hardware, firmwareIdentifier, major, minor, internal] = version;
        const steps = [];
        for (let i = 0; i < core.neurolynqPortProbeStepCount(p); i++) {
            const text = (item) => core.neurolynqPortProbeStepText(p, i, item) ?? "";
            steps.push({ sent: text(Step.SENT), received: text(Step.RECEIVED), note: text(Step.NOTE) });
        }
        const read = version.every((v) => v >= 0);
        return {
            role: ROLES[role],
            deviceVer: read ? hardware : null,
            version: read
                ? { hardware: hardware, firmwareIdentifier: firmwareIdentifier, major: major, minor: minor, internal: internal }
                : null,
            steps,
            usb,
        };
    })
        .finally(() => {
        clearTimeout(timer);
        core.neurolynqPortProbeFree(p);
    });
    step((now) => core.neurolynqPortProbeStart(p, now));
    return {
        receive: (bytes) => step((now) => core.neurolynqPortProbeReceive(p, bytes, now)),
        lost: (reason) => fail(new Error(`the port went during the probe: ${reason}`)),
        result,
    };
}
/**
 * What is at the other end of a port, before anything else speaks to it: the library's probe
 * (C ABI 42) over `link`, which this opens, and closes once the probe has decided. Open the port
 * again afterwards with the link its role calls for (`SpanSerialLink` for a Span).
 *
 * The order is a matter of safety, and the library's: `$` (0x24) is a write of a Verisense's
 * operational configuration, so on Nordic's vendor ID, and on a port with no ids, READ STATUS
 * (`11 00 00`) goes first, for `PROBE_TIMEOUT_MS` at least, and `$` READ VER only once that has gone
 * unanswered; behind an FTDI bridge READ VER goes first. A Verisense's bootloader is sent nothing.
 * Without `options.usb`, the ids are the link's port's when it has one (a `/web` serial link), so
 * that a bootloader is known. Rejects if the link fails to open, a write fails or is not taken
 * within `PROBE_WRITE_MS`, or the port goes.
 *
 *     const port = await requestSpanPort();
 *     const result = await probePort(lib, new UsbSerialLink(port));
 */
export async function probePort(lib, link, options = {}) {
    const withInfo = link;
    const usb = options.usb ?? (withInfo.getInfo ? usbHintOf(withInfo) : undefined);
    let run = null;
    let lostFirst = null;
    try {
        await link.open((bytes) => run?.receive(bytes), (reason) => (run ? run.lost(reason) : (lostFirst = reason)));
        if (lostFirst !== null)
            throw new Error(`the port went during the probe: ${lostFirst}`);
        run = startProbe(lib, (bytes) => link.write(bytes), { ...options, usb });
        return await run.result;
    }
    finally {
        await link.close().catch(() => undefined);
    }
}
//# sourceMappingURL=probe.js.map