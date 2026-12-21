/**
 * The automatic reconnect on the host-core engine (DEV-1804): shimmer-host-core's
 * own `startAutoReconnect` (its `Reconnector`, C ABI 33) and `planStreamResume`,
 * in the shape the page's reconnect (index.html, DEV-1483) calls on either
 * engine.
 *
 * The library decides what the web SDK's helpers decided, the same way:
 * - **When to try, and when to stop.** Its default policy is the one the page
 *   ran on: the first try 1 s after the drop, then 2, 4, 8 and at most 15 s
 *   apart, each allowed 30 s, 5 s for an abandoned try to unwind, until
 *   cancelled.
 * - **What to send once the link is back.** The firmware stops a stream on a
 *   lost link and leaves an SD log running (log-and-stream-common
 *   `Comms/shimmer_bt_uart.c`, `Sensing/shimmer_sensing.c`), so a stream comes
 *   back as a stream, and as stream and log only when the status read after
 *   the reconnect says the log ended too.
 *
 * The library also guards the page's handlers, as the web SDK's loop did: a
 * throw from `abandon` or `onAttemptFailed` is ignored, and the reconnect goes
 * on. A try that connects after the reconnect has ended is abandoned with the
 * reason it was given up for, and `late` set. The page closes such a link only
 * when the user cancelled (its `autoReconnectBlocked`), never when another try
 * already reconnected.
 *
 * What this adds is the web SDK's names for an outcome (`gave-up`) and a
 * resume (`start-streaming`, `start-streaming-and-logging`), which the page
 * reads.
 */

const OUTCOMES = Object.freeze({
  connected: "connected",
  cancelled: "cancelled",
  gaveUp: "gave-up",
});

const RESUMES = Object.freeze({
  none: "none",
  startStreaming: "start-streaming",
  startStreamingAndLogging: "start-streaming-and-logging",
});

/**
 * The reconnect's engine, from the library the page loaded (load.js).
 *
 * @param {{lib: object, api: object}} hostCore
 * @returns {{engine: "host-core",
 *   start(options: {attempt: Function, abandon?: Function,
 *     onAttemptFailed?: Function, policy?: object, timers?: object}):
 *     {cancel(): void,
 *     done: Promise<{outcome: string, attempts: number, elapsedMs: number,
 *     lastError?: unknown}>},
 *   planStreamResume(before: {streaming: boolean, sdLogging: boolean},
 *     status: {streaming?: boolean|null, sdLogging?: boolean|null}|null): string}}
 */
export function hostCoreReconnect(hostCore) {
  const { api, lib } = hostCore;
  return {
    engine: "host-core",
    start(options) {
      const run = api.startAutoReconnect(lib, {
        attempt: options.attempt,
        abandon: options.abandon,
        onAttemptFailed: options.onAttemptFailed,
        ...(options.policy ? { policy: options.policy } : {}),
        /* The web SDK's `timers`, which a test passes; the library calls
           them its `clock`. */
        ...(options.timers ? { clock: options.timers } : {}),
      });
      return {
        cancel: () => run.cancel(),
        done: run.done.then((r) => ({
          outcome: OUTCOMES[r.outcome] ?? r.outcome,
          attempts: r.attempts,
          elapsedMs: r.elapsedMs,
          ...(r.lastError !== undefined ? { lastError: r.lastError } : {}),
        })),
      };
    },
    planStreamResume(before, status) {
      const known = (v) => (typeof v === "boolean" ? v : null);
      const after = status
        ? {
            streaming: known(status.streaming),
            sdLogging: known(status.sdLogging),
          }
        : null;
      const resume = api.planStreamResume(
        lib,
        { streaming: !!before.streaming, sdLogging: !!before.sdLogging },
        after,
      );
      return RESUMES[resume] ?? resume;
    },
  };
}
