import assert from "node:assert/strict";
import { test } from "node:test";
import * as XLSX from "xlsx";
import { parseBusinessDataset } from "../../lib/crm/lead-import";

for (const bookType of ["xlsx", "biff8"] as const) {
  test(`${bookType} spreadsheet import keeps business and phone fields`, () => {
    const rows = [["Company", "City", "Phone"], ["SYNTHETIC Test Works", "Test City", "9999999991"]];
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Leads");
    const bytes = XLSX.write(book, { type: "buffer", bookType });
    const decoded = XLSX.read(bytes, { type: "buffer" });
    const imported = XLSX.utils.sheet_to_json(decoded.Sheets[decoded.SheetNames[0]], { header: 1, defval: "" }) as string[][];
    const dataset = parseBusinessDataset(imported);
    assert.equal(dataset.rows.length, 1);
    assert.equal(dataset.rows[0].company, "SYNTHETIC Test Works");
    assert.equal(dataset.rows[0].city, "Test City");
    assert.equal(dataset.rows[0].phones[0].normalized, "+919999999991");
  });
}
