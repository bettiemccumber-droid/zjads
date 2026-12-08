import assert from 'node:assert/strict';
import {
  isLinkhaitaoPortalOpen,
  parseLinkhaitaoPortalCards,
  parseLinkhaitaoPortalHistory,
} from './linkhaitao-portal';

/**
 * 对照 haihai 已经在后台对过的提现：8267553 在途。
 */
function runTests() {
  const lines = parseLinkhaitaoPortalHistory([
    {
      id: 8267553,
      created_date: '2026-12-05 00:39:47',
      pay_time: '-',
      status_text: 'pending for transaction',
      amount: '1324.82',
    },
    {
      id: 8000001,
      created_date: '2026-11-05 00:00:00',
      pay_time: '2026-11-11 00:00:00',
      status_text: 'successed',
      amount: 100,
    },
  ]);

  assert.equal(lines.length, 2);
  const open = lines.find((line) => line.paymentId === '8267553');
  assert.ok(open);
  assert.equal(open.requestDate, '2026-12-05');
  assert.equal(open.paidDate, null);
  assert.equal(open.amountUsd, 1324.82);
  assert.equal(open.status, 'To be Paid');
  assert.equal(isLinkhaitaoPortalOpen(open), true);

  const paid = lines.find((line) => line.paymentId === '8000001');
  assert.ok(paid);
  assert.equal(paid.status, 'paid');
  assert.equal(isLinkhaitaoPortalOpen(paid), false);

  const cards = parseLinkhaitaoPortalCards({
    availableToWithdraw: '0',
    paymentInProgress: '1324.82',
    totalCommissionPaid: '15137.61',
  });
  assert.equal(cards.availableToWithdrawUsd, 0);
  assert.equal(cards.paymentInProgressUsd, 1324.82);
  assert.equal(cards.totalCommissionPaidUsd, 15137.61);

  console.log('linkhaitao-portal.test.ts: ok');
}

runTests();
