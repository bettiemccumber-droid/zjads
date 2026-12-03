import assert from 'node:assert/strict';
import {
  aggregateRewardooPaymentsForSettlement,
  coerceRewardooPaymentRows,
  parseRewardooPaidDate,
  parseRewardooRequestDate,
  type RewardooPaymentRow,
} from './rewardoo-payments.util';

function runTests() {
  const inProgress: RewardooPaymentRow = {
    withdrawal_id: 9001,
    status: 'processing',
    commission: 161.1,
    request_date: '2026-11-05',
    update_time: '2026-11-05 00:06:56',
  };
  const nov = aggregateRewardooPaymentsForSettlement([inProgress], '2026-11');
  assert.equal(nov.receivableH1, 161.1);
  assert.equal(nov.actualH1, 0);

  const paid: RewardooPaymentRow = {
    withdrawal_id: 8247498,
    status: 'withdrawn',
    commission: 359.51,
    request_date: '2026-10-15',
    paid_date: '2026-10-21',
    withdrawal_time: '2026-10-15',
  };
  const oct = aggregateRewardooPaymentsForSettlement([paid], '2026-10');
  assert.equal(oct.actualH2, 359.51);
  const novFromPaid = aggregateRewardooPaymentsForSettlement([paid], '2026-11');
  assert.equal(novFromPaid.actualH1 + novFromPaid.actualH2, 0);

  assert.equal(parseRewardooPaidDate(paid), '2026-10-21');
  assert.equal(parseRewardooRequestDate(paid), '2026-10-15');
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
  const novSummary = aggregateRewardooPaymentsForSettlement(fromSummary, '2026-11');
  assert.equal(novSummary.receivableH1, 161.1);

  const pbStyle = coerceRewardooPaymentRows([
    {
      payment_id: 8248758,
      request_date: '2026-11-15',
      paid_date: '2026-11-23',
      payment_type: 'Bank Wire',
      Amount: '186.83',
    },
    { available_to_withdraw: 597.34 },
  ]);
  assert.equal(pbStyle.length, 2);
  assert.equal(parseRewardooPaidDate(pbStyle[0]!), '2026-11-23');
  assert.equal(parseRewardooRequestDate(pbStyle[0]!), '2026-11-15');
  assert.equal(pbStyle[0]!.status, 'withdrawn');
  assert.equal(pbStyle[1]!.status, 'available_card');
  assert.equal(Number(pbStyle[1]!.account_balance), 597.34);

  console.log('rewardoo-payments.util.test.ts: ok');
}

runTests();
