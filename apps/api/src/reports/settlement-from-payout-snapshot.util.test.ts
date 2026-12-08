import assert from 'assert';
import {
  aggregatePayoutSnapshotForSettlement,
  dropMisfiledRewardooInProgressLines,
  keepSharedWalletAmount,
  parsePayoutSnapshotPaymentsJson,
  payoutWalletFingerprint,
  payoutWalletPaymentIds,
  placeOpenInProgressInMonth,
  rewardooOpenInProgressUsd,
  sharedWalletChannelIdsToZero,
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

/** 11 月 5 日和 15 日两笔：15 号当天的应收在下半月，实收仍按付款日 */
const novemberRw = aggregatePayoutSnapshotForSettlement(
  [
    {
      paymentId: '8248127',
      paidDate: '2026-11-11',
      requestDate: '2026-11-05',
      amountUsd: 161.1,
      status: 'withdrawn',
    },
    {
      paymentId: '8248758',
      paidDate: '2026-11-23',
      requestDate: '2026-11-15',
      amountUsd: 186.83,
      status: 'withdrawn',
    },
  ],
  '2026-11',
);
assert.strictEqual(novemberRw.receivableH1, 161.1);
assert.strictEqual(novemberRw.receivableH2, 186.83);
assert.strictEqual(novemberRw.actualH1, 161.1);
assert.strictEqual(novemberRw.actualH2, 186.83);

/** 10 月同样两笔：5 号申请的在上半月，15 号申请的在下半月 */
const octoberRw = aggregatePayoutSnapshotForSettlement(
  [
    {
      paymentId: '8246998',
      paidDate: '2026-10-13',
      requestDate: '2026-10-05',
      amountUsd: 514.64,
      status: 'withdrawn',
    },
    {
      paymentId: '8247498',
      paidDate: '2026-10-21',
      requestDate: '2026-10-15',
      amountUsd: 359.51,
      status: 'withdrawn',
    },
  ],
  '2026-10',
);
assert.strictEqual(octoberRw.receivableH1, 514.64);
assert.strictEqual(octoberRw.receivableH2, 359.51);
assert.strictEqual(octoberRw.actualH1, 514.64);
assert.strictEqual(octoberRw.actualH2, 359.51);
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

const rwLines = [
  { paymentId: '8248127', paidDate: '2026-11-11', requestDate: '2026-11-05', amountUsd: 161.1, status: 'withdrawn' },
  { paymentId: '8248758', paidDate: '2026-11-23', requestDate: '2026-11-15', amountUsd: 186.83, status: 'withdrawn' },
];
assert.deepStrictEqual(payoutWalletPaymentIds(rwLines), ['8248127', '8248758']);
assert.deepStrictEqual(payoutWalletPaymentIds([{ paymentId: '', paidDate: null, requestDate: null, amountUsd: 94.85, status: 'available' }]), []);

/** 同一账号两个频道，打款单号一样，只留一栏 */
const duplicateIds = sharedWalletChannelIdsToZero([
  { id: 1, ownerUserId: 8, platformCode: 'rewardoo', accountName: 'ajiusblogs', loginUsername: '', paymentIds: ['8248127', '8248758'], fingerprint: null, monthUsd: 347.93, syncedAtMs: 1 },
  { id: 2, ownerUserId: 8, platformCode: 'rewardoo', accountName: 'ajiusblogs', loginUsername: '', paymentIds: ['8248127', '8248758'], fingerprint: null, monthUsd: 347.93, syncedAtMs: 1 },
]);
assert.deepStrictEqual(duplicateIds, [2]);

/** 快照不完全一样，但单号有交集，仍是同一次提现 */
const overlapIds = sharedWalletChannelIdsToZero([
  { id: 3, ownerUserId: 8, platformCode: 'linkbux', accountName: 'haihaih', loginUsername: '', paymentIds: ['18667', '18001'], fingerprint: null, monthUsd: 2957.62, syncedAtMs: 2 },
  { id: 4, ownerUserId: 8, platformCode: 'linkbux', accountName: 'haihaih-old', loginUsername: '', paymentIds: ['18667'], fingerprint: null, monthUsd: 100, syncedAtMs: 1 },
]);
assert.deepStrictEqual(overlapIds, [4]);

/** 账号名相同、都没存登录，也只留金额更大的一栏 */
const sameName = sharedWalletChannelIdsToZero([
  { id: 11, ownerUserId: 8, platformCode: 'partnermatic', accountName: 'bettiem', loginUsername: '', paymentIds: [], fingerprint: null, monthUsd: 0, syncedAtMs: 1 },
  { id: 12, ownerUserId: 8, platformCode: 'partnermatic', accountName: 'Bettiem', loginUsername: '', paymentIds: ['8267854'], fingerprint: null, monthUsd: 555.68, syncedAtMs: 2 },
]);
assert.deepStrictEqual(sameName, [11]);

/** 同名但登录名不同，且单号没有交集，是两个账号 */
const differentLogins = sharedWalletChannelIdsToZero([
  { id: 21, ownerUserId: 8, platformCode: 'linkhaitao', accountName: 'haihai', loginUsername: 'haihai-a', paymentIds: ['111'], fingerprint: null, monthUsd: 10, syncedAtMs: 1 },
  { id: 22, ownerUserId: 8, platformCode: 'linkhaitao', accountName: 'haihai', loginUsername: 'haihai-b', paymentIds: ['222'], fingerprint: null, monthUsd: 20, syncedAtMs: 2 },
]);
assert.deepStrictEqual(differentLogins, []);

/** 另一个员工、另一个平台不并进去 */
const separate = sharedWalletChannelIdsToZero([
  { id: 31, ownerUserId: 8, platformCode: 'rewardoo', accountName: 'ajiusblogs', loginUsername: '', paymentIds: ['8248127'], fingerprint: null, monthUsd: 161.1, syncedAtMs: 1 },
  { id: 32, ownerUserId: 9, platformCode: 'rewardoo', accountName: 'ajiusblogs', loginUsername: '', paymentIds: ['8248127'], fingerprint: null, monthUsd: 161.1, syncedAtMs: 1 },
  { id: 33, ownerUserId: 8, platformCode: 'linkbux', accountName: 'ajiusblogs', loginUsername: '', paymentIds: ['8248127'], fingerprint: null, monthUsd: 161.1, syncedAtMs: 1 },
]);
assert.deepStrictEqual(separate, []);

/** 账号名不同，但缓存指纹相同，仍只记一次 */
const sameSnapshot = sharedWalletChannelIdsToZero([
  { id: 41, ownerUserId: 8, platformCode: 'rewardoo', accountName: 'rw-a', loginUsername: '', paymentIds: [], fingerprint: '61094|', monthUsd: 610.94, syncedAtMs: 1 },
  { id: 42, ownerUserId: 8, platformCode: 'rewardoo', accountName: 'rw-b', loginUsername: '', paymentIds: [], fingerprint: '61094|', monthUsd: 610.94, syncedAtMs: 1 },
]);
assert.deepStrictEqual(sameSnapshot, [42]);

console.log('settlement-from-payout-snapshot.util.test.ts: ok');
