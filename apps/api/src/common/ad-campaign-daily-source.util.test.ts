import assert from 'assert';
import { preferGoogleAdsApiDailyRows } from './ad-campaign-daily-source.util';

const rows = preferGoogleAdsApiDailyRows([
  {
    date: new Date('2026-12-01T00:00:00.000Z'),
    customerId: '111-222-3333',
    source: 'sheet',
    cost: 10,
  },
  {
    date: new Date('2026-12-01T00:00:00.000Z'),
    customerId: '1112223333',
    source: 'google_ads_api',
    cost: 10,
  },
  {
    date: new Date('2026-12-01T00:00:00.000Z'),
    customerId: '222',
    source: 'sheet',
    cost: 5,
  },
]);

assert.strictEqual(rows.length, 2);
assert.ok(rows.some((r) => r.source === 'google_ads_api' && r.customerId === '1112223333'));
assert.ok(rows.some((r) => r.source === 'sheet' && r.customerId === '222'));
assert.ok(!rows.some((r) => r.source === 'sheet' && String(r.customerId).includes('-')));

console.log('ad-campaign-daily-source.util.test.ts: ok');
