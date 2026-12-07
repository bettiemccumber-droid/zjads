import assert from 'node:assert/strict';
import {
  aggregateNetworkV2PaymentDetailsForSettlement,
  collectNetworkV2OpenPaymentBatches,
  type NetworkV2PaymentDetailRow,
} from './network-v2-payment-details.util';

function runTests() {
  const month = '2024-09';
  const paidRows: NetworkV2PaymentDetailRow[] = [
    { amount: 10, paid_date: '2024-09-05', payment_id: 1, validation_date: '2024-08-01' },
    { amount: 20, paid_date: '2024-09-20', payment_id: 2, validation_date: '2024-08-15' },
  ];
  const validationRows: NetworkV2PaymentDetailRow[] = [
    { amount: 5, validation_date: '2024-09-10', payment_id: null, paid_date: null, sign_id: 'a' },
    { amount: 7, validation_date: '2024-09-18', payment_id: null, paid_date: null, sign_id: 'b' },
    {
      amount: 14.89,
      validation_date: '2026-11-02',
      payment_id: 'dfd2613284278d9320261102',
      paid_date: null,
      sign_id: 'lh-available',
    },
    { amount: 99, validation_date: '2024-09-12', payment_id: 3, paid_date: '2024-09-12' },
  ];

  const agg = aggregateNetworkV2PaymentDetailsForSettlement(paidRows, validationRows, month);
  assert.equal(agg.actualH1, 10);
  assert.equal(agg.actualH2, 20);
  assert.equal(agg.receivableH1, 5);
  assert.equal(agg.receivableH2, 7);

  const nov = aggregateNetworkV2PaymentDetailsForSettlement([], validationRows, '2026-11');
  assert.equal(nov.receivableH1, 14.89);

  const open = collectNetworkV2OpenPaymentBatches(
    [
      { amount: 200, payment_id: 8247606, paid_date: null, sign_id: 'w1' },
      { amount: 111.55, payment_id: 8247606, paid_date: null, sign_id: 'w2' },
      { amount: 94.85, payment_id: null, paid_date: null, sign_id: 'avail' },
      {
        amount: 14.89,
        payment_id: 'dfd2613284278d9320261102',
        paid_date: null,
        sign_id: 'hash',
      },
      { amount: 50, payment_id: 8246417, paid_date: null, sign_id: 'already-paid' },
    ],
    ['8246417'],
    '2026-12-07',
  );
  assert.equal(open.length, 1);
  assert.equal(open[0].paymentId, '8247606');
  assert.equal(open[0].amountUsd, 311.55);
  assert.equal(open[0].requestDate, '2026-12-07');

  console.log('linkhaitao-payment-details.util.test.ts: ok');
}

runTests();
