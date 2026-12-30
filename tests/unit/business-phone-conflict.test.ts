import test from "node:test";
import assert from "node:assert/strict";
import { parseBusinessPhoneConflict } from "../../lib/crm/business-phone-conflict";

test("active business phone collisions provide a searchable existing-business action", () => {
  assert.deepEqual(
    parseBusinessPhoneConflict(
      "Phone number +919876543210 already belongs to another active business.",
      ["+919876543210"],
    ),
    { kind: "existing_business", phone: "+919876543210" },
  );
});

test("archived business collisions remain blocked without suggesting a new record", () => {
  assert.deepEqual(
    parseBusinessPhoneConflict(
      "Phone number +919876543210 belongs to an archived business and cannot be reused.",
      ["+919876543210"],
    ),
    { kind: "archived_business", phone: "+919876543210" },
  );
});

test("a lead owned by another staff member is not exposed as an existing business", () => {
  assert.deepEqual(
    parseBusinessPhoneConflict(
      "Phone number +919876543210 is assigned to a CRM lead owned by another staff member.",
      ["+919876543210"],
    ),
    { kind: "other_staff_lead", phone: "+919876543210" },
  );
});

test("unrecognized unique errors do not produce a misleading existing-business action", () => {
  assert.equal(parseBusinessPhoneConflict("duplicate key value violates unique constraint", ["+919876543210"]), null);
});
