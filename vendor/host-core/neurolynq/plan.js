/** A NeuroLynQ trial's plan (C ABI 42), from the shimmer-host-core library through its C ABI. */
import { ERROR_ARGUMENT, check } from "../core.js";
/** The first and last 802.15.4 channels a Span uses. */
const FIRST_CHANNEL = 11;
const LAST_CHANNEL = 26;
/** SHIMMER_NEUROLYNQ_CHANNELS_ALL: bits 11 to 26. */
const CHANNELS_ALL = 0x07fff800;
/** How a channel is rated, as the C ABI numbers them (SHIMMER_NEUROLYNQ_CHANNEL_METRIC_). */
export const ChannelMetric = {
    /** The loudest of the centre and 1 MHz either side, inside the channel: the application's. */
    OCCUPIED: 0,
    /** The centre alone, as the application rated before. */
    CENTRE: 1,
};
/** `neurolynqChannelValue`'s items (SHIMMER_NEUROLYNQ_CHANNEL_). */
const Item = { FREQUENCY_MHZ: 0, SCAN_INDEX: 1, RSSI_DBM: 2, RSSI_RAW: 3, OCCUPIED_DBM: 4, NEIGHBOURHOOD_DBM: 5 };
/** `neurolynqTrialPlanSet`'s options (SHIMMER_NEUROLYNQ_TRIAL_). */
const Option = { WINDOW_TICKS: 0, SAMPLING_HZ: 1, MAX_NODES: 2 };
/** `neurolynqTrialPlanValue`'s, `neurolynqTrialPlanSpan`'s and `neurolynqTrialPlanNode`'s items (SHIMMER_NEUROLYNQ_TRIAL_). */
const Plan = { MAX_NODES_PER_SPAN: 0, WINDOW_MS: 1, SWEEP_DURATION_MS: 2 };
const SpanItem = { CHANNEL: 0, PLACED: 1 };
const NodeItem = { SPAN: 0, CHANNEL: 1, RADIO_ADDRESS: 2, SLOT_INDEX: 3, SLOT_OFFSET_MS: 4, UNPAIRED_REASON: 5 };
/** Why a node was not placed, as the C ABI numbers them (SHIMMER_NEUROLYNQ_UNPAIRED_). */
export const UnpairedReason = {
    /** No Span in the trial. */
    NO_SPAN: 0,
    /** The trial limit passed. */
    TRIAL_LIMIT: 1,
    /** Every Span holds as many nodes as it can poll. */
    SPANS_FULL: 2,
    /** No address free in 1 to 99 on the Span's channel. */
    NO_RADIO_ID: 3,
};
/** The survey the NeuroLynQ application runs: more than 200 sweeps, each frequency reduced to its
 * 99th percentile, and no rating for a frequency read in fewer than half of them. */
