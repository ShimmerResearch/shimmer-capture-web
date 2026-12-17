/** What to send to a Shimmer3 or Shimmer3R once it is reconnected, to put back what was running when
 * the link was lost (C ABI 33). */
import { STREAM_RESUME_NONE, STREAM_RESUME_START_STREAMING, STREAM_RESUME_START_STREAMING_AND_LOGGING, } from "../core.js";
const RESUMES = {
    [STREAM_RESUME_NONE]: "none",
    [STREAM_RESUME_START_STREAMING]: "startStreaming",
    [STREAM_RESUME_START_STREAMING_AND_LOGGING]: "startStreamingAndLogging",
};
/**
 * What to send to a Shimmer3 or Shimmer3R once reconnected, to put back what was running when the
 * link was lost (C ABI 33, `logandstream_plan_stream_resume`). The
 * firmware stops the stream on a lost link and leaves an SD log running (log-and-stream-common
 * `Comms/shimmer_bt_uart.c`, `Sensing/shimmer_sensing.c`), so a stream comes back as a stream, and
 * as stream and log only when the status read after the reconnect says the log ended too. With no
 * status (`after` null) it never starts a second log; a log running on its own is left alone.
 */
export function planStreamResume(lib, before, after) {
    const core = lib.core;
    const known = (v) => (v === null || v === undefined ? -1 : v ? 1 : 0);
    const code = core.logandstreamPlanStreamResume(before.streaming ? 1 : 0, before.sdLogging ? 1 : 0, after === null ? -1 : known(after.streaming), after === null ? -1 : known(after.sdLogging));
    const resume = RESUMES[code];
    if (!resume)
        throw new Error(`unknown stream resume ${code} from the shimmer-host-core library`);
    return resume;
}
//# sourceMappingURL=streamResume.js.map