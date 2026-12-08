import assert from 'node:assert/strict';
import { isLinkhaitaoWithdrawalPaid, linkhaitaoOpenWithdrawalLine } from './linkhaitao-payments.util';

/**
 * LinkHaitao 提现清单：成功提现是已付，To be Paid 且没有付款日是在途。
 */
function runTests() {
  assert.equal(
    isLinkhaitaoWithdrawalPaid({
      withdrawal_id: 8248357,
      created_date: '2026-11-05',
      payment_date: '2026-11-14',
      paid_status: '成功提现',
      total: '230.62',
    }),
    true,
  );
  assert.equal(linkhaitaoOpenWithdrawalLine({
    withdrawal_id: 8248357,
    payment_date: '2026-11-14',
    paid_status: '成功提现',
    total: '230.62',
  }), null);

  const open = linkhaitaoOpenWithdrawalLine({
    withdrawal_id: 8267553,
    created_date: '2026-12-05 00:39:47',
    payment_date: '-',
    paid_status: 'To be Paid',
    total: '1324.82',
  });
  assert.equal(open?.paymentId, '8267553');
  assert.equal(open?.paidDate, null);
  assert.equal(open?.requestDate, '2026-12-05');
  assert.equal(open?.amountUsd, 1324.82);
  assert.equal(open?.status, 'To be Paid');
  console.log('linkhaitao-payments.util.test.ts: ok');
}

runTests();
