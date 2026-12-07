import assert from 'node:assert/strict';
import {
  aggregateNetworkV2PaymentSummaryForSettlement,
  type NetworkV2PaymentSummaryRow,
} from './network-v2-payment-summary.util';
import { splitNetworkV2SummaryForPayout } from './network-v2-payment-summary.util';
import { splitPartnermaticSummaryForPayout } from './partnermatic-payments.util';

function runTests() {
  const inProgress: NetworkV2PaymentSummaryRow = {
    payment_id: 10001,
    amount: 555.68,
    status: 'processing',
    request_date: '2026-11-05 01:13:24',
  };
  const nov = aggregateNetworkV2PaymentSummaryForSettlement([inProgress], '2026-11');
  assert.equal(nov.receivableH1, 555.68);
  assert.equal(nov.actualH1, 0);

  const paid: NetworkV2PaymentSummaryRow = {
    payment_id: 20002,
    amount: 120.5,
    status: 'Paid',
    request_date: '2026-10-05',
    paid_date: '2026-10-12',
  };
  const split = splitPartnermaticSummaryForPayout([inProgress, paid]);
  assert.equal(split.paymentInProgressUsd, 555.68);
  assert.equal(split.paidTotalUsd, 120.5);
  assert.equal(split.payments.length, 2);
  const paidLine = split.payments.find((p) => p.paymentId === '20002');
  const openLine = split.payments.find((p) => p.paymentId === '10001');
  assert.equal(paidLine?.paidDate, '2026-10-12');
  assert.equal(openLine?.paidDate, null);
  assert.equal(openLine?.requestDate, '2026-11-05');
  assert.equal(openLine?.status, 'processing');
  assert.deepEqual(split, splitNetworkV2SummaryForPayout([inProgress, paid]));

  /** LinkHaitao：On Hold 卡片对应列表里的 Pending，要留在打款明细里 */
  const onHold = splitNetworkV2SummaryForPayout([
    {
      payment_id: 8247606,
      amount: 311.55,
      status: 'Pending',
      request_date: '2026-12-05 00:09:47',
    },
    {
      payment_id: 1,
      amount: 311.55,
      status: 'On Hold',
      create_date: '2026-12-05',
    },
  ]);
  assert.equal(onHold.paymentInProgressUsd, 623.1);
  assert.equal(onHold.paidTotalUsd, 0);
  assert.equal(onHold.payments.length, 2);
  assert.equal(onHold.payments.every((p) => p.paidDate == null), true);

  console.log('partnermatic-payments.util.test.ts: ok');
}

runTests();
