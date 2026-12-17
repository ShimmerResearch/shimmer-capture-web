/**
 * Reconnecting after a lost link (C ABI 33), as the library decides it: when each try starts, when
 * one that overran is given up, when to stop; and what to send once the link is back. No I/O and no
 * timers, as everywhere in the core. `ReconnectingSession` runs it over a `ShimmerSession`
 * (bindings/HOST.md, the session's reconnect).
 *
 *     const r = new Reconnector(lib, monotonicMs());  // the link was lost now
 *     r.tick(monotonicMs());                         // at r.nextDeadline: [{ kind: "start", attempt: 1 }]
 *     r.attemptSucceeded(1, monotonicMs());          // [{ kind: "finished", outcome: "connected" }]
 *     r.close();
 */
import { RECONNECT_ABANDONED_CANCELLED, RECONNECT_ABANDONED_TIMEOUT, RECONNECT_ACTION_ABANDON_ATTEMPT, RECONNECT_ACTION_ATTEMPT_FAILED, RECONNECT_ACTION_CLOSE_LATE_LINK, RECONNECT_ACTION_FINISHED, RECONNECT_ACTION_NONE, RECONNECT_ACTION_START_ATTEMPT, RECONNECT_OUTCOME_CANCELLED, RECONNECT_OUTCOME_CONNECTED, RECONNECT_OUTCOME_GAVE_UP, check, } from "./core.js";
/** The library's own policy (`ReconnectPolicy::default`): what a `Reconnector` uses unless given
 * another. */
export const DEFAULT_RECONNECT_POLICY = Object.freeze({
    initialDelayMs: 1000,
    retryDelayMs: 2000,
    backoffFactor: 2,
    maxDelayMs: 15000,
    attemptTimeoutMs: 30000,
    settleMs: 5000,
    maxAttempts: null,
    maxDurationMs: null,
});
const wholeMs = (value, what) => {
    if (!Number.isInteger(value) || value < 0)
        throw new RangeError(`a reconnect's ${what} is a whole number of ms, not ${value}`);
    return value;
};
/** A limit as the C ABI takes it: -1 for none. */
const limit = (value, what) => value === null || value === undefined ? -1 : wholeMs(value, what);
const ABANDON_REASONS = {
    [RECONNECT_ABANDONED_TIMEOUT]: "timeout",
    [RECONNECT_ABANDONED_CANCELLED]: "cancelled",
};
const OUTCOMES = {
    [RECONNECT_OUTCOME_CONNECTED]: "connected",
    [RECONNECT_OUTCOME_CANCELLED]: "cancelled",
    [RECONNECT_OUTCOME_GAVE_UP]: "gaveUp",
};
/**
 * One reconnect, from the lost link to its outcome, as the library runs it (C ABI 33,
 * `reconnector_*`). Made when the link is lost; its first try is due
 * at `nextDeadline`. The host passes its monotonic time to every call, calls `tick` when
 * `nextDeadline` is due, reports how each try it started ended, and carries out the actions each
 * call returns, in order. A report about a try that is not the current one is ignored, but for one
 * abandoned that connected anyway, which is answered with `closeLate`. Close it when done.
 */
export class Reconnector {
    core;
    r;
    /** A reconnect after a link lost at `nowMs`, on the monotonic clock (C ABI 33): the library's
     * policy, or `policy` with the default's in what it leaves out. `ReconnectingSession` runs one over
     * a session. Close it when done. */
    constructor(lib, nowMs, policy) {
        const core = lib.core;
        this.core = core;
        if (policy === undefined) {
            this.r = core.reconnectorNew(wholeMs(nowMs, "time"));
        }
        else {
            const p = { ...DEFAULT_RECONNECT_POLICY, ...policy };
            this.r = core.reconnectorNewWithPolicy(wholeMs(p.initialDelayMs, "initial delay"), wholeMs(p.retryDelayMs, "retry delay"), p.backoffFactor, wholeMs(p.maxDelayMs, "longest delay"), wholeMs(p.attemptTimeoutMs, "try timeout"), wholeMs(p.settleMs, "settle time"), limit(p.maxAttempts, "limit on tries"), limit(p.maxDurationMs, "limit on time"), wholeMs(nowMs, "time"));
        }
        if (!this.r)
            throw new Error("the shimmer-host-core library could not make a reconnector");
    }
    /** The monotonic time has reached `nextDeadline`: a try due starts, one that overran is abandoned,
     * one abandoned that never reported back is counted failed. */
    tick(nowMs) {
        return this.call(this.core.reconnectorTick(this.handle(), wholeMs(nowMs, "time")));
    }
    /** Try `attempt` connected, and its handshake is done. */
    attemptSucceeded(attempt, nowMs) {
        return this.call(this.core.reconnectorAttemptSucceeded(this.handle(), attempt, wholeMs(nowMs, "time")));
    }
    /** Try `attempt` failed, or, once abandoned, has unwound. */
    attemptFailed(attempt, nowMs) {
        return this.call(this.core.reconnectorAttemptFailed(this.handle(), attempt, wholeMs(nowMs, "time")));
    }
    /** Stops reconnecting: a try under way is abandoned, and the reconnect ends cancelled. */
    cancel() {
        return this.call(this.core.reconnectorCancel(this.handle()));
    }
    /** When to `tick`, on the monotonic clock; null when nothing is due (a try under way that has not
     * overrun, or the reconnect over). */
    get nextDeadline() {
        const d = this.core.reconnectorNextDeadline(this.handle());
        return d < 0 ? null : d;
    }
    /** Frees the core's reconnector. Further calls throw; closing again does nothing. */
    close() {
        if (this.r) {
            this.core.reconnectorFree(this.r);
            this.r = 0;
        }
    }
    handle() {
        if (!this.r)
            throw new Error("this Reconnector is closed");
        return this.r;
    }
    call(code) {
        check(code, "Reconnector");
        const core = this.core;
        const r = this.r;
        const actions = [];
        for (let kind = core.reconnectorNextAction(r); kind !== RECONNECT_ACTION_NONE; kind = core.reconnectorNextAction(r)) {
            const values = core.reconnectorActionValues(r);
            const attempt = values[0] ?? NaN;
            const detail = values[1] ?? NaN;
            const delay = values[2] ?? -1;
            if (kind === RECONNECT_ACTION_START_ATTEMPT)
                actions.push({ kind: "start", attempt });
            else if (kind === RECONNECT_ACTION_ABANDON_ATTEMPT) {
                const reason = ABANDON_REASONS[detail];
                if (!reason)
                    throw new Error(`unknown reason ${detail} for an abandoned try from the shimmer-host-core library`);
                actions.push({ kind: "abandon", attempt, reason });
            }
            else if (kind === RECONNECT_ACTION_ATTEMPT_FAILED) {
                actions.push({ kind: "failed", attempt, timedOut: detail === 1, nextDelayMs: delay < 0 ? null : delay });
            }
            else if (kind === RECONNECT_ACTION_CLOSE_LATE_LINK)
                actions.push({ kind: "closeLate", attempt });
            else if (kind === RECONNECT_ACTION_FINISHED) {
                const outcome = OUTCOMES[detail];
                if (!outcome)
                    throw new Error(`unknown reconnect outcome ${detail} from the shimmer-host-core library`);
                actions.push({ kind: "finished", outcome });
            }
            else {
                throw new Error(`unknown reconnect action ${kind} from the shimmer-host-core library`);
            }
        }
        return actions;
    }
}
//# sourceMappingURL=reconnect.js.map