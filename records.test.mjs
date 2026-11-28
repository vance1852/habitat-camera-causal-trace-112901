import test from 'node:test';
import assert from 'node:assert/strict';
import { readInput } from './input.mjs';

test("原见证和后来卡片施加的先后有相反约束，且保留独立站点。", async () => {
  const { records } = await readInput();
  const order = records.prior[0].order;
  const card = records.changes[0];
  assert.ok(order.indexOf(card.before) > order.indexOf(card.after));
  assert.equal(records.controls[0].event, records.events.at(-1).id);
});
