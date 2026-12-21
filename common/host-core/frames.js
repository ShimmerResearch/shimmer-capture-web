/**
 * shimmer-host-core's samples, as the frames this page's plot, stats strip and
 * CSV recorder already read.
 *
 * The library reports each sample as one value per channel, named as the Java
 * driver names them (`Accel_LN_X`, `Timestamp`), each once calibrated and once
 * as sent. The page reads the web SDK's `ObjectCluster`: fields named as the
 * firmware's channel table names them (`LN_ACCEL_X`, `TIMESTAMP`), each with a
 * kind, `raw` or `cal`, raw ones first in packet order, then calibrated ones,
 * and the wall-clock `Timestamp_Unix`. Translating here keeps the page, and
 * the recording it writes, as they are, so a difference between the engines is
 * the engines'.
 *
 * Channels this table does not know are passed through under the library's
 * name, and reported once (`unmapped`), so a gap shows rather than hides.
 */

/** The library's name (the Java driver's) to the web SDK's. */
const NAME_MAP = new Map([
  ["Timestamp", "TIMESTAMP"],
  ["Accel_LN_X", "LN_ACCEL_X"],
  ["Accel_LN_Y", "LN_ACCEL_Y"],
  ["Accel_LN_Z", "LN_ACCEL_Z"],
  ["Accel_WR_X", "WR_ACCEL_X"],
  ["Accel_WR_Y", "WR_ACCEL_Y"],
  ["Accel_WR_Z", "WR_ACCEL_Z"],
  ["Accel_HighG_X", "HG_ACCEL_X"],
  ["Accel_HighG_Y", "HG_ACCEL_Y"],
  ["Accel_HighG_Z", "HG_ACCEL_Z"],
  ["Gyro_X", "GYRO_X"],
  ["Gyro_Y", "GYRO_Y"],
  ["Gyro_Z", "GYRO_Z"],
  ["Mag_X", "MAG_X"],
  ["Mag_Y", "MAG_Y"],
  ["Mag_Z", "MAG_Z"],
  ["Mag_Alt_X", "ALT_MAG_X"],
  ["Mag_Alt_Y", "ALT_MAG_Y"],
  ["Mag_Alt_Z", "ALT_MAG_Z"],
  ["Battery", "BATTERY"],
  // The Shimmer3R's ADS7028 inputs: the web SDK's Shimmer3R table names them
  // by the converter's channel, the Java driver by the expansion pin.
  ["Ext_Exp_A0", "EXT_ADC_0"],
  ["Ext_Exp_A1", "EXT_ADC_1"],
  ["Ext_Exp_A2", "EXT_ADC_2"],
  ["Int_Exp_A0", "INT_ADC_0"],
  ["Int_Exp_A2", "INT_ADC_2"],
  ["Int_Exp_A3", "INT_ADC_3"],
  // The Shimmer3's.
  ["Ext_Exp_A7", "EXT_EXP_ADC_A7"],
  ["Ext_Exp_A6", "EXT_EXP_ADC_A6"],
  ["Ext_Exp_A15", "EXT_EXP_ADC_A15"],
  ["Int_Exp_A1", "INT_EXP_ADC_A1"],
  ["Int_Exp_A12", "INT_EXP_ADC_A12"],
  ["Int_Exp_A13", "PPG"],
  ["PPG_A13", "PPG"],
  ["Int_Exp_A14", "INT_EXP_ADC_A14"],
  ["Bridge_Amp_High", "BRIDGE_AMP_HIGH"],
  ["Bridge_Amp_Low", "BRIDGE_AMP_LOW"],
  ["Sound_Level", "SOUND_LEVEL"],
  ["Pressure_BMP180", "PRESSURE"],
  ["Pressure_BMP280", "PRESSURE"],
  ["Pressure_BMP390", "PRESSURE"],
  ["Pressure_BMP581", "PRESSURE"],
  ["Temperature_BMP180", "TEMPERATURE"],
  ["Temperature_BMP280", "TEMPERATURE"],
  ["Temperature_BMP390", "TEMPERATURE"],
  ["Temperature_BMP581", "TEMPERATURE"],
  ["ECG_EMG_Status1", "Exg1_Status"],
  ["ECG_EMG_Status2", "Exg2_Status"],
  ["ExG1_CH1_24BIT", "Exg1_CH1_24Bit"],
  ["ExG1_CH2_24BIT", "Exg1_CH2_24Bit"],
  ["ExG2_CH1_24BIT", "Exg2_CH1_24Bit"],
  ["ExG2_CH2_24BIT", "Exg2_CH2_24Bit"],
  ["ExG1_CH1_16BIT", "Exg1_CH1_16Bit"],
  ["ExG1_CH2_16BIT", "Exg1_CH2_16Bit"],
  ["ExG2_CH1_16BIT", "Exg2_CH1_16Bit"],
  ["ExG2_CH2_16BIT", "Exg2_CH2_16Bit"],
  // The ExG modes name the chips' channels by what they measure (the Java
  // driver's); the web SDK names them by chip and channel.
  ["ECG_LL-RA_24BIT", "Exg1_CH1_24Bit"],
  ["ECG_LA-RA_24BIT", "Exg1_CH2_24Bit"],
  ["ECG_RESP_24BIT", "Exg2_CH1_24Bit"],
  ["ECG_Vx-RL_24BIT", "Exg2_CH2_24Bit"],
  ["ECG_LL-RA_16BIT", "Exg1_CH1_16Bit"],
  ["ECG_LA-RA_16BIT", "Exg1_CH2_16Bit"],
  ["ECG_RESP_16BIT", "Exg2_CH1_16Bit"],
  ["ECG_Vx-RL_16BIT", "Exg2_CH2_16Bit"],
  ["EMG_CH1_24BIT", "Exg1_CH1_24Bit"],
  ["EMG_CH2_24BIT", "Exg1_CH2_24Bit"],
  ["EMG_CH1_16BIT", "Exg1_CH1_16Bit"],
  ["EMG_CH2_16BIT", "Exg1_CH2_16Bit"],
  // The ExG test signal (DEV-1651), by chip and channel.
  ["Test_CHIP1_CH1_24BIT", "Exg1_CH1_24Bit"],
  ["Test_CHIP1_CH2_24BIT", "Exg1_CH2_24Bit"],
  ["Test_CHIP2_CH1_24BIT", "Exg2_CH1_24Bit"],
  ["Test_CHIP2_CH2_24BIT", "Exg2_CH2_24Bit"],
  ["Test_CHIP1_CH1_16BIT", "Exg1_CH1_16Bit"],
  ["Test_CHIP1_CH2_16BIT", "Exg1_CH2_16Bit"],
  ["Test_CHIP2_CH1_16BIT", "Exg2_CH1_16Bit"],
  ["Test_CHIP2_CH2_16BIT", "Exg2_CH2_16Bit"],
]);

