import assert from "node:assert/strict";
import test from "node:test";
import { settleBusinessSave } from "../../lib/crm/settle-business-save";

test("successful business save stays confirmed when the list refresh fails", async () => {
  const outcome = await settleBusinessSave("Business profile added.", async () => false);
  assert.deepEqual(outcome, { message: "Business profile added.", refreshed: false });
});

test("list refresh retry can recover after a failed post-save refresh", async () => {
  let attempts = 0;
  const refresh = async () => ++attempts > 1;
  const initial = await settleBusinessSave("Business profile added.", refresh);
  assert.equal(initial.refreshed, false);
  const retry = await settleBusinessSave(initial.message, refresh);
  assert.equal(retry.message, "Business profile added.");
  assert.equal(retry.refreshed, true);
  assert.equal(attempts, 2);
});

test("a thrown refresh error does not replace the successful save message", async () => {
  const outcome = await settleBusinessSave("Business profile added.", async () => {
    throw new Error("list service unavailable");
  });
  assert.deepEqual(outcome, { message: "Business profile added.", refreshed: false });
});