export const SPECTRUM_SURVEY_DEFAULTS = Object.freeze({
    SAMPLES_TO_GET: 200,
    PERCENTILE: 99,
    MIN_SHARE_OF_SWEEPS_WITH_A_READING: 0.5,
});
/** The pairing's fixed points: addresses 1 to 99, and the 5 Hz the capacity is worked out at. */
export const PAIRING_DEFAULTS = Object.freeze({
    FIRST_RADIO_ID: 1,
    MAX_RADIO_ID: 99,
    SAMPLING_HZ: 5,
    /** The window, in ticks of 32768 Hz: 4 ms. */
    WINDOW_TICKS: 131,
});
const orNull = (v) => (Number.isNaN(v) ? null : v);
const toDoubles = (s) => Array.from(s, (v) => (v === null ? NaN : v));
function metricCode(options) {
    const m = options.metric ?? "occupied";
    if (m === "occupied")
        return ChannelMetric.OCCUPIED;
    if (m === "centre")
        return ChannelMetric.CENTRE;
    throw new RangeError(`no channel metric "${String(m)}": "occupied" or "centre"`);
}
/** The allowed channels as the C ABI's mask; a channel outside 11 to 26 is never one. */
function allowedMask(options) {
    if (options.allowed === undefined)
        return CHANNELS_ALL;
    let mask = 0;
    for (const c of options.allowed)
        if (c >= FIRST_CHANNEL && c <= LAST_CHANNEL && Number.isInteger(c))
            mask |= 1 << c;
    return mask >>> 0;
}
function whole(value, low, high, what) {
    if (!Number.isInteger(value) || value < low || value > high) {
        throw new RangeError(`${what} must be a whole number from ${low} to ${high}, not ${value}`);
    }
    return value;
}
/**
 * A NeuroLynQ trial's plan, worked out by the library as the NeuroLynQ application works it out when
 * a trial starts (C ABI 42): the slot each node answers a broadcast in, the window fitted from
 * replies, the channels a spectrum rates and ranks, and the nodes dealt across the Spans and
 * numbered. Each call stands alone and sends nothing.
 *
 * A spectrum is a SPECTRUM event's (`SpanSession.spectrum`), or a survey's
 * (`spectrumAccumulator().reduce()`): the application ranks not one sweep but more than 200, each
 * frequency at its 99th percentile.
 *
 *     const planner = new NeuroLynqPlanner(lib);
 *     const survey = planner.spectrumAccumulator();
 *     while (!survey.complete) { await session.spectrumScan(); survey.add(session.spectrum!); }
 *     const plan = planner.planTrial(survey.reduce(), ["span-a"], nodeIds);
 */