/** Where the two generations' web SDK names part for one library name: a
 * Shimmer3R's internal expansion A1 is its PPG input, ID 0x12, which the web
 * SDK names `PPG` on both generations (a Shimmer3's PPG is its A13). */
const SHIMMER3R_NAME_MAP = new Map([["Int_Exp_A1", "PPG"]]);

/** GSR is one channel on the wire and three calibrated fields in the web SDK. */
const GSR_MAP = new Map([
  ["GSR_Skin_Conductance|cal", "GSR"],
  ["GSR_Skin_Resistance|cal", "GSR_RESISTANCE"],
  ["GSR_Skin_Resistance|raw", "GSR"],
  ["GSR_Skin_Conductance|raw", "GSR"],
  ["GSR|raw", "GSR"],
  ["GSR|cal", "GSR"],
  ["GSR_Range|cal", "GSR_RANGE"],
  ["GSR_Range|raw", null],
]);

/**
 * The library's host-side channels: what it works out on this host rather than
 * reads from the packet. The web SDK's frames have none of them, so they are
 * kept off the frame (the recording's columns would otherwise change) and
 * offered beside it, as `frame.core`.
 */
const HOST_SIDE = new Set([
  "Clock 3_LSB",
  "Batt_Percentage",
  "Packet_Reception_Rate_Current",
  "Packet_Reception_Rate_Trial",
  "System_Timestamp",
  "System_Timestamp_Plot",
  "System_Timestamp_Plot_Zeroed",
  "Event_Marker",
  /* ECG LL-LA, the difference of chip 1's two leads, which the Java driver
     derives on the host in ECG and respiration (DEV-1651). */
  "ECG_LL-LA_24BIT",
  "ECG_LL-LA_16BIT",
]);

const UNIT_MAP = new Map([["Ticks", "ticks"]]);

/**
 * The fields of one sample, read as the web SDK's ObjectCluster is read:
 * `fields`, `get(name, kind)`, `getAll(name)`, `deviceId`, `crcOk`,
 * `timestampValid`, `raw`.
 */
