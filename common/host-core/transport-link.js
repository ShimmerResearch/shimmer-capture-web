/**
 * A shimmer-host-core `Link` over one of the web SDK's transports.
 *
 * The library's session drives the protocol over any byte link that can open,
 * write, report the bytes it receives and say when it is lost (bindings/HOST.md
 * in shimmer-host-core). The page already builds the web SDK's
 * `WebBluetoothTransport` and `WebSerialTransport` itself, wrapped in the raw
 * byte tap, so the library is handed those: the picker, the GATT layout, the
 * serial options and the byte log stay exactly as they are on the web SDK, and
 * only what is done with the bytes changes.
 *
 * Web Bluetooth and Web Serial specifics are the web SDK's own, which
 * shimmer-host-core does not need to copy: its own `BleLink` and `SerialLink`
 * exist for its own Capture page, and this page can move to them later.
 */

export class TransportLink {
  /**
   * @param {object} transport a web SDK ShimmerTransport (possibly tapped)
   * @param {object} [opts]
   * @param {string} [opts.name]
   * @param {string} [opts.description]
   * @param {() => object|null} [opts.moduleUpdate] the Bluetooth module's
   *   update channel on this link's device, or null where it has none
   *   (`HostCoreShimmerClient`'s, over the library's own channel)
   */
  constructor(transport, opts = {}) {
    this.transport = transport;
    this.description = opts.description ?? "link";
    this._name = opts.name ?? null;
    this._moduleUpdate = opts.moduleUpdate ?? null;
    this._offs = [];
    this._closed = false;
  }

  get name() {
    return (
      this._name ??
      this.transport?.device?.name ??
      this.transport?.deviceName ??
      "Shimmer"
    );
  }

  async open(onBytes, onLost) {
    const t = this.transport;
    this._offs.push(t.onNotify((data) => onBytes(data)));
    this._offs.push(
      t.onDisconnect((reason) => {
        if (this._closed) return;
        this._closed = true;
        onLost(reason?.message ?? String(reason ?? "the link was lost"));
      }),
    );
    await t.connect();
  }

  write(bytes) {
    return this.transport.write(bytes);
  }

  async close() {
    if (this._closed) {
      this._unsubscribe();
      return;
    }
    this._closed = true;
    this._unsubscribe();
    try {
      await this.transport.disconnect();
    } catch {
      /* already down */
    }
  }

  /** The Bluetooth module's update channel on the same device (bindings/HOST.md
   * in shimmer-host-core), from whoever built this link; null where there is
   * none, which a Classic link never has. */
  moduleUpdate() {
    return this._moduleUpdate?.() ?? null;
  }

  _unsubscribe() {
    for (const off of this._offs.splice(0)) {
      try {
        off?.();
      } catch {
        /* nothing to undo */
      }
    }
  }
}
