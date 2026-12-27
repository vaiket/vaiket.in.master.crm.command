import assert from "node:assert/strict";
import test from "node:test";
import { parseBusinessDataset, remapBusinessDataset, suggestBusinessMapping } from "../../lib/crm/lead-import";

test("suggested mapping recognizes common mobile and business headers", () => {
  assert.deepEqual(suggestBusinessMapping(["Business Name", "Mobile Number"]), {
    company: "Business Name", branch: "", area: "", city: "", district: "",
    state: "", country: "", category: "", phone: "Mobile Number",
    website: "", notes: "",
  });
});

test("remapping does not import the header row and preserves source row numbers", () => {
  const raw = [
    ["Company Name", "Mobile Number", "Legal Name"],
    ["Old label", "9876543210", "Acme Supplies"],
  ];
  const original = parseBusinessDataset(raw);
  const mapped = remapBusinessDataset(raw, original, { company: "Legal Name", phone: "Mobile Number" });
  assert.equal(mapped.summary.headerRow, 1);
  assert.equal(mapped.rows.length, 1);
  assert.equal(mapped.rows[0].rowNumber, 2);
  assert.equal(mapped.rows[0].company, "Acme Supplies");
  assert.equal(mapped.rows[0].status, "valid");
});

test("one source column cannot be assigned to two CRM fields", () => {
  const raw = [["Company Name", "Mobile Number"], ["Acme", "9876543210"]];
  assert.throws(() => remapBusinessDataset(raw, parseBusinessDataset(raw), {
    company: "Company Name", phone: "Company Name",
  }), /only one field/);
});

test("remapping preserves source row numbers after introductory rows", () => {
  const raw = [
    ["Regional upload", ""],
    ["Company Name", "Mobile Number"],
    ["Acme", "9876543210"],
  ];
  const mapped = remapBusinessDataset(raw, parseBusinessDataset(raw), suggestBusinessMapping(raw[1]));
  assert.equal(mapped.summary.headerRow, 2);
  assert.equal(mapped.rows.length, 1);
  assert.equal(mapped.rows[0].rowNumber, 3);
});
