/**
 * shimmer-host-core's calibration codecs (C ABI 46), in the shapes the
 * calibration editors use (DEV-1802).
 *
 * The calibration editor (`common/calibration-editor.js`) and the Configure
 * tab's calibration blocks (`common/kinematic-block-editor.js`) call six
 * functions:
 * - a calibration dump read and built: `parseCalibDump`, `generateCalibDump`;
 * - a 21-byte calibration record read and built: `parseKinematicCalibBlock`,
 *   `generateKinematicCalibBlock`;
 * - each sensor's defaults: `getGroupDefaults`, `getDefaultCalibration`.
 *
 * On the web SDK engine the page hands them the web SDK's own. On the
 * host-core engine it hands them this object, whose six functions take and
 * return the same shapes but do the work with the library's:
 * - `parseCalibrationDump` and `calibrationDumpBytes`;
 * - `parseCalibrationRecord` and `calibrationRecord`;
 * - `calibrationDefaults` and `defaultCalibration`.
 *
 * So the editors change only in where they take the functions from, and
 * `common/dev/calibration-parity.mjs` can hold the two sets to the same
 * answers.
 *
 * The editors name a sensor the web SDK's way: an IMU family
 * ("shimmer3-old", "shimmer3-new", "shimmer3r") and a channel group ("lnAccel",
 * "gyro", ...). The library names it by its IMU and the calibration dump's
 * sensor ID. The tables below turn one into the other.
 */

/** The web SDK's IMU family → the library's `Imu` key. */
const IMU_KEY = Object.freeze({
  "shimmer3-old": "SHIMMER3",
  "shimmer3-new": "SHIMMER3_NEW_IMU",
  shimmer3r: "SHIMMER3R",
});

/**
 * Channel group → the calibration dump's sensor ID, per family: the firmware's
 * `SC_SENSOR_*` (log-and-stream-common `Calibration/shimmer_calibration.h`),
 * as `calibration-editor.js`'s rows give them.
 */
const SHIMMER3_SENSOR_IDS = Object.freeze({
  lnAccel: 2, // ANALOG_ACCEL: the Kionix low-noise accel
  gyro: 30, // MPU9X50_GYRO
  wrAccel: 31, // LSM303_ACCEL: the LSM303DLHC or the LSM303AH
  mag: 32, // LSM303_MAG
});
const SENSOR_IDS = Object.freeze({
  "shimmer3-old": SHIMMER3_SENSOR_IDS,
  "shimmer3-new": SHIMMER3_SENSOR_IDS,
  shimmer3r: Object.freeze({
    lnAccel: 37, // LSM6DSV_ACCEL
    gyro: 38, // LSM6DSV_GYRO
    wrAccel: 39, // LIS2DW12_ACCEL
    altAccel: 40, // ADXL371_ACCEL
    altMag: 41, // LIS3MDL_MAG
    mag: 42, // LIS2MDL_MAG
  }),
});

/** A calibration's values, as the editors read them. */
function valuesOf(v) {
  return {
    offset: [...v.offset],
    sensitivity: [...v.sensitivity],
    alignment: [...v.alignment],
  };
}

/** True when every byte is zero. */
function allZero(bytes) {
  for (const b of bytes) if (b !== 0) return false;
  return true;
}

/**
 * The calibration codecs, done by the library.
 *
 * @param {{lib: object, api: object}} hostCore what `loadHostCore` gave: the
 *   loaded library and its exports.
 * @returns {Readonly<{
 *   engine: "host-core",
 *   parseCalibDump: (bytes: Uint8Array) => object,
 *   generateCalibDump: (version: object, records: object[]) => Uint8Array,
 *   parseKinematicCalibBlock: (bytes: Uint8Array, opts?: {sensitivityScale?: number}) => object|null,
 *   generateKinematicCalibBlock: (offset: number[], sensitivity: number[], alignment: number[], opts?: {sensitivityScale?: number}) => Uint8Array,
 *   getGroupDefaults: (family: string, group: string) => object|null,
 *   getDefaultCalibration: (family: string, group: string, range: number) => object|null,
 * }>}
 */
