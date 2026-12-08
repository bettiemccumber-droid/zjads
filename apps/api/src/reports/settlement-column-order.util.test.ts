import assert from 'assert';
import {
  groupSettlementAccountColumns,
  settlementAccountTitle,
} from './settlement-column-order.util';

assert.strictEqual(settlementAccountTitle('ajiusblogs', ['rw5']), 'ajiusblogs（rw5）');
assert.strictEqual(settlementAccountTitle('ajiusblogs', ['RW5', 'rw5']), 'ajiusblogs（rw5）');
assert.strictEqual(settlementAccountTitle('ajiusblogs', ['rw5', 'rw1']), 'ajiusblogs（rw1 / rw5）');

const grouped = groupSettlementAccountColumns([
  {
    id: 8,
    ownerUserId: 3,
    platformCode: 'rewardoo',
    platformName: 'Rewardoo',
    displayName: 'ajiusblogs',
    affiliateAlias: 'rw5',
    ownerUsername: 'hai',
  },
  {
    id: 2,
    ownerUserId: 3,
    platformCode: 'rewardoo',
    platformName: 'Rewardoo',
    displayName: 'Ajiusblogs',
    affiliateAlias: 'rw1',
    ownerUsername: 'hai',
  },
  {
    id: 9,
    ownerUserId: 3,
    platformCode: 'linkbux',
    platformName: 'LinkBux',
    displayName: 'ajiusblogs',
    affiliateAlias: 'lb5',
    ownerUsername: 'hai',
  },
]);

assert.strictEqual(grouped.length, 2);
const rewardoo = grouped.find((column) => column.platformCode === 'rewardoo');
assert.ok(rewardoo);
assert.strictEqual(rewardoo.key, '2');
assert.deepStrictEqual(rewardoo.memberIds, [2, 8]);
assert.strictEqual(rewardoo.label, 'Ajiusblogs（rw1 / rw5）');
assert.strictEqual(rewardoo.accountHint, 'Rewardoo');

const linkbux = grouped.find((column) => column.platformCode === 'linkbux');
assert.ok(linkbux);
assert.strictEqual(linkbux.label, 'ajiusblogs（lb5）');

console.log('settlement-column-order.util.test.ts: ok');
