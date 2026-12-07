import assert from 'node:assert/strict';
import {
  aggregateRewardooPaymentsForSettlement,
  splitRewardooCommissionSummary,
  coerceRewardooPaymentRows,
  inferRewardooAvailableBalance,
  parseRewardooPaidDate,
  parseRewardooRequestDate,
  sumRewardooUnpaidCommissionSummary,
  type RewardooPaymentRow,
} from './rewardoo-payments.util';

function runTests() {
  const inProgress: RewardooPaymentRow = {
    withdrawal_id: 9001,
    status: 'processing',
    commission: 161.1,
    withdrawal_time: '2026-11-05 00:06:56',
    update_time: '2026-11-05 00:06:56',
  };
  const nov = aggregateRewardooPaymentsForSettlement([inProgress], '2026-11');
  assert.equal(nov.receivableH1, 161.1);
  assert.equal(nov.actualH1, 0);

  /** 官方字段：无 paid_date；withdrawn 用 update_time 作 Paid Date */
  const paid: RewardooPaymentRow = {
    withdrawal_id: 8248758,
    status: 'withdrawn',
    commission: 186.83,
    withdrawal_time: '2026-11-15 00:00:00',
    update_time: '2026-11-23 00:00:00',
    withdrawal_account: '6217866200018537558',
    bank_name: '中国银行',
    account_balance: 597.34,
  };
  assert.equal(parseRewardooRequestDate(paid), '2026-11-15');
  assert.equal(parseRewardooPaidDate(paid), '2026-11-23');
  const novPaid = aggregateRewardooPaymentsForSettlement([paid], '2026-11');
  assert.equal(novPaid.actualH2, 186.83);

  assert.equal(
    parseRewardooPaidDate({
      status: 'withdrawn',
      commission: 1,
      withdrawal_time: '2026-10-15',
    }),
    null,
  );

  const fromSummary = coerceRewardooPaymentRows([
    { payment_in_progress: 161.1, last_update: '2026-11-05 00:08:56' },
  ]);
  assert.equal(fromSummary.length, 1);

  assert.equal(inferRewardooAvailableBalance([paid]), 597.34);

  assert.equal(
    sumRewardooUnpaidCommissionSummary([
      { amount: '252.69', withdrawal_id: '0' },
      { sale_comm: '355.48', withdrawal_id: '0' },
      { amount: '186.83', withdrawal_id: '8248758' },
    ]),
    608.17,
  );

  const split = splitRewardooCommissionSummary(
    [
      { amount: '4.11', withdrawal_id: '0' },
      { amount: '608.17', withdrawal_id: '90001' },
      { amount: '186.83', withdrawal_id: '8248758' },
    ],
    ['8248758'],
  );
  assert.equal(split.availableUsd, 4.11);
  assert.equal(split.inProgressUsd, 608.17);

  console.log('rewardoo-payments.util.test.ts: ok');
}

runTests();
