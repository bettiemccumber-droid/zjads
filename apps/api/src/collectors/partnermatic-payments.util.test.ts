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
  assert.equal(split.payments.length, 1);
  assert.equal(split.payments[0].paymentId, '20002');
  assert.equal(split.payments[0].paidDate, '2026-10-12');
  assert.deepEqual(split, splitNetworkV2SummaryForPayout([inProgress, paid]));

  console.log('partnermatic-payments.util.test.ts: ok');
}

runTests();
