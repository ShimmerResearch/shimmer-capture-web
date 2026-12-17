/** The Shimmer3, Shimmer3R and Verisense factory test reports, read test by test by the
 * shimmer-host-core library through its C ABI. */
export const FactoryTestReport = {
    /** The report a Shimmer3 or Shimmer3R printed for its factory test (a FACTORY_TEST_RESULT's
     * report), read test by test. */
    parse(lib, text) {
        return readFactoryTestReport(lib.core, lib.core.logandstreamFactoryTestReportParse(text));
    },
    /** The report a Verisense printed for its factory test, whole or cut short, read test by test as a
     * Shimmer's is: its own fields (firmware_major, numbering, the MCU's and the model's lines, the
     * Overall Result's verdict and failure_mask), its tests (VCORE ... BOOTLOADER) and the failed
     * tests the mask names. */
    parseVerisense(lib, text) {
        return readFactoryTestReport(lib.core, lib.core.verisenseFactoryTestReportParse(text));
    },
};
/** The report the core's handle `r` holds, the handle freed after. */
function readFactoryTestReport(core, r) {
    if (!r)
        throw new Error("the shimmer-host-core library read no report");
    try {
        const records = Array.from({ length: core.factoryTestReportRecordCount(r) }, (_, i) => readRecord(core, r, i));
        const tests = records.slice(1).map((fields) => {
            const detail = String(fields["detail"] ?? "");
            return {
                ...(typeof fields["number"] === "number" ? { number: fields["number"] } : {}),
                ...(typeof fields["test"] === "string" ? { test: fields["test"] } : {}),
                verdict: String(fields["verdict"] ?? ""),
                detail: detail === "" ? [] : detail.split("\n"),
                fields,
            };
        });
        const failed = Array.from({ length: core.factoryTestReportFailedCount(r) }, (_, i) => {
            const test = core.factoryTestReportFailedTest(r, i);
            return { number: core.factoryTestReportFailedNumber(r, i), ...(test === null ? {} : { test }) };
        });
        return { fields: records[0] ?? {}, tests, failed };
    }
    finally {
        core.factoryTestReportFree(r);
    }
}
/** Record `record`'s fields, in order. */
function readRecord(core, r, record) {
    const fields = {};
    for (let i = 0, n = core.factoryTestReportFieldCount(r, record); i < n; i++) {
        const key = core.factoryTestReportFieldKey(r, record, i) ?? "";
        fields[key] = core.factoryTestReportFieldText(r, record, i) ?? core.factoryTestReportFieldNumber(r, record, i);
    }
    return fields;
}
//# sourceMappingURL=factoryTestReport.js.map