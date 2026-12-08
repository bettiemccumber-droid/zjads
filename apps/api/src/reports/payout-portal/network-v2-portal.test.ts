import assert from 'node:assert/strict';
import {
  isNetworkV2PortalOpen,
  NETWORK_V2_PORTALS,
  parseNetworkV2PortalCards,
  parseNetworkV2PortalHistory,
} from './network-v2-portal';

/**
 * CollabGlow 没发起提现的 94.85 留在可提现。有提现单号且未付的才算在途。
 */
function runTests() {
  assert.deepEqual(
    {
      ultrainfluence: NETWORK_V2_PORTALS.ultrainfluence.appId,
      famesta: NETWORK_V2_PORTALS.famesta.appId,
      collabglow: NETWORK_V2_PORTALS.collabglow.appId,
      brandsparkhub: NETWORK_V2_PORTALS.brandsparkhub.appId,
    },
    { ultrainfluence: 40, famesta: 50, collabglow: 36, brandsparkhub: 39 },
  );

  const cards = parseNetworkV2PortalCards({
    availableToWithdraw: '94.85',
    paymentInProgress: '0.00',
    totalCommissionPaid: '0',
  });
  assert.equal(cards.availableToWithdrawUsd, 94.85);
  assert.equal(cards.paymentInProgressUsd, 0);

  const idle = parseNetworkV2PortalHistory([
    {
      withdrawId: '',
      createdAt: null,
      paymentTime: null,
      statusCn: 'Pending',
      actualAmount: '94.85',
    },
  ]);
  assert.equal(idle.length, 0);
  assert.equal(idle.filter(isNetworkV2PortalOpen).length, 0);

  const open = parseNetworkV2PortalHistory([
    {
      withdrawId: 9001,
      createdAt: '2026-12-05 01:15:24',
      paymentTime: null,
      statusCn: 'To be Paid',
      actualAmount: '94.85',
      paymentMethod: 'Bank',
    },
  ]);
  assert.equal(open.length, 1);
  assert.equal(isNetworkV2PortalOpen(open[0]), true);
  assert.equal(open[0].paidDate, null);
  assert.equal(cards.availableToWithdrawUsd, 94.85);

  console.log('network-v2-portal.test.ts: ok');
}

runTests();
