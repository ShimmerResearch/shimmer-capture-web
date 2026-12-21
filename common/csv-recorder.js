/**
 * The CSV recording: a live stream into a file on this computer (DEV-1803).
 *
 * This page had its own recorder until DEV-1116 promoted it into the web SDK
 * (`createCsvRecorder`, `createCsvTableWriter`) so the Verisense console could
 * share it. It is back here because writing the file is the browser's part of
 * a recording (the save picker, the File System Access stream, the download),
 * and shimmer-host-core, which this page is moving onto, has no browser in it.
 * What goes IN the file is the engine's: each engine gives the recorder a
 * table (`start(table)`), and the recorder only writes the table's lines.
 *
 * - On the host-core engine the table is shimmer-host-core's own recording
 *   layout (`common/host-core/recording.js`, over the library's
 *   `recordingLayout`, `recordingHeader` and `recordingRow`).
 * - On `?engine=sdk` it is {@link objectClusterTable}, over the web SDK's
 *   `objectClusterColumns`: the web SDK recorder's own rows, unchanged.
 *
 * The writer is the web SDK's, line for line, apart from taking whole lines:
 *
 * - Rows stream to disk through the File System Access API rather than being
 *   held until the user stops. A 512 Hz session with 12 channels is tens of
 *   megabytes of string, and an in-memory recording loses all of it if the
 *   tab is closed.
 * - Without the picker (or when it fails) the file is buffered and
 *   downloaded on `stop()`.
 * - A write that fails part way through ENDS the recording there, rather
 *   than quietly continuing into a second, partial file (see `fail()`), and
 *   `onError` says so.
 *
 * No DOM access at import time.
 */

/** How often buffered rows are handed to the file, by default. */
const FLUSH_INTERVAL_MS = 1000;

const encoder = new TextEncoder();

/**
 * A cell as RFC 4180 has it: runs of white space (newlines included) made one
 * space, then quoted if it holds a comma or a quote, with quotes doubled.
 * Null and undefined are the empty cell. The web SDK's rule and
 * shimmer-host-core's are this one.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvCell(value) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One line of cells, CRLF-terminated, as a file for Excel on Windows wants. */
export function csvLine(cells) {
  return cells.map(csvCell).join(",") + "\r\n";
}

function makeLogger(log) {
  const logger = typeof log === "function" ? { log } : (log ?? {});
  return {
    warn: (m) => (logger.warn ?? logger.log)?.(String(m)),
    error: (m) => (logger.error ?? logger.warn ?? logger.log)?.(String(m)),
  };
}

function errorText(e) {
  return String(e?.message ?? e);
}

/**
 * Save a Blob through a temporary `<a download>`. The default for a recording
 * buffered in memory; needs a DOM, which it looks for only when called.
 */