export class NeuroLynqPlanner {
    core;
    /** A NeuroLynQ trial's plan (C ABI 42): the slot each node answers in, the channels a spectrum
     * ranks and a survey of sweeps, and the nodes dealt across the Spans. `probePort` says what is at
     * the other end of a port first. */
    constructor(lib) {
        const core = lib.core;
        this.core = core;
    }
    // --- Slots ---------------------------------------------------------------------------------
    /** A window in ms from ticks of the 32768 Hz slot clock; NaN past 65535. */
    windowMsFromTicks(ticks) {
        return this.core.neurolynqWindowMs(ticks);
    }
    /** A window in ticks from ms, truncated; 65535 at most, 0 for a negative or NaN window. */
    ticksFromWindowMs(windowMs) {
        return this.core.neurolynqWindowTicks(windowMs);
    }
    /** The slot a node answers a broadcast in, its address's low byte less one; null for a low byte
     * of 0, the Span's own. */
    slotIndex(address) {
        const i = this.core.neurolynqSlotIndex(whole(address, 0, 0xffff, "an address"));
        return i < 0 ? null : i;
    }
    /** When a node answers a broadcast, in ms after it; null for an address with no slot. */
    expectedSlotOffsetMs(address, windowMs) {
        return orNull(this.core.neurolynqSlotOffsetMs(whole(address, 0, 0xffff, "an address"), windowMs));
    }
    /** How long a broadcast's answers from these nodes take: (highest slot + 1) x window; 0 for none. */
    sweepDurationMs(addresses, windowMs) {
        const bytes = new Uint8Array(2 * addresses.length);
        addresses.forEach((a, i) => {
            whole(a, 0, 0xffff, "an address");
            bytes[2 * i] = a >> 8;
            bytes[2 * i + 1] = a & 0xff;
        });
        return this.core.neurolynqSweepDurationMs(bytes, windowMs);
    }
    /** The window from replies' timing, by least squares of offset on slot; null until two slots
     * have replied. A reply with no slot, or an offset that is not finite, is passed over. */
    inferWindowMs(observations) {
        const f = this.core.neurolynqSlotFitNew();
        try {
            for (const o of observations) {
                check(this.core.neurolynqSlotFitAdd(f, whole(o.address, 0, 0xffff, "an address"), o.offsetMs), "slot fit");
            }
            const v = this.core.neurolynqSlotFitValues(f);
            if (v.length < 4)
                return null;
            return { windowMs: v[0], interceptMs: v[1], slots: v[2], residualMs: v[3] };
        }
        finally {
            this.core.neurolynqSlotFitFree(f);
        }
    }
    /** Whether two nodes would answer a broadcast in the same slot, or either has none. */
    addressesCollide(a, b) {
        return (this.core.neurolynqAddressesCollide(whole(a, 0, 0xffff, "an address"), whole(b, 0, 0xffff, "an address")) ===
            1);
    }
    // --- Channels ------------------------------------------------------------------------------
    /** A channel's centre in MHz; NaN outside 11 to 26. */
    channelFrequencyMHz(channel) {
        return this.core.neurolynqChannelValue(new Array(86).fill(NaN), channel, Item.FREQUENCY_MHZ);
    }
    /** A channel's centre's point in a spectrum; NaN outside 11 to 26. */
    channelScanIndex(channel) {
        return this.core.neurolynqChannelValue(new Array(86).fill(NaN), channel, Item.SCAN_INDEX);
    }
    /** How the spectrum rates each channel, 11 to 26. */
    surveyChannels(spectrum) {
        const d = toDoubles(spectrum);
        const entries = [];
        for (let channel = FIRST_CHANNEL; channel <= LAST_CHANNEL; channel++) {
            const value = (item) => this.core.neurolynqChannelValue(d, channel, item);
            const neighbourhoodDbm = [];
            for (let k = 0; k < 5; k++)
                neighbourhoodDbm.push(orNull(value(Item.NEIGHBOURHOOD_DBM + k)));
            entries.push({
                channel,
                frequencyMHz: value(Item.FREQUENCY_MHZ),
                scanIndex: value(Item.SCAN_INDEX),
                rssiDbm: orNull(value(Item.RSSI_DBM)),
                rssiRaw: orNull(value(Item.RSSI_RAW)),
                neighbourhoodDbm,
                occupiedDbm: orNull(value(Item.OCCUPIED_DBM)),
            });
        }
        return entries;
    }
    /** The allowed channels, quietest first: a channel without a rating after every one with, and a
     * tie to 15, 20, 25 or 26 (between Wi-Fi channels 1, 6 and 11), then to the lower channel. */
    rankChannels(spectrum, options = {}) {
        const d = toDoubles(spectrum);
        const [allowed, metric] = [allowedMask(options), metricCode(options)];
        const byChannel = new Map(this.surveyChannels(spectrum).map((e) => [e.channel, e]));
        const ranked = [];
        for (let place = 0;; place++) {
            const c = this.core.neurolynqChannelRanked(d, allowed, metric, place);
            if (c < 0)
                return ranked;
            ranked.push(byChannel.get(c));
        }
    }
    /** Whether the spectrum rates any channel: none when no real reading came back, and then no
     * channel is assigned. */
    isAnyChannelRated(spectrum, options = {}) {
        return this.core.neurolynqChannelRated(toDoubles(spectrum), metricCode(options)) === 1;
    }
    /** The channel a trial with one Span takes; null if none is allowed or none is rated. */
    quietestChannel(spectrum, options = {}) {
        return this.assignChannelsToSpans(spectrum, ["only"], options).get("only") ?? null;
    }
    /** A channel for each Span, in the order given, as they pick in turn: each a different one, the
     * next of the ranking; null once it runs out, and for every Span when none is rated. */
    assignChannelsToSpans(spectrum, spanIds, options = {}) {
        const d = toDoubles(spectrum);
        const [allowed, metric] = [allowedMask(options), metricCode(options)];
        const byChannel = new Map(this.surveyChannels(spectrum).map((e) => [e.channel, e]));
        const assignment = new Map();
        spanIds.forEach((id, span) => {
            const c = this.core.neurolynqChannelAssigned(d, allowed, metric, span);
            assignment.set(id, c < 0 ? null : byChannel.get(c));
        });
        return assignment;
    }
    /** A survey of sweeps, reduced to a spectrum the calls above take. Close it when done. */
    spectrumAccumulator(options = {}) {
        return new SpectrumAccumulator(this.core, options);
    }
    // --- Pairing -------------------------------------------------------------------------------
    /** How many nodes one Span polls: 1 / (rate x window), truncated; 50 at 5 Hz and 4 ms. */
    maxNodesPerSpan(samplingHz, windowMs) {
        return this.core.neurolynqMaxNodesPerSpan(samplingHz, windowMs);
    }
    /** The nodes dealt across the Spans in the order given, each to the Span with the fewest nodes
     * that has room, and numbered with the lowest address free on its Span's channel. */
    planPairing(nodeIds, spans, options = {}) {
        return this.withPlan(options, (p) => {
            const channels = Uint8Array.from(spans, (s) => whole(s.channel, 0, 255, "a channel"));
            check(this.core.neurolynqTrialPlanPair(p, channels, nodeIds.length), "trial plan");
            return this.pairing(p, nodeIds, spans);
        });
    }
    /** A trial's start, whole: each Span a channel from the spectrum (`assignChannelsToSpans`), then
     * the nodes dealt across those that got one (`planPairing`). */
    planTrial(spectrum, spanIds, nodeIds, options = {}) {
        const d = toDoubles(spectrum);
        const [allowed, metric] = [allowedMask(options), metricCode(options)];
        return this.withPlan(options, (p) => {
            check(this.core.neurolynqTrialPlanPlan(p, d, allowed, metric, spanIds.length, nodeIds.length), "trial plan");
            const byChannel = new Map(this.surveyChannels(spectrum).map((e) => [e.channel, e]));
            const spans = spanIds.map((spanId, i) => {
                const channel = this.core.neurolynqTrialPlanSpan(p, i, SpanItem.CHANNEL);
                const placed = this.core.neurolynqTrialPlanSpan(p, i, SpanItem.PLACED) === 1;
                return { spanId, channel, survey: placed ? byChannel.get(channel) : null };
            });
            return { spans, pairing: this.pairing(p, nodeIds, spans) };
        });
    }
    // --- Internals -----------------------------------------------------------------------------
    withPlan(options, f) {
        const p = this.core.neurolynqTrialPlanNew();
        try {
            const set = (option, value, what) => {
                const code = this.core.neurolynqTrialPlanSet(p, option, value);
                if (code === ERROR_ARGUMENT)
                    throw new RangeError(`${what} cannot be ${value}`);
                check(code, "trial plan");
            };
            if (options.responseWindowTicks !== undefined) {
                set(Option.WINDOW_TICKS, options.responseWindowTicks, "the window, in ticks,");
            }
            if (options.samplingHz !== undefined)
                set(Option.SAMPLING_HZ, options.samplingHz, "the sampling rate");
            if (options.maxNodesInTrial !== undefined)
                set(Option.MAX_NODES, options.maxNodesInTrial, "the trial limit");
            for (const [channel, ids] of options.idsInUseByChannel ?? []) {
                for (const id of ids) {
                    const code = this.core.neurolynqTrialPlanAddIdInUse(p, channel, id);
                    if (code === ERROR_ARGUMENT)
                        throw new RangeError(`address ${id} on channel ${channel} is not one`);
                    check(code, "trial plan");
                }
            }
            return f(p);
        }
        finally {
            this.core.neurolynqTrialPlanFree(p);
        }
    }
    pairing(p, nodeIds, spans) {
        const paired = [];
        const unpaired = [];
        nodeIds.forEach((nodeId, n) => {
            const value = (item) => this.core.neurolynqTrialPlanNode(p, n, item);
            const reason = value(NodeItem.UNPAIRED_REASON);
            if (!Number.isNaN(reason)) {
                unpaired.push({ nodeId, reason: this.core.neurolynqTrialPlanNodeText(p, n) ?? "", code: reason });
                return;
            }
            paired.push({
                nodeId,
                spanId: spans[value(NodeItem.SPAN)].spanId,
                channel: value(NodeItem.CHANNEL),
                radioAddress: value(NodeItem.RADIO_ADDRESS),
                slotIndex: value(NodeItem.SLOT_INDEX),
                slotOffsetMs: value(NodeItem.SLOT_OFFSET_MS),
            });
        });
        return {
            paired,
            unpaired,
            maxNodesPerSpan: this.core.neurolynqTrialPlanValue(p, Plan.MAX_NODES_PER_SPAN),
            windowMs: this.core.neurolynqTrialPlanValue(p, Plan.WINDOW_MS),
            sweepDurationMs: this.core.neurolynqTrialPlanValue(p, Plan.SWEEP_DURATION_MS),
        };
    }
}
/**
 * A survey of a Span's sweeps, as the NeuroLynQ application runs one before a trial: each SPECTRUM's
 * values added, complete after more than `samplesToGet`, and reduced to each frequency's
 * `percentile` (Apache Commons Math's legacy estimation), a near-peak that a bursty neighbour
 * reaches and one sweep mostly misses. `NeuroLynqPlanner.spectrumAccumulator()`. Close it when
 * done (or `using` it).
 */
