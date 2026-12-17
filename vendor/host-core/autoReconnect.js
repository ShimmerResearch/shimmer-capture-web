/**
 * A reconnect run over timers, for a host that makes its own tries: the library's `Reconnector`
 * (C ABI 33) decides when each try starts, when one that overran is given up and when to stop, and
 * this waits, calls the host's `attempt` for each try, and reports how it ended. A host whose try is
 * a plain `ShimmerSession` on a new link uses `ReconnectingSession`, which does the tries too; this
 * is for one whose connect is its own (an app's connect sequence, with its screens).
 *
 *     const run = startAutoReconnect(lib, {
 *       attempt: ({ attempt }) => connectAgain(),                  // rejects if the try failed
 *       abandon: ({ attempt, reason, late }) => release(attempt),  // overran, cancelled, or came late
 *       onAttemptFailed: ({ attempt, nextDelayMs }) => show(attempt, nextDelayMs),
 *     });
 *     run.cancel();                              // stops it
 *     const { outcome } = await run.done;        // "connected", "cancelled" or "gaveUp"; never rejects
 */
import { Reconnector, } from "./reconnect.js";
import { monotonicMs } from "./types.js";
const PLATFORM_CLOCK = {
    now: monotonicMs,
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer),
};
/**
 * Starts a reconnect for a link lost now: the first try comes after the policy's first wait. It ends
 * when a try connects, `cancel()` is called, or the policy gives up.
 */
export function startAutoReconnect(lib, options) {
    const clock = options.clock ?? PLATFORM_CLOCK;
    const startedMs = clock.now();
    const reconnector = new Reconnector(lib, startedMs, options.policy ?? {});
    const errors = new Map();
    let attempts = 0;
    let lastError;
    let timer = null;
    let ended = false;
    let finish = () => { };
    const done = new Promise((resolve) => (finish = resolve));
    const schedule = () => {
        if (timer !== null)
            clock.clearTimeout(timer);
        timer = null;
        if (ended)
            return;
        const deadline = reconnector.nextDeadline;
        if (deadline === null)
            return;
        timer = clock.setTimeout(() => {
            timer = null;
            if (!ended)
                act(reconnector.tick(clock.now()));
        }, Math.max(0, deadline - clock.now()));
    };
    const act = (actions) => {
        for (const a of actions) {
            if (a.kind === "start") {
                const attempt = a.attempt;
                attempts = Math.max(attempts, attempt);
                let started;
                try {
                    started = options.attempt({ attempt });
                }
                catch (error) {
                    started = Promise.reject(error);
                }
                started.then(() => {
                    if (!ended)
                        act(reconnector.attemptSucceeded(attempt, clock.now()));
                    else
                        options.abandon?.({ attempt, reason: "cancelled", late: true });
                }, (error) => {
                    errors.set(attempt, error);
                    if (!ended)
                        act(reconnector.attemptFailed(attempt, clock.now()));
                });
            }
            else if (a.kind === "abandon") {
                options.abandon?.({ attempt: a.attempt, reason: a.reason, late: false });
            }
            else if (a.kind === "failed") {
                const error = a.timedOut ? null : (errors.get(a.attempt) ?? null);
                if (!a.timedOut)
                    lastError = error;
                options.onAttemptFailed?.({ attempt: a.attempt, error, timedOut: a.timedOut, nextDelayMs: a.nextDelayMs });
            }
            else if (a.kind === "closeLate") {
                options.abandon?.({ attempt: a.attempt, reason: "timeout", late: true });
            }
            else {
                ended = true;
                if (timer !== null)
                    clock.clearTimeout(timer);
                timer = null;
                const result = { outcome: a.outcome, attempts, elapsedMs: clock.now() - startedMs, lastError };
                reconnector.close();
                finish(result);
                return;
            }
        }
        schedule();
    };
    schedule();
    return {
        cancel: () => {
            if (!ended)
                act(reconnector.cancel());
        },
        done,
    };
}
//# sourceMappingURL=autoReconnect.js.map