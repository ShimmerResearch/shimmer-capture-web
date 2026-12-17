/**
 * The link, as bindings/HOST.md defines it in every binding: a byte link to one device, which
 * `ShimmerSession` drives the protocol over, and the Bluetooth module's update channel beside it.
 * Every platform's links meet these: the web's (`BleLink`, `SerialLink`, from the package's `/web`),
 * `GattLink` (the package's `/gatt`) and `TraceSensor`.
 */
/** Why an update channel did not open: `transient` for the link's trouble, worth another try, not
 * for a device that has no update service or a page not granted it. */
export class UpdateChannelError extends Error {
    transient;
    constructor(message, transient) {
        super(message);
        this.name = "UpdateChannelError";
        this.transient = transient;
    }
}
//# sourceMappingURL=link.js.map