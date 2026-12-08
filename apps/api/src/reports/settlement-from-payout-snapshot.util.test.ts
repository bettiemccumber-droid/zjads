import assert from 'assert';
import {
  aggregatePayoutSnapshotForSettlement,
  dropMisfiledRewardooInProgressLines,
  keepSharedWalletAmount,
  parsePayoutSnapshotPaymentsJson,
  payoutWalletFingerprint,
  placeOpenInProgressInMonth,
  rewardooOpenInProgressUsd,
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

assert.strictEqual(agg.receivableH1, 155.5); // 100 在途 + 55.5 已付仍留在申请日
assert.strictEqual(agg.receivableH2, 12); // withdrawn 没有付款日，申请日仍是应收
assert.strictEqual(agg.actualH1, 0);
assert.strictEqual(agg.actualH2, 55.5);

const parsed = parsePayoutSnapshotPaymentsJson([
  { paymentId: 1, paidDate: '2026-01-01', requestDate: null, amountUsd: '3.2', status: 'Paid' },
]);
assert.strictEqual(parsed.length, 1);
assert.strictEqual(parsed[0].amountUsd, 3.2);
assert.strictEqual(parsed[0].paymentId, '1');

const decCard = aggregatePayoutSnapshotForSettlement(
  [
    {
      paidDate: null,
      requestDate: '2026-12-05',
      amountUsd: 608.17,
      status: 'processing',
      type: 'Payment in Progress',
    },
    {
      paidDate: '2026-11-23',
      requestDate: '2026-11-15',
      amountUsd: 186.83,
      status: 'withdrawn',
    },
  ],
  '2026-12',
);
assert.strictEqual(decCard.receivableH1, 608.17);
assert.strictEqual(decCard.receivableH2, 0);
assert.strictEqual(decCard.actualH1, 0);

const toBePaid = aggregatePayoutSnapshotForSettlement(
  [
    {
      paymentId: '8267853',
      paidDate: null,
      requestDate: '2026-12-05',
      amountUsd: 961.67,
      status: 'toBePaid',
    },
    {
      paymentId: '8267553',
      paidDate: null,
      requestDate: '2026-12-05',
      amountUsd: 1324.82,
      status: 'To be Paid',
    },
    {
      paymentId: '8249068',
      paidDate: '2026-11-20',
      requestDate: '2026-11-15',
      amountUsd: 955.7,
      status: 'paid',
    },
  ],
  '2026-12',
);
assert.strictEqual(toBePaid.receivableH1, 2286.49);
assert.strictEqual(toBePaid.receivableH2, 0);
assert.strictEqual(toBePaid.actualH1, 0);
assert.strictEqual(toBePaid.actualH2, 0);

/** 12 月 5 日发起、12 月 20 日付掉：上半月应收留下，下半月另记实收 */
const stayed = aggregatePayoutSnapshotForSettlement(
  [
    {
      paymentId: '8267854',
      paidDate: '2026-12-20',
      requestDate: '2026-12-05',
      amountUsd: 622.42,
      status: 'Paid',
    },
  ],
  '2026-12',
);
assert.strictEqual(stayed.receivableH1, 622.42);
assert.strictEqual(stayed.receivableH2, 0);
assert.strictEqual(stayed.actualH1, 0);
assert.strictEqual(stayed.actualH2, 622.42);
const stayedEarlier = aggregatePayoutSnapshotForSettlement(
  [
    {
      paymentId: '8267854',
      paidDate: '2026-12-20',
      requestDate: '2026-12-05',
      amountUsd: 622.42,
      status: 'Paid',
    },
  ],
  '2026-11',
);
assert.strictEqual(stayedEarlier.receivableH1, 0);
assert.strictEqual(stayedEarlier.actualH2, 0);

const placed = placeOpenInProgressInMonth(608.17, '2026-12', '2026-12-05');
assert.strictEqual(placed?.usdH1, 608.17);
assert.strictEqual(placed?.usdH2, 0);
assert.strictEqual(placeOpenInProgressInMonth(608.17, '2026-11', '2026-12-05'), null);
assert.strictEqual(placeOpenInProgressInMonth(0, '2026-12', '2026-12-05'), null);

/** 可提现不是在途，即使缓存里有这笔也不进应收 */
assert.strictEqual(
  rewardooOpenInProgressUsd({
    lines: [{ paidDate: '2026-11-23', requestDate: '2026-11-15', amountUsd: 186.83, status: 'withdrawn' }],
    paymentInProgressUsd: 4.11,
    availableToWithdrawUsd: 4.11,
  }),
  0,
);
/** 已经有在途明细时，不再把 Available（例如 $4.11）算进应收 */
assert.strictEqual(
  rewardooOpenInProgressUsd({
    lines: [{ paidDate: null, requestDate: '2026-12-05', amountUsd: 608.17, status: 'processing' }],
    paymentInProgressUsd: 0,
    availableToWithdrawUsd: 4.11,
  }),
  0,
);
assert.strictEqual(
  rewardooOpenInProgressUsd({
    lines: [],
    paymentInProgressUsd: 608.17,
    availableToWithdrawUsd: 4.11,
  }),
  608.17,
);
/** 误把可提现 $4.11 写成无单号的 processing，不能进应收 */
const misfiled = [
  { paymentId: '', paidDate: null, requestDate: '2026-12-07', amountUsd: 4.11, status: 'processing' },
  { paymentId: '8248758', paidDate: '2026-11-23', requestDate: '2026-11-15', amountUsd: 186.83, status: 'withdrawn' },
];
assert.strictEqual(
  rewardooOpenInProgressUsd({
    lines: misfiled,
    paymentInProgressUsd: 4.11,
    availableToWithdrawUsd: 0,
  }),
  0,
);
assert.strictEqual(dropMisfiledRewardooInProgressLines(misfiled).length, 1);
assert.strictEqual(
  aggregatePayoutSnapshotForSettlement(dropMisfiledRewardooInProgressLines(misfiled), '2026-12').receivableH1,
  0,
);
const kept = dropMisfiledRewardooInProgressLines(
  [
    ...misfiled,
    { paymentId: '', paidDate: null, requestDate: '2026-12-05', amountUsd: 608.17, status: 'processing' },
  ],
  4.11,
);
assert.strictEqual(kept.some((line) => line.amountUsd === 608.17), true);
assert.strictEqual(kept.some((line) => line.amountUsd === 4.11), false);

const walletLines = [
  { paymentId: '18667', paidDate: null, requestDate: '2026-12-07', amountUsd: 2957.62, status: 'In Progress' },
];
const fp = payoutWalletFingerprint(walletLines, 2957.62);
assert.strictEqual(fp, payoutWalletFingerprint([...walletLines], 2957.62));
assert.strictEqual(payoutWalletFingerprint([], 0), null);
const seen = new Set<string>();
assert.strictEqual(keepSharedWalletAmount(seen, 8, 'rewardoo', fp), true);
assert.strictEqual(keepSharedWalletAmount(seen, 8, 'rewardoo', fp), false);
assert.strictEqual(keepSharedWalletAmount(seen, 9, 'rewardoo', fp), true);
assert.strictEqual(keepSharedWalletAmount(seen, 8, 'linkbux', fp), true);
assert.strictEqual(keepSharedWalletAmount(seen, 8, 'rewardoo', null), true);

console.log('settlement-from-payout-snapshot.util.test.ts: ok');