export function downloadCsvBlob(fileName, blob) {
  const doc = globalThis.document;
  if (!doc || typeof URL?.createObjectURL !== "function") {
    throw new Error("no document to download into");
  }
  const url = URL.createObjectURL(blob);
  const a = doc.createElement("a");
  a.href = url;
  a.download = fileName;
  doc.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked after a delay: some browsers invalidate the URL before the
  // download starts if it is revoked at once.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * @typedef {object} CsvFileResult What a finished (or abandoned) file holds.
 * @property {number} rows rows that reached the file
 * @property {number} rowsDropped rows accepted that never reached it; non-zero
 *   only after a failure
 * @property {number} bytes
 * @property {string} fileName
 * @property {boolean} complete false when a write failed part way through;
 *   `rows` and `bytes` then describe the short file
 * @property {string|null} error
 */

/**
 * Start writing one CSV file: `head` (the header lines) goes out at once, then
 * every {@link pushLine} line, handed to the file every `flushIntervalMs`.
 *
 * @param {object} opts
 * @param {string} opts.fileName shown in results and the log; the download's
 *   name when buffered
 * @param {string} opts.head the header lines, CRLF-terminated
 * @param {{write(d: Uint8Array): unknown, close(): unknown, abort?(r?: unknown): unknown}|Promise<object>|null} [opts.sink]
 *   where the bytes go: a FileSystemWritableFileStream, or anything with its
 *   shape. A promise is allowed: lines queue until it settles, and a
 *   rejection ends the recording as a failed write does. Null buffers in
 *   memory and hands the file to `download` on `stop()`.
 * @param {(fileName: string, blob: Blob) => void} [opts.download] buffered
 *   only; defaults to {@link downloadCsvBlob}
 * @param {number} [opts.flushIntervalMs]
 * @param {Function|{log?: Function, warn?: Function, error?: Function}} [opts.log]
 * @param {(result: CsvFileResult) => void} [opts.onError] called once, when a
 *   write fails and the recording is abandoned, with what `stop()` would
 *   return. `active` is already false. Not called for a failure found inside
 *   `stop()`, whose caller has the result in hand.
 */
export function createCsvTableWriter(opts) {
  const { warn, error: err } = makeLogger(opts.log);
  const fileName = opts.fileName;
  const flushIntervalMs = opts.flushIntervalMs ?? FLUSH_INTERVAL_MS;
  const toFile = opts.sink != null;

  let active = true;
  /** Rows `pushLine()` accepted. */
  let rowsIn = 0;
  /** Rows that reached the file: what it holds. */
  let rowsOut = 0;
  let bytes = 0;
  /** Set the first time a write fails, and never cleared: see `fail()`. */
  let failure = null;
  /** True inside `stop()`, so a failure there is returned, not called back. */
  let stopping = false;
  let stopped = false;
  let pending = [];
  let lastFlushMs = 0;
  /** The open sink, once it has resolved. */
  let writable = null;
  /** Set while a failure commits or discards the stream in the background,
   * so `stop()` can wait for the handle to be released. */
  let dying = null;
  /** Buffered, the whole file. */
  let memory = [];

  function result() {
    return {
      rows: rowsOut,
      rowsDropped: Math.max(0, rowsIn - rowsOut),
      bytes,
      fileName,
      complete: failure === null,
      error: failure,
    };
  }

  /**
   * A write to the file failed: the recording ends here.
   *
   * Going on into a buffer would leave TWO plausible files: the short one
   * where the user asked for it, and a download holding only the tail, with
   * nothing on either saying it is a fragment. A complete download would mean
   * keeping every row in memory for the whole session, which is what writing
   * to the file avoids. So: one file, short, and said out loud, in the log,
   * through `onError`, and in what `stop()` returns.
   */
  function fail(e, what) {
    if (failure) return; // the first failure is the one that matters
    failure = errorText(e);
    active = false;
    const orphan = writable;
    writable = null;
    pending = [];
    memory = [];
    const r = result();
    /* Release the file. Dropping the reference alone leaves it locked and
       EMPTY: the stream writes to a swap file that only reaches the real one
       on close(). So commit what already landed, and abort() if even that
       fails, or straight away when close() is what failed. */
    if (orphan) {
      const discard = () => Promise.resolve(orphan.abort?.()).catch(() => {});
      dying =
        what === "close"
          ? discard()
          : Promise.resolve(orphan.close()).catch(discard);
    }
    err(
      `CSV ${what} failed: ${failure} — recording stopped. ${fileName} is ` +
        `INCOMPLETE: ${r.rows} rows written, ${r.rowsDropped} lost.`,
    );
    if (stopping) return;
    try {
      opts.onError?.(r);
    } catch (cbError) {
      warn(`CSV onError handler threw: ${errorText(cbError)}`);
    }
  }

  /* Writes are chained: `pushLine()` is synchronous, so a flush is started
     and chained rather than awaited, and `stop()` awaits the tail. Writing to
     a file, the chain first waits for the sink, which lets lines queue behind
     a file that is still being opened. */
  let writeChain = toFile
    ? Promise.resolve(opts.sink).then(
        (s) => {
          if (failure) return;
          writable = s;
        },
        (e) => fail(e, "open"),
      )
    : Promise.resolve();

  function flush() {
    if (failure) {
      pending = [];
      return writeChain;
    }
    lastFlushMs = performance.now();
    if (!pending.length) return writeChain;
    const chunk = pending.join("");
    pending = [];
    // The rows the file holds once THIS chunk lands, counted on success only.
    const rowsAfter = rowsIn;
    if (toFile) {
      const encoded = encoder.encode(chunk);
      writeChain = writeChain
        .then(async () => {
          const sink = writable;
          if (!sink) return;
          await sink.write(encoded);
          bytes += encoded.byteLength;
          rowsOut = rowsAfter;
        })
        .catch((e) => fail(e, "write"));
    } else {
      memory.push(chunk);
      bytes += encoder.encode(chunk).byteLength;
      rowsOut = rowsAfter;
    }
    return writeChain;
  }

  /** One row, a whole CRLF-terminated line. False once no longer active. */
  function pushLine(line) {
    if (!active) return false;
    pending.push(line);
    rowsIn++;
    if (performance.now() - lastFlushMs >= flushIntervalMs) flush();
    return true;
  }

  /**
   * Close the file (or download the buffer) and say what landed. Calling it
   * again returns the same numbers without writing.
   */
  async function stop() {
    if (!active || stopped) {
      if (dying) {
        await dying;
        dying = null;
      }
      return result();
    }
    active = false;
    stopped = true;
    stopping = true;
    await flush();
    if (writable) {
      try {
        await writable.close();
      } catch (e) {
        fail(e, "close");
      }
      writable = null;
    } else if (!toFile && memory.length) {
      try {
        (opts.download ?? downloadCsvBlob)(
          fileName,
          new Blob(memory, { type: "text/csv;charset=utf-8" }),
        );
      } catch (e) {
        fail(e, "download");
      }
    }
    if (dying) {
      await dying;
      dying = null;
    }
    memory = [];
    stopping = false;
    return result();
  }

  pending.push(opts.head);
  flush();

  return {
    pushLine,
    stop,
    result,
    get active() {
      return active;
    },
    get rowsAccepted() {
      return rowsIn;
    },
    fileName,
  };
}

/**
 * @typedef {object} CsvTable What goes in a recording: the engine's part.
 * @property {{header: string, unit: string|null, kind: "raw"|"cal"|null}[]} columns
 *   the data columns after `HostTime_ms` and `TIMESTAMP`, for the page's log
 * @property {string} head the header lines: the names, then the units
 * @property {(hostMs: number, frame: object) => string|null} line one
 *   sample's line, or null when the table refuses the frame (its channels are
 *   not the ones the file was opened for)
 */

/**
 * The web SDK engine's table: its `objectClusterColumns` routed from each
 * `ObjectCluster`, as the web SDK's `createCsvRecorder` writes them. Each row
 * is `HostTime_ms`, the raw `TIMESTAMP` ticks, then the columns; a frame
 * without a column's field leaves its cell empty. The raw `TIMESTAMP` is its
 * own second column, so it is left out of `columns`; `TIMESTAMP_CAL` is kept,
 * because it is a different number (unwrapped milliseconds, where the raw
 * counter restarts every 512 s), and Consensys writes both.
 *
 * @param {readonly {name: string, kind?: "raw"|"cal"|null, unit?: string|null, header?: string}[]} cols
 * @param {object} [opts]
 * @param {Function|object} [opts.log]
 * @returns {CsvTable|null} null when there is nothing to record
 */
export function objectClusterTable(cols, opts = {}) {
  const { warn } = makeLogger(opts.log);
  const isRawTimestamp = (f) =>
    f.name === "TIMESTAMP" && (f.kind ?? "raw") === "raw";
  const columns = (cols ?? [])
    .filter((c) => c?.name && !isRawTimestamp(c))
    .map((c) => ({
      name: c.name,
      kind: c.kind ?? null,
      unit: c.unit ?? "",
      header: c.header ?? (c.kind ? `${c.name}_${c.kind}` : c.name),
    }));
  if (!columns.length) return null;
  const route = new Map(
    columns.map((c, i) => [`${c.name}|${c.kind ?? ""}`, i]),
  );
  /* The frame width the file was opened for. A different width means the
     configuration changed mid-recording, and those rows under the old header
     would misalign every column, so they are refused, with one warning. */
  let width = null;
  let warned = false;
  return {
    columns,
    head:
      csvLine(["HostTime_ms", "TIMESTAMP", ...columns.map((c) => c.header)]) +
      csvLine(["ms", "ticks", ...columns.map((c) => c.unit ?? "")]),
    line(hostMs, frame) {
      const fields = frame?.fields;
      if (!fields) return null;
      if (width === null) width = fields.length;
      else if (fields.length !== width) {
        if (!warned) {
          warned = true;
          warn(
            `CSV: frame has ${fields.length} fields, file was opened for ${width} — rows refused until the stream is restarted`,
          );
        }
        return null;
      }
      const cells = new Array(columns.length + 2).fill("");
      cells[0] = Math.round(hostMs);
      for (const f of fields) {
        if (isRawTimestamp(f)) {
          cells[1] = f.value;
          continue;
        }
        const at = route.get(`${f.name}|${f.kind ?? ""}`);
        if (at !== undefined) cells[2 + at] = f.value;
      }
      return csvLine(cells);
    },
  };
}

/** `shimmer-capture-2026-09-02_141530.csv` */
function defaultFileName() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  return (
    `shimmer-capture-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}` +
    `_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.csv`
  );
}

