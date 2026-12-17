/**
 * NeuroLynQ: the Span, the USB dongle that polls its nodes over an 802.15.4 radio, and the nodes
 * themselves. The package's `/neurolynq`.
 *
 *     const span = new SpanSession(lib, link);   // lib: a HostCore
 *
 * The Span speaks the dock protocol's frames on its own port: `SpanProtocol` reads and writes its
 * radio settings, scans the band, and sends the nodes their commands, reading their answers.
 * `SpanSession` runs one over a link (`SpanSerialLink`, from the package's `/web`, in a browser).
 * A node over its own link, a ShimmerGQ in its dock or a Verisense node over USB, speaks the same
 * frames: `NodeProtocol`, run by `NodeSession` over a `NodeSerialLink`.
 *
 * A Verisense NeuroLynQ node logs its sessions as the files a ShimmerGQ writes to its SD card:
 * `checkGqFile` checks one from its bytes and `nodeRecords` reads a node's records;
 * `planNodeBackup` lays a node's download out in NeuroLynQ's Backup tree, `verifyNodeBackupFile`
 * checks each file before it is published there, and `nodeStorageRefusal` says why a node's storage
 * cannot be downloaded in the state it is in.
 *
 * A trial's plan is the library's too (C ABI 42): `NeuroLynqPlanner` gives each node its slot,
 * surveys the band (`SpectrumAccumulator`), ranks the channels and deals the nodes across the
 * Spans; and `probePort` says what is at the other end of a port (a Span, a node, a Verisense, its
 * bootloader) before anything else speaks to it, never sending `$` to a Verisense first.
 */
export { SPAN_DEFAULT_HIGHEST_ADDRESS, SPAN_DEFAULT_WINDOW_TICKS, SPAN_REPLY_TIMEOUT_MS, SPAN_RETRIES, SpanProtocol, SpanTest, } from "./neurolynq/span.js";
export { SpanSession } from "./neurolynq/spanSession.js";
export { NODE_INFOMEM, NODE_INFOMEM_CHUNK, NODE_INFOMEM_SIZE, NODE_REPLY_TIMEOUT_MS, NodeProtocol, } from "./neurolynq/node.js";
export { NodeSession, } from "./neurolynq/nodeSession.js";
export { ChannelMetric, NeuroLynqPlanner, PAIRING_DEFAULTS, SPECTRUM_SURVEY_DEFAULTS, SpectrumAccumulator, UnpairedReason, } from "./neurolynq/plan.js";
export { PROBE_TIMEOUT_MS, PROBE_WRITE_MS, PortProbeRole, UsbPortKind, isNordicVid, isShimmerBridge, isVerisenseDfu, probePort, usbHintOf, usbPortKind, } from "./neurolynq/probe.js";
export { GQ_FILE, GQ_RECORD, NodeStorageError, backupStamp, checkGqFile, nodeRecords, nodeStorageRefusal, planNodeBackup, verifyNodeBackupFile, } from "./neurolynq/files.js";
export { NodeData, NodeKind, NodeLed, NodeOutcome, NodeRequest, NodeResult, NodeStatus, NodeStorageErase, NodeStorageFile, NodeStorageFormat, NodeStorageInfo, NodeStorageProgress, NodeStorageSession, NodeStorageWindow, RadioFrame, SPAN_BROADCAST, SpanOutcome, SpanRequest, SpanResult, SpanSettings, nodeResultFrom, } from "./neurolynq/types.js";
//# sourceMappingURL=neurolynq.js.map