export class CoreFrame {
  constructor(deviceId) {
    this.deviceId = deviceId;
    this.fields = [];
    this.raw = null;
    this.crcOk = null;
    this.timestampValid = true;
    /** The library's host-side figures for this sample (see HOST_SIDE). */
    this.core = null;
    /** The sample as the library gave it, one value per channel, and the
     * library's channel list it follows: what the recording and the stats
     * strip read on this engine (DEV-1803). Read them while handling the
     * frame; the list's identity changes only with the configuration. */
    this.values = null;
    this.channels = null;
    /** How this frame's fields came from the library's channels, raw ones in
     * packet order: `{i, name, unit, kind}`, shared by every frame of one
     * channel list. */
    this.plan = null;
    /** The inquiry's channel IDs, in packet order (`inquiryChannelIds`), for
     * the library's recording layout; null when the library gave none. */
    this.packetIds = null;
  }

  add(name, value, unit = null, kind = "raw") {
    this.fields.push({ name, value, unit, kind });
  }

  get(name, kind) {
    const f = this.fields;
    for (let i = 0; i < f.length; i++) {
      if (f[i].name === name && (kind === undefined || f[i].kind === kind)) {
        return f[i];
      }
    }
    return null;
  }

  getAll(name) {
    return this.fields.filter((f) => f.name === name);
  }
}

/**
 * Builds frames for one channel list: the plan is made once per list (it
 * changes only with the configuration), so each sample is a straight copy.
 *
 * @param {readonly {name: string, format: number, units: string}[]} channels
 * @param {{CALIBRATED: number}} Format the binding's Format
 * @param {ReturnType<typeof createTimeline>} [timeline] the stream's wall
 *   clock, which outlives one channel list (see createTimeline)
 * @param {readonly string[]|null} [packetOrder] the packet's channels in the
 *   order the inquiry lists them, by the web SDK's names. The library lists
 *   its channels as the Java driver builds its message; the web SDK's frames,
 *   and so the page's recording columns, follow the packet. Without it, the
 *   library's order stands.
 * @param {"shimmer3"|"shimmer3r"|null} [generation] where the two name a
 *   channel differently (SHIMMER3R_NAME_MAP)
 * @param {readonly number[]|null} [packetIds] the inquiry's channel IDs in
 *   packet order, carried on each frame for the recording's layout
 */
/** Channels whose calibrated value needs the pressure sensor's coefficients. */
const RAW_ONLY_WITHOUT_COEFFICIENTS = new Set(["PRESSURE", "TEMPERATURE"]);