/**
 * The page's recorder: one file at a time, its lines from a {@link CsvTable}.
 *
 * @param {object} [opts]
 * @param {() => string} [opts.fileNameFn] called once per `start()`
 * @param {boolean} [opts.preferFileSystemAccess=true] write to a file the
 *   user picks; false, or a browser without `showSaveFilePicker`, buffers and
 *   downloads on `stop()`
 * @param {Function|object} [opts.log]
 * @param {(result: CsvFileResult) => void} [opts.onError]
 * @param {(fileName: string, blob: Blob) => void} [opts.download]
 */
export function createCsvRecorder(opts = {}) {
  const fileNameFn = opts.fileNameFn ?? defaultFileName;
  const preferFsa = opts.preferFileSystemAccess !== false;
  const { warn } = makeLogger(opts.log);
  let writer = null;
  let table = null;
  /** Guards the gap between `start()` and its picker settling. */
  let starting = false;

  /**
   * Open a file and write the table's header. Call it straight from the click:
   * the save picker needs a user gesture. Resolves false if the user closed
   * the picker, or there is nothing to record.
   *
   * @param {CsvTable|null} t
   */
  async function start(t) {
    if (writer?.active || starting) {
      warn("CSV recorder already running");
      return false;
    }
    if (!t?.columns?.length) {
      warn("CSV recorder: nothing to record (no columns)");
      return false;
    }
    let fileName = fileNameFn();
    let sink = null;
    const picker = globalThis.showSaveFilePicker;
    if (preferFsa && typeof picker === "function") {
      starting = true;
      try {
        const handle = await picker({
          suggestedName: fileName,
          types: [{ description: "CSV", accept: { "text/csv": [".csv"] } }],
        });
        sink = await handle.createWritable();
        fileName = handle.name ?? fileName;
      } catch (e) {
        // AbortError is the user closing the picker: a "no", not a reason to
        // record somewhere they did not ask for.
        if (e?.name === "AbortError") return false;
        warn(
          `file picker unavailable (${errorText(e)}) — buffering in memory instead`,
        );
        sink = null;
      } finally {
        starting = false;
      }
    }
    table = t;
    writer = createCsvTableWriter({
      fileName,
      head: t.head,
      sink,
      download: opts.download,
      log: opts.log,
      onError: opts.onError,
    });
    return true;
  }

  /** One frame's row. False when it was refused or nothing is recording. */
  function push(hostMs, frame) {
    if (!writer?.active) return false;
    const line = table.line(hostMs, frame);
    return line != null && writer.pushLine(line);
  }

  async function stop() {
    if (!writer) {
      return {
        rows: 0,
        rowsDropped: 0,
        bytes: 0,
        fileName: "",
        complete: true,
        error: null,
      };
    }
    return writer.stop();
  }

  return {
    start,
    push,
    stop,
    get active() {
      return !!writer?.active;
    },
  };
}
