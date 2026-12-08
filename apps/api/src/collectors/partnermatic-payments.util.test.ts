import assert from 'node:assert/strict';
import {
  aggregateNetworkV2PaymentSummaryForSettlement,
  type NetworkV2PaymentSummaryRow,
} from './network-v2-payment-summary.util';
import {
  classifyV2UnpaidBalance,
  splitNetworkV2SummaryForPayout,
} from './network-v2-payment-summary.util';
import { sumPartnermaticInTransitWithoutWithdrawalId, partnermaticUnpaidWithdrawalIds } from './partnermatic-payment-details.util';
import {
  splitPartnermaticSummaryForPayout,
  sumPartnermaticSettledUnpaidCommission,
} from './partnermatic-payments.util';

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

  /**
   * PartnerMatic：已有提现单号、状态 To be Paid、有申请日、没有付款日。
   * 8267853 / $961.67，申请日 2026-12-05，落在 12 月上半月应收。
   */
  const toBePaid: NetworkV2PaymentSummaryRow = {
    payment_id: 8267853,
    amount: 961.67,
    status: 'To be Paid',
    request_date: '2026-12-05 01:15:24',
  };
  const dec = aggregateNetworkV2PaymentSummaryForSettlement([toBePaid], '2026-12');
  assert.equal(dec.receivableH1, 961.67);
  assert.equal(dec.actualH1, 0);
  const openWithdrawal = splitNetworkV2SummaryForPayout([toBePaid]);
  assert.equal(openWithdrawal.paymentInProgressUsd, 961.67);
  assert.equal(openWithdrawal.paidTotalUsd, 0);
  assert.equal(openWithdrawal.payments[0]?.paymentId, '8267853');
  assert.equal(openWithdrawal.payments[0]?.paidDate, null);
  assert.equal(openWithdrawal.payments[0]?.requestDate, '2026-12-05');
  assert.equal(openWithdrawal.payments[0]?.status, 'To be Paid');

  /** 状态文案对不上已付/在途词表时，付款单也不能丢掉 */
  const odd = splitNetworkV2SummaryForPayout([
    {
      payment_id: 18667,
      amount: 2957.62,
      status: 'Submitted',
      request_date: '2026-12-07',
    },
  ]);
  assert.equal(odd.paymentInProgressUsd, 2957.62);
  assert.equal(odd.paidTotalUsd, 0);
  assert.equal(odd.payments.length, 1);

  assert.equal(
    sumPartnermaticInTransitWithoutWithdrawalId([
      { amount: 163.75, payment_id: null, paid_date: null, sign_id: 'a' },
      { amount: 679.45, payment_id: '', paid_date: null, sign_id: 'b' },
      { amount: 8.54, payment_id: '1aba1bfh1d0dfae20261120', paid_date: null, sign_id: 'c' },
      { amount: 2.65, payment_id: 'e2b98a6dc5bec51320261126', paid_date: null, sign_id: 'd' },
      { amount: 27.84, payment_id: 'e2b98a6dc5bec51320261126b', paid_date: null, sign_id: 'e' },
      { amount: 77.48, payment_id: 'd07b9b66c1af61a3a20261126', paid_date: null, sign_id: 'f' },
      { amount: 2, payment_id: '97b57913b56c17c520261127', paid_date: null, sign_id: 'g' },
      { amount: 14.87, payment_id: 8249068, paid_date: null, sign_id: 'paid-id' },
      { amount: 10, payment_id: null, paid_date: '2026-11-20', sign_id: 'already-paid' },
    ]),
    961.71,
  );

  assert.deepEqual(
    partnermaticUnpaidWithdrawalIds(
      [
        { payment_id: 8267853, paid_date: null, amount: 8.54 },
        { payment_id: 8249068, paid_date: '2026-11-20', amount: 955.7 },
        { payment_id: '1aba1bfh20261120', paid_date: null, amount: 8.54 },
      ],
      ['8249068'],
      ['8267853'],
    ),
    ['8267853'],
  );

  assert.equal(
    sumPartnermaticSettledUnpaidCommission([
      {
        status: 'Approved',
        paid_status: 0,
        paid_date: null,
        settlement_date: '2026-12-01',
        sale_comm: 961.67,
      },
      {
        status: 'Approved',
        paid_status: 1,
        paid_date: '2026-11-20',
        settlement_date: '2026-11-01',
        sale_comm: 100,
      },
      {
        status: 'Pending',
        paid_status: 0,
        paid_date: null,
        settlement_date: null,
        sale_comm: 50,
      },
    ]),
    961.67,
  );

  /** 没发起提现：已核准未付留在可提现，在途是 0 */
  const cg = classifyV2UnpaidBalance(0, 94.85);
  assert.equal(cg.availableUsd, 94.85);
  assert.equal(cg.inProgressUsd, 0);
  /** 列表里已有 On Hold，这笔才是在途，不再重复进可提现 */
  const lh = classifyV2UnpaidBalance(311.55, 311.55);
  assert.equal(lh.availableUsd, 0);
  assert.equal(lh.inProgressUsd, 311.55);

  console.log('partnermatic-payments.util.test.ts: ok');
}

runTests();
