import assert from 'assert';
import { parseCampaignDailyMetrics } from './google-ads.client';

const rows = parseCampaignDailyMetrics(
  [
    {
      campaign: { id: '111', name: '596-pm1-Demo-US-0101-71017', status: 'ENABLED' },
      campaignBudget: { amountMicros: '50000000' },
      segments: { date: '2026-03-15' },
      metrics: {
        impressions: '10',
        clicks: '2',
        costMicros: '1234567',
        averageCpc: '617283',
      },
      customer: { id: '9876543210', currencyCode: 'USD' },
    },
  ],
  '000',
);

assert.strictEqual(rows.length, 1);
assert.strictEqual(rows[0].date, '2026-03-15');
assert.strictEqual(rows[0].customerId, '9876543210');
assert.strictEqual(rows[0].campaignId, '111');
assert.strictEqual(rows[0].campaignName, '596-pm1-Demo-US-0101-71017');
assert.strictEqual(rows[0].campaignStatus, 'ENABLED');
assert.strictEqual(rows[0].currency, 'USD');
assert.strictEqual(rows[0].impressions, 10);
assert.strictEqual(rows[0].clicks, 2);
assert.strictEqual(rows[0].cost, 1.2346);
assert.strictEqual(rows[0].campaignBudget, 50);
assert.strictEqual(rows[0].avgCpc, 0.6173);

assert.deepStrictEqual(
  parseCampaignDailyMetrics([
    { campaign: { id: '1' }, segments: { date: 'bad' }, metrics: {} },
    { campaign: {}, segments: { date: '2026-03-01' }, metrics: {} },
  ]),
  [],
);

console.log('google-ads-campaign-daily.test.ts: ok');
