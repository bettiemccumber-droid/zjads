import assert from 'node:assert/strict';
import {
  groupLinkhaitaoPayoutAccounts,
  linkhaitaoPayoutTitle,
  pickRicherLinkhaitaoSnapshot,
} from './linkhaitao-payout-group.util';

const accounts = [
  { id: 20, ownerUserId: 8, displayName: 'storyun', affiliateAlias: 'lh6' },
  { id: 21, ownerUserId: 8, displayName: 'storyun', affiliateAlias: 'LH6' },
  { id: 10, ownerUserId: 8, displayName: 'beaconio', affiliateAlias: 'lh6' },
  { id: 11, ownerUserId: 9, displayName: 'storyun', affiliateAlias: 'lh6' },
  { id: 12, ownerUserId: 8, displayName: 'plain', affiliateAlias: '' },
  { id: 13, ownerUserId: 8, displayName: 'plain-2', affiliateAlias: '' },
];

const groups = groupLinkhaitaoPayoutAccounts(accounts);
assert.deepEqual(
  groups.map((group) => ({
    alias: group.alias,
    ids: group.members.map((member) => member.id),
  })),
  [
    { alias: 'lh6', ids: [10, 20, 21] },
    { alias: 'lh6', ids: [11] },
    { alias: '', ids: [12] },
    { alias: '', ids: [13] },
  ],
);
assert.equal(linkhaitaoPayoutTitle(groups[0].members), 'beaconio / storyun');
assert.equal(linkhaitaoPayoutTitle([accounts[0], accounts[1]]), 'storyun');

const richer = pickRicherLinkhaitaoSnapshot([
  {
    channelAccountId: 21,
    paymentInProgressUsd: 0,
    availableToWithdrawUsd: 0,
    paidInWindowUsd: 368.15,
    paymentsJson: [{ paymentId: '8248964' }],
  },
  {
    channelAccountId: 20,
    paymentInProgressUsd: 335.43,
    availableToWithdrawUsd: 139.58,
    paidInWindowUsd: 368.15,
    paymentsJson: [{ paymentId: '8267595' }, { paymentId: '8248964' }],
  },
]);
assert.equal(richer?.channelAccountId, 20);

console.log('linkhaitao-payout-group.util.test.ts: ok');