export function hostCoreCalibrationCodecs({ lib, api }) {
  const missing = [
    "Imu",
    "parseCalibrationDump",
    "calibrationDumpBytes",
    "parseCalibrationRecord",
    "calibrationRecord",
    "calibrationDefaults",
    "defaultCalibration",
  ].filter((name) => api?.[name] === undefined);
  if (missing.length) {
    throw new Error(
      `the host-core build here has no ${missing.join(", ")} (C ABI 46): run sync-host-core.ps1`,
    );
  }

  /** The library's IMU and sensor ID for a family and group, or null. */
  function sensorOf(family, group) {
    const key = IMU_KEY[family];
    const sensorId = SENSOR_IDS[family]?.[group];
    if (key === undefined || sensorId === undefined) return null;
    return { imu: api.Imu[key], sensorId };
  }

  /* A group's defaults don't change, and the editors ask for them on every
     repaint: each is worked out once. */
  const groupDefaults = new Map();

  /**
   * A group's defaults: its unit, the scale its sensitivities are stored at,
   * the defaults by range and the range to fall back to. Null for a group the
   * family doesn't have. The web SDK's `getGroupDefaults`.
   */
  function getGroupDefaults(family, group) {
    const key = `${family}/${group}`;
    if (groupDefaults.has(key)) return groupDefaults.get(key);
    let out = null;
    const s = sensorOf(family, group);
    const d = s && api.calibrationDefaults(lib, s.imu, s.sensorId);
    if (d) {
      const byRange = {};
      for (const range of d.ranges) {
        const c = api.defaultCalibration(lib, s.imu, s.sensorId, range);
        if (c) byRange[range] = Object.freeze(valuesOf(c.values));
      }
      out = Object.freeze({
        unit: d.unit,
        sensitivityScale: d.sensitivityScale,
        byRange: Object.freeze(byRange),
        fallbackRange: d.defaultRange,
      });
    }
    groupDefaults.set(key, out);
    return out;
  }

  /**
   * A group's default calibration at a range, or at its default range where
   * it has none for that one. Null for a group the family doesn't have. The
   * web SDK's `getDefaultCalibration`.
   */
  function getDefaultCalibration(family, group, range) {
    const s = sensorOf(family, group);
    const c = s && api.defaultCalibration(lib, s.imu, s.sensorId, range);
    if (!c) return null;
    return {
      calibration: valuesOf(c.values),
      unit: c.unit,
      sensitivityScale: c.sensitivityScale,
    };
  }

  /** A calibration dump read from bytes. The web SDK's `parseCalibDump`. */
  function parseCalibDump(bytes) {
    const d = api.parseCalibrationDump(lib, bytes);
    const v = d.version;
    return {
      packetLength: d.statedLength,
      version: {
        hardwareId: v.hardwareVersion,
        firmwareId: v.firmwareIdentifier,
        firmwareMajor: v.firmwareMajor,
        firmwareMinor: v.firmwareMinor,
        firmwareInternal: v.firmwareInternal,
      },
      records: d.records.map((r) => ({
        sensorId: r.sensorId,
        range: r.range,
        calibLen: r.bytes.length,
        timestampTicks: Uint8Array.from(r.time),
        calibBytes: Uint8Array.from(r.bytes),
        isDefault: allZero(r.time),
      })),
    };
  }

  /**
   * A calibration dump's bytes from a version and records. The web SDK's
   * `generateCalibDump`. Throws a RangeError where the library refuses: a
   * version number past its field, a time that isn't 8 bytes, or a record
   * of more than 255 bytes.
   */
  function generateCalibDump(version, records) {
    return api.calibrationDumpBytes(
      lib,
      {
        hardwareVersion: version.hardwareId,
        firmwareIdentifier: version.firmwareId,
        firmwareMajor: version.firmwareMajor,
        firmwareMinor: version.firmwareMinor,
        firmwareInternal: version.firmwareInternal,
      },
      records.map((r) => ({
        sensorId: r.sensorId,
        range: r.range,
        time: r.timestampTicks,
        bytes: r.calibBytes,
      })),
    );
  }

  /**
   * A 21-byte calibration record read, or null for one that holds nothing
   * (all 0xFF, all zero, or short). The web SDK's `parseKinematicCalibBlock`.
   */
  function parseKinematicCalibBlock(bytes, opts = {}) {
    const v = api.parseCalibrationRecord(
      lib,
      bytes,
      opts.sensitivityScale ?? 1,
    );
    return v ? valuesOf(v) : null;
  }

  /** A 21-byte calibration record. The web SDK's `generateKinematicCalibBlock`. */
  function generateKinematicCalibBlock(
    offset,
    sensitivity,
    alignment,
    opts = {},
  ) {
    return api.calibrationRecord(
      lib,
      { offset, sensitivity, alignment },
      opts.sensitivityScale ?? 1,
    );
  }

  return Object.freeze({
    engine: "host-core",
    parseCalibDump,
    generateCalibDump,
    parseKinematicCalibBlock,
    generateKinematicCalibBlock,
    getGroupDefaults,
    getDefaultCalibration,
  });
}
