import assert from 'node:assert/strict';
import {
  cookieScope,
  cookieScopeMatches,
  isRewardooPortalOpen,
  parseRewardooPortalPayload,
  parseRewardooPortalSiteOptions,
  pickRewardooPortalSite,
  rewardooPortalSiteFromRedirect,
  rewardooPreferredSiteSlug,
  rewardooRedirectUrl,
  rewardooWithdrawListUrl,
} from './rewardoo-portal';

/**
 * 对照 storyunfolded Payment 页：在途 9267262 $267.83，已付 8247455 $78.79。
 * 可提现是 0。没有提现单号的行不能进在途。
 */
function runTests() {
  const parsed = parseRewardooPortalPayload({
    withdraws: [
      {
        id: 9267262,
        created_date: '2026-12-05',
        updated_date: 'to be paid',
        atype: 0,
        amount: '267.83',
        accountcard: '6217866200018537558',
      },
      {
        id: 8247455,
        created_date: '2026-10-15',
        updated_date: '2026-10-21',
        atype: 0,
        amount: '78.79',
      },
      {
        id: '',
        created_date: '2026-12-02',
        updated_date: 'to be paid',
        amount: '282.45',
      },
    ],
    user: { balance: '0.00' },
    pendingWithdrawAmount: '267.83',
    totalPaidAmount: '78.79',
    count: 2,
  });

  assert.equal(parsed.lines.length, 2);
  const open = parsed.lines.find((line) => line.paymentId === '9267262');
  assert.ok(open);
  assert.equal(open.requestDate, '2026-12-05');
  assert.equal(open.paidDate, null);
  assert.equal(open.amountUsd, 267.83);
  assert.equal(open.status, 'to be paid');
  assert.equal(open.type, 'Bank Wire');
  assert.equal(isRewardooPortalOpen(open), true);

  const paid = parsed.lines.find((line) => line.paymentId === '8247455');
  assert.ok(paid);
  assert.equal(paid.requestDate, '2026-10-15');
  assert.equal(paid.paidDate, '2026-10-21');
  assert.equal(paid.amountUsd, 78.79);
  assert.equal(paid.status, 'paid');
  assert.equal(isRewardooPortalOpen(paid), false);

  assert.equal(parsed.cards.availableToWithdrawUsd, 0);
  assert.equal(parsed.cards.paymentInProgressUsd, 267.83);
  assert.equal(parsed.cards.totalCommissionPaidUsd, 78.79);
  assert.equal(
    parsed.lines.some((line) => line.amountUsd === 282.45),
    false,
  );

  assert.equal(
    rewardooPortalSiteFromRedirect('https://www.rewardoo.com/storyunfolded/creator/payment/list'),
    'storyunfolded',
  );
  assert.equal(rewardooPortalSiteFromRedirect('/storyunfolded/creator/index'), 'storyunfolded');
  assert.equal(rewardooPortalSiteFromRedirect('https://www.rewardoo.com/'), null);

  const sites = parseRewardooPortalSiteOptions(`
    <a href="https://www.rewardoo.com/storyunfolded-8058113">storyunfolded-8058113 (RW0805113)</a>
    <a href="https://www.rewardoo.com/storyfolded">storyfolded (RW00012546)</a>
    <a href="https://www.rewardoo.com/storyunfolded">storyunfolded (RW00012545)</a>
  `);
  assert.deepEqual(
    sites.map((item) => item.slug),
    ['storyunfolded-8058113', 'storyfolded', 'storyunfolded'],
  );
  assert.equal(pickRewardooPortalSite(sites, 'storyunfolded'), 'storyunfolded');
  assert.equal(pickRewardooPortalSite(sites, 'storyfolded'), 'storyfolded');
  assert.equal(pickRewardooPortalSite(sites, 'antoskaidet'), null);
  assert.equal(
    pickRewardooPortalSite([{ slug: 'antoskaidet', label: 'antoskaidet' }], 'other'),
    'antoskaidet',
  );
  assert.equal(rewardooPreferredSiteSlug('storyunfolded'), 'storyunfolded');
  assert.equal(rewardooPreferredSiteSlug('leijing870@gmail.com'), null);
  assert.equal(
    rewardooWithdrawListUrl('storyunfolded'),
    'https://www.rewardoo.com/storyunfolded/creator/payments/get_withdraw_list',
  );
  assert.equal(rewardooRedirectUrl('/site/choose'), 'https://account.rewardoo.com/site/choose');
  assert.equal(
    rewardooRedirectUrl('https://www.rewardoo.com/storyunfolded/creator/payment/list'),
    'https://www.rewardoo.com/storyunfolded/creator/payment/list',
  );
  const named = parseRewardooPortalSiteOptions({
    data: [{ site_name: 'storyunfolded', url: 'https://www.rewardoo.com/storyunfolded' }],
  });
  assert.equal(pickRewardooPortalSite(named, 'storyunfolded'), 'storyunfolded');
  assert.equal(
    cookieScope(
      'https://account.rewardoo.com/api',
      'monarch-admin-token=abc; Domain=.rewardoo.com; Path=/',
    ),
    '.rewardoo.com',
  );
  assert.equal(
    cookieScope('https://account.rewardoo.com/api', '__Host-st=abc; Path=/; Secure'),
    'account.rewardoo.com',
  );
  assert.equal(cookieScopeMatches('www.rewardoo.com', '.rewardoo.com'), true);
  assert.equal(cookieScopeMatches('www.rewardoo.com', 'account.rewardoo.com'), false);

  console.log('rewardoo-portal.test.ts: ok');
}

runTests();
