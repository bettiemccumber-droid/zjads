import assert from 'node:assert/strict';
import {
  isPartnermaticPortalOpen,
  parsePartnermaticPortalCards,
  parsePartnermaticPortalHistory,
} from './partnermatic-portal';

/**
 * 对照 haihai 已经在后台对过的两行：8267853 在途，另一行已付。
 */
function runTests() {
  const lines = parsePartnermaticPortalHistory([
    {
      withdrawId: 8267853,
      createdAt: '2026-12-05 01:15:24',
      paymentTime: null,
      statusCn: 'To be Paid',
      actualAmount: '961.67',
      paymentMethod: 'Bank',
    },
    {
      withdrawId: 8248417,
      createdAt: '2026-11-05 01:15:24',
      paymentTime: '2026-11-11 00:00:00',
      statusCn: 'Paid',
      actualAmount: 555.68,
      paymentMethod: 'Bank',
    },
    {
      withdrawId: '',
      createdAt: '2026-12-01 00:00:00',
      paymentTime: null,
      statusCn: 'To be Paid',
      actualAmount: 10,
    },
  ]);

  assert.equal(lines.length, 2);
  const open = lines.find((line) => line.paymentId === '8267853');
  assert.ok(open);
  assert.equal(open.requestDate, '2026-12-05');
  assert.equal(open.paidDate, null);
  assert.equal(open.amountUsd, 961.67);
  assert.equal(open.status, 'To be Paid');
  assert.equal(isPartnermaticPortalOpen(open), true);

  const paid = lines.find((line) => line.paymentId === '8248417');
  assert.ok(paid);
  assert.equal(paid.paidDate, '2026-11-11');
  assert.equal(isPartnermaticPortalOpen(paid), false);

  const cards = parsePartnermaticPortalCards({
    availableToWithdraw: '0.00',
    paymentInProgress: '961.67',
    totalCommissionPaid: '3,773.39',
  });
  assert.equal(cards.availableToWithdrawUsd, 0);
  assert.equal(cards.paymentInProgressUsd, 961.67);
  assert.equal(cards.totalCommissionPaidUsd, 3773.39);

  console.log('partnermatic-portal.test.ts: ok');
}

runTests();
