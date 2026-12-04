import assert from 'assert';
import {
  aggregatePayoutSnapshotForSettlement,
  parsePayoutSnapshotPaymentsJson,
} from './settlement-from-payout-snapshot.util';

const agg = aggregatePayoutSnapshotForSettlement(
  [
    {
      paidDate: null,
      requestDate: '2026-03-05',
      amountUsd: 100,
      status: 'Payment in Progress',
    },
    {
      paidDate: '2026-03-20',
      requestDate: '2026-03-10',
      amountUsd: 55.5,
      status: 'Paid',
    },
    {
      paidDate: '2026-02-28',
      requestDate: '2026-02-01',
      amountUsd: 9,
      status: 'Paid',
    },
    {
      paidDate: null,
      requestDate: '2026-03-18',
      amountUsd: 12,
      status: 'withdrawn',
    },
  ],
  '2026-03',
);

assert.strictEqual(agg.receivableH1, 100);
assert.strictEqual(agg.receivableH2, 0);
assert.strictEqual(agg.actualH1, 0);
assert.strictEqual(agg.actualH2, 67.5); // 55.5 + 12（withdrawn 用 requestDate 落 H2）

const parsed = parsePayoutSnapshotPaymentsJson([
  { paymentId: 1, paidDate: '2026-01-01', requestDate: null, amountUsd: '3.2', status: 'Paid' },
]);
assert.strictEqual(parsed.length, 1);
assert.strictEqual(parsed[0].amountUsd, 3.2);
assert.strictEqual(parsed[0].paymentId, '1');

console.log('settlement-from-payout-snapshot.util.test.ts: ok');
