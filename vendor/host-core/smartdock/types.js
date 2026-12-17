/** The values a Consensys Base6's or Base15's command port gives, as the C ABI numbers them. */
import { EventType, eventValue } from "../types.js";
/** What a `SmartDockProtocol` call asked, by the C ABI's fixed codes
 * (SHIMMER_SMARTDOCK_REQUEST_). */
export const SmartDockRequest = {
    READ_OCCUPANCY: 0,
    READ_ACTIVE_SLOT: 1,
    SELECT_SLOT: 2,
    DISCONNECT_ALL_SLOTS: 3,
};
/** How it ended, by the C ABI's fixed codes (SHIMMER_SMARTDOCK_). */
export const SmartDockOutcome = {
    COMPLETE: 0,
    /** The base answered E. */
    REFUSED: 1,
    /** No answer within 1000 ms, or 10000 ms for a slot change. */
    UNANSWERED: 2,
    /** The answer does not hold what it holds. */
    MALFORMED_REPLY: 3,
    /** A slot change the base answered with another slot, or none. */
    OTHER_SLOT: 4,
    /** The link was lost, or the protocol failed, first. */
    UNFINISHED: 5,
};
/** How a slot is routed to the Shimmer's UART, by the C ABI's fixed codes (SHIMMER_SMARTDOCK_SLOT_): with its
 * SD card, the host sees the card as a USB drive too. */
export const SlotAccess = {
    WITHOUT_SD_CARD: 0,
    WITH_SD_CARD: 1,
};
export const SmartDockResult = {
    /** A SMARTDOCK_RESULT's result; null for any other event. */
    of: eventValue([EventType.SMARTDOCK_RESULT], (e) => smartDockResultFrom(e.values, e.message)),
};
/** From SMARTDOCK_RESULT's two values, in the C ABI's order. */
export function smartDockResultFrom(v, message) {
    const outcome = v[1];
    return { request: v[0], outcome, complete: outcome === SmartDockOutcome.COMPLETE, message };
}
export const ActiveSlot = {
    /** An ACTIVE_SLOT's slot, or null for none; null for any other event. */
    of: eventValue([EventType.ACTIVE_SLOT], (e) => activeSlotFrom(e.values)),
};
/** From ACTIVE_SLOT's two values: null for none (0 and -1). */
export function activeSlotFrom(v) {
    return v[0] ? { slot: v[0], access: v[1] } : null;
}
//# sourceMappingURL=types.js.map