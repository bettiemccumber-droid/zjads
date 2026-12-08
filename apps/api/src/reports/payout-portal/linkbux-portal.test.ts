import assert from 'node:assert/strict';
import {
  isLinkbuxPortalOpen,
  parseLinkbuxPortalPayload,
} from './linkbux-portal';

/**
 * 对照 LinkBux 18667：DATE 已写上，页面状态仍是 In Progress，算在途。
 */
function runTests() {
  const parsed = parseLinkbuxPortalPayload({
    baseInfo: {
      balance: '0.00',
      pending_amount: '2,957.62',
      paid_amount: '9,857.06',
    },
    table: {
      pagination: { total: 2 },
      info: [
        {
          withdraw_id: 18667,
          date: '12-07-2026',
          amount: '2,957.62',
          status: 'In Progress',
          type: 'Bank',
        },
        {
          withdraw_id: 18001,
          date: '2026-11-11',
          amount: 100,
          status: 'Paid',
          type: 'Bank',
        },
      ],
    },
  });

  assert.equal(parsed.cards.availableToWithdrawUsd, 0);
  assert.equal(parsed.cards.paymentInProgressUsd, 2957.62);
  assert.equal(parsed.cards.totalCommissionPaidUsd, 9857.06);
  assert.equal(parsed.total, 2);

  const open = parsed.lines.find((line) => line.paymentId === '18667');
  assert.ok(open);
  assert.equal(open.requestDate, '2026-12-07');
  assert.equal(open.paidDate, null);
  assert.equal(open.amountUsd, 2957.62);
  assert.equal(open.status, 'In Progress');
  assert.equal(isLinkbuxPortalOpen(open), true);

  const paid = parsed.lines.find((line) => line.paymentId === '18001');
  assert.ok(paid);
  assert.equal(paid.paidDate, '2026-11-11');
  assert.equal(isLinkbuxPortalOpen(paid), false);

  console.log('linkbux-portal.test.ts: ok');
}

runTests();