export function createFrameBuilder(
  channels,
  Format,
  timeline,
  packetOrder,
  generation,
  packetIds,
) {
  const names = generation === "shimmer3r" ? SHIMMER3R_NAME_MAP : null;
  const raws = [];
  const cals = [];
  const unmapped = [];
  const seen = new Set();
  let tsRaw = -1;
  let tsCal = -1;
  const host = {};
  channels.forEach((c, i) => {
    const kind = c.format === Format.CALIBRATED ? "cal" : "raw";
    if (HOST_SIDE.has(c.name)) {
      if (kind === "cal") host[c.name] = i;
      return;
    }
    if (c.name === "Timestamp") {
      if (kind === "raw") tsRaw = i;
      else tsCal = i;
      return;
    }
    let name;
    const gsr = GSR_MAP.get(`${c.name}|${kind}`);
    if (gsr !== undefined) name = gsr;
    else if (names?.has(c.name)) name = names.get(c.name);
    else if (NAME_MAP.has(c.name)) name = NAME_MAP.get(c.name);
    else {
      name = c.name;
      if (kind === "cal") unmapped.push(c.name);
    }
    if (name === null) return;
    const key = `${name}|${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    const unit = UNIT_MAP.get(c.units) ?? c.units;
    (kind === "raw" ? raws : cals).push({ i, name, unit, kind });
  });
  if (packetOrder?.length) {
    // A stable sort: what the packet does not carry (derived values) keeps
    // the library's order, after what it does.
    const at = new Map(packetOrder.map((n, k) => [n, k]));
    const byPacket = (a, b) =>
      (at.get(a.name) ?? Infinity) - (at.get(b.name) ?? Infinity);
    raws.sort(byPacket);
    cals.sort(byPacket);
  }
  const plan = [...raws, ...cals];
  const sys = host.System_Timestamp ?? -1;
  const prr = host.Packet_Reception_Rate_Trial ?? -1;
  const prrNow = host.Packet_Reception_Rate_Current ?? -1;
  const batt = host.Batt_Percentage ?? -1;
  const clock = timeline ?? createTimeline();

  return {
    plan,
    unmapped,
    /** The fields the inquiry would list, raw ones, in packet order. */
    schemaFields: raws.map((p) => ({ name: p.name })),
    resetTimeline() {
      clock.reset();
    },
    build(values, deviceId) {
      const oc = new CoreFrame(deviceId);
      const f = oc.fields;
      const deviceMs = tsCal >= 0 ? values[tsCal] : NaN;
      if (tsRaw >= 0) {
        f.push({
          name: "TIMESTAMP",
          value: values[tsRaw],
          unit: "ticks",
          kind: "raw",
        });
      }
      if (tsCal >= 0) {
        f.push({ name: "TIMESTAMP", value: deviceMs, unit: "ms", kind: "cal" });
      }
      if (Number.isFinite(deviceMs)) {
        const unixMs = clock.place(deviceMs, sys >= 0 ? values[sys] : NaN);
        if (Number.isFinite(unixMs)) {
          f.push({
            name: "Timestamp_Unix",
            value: unixMs,
            unit: "ms",
            kind: "cal",
          });
        }
      }
      for (let k = 0; k < plan.length; k++) {
        const p = plan[k];
        /* The library gives NaN for a pressure or temperature it cannot
           compensate: no coefficients, because the firmware would not serve
           them (shimmer-host-core DEV-1614) or a blank block. The web SDK
           leaves the cal field out then, so the channel streams raw-only. */
        if (
          p.kind === "cal" &&
          RAW_ONLY_WITHOUT_COEFFICIENTS.has(p.name) &&
          !Number.isFinite(values[p.i])
        ) {
          continue;
        }
        f.push({
          name: p.name,
          value: values[p.i],
          unit: p.unit,
          kind: p.kind,
        });
      }
      oc.core = {
        systemMs: sys >= 0 ? values[sys] : NaN,
        prrTrial: prr >= 0 ? values[prr] : NaN,
        prrCurrent: prrNow >= 0 ? values[prrNow] : NaN,
        battPercent: batt >= 0 ? values[batt] : NaN,
      };
      oc.values = values;
      oc.channels = channels;
      oc.plan = plan;
      oc.packetIds = packetIds ?? null;
      return oc;
    },
  };
}

/** The device's real-world clock runs at 32768 Hz. */
const TICKS_PER_MS = 32.768;
/** The packet timestamp's width: 24 bits on every LogAndStream firmware the
 * library takes (Shimmer3 from v1.01.003, and every Shimmer3R). */
const TIMESTAMP_BITS = 24;

/**
 * The stream's wall clock: what places each sample in real-world time, and the
 * state the page reads as `timelineState` (`source`, the anchor, its
 * uncertainty, the device's skew from this host, the counter's wraps).
 *
 * - **rwc-aligned**, a Shimmer3R whose clock has been read: the packet
 *   timestamp is the low 24 bits of the device's real-world clock
 *   (log-and-stream-common `Sensing/shimmer_sensing.c`, `RTC/shimmer_rtc.h`),
 *   so a sample's time is the value congruent to its counter that lies nearest
 *   the clock reading carried forward by this host's clock. That is exact to
 *   the tick once the wrap is picked; `wrapMarginMs` says how far this host's
 *   clock could have been out and still picked the same wrap.
 * - **rwc-estimated**, a Shimmer3 whose clock has been read: its counter and
 *   real-world clock differ by an offset the host cannot read, so the reading
 *   carried forward is the answer, give or take half the read's round trip.
 * - **host**, no clock read: the least arrival delay seen, this host's arrival
 *   time less the device's time, places the samples.
 *
 * A clock read stands until the next one, across stream restarts: each stream
 * binds it to its own first sample, since the library's counter unwrapping
 * starts again with each stream.
 *
 * A clock that was never set anchors nothing (`setClockSet(false)`, from the
 * status's "RTC set" bit, status byte 0 bit 2). It counts from the device's
 * last reset, so samples placed by it would land in 1970: the stream is
 * placed by **host** instead, as with no read. The library's own timeline
 * (C ABI 32) and the web SDK's StreamTimeline have the same rule.
 */
export function createTimeline() {
  const modulo = 2 ** TIMESTAMP_BITS;
  let request = null;
  let anchor = null;
  /* Whether the device's clock has been set: true, false, or null when no
     status has said. The device's, not a stream's, so reset() keeps it. */
  let clockSet = null;
  let hostOffset = Infinity;
  let hostAnchor = null;
  let firstCycle = null;
  let wraps = 0;

  function bind(unwrapped, arrivalMs) {
    const r = request;
    const approxTicks =
      r.rwcMs * TICKS_PER_MS + (arrivalMs - r.hostMs) * TICKS_PER_MS;
    let absolute = approxTicks;
    let wrapMarginMs = null;
    if (r.kind === "rwc-aligned") {
      const low = ((unwrapped % modulo) + modulo) % modulo;
      const cycles = (approxTicks - low) / modulo;
      absolute = Math.round(cycles) * modulo + low;
      wrapMarginMs =
        ((0.5 - Math.abs(cycles - Math.round(cycles))) * modulo) / TICKS_PER_MS;
    }
    const unixMs = absolute / TICKS_PER_MS;
    anchor = {
      source: r.kind,
      unwrappedTicks: unwrapped,
      unixMs,
      hostMs: arrivalMs,
      uncertaintyMs: r.uncertaintyMs,
      wrapMarginMs,
      /* Device-minus-host as the clock read measured it: the device's clock
         at the read less this host's at the read's midpoint, the web SDK's
         `timelineState.skewMs` from 0.5.45. For an estimated anchor
         `unixMs - arrivalMs` is the same figure. For an aligned one `unixMs`
         is when the sample was taken and `arrivalMs` when it arrived, so that
         difference would come out short by the packet's delay on the link. */
      skewMs: r.rwcMs - r.hostMs,
    };
  }

  return {
    /**
     * A clock reading: `rwcMs` the device's clock, `hostMs` this host's at the
     * read's midpoint. `aligned` for a Shimmer3R (see above).
     */
    anchorToRwc(rwcMs, hostMs, { aligned, rttMs = 0 }) {
      request = {
        kind: aligned ? "rwc-aligned" : "rwc-estimated",
        rwcMs,
        hostMs,
        uncertaintyMs: aligned ? 0 : rttMs / 2,
      };
      anchor = null;
    },
    /** The device's clock was set: a reading taken before it no longer says
     * where the counter is, so nothing is anchored until the next one. */
    forget() {
      request = null;
      anchor = null;
    },
    /**
     * Whether the device's clock has been set, from its status's "RTC set"
     * bit: `false` and a clock read anchors no stream, which is placed by
     * this host's clock instead; `null` (not known) uses the read. A stream
     * already placed is not moved.
     */
    setClockSet(set) {
      clockSet = set;
    },
    /** As last told: true, false, or null. */
    get clockSet() {
      return clockSet;
    },
    /** A new stream: its first sample binds the anchor again. */
    reset() {
      anchor = null;
      hostOffset = Infinity;
      hostAnchor = null;
      firstCycle = null;
      wraps = 0;
    },
    /**
     * One sample's wall-clock time, ms since the Unix epoch: `deviceMs` the
     * library's unwrapped timestamp, `arrivalMs` this host's time when the
     * sample arrived. NaN with neither a clock reading nor an arrival time.
     */
    place(deviceMs, arrivalMs) {
      const unwrapped = Math.round(deviceMs * TICKS_PER_MS);
      const cycle = Math.floor(unwrapped / modulo);
      if (firstCycle === null) firstCycle = cycle;
      wraps = cycle - firstCycle;
      if (
        !anchor &&
        request &&
        clockSet !== false &&
        Number.isFinite(arrivalMs)
      ) {
        bind(unwrapped, arrivalMs);
      }
      if (anchor) {
        return (
          anchor.unixMs + (unwrapped - anchor.unwrappedTicks) / TICKS_PER_MS
        );
      }
      if (!Number.isFinite(arrivalMs)) return NaN;
      const d = arrivalMs - deviceMs;
      if (d < hostOffset) hostOffset = d;
      hostAnchor ??= { hostMs: arrivalMs };
      return deviceMs + hostOffset;
    },
    /** As the web SDK's `timelineState`, which the page reads. */
    get state() {
      const a = anchor;
      /* A read of a clock never set will place nothing: the next stream goes
         by this host's clock, and says so before its first sample. */
      const requested = request && clockSet !== false ? request.kind : null;
      const source =
        a?.source ??
        requested ??
        (hostAnchor || (request && clockSet === false) ? "host" : null);
      return {
        source,
        anchorHostMs: a?.hostMs ?? hostAnchor?.hostMs ?? null,
        anchorUnixMs: a?.unixMs ?? null,
        anchorUncertaintyMs: a?.uncertaintyMs ?? 0,
        wrapMarginMs: a?.wrapMarginMs ?? null,
        skewMs: a?.skewMs ?? null,
        wraps,
        timestampBits: TIMESTAMP_BITS,
        reorderWindowTicks: null,
      };
    },
  };
}