export class SpectrumAccumulator {
    samplesToGet;
    percentile;
    core;
    s;
    /** @internal Use `NeuroLynqPlanner.spectrumAccumulator()`. */
    constructor(core, options = {}) {
        this.core = core;
        this.samplesToGet = whole(options.samplesToGet ?? SPECTRUM_SURVEY_DEFAULTS.SAMPLES_TO_GET, 0, 0xffffffff, "samplesToGet");
        const percentile = options.percentile ?? SPECTRUM_SURVEY_DEFAULTS.PERCENTILE;
        if (typeof percentile !== "number" || !(percentile > 0 && percentile <= 100)) {
            throw new RangeError(`percentile ${percentile}: a percentile is above 0 and at most 100`);
        }
        this.percentile = percentile;
        this.s = core.neurolynqSpectrumSurveyNew(this.samplesToGet, this.percentile);
    }
    /** The sweeps added so far. */
    get sweeps() {
        return this.core.neurolynqSpectrumSurveySweeps(this.handle());
    }
    /** Whether there are more than `samplesToGet`: with the default, from sweep 201. */
    get complete() {
        return this.core.neurolynqSpectrumSurveyComplete(this.handle()) === 1;
    }
    /** How far along it is, 0 to 1. */
    get progress() {
        return this.core.neurolynqSpectrumSurveyProgress(this.handle());
    }
    /** One sweep: a SPECTRUM's 86 values. A RangeError for a sweep of another length. */
    add(spectrum) {
        const code = this.core.neurolynqSpectrumSurveyAdd(this.handle(), toDoubles(spectrum));
        if (code === ERROR_ARGUMENT)
            throw new RangeError("a spectrum sweep is 86 points");
        check(code, "spectrum survey");
    }
    /** Each frequency at its percentile, null for one read in fewer than half the sweeps. Throws
     * before the first sweep. */
    reduce() {
        const v = this.core.neurolynqSpectrumSurveyReduce(this.handle());
        if (v.length === 0)
            throw new Error("no sweeps accumulated");
        return Array.from(v, orNull);
    }
    /** Frees the core's survey. Further calls throw; closing again does nothing. */
    close() {
        if (this.s) {
            this.core.neurolynqSpectrumSurveyFree(this.s);
            this.s = 0;
        }
    }
    [Symbol.dispose]() {
        this.close();
    }
    handle() {
        if (!this.s)
            throw new Error("this SpectrumAccumulator is closed");
        return this.s;
    }
}
//# sourceMappingURL=plan.js.map