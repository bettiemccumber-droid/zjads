import assert from 'assert';
import { NormalizedStatus } from '@prisma/client';
import { aggregateReceivableHalvesFromOrders } from './settlement-receivable-from-orders.util';

const halves = aggregateReceivableHalvesFromOrders(
  [
    {
      channelAccountId: 1,
      commission: 100,
      orderDate: new Date('2026-08-03T00:00:00.000Z'),
      confirmDate: new Date('2026-08-03T00:00:00.000Z'),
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
      confirmDate: new Date('2026-07-01T00:00:00.000Z'),
      normalizedStatus: NormalizedStatus.approved,
    },
  ],
  '2026-08',
);

assert.strictEqual(halves['1']?.usdH1, 100);
assert.strictEqual(halves['1']?.usdH2, 40);
assert.strictEqual(halves['2'], undefined);

console.log('settlement-receivable-from-orders.util.test.ts: ok');
