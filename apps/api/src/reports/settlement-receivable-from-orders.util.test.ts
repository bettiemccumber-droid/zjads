import assert from 'assert';
import { NormalizedStatus } from '@prisma/client';
import { aggregateReceivableHalvesFromOrders } from './settlement-receivable-from-orders.util';

const halves = aggregateReceivableHalvesFromOrders(
  [
    {
      channelAccountId: 1,
      commission: 100,
      orderDate: new Date('2026-08-03T00:00:00.000Z'),
      confirmDate: new Date('2026-09-10T00:00:00.000Z'),
      normalizedStatus: NormalizedStatus.approved,
    },
    {
      channelAccountId: 1,
      commission: 40,
      orderDate: new Date('2026-08-20T00:00:00.000Z'),
      confirmDate: null,
      normalizedStatus: NormalizedStatus.pending,
    },
    {
      channelAccountId: 2,
      commission: 10,
      orderDate: new Date('2026-07-01T00:00:00.000Z'),
      confirmDate: new Date('2026-08-01T00:00:00.000Z'),
      normalizedStatus: NormalizedStatus.approved,
    },
    {
      channelAccountId: 3,
      commission: 25,
      orderDate: new Date('2026-08-12T00:00:00.000Z'),
      confirmDate: new Date('2026-08-12T00:00:00.000Z'),
      normalizedStatus: NormalizedStatus.rejected,
    },
  ],
  '2026-08',
);

assert.strictEqual(halves['1']?.usdH1, 100);
/** 待确认不是已通过，不进应收兜底 */
assert.strictEqual(halves['1']?.usdH2, 0);
/** 确认日落在 8 月但下单在 7 月 → 不进 8 月应收（与账期同口径） */
assert.strictEqual(halves['2'], undefined);
/** 拒付不计入应收 */
assert.strictEqual(halves['3'], undefined);

console.log('settlement-receivable-from-orders.util.test.ts: ok');
