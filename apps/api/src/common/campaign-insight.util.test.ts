import {
  analyzeCampaignInsight,
  coefficientOfVariation,
  linearSlope,
  trendFromSlope,
} from './campaign-insight.util';

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

assert(Math.abs(linearSlope([1, 2, 3]) - 1) < 1e-9, 'slope should be 1');
assert(trendFromSlope(0.2, 1) === 'up', 'trend up');
assert(trendFromSlope(-0.2, 1) === 'down', 'trend down');
assert(coefficientOfVariation([10, 10, 10]) < 1e-9, 'cv zero');

const pause = analyzeCampaignInsight(
  [
    { date: '2026-03-01', impressions: 1000, clicks: 50, cost: 40, orderCount: 0, commission: 0, dailyBudget: 20, searchBudgetLostIs: 5 },
    { date: '2026-03-02', impressions: 1000, clicks: 50, cost: 40, orderCount: 0, commission: 0, dailyBudget: 20, searchBudgetLostIs: 5 },
    { date: '2026-03-03', impressions: 1000, clicks: 50, cost: 40, orderCount: 0, commission: 0, dailyBudget: 20, searchBudgetLostIs: 5 },
    { date: '2026-03-04', impressions: 1000, clicks: 50, cost: 40, orderCount: 0, commission: 0, dailyBudget: 20, searchBudgetLostIs: 5 },
    { date: '2026-03-05', impressions: 1000, clicks: 50, cost: 40, orderCount: 0, commission: 0, dailyBudget: 20, searchBudgetLostIs: 5 },
  ],
  { profile: 'balanced' },
);
assert(pause.action === 'pause', `expected pause got ${pause.action}`);
assert(pause.summary.roas === 0, 'roas 0');

const increase = analyzeCampaignInsight(
  [
    { date: '2026-03-01', impressions: 800, clicks: 80, cost: 20, orderCount: 4, commission: 80, dailyBudget: 20, searchBudgetLostIs: 30 },
    { date: '2026-03-02', impressions: 900, clicks: 90, cost: 22, orderCount: 5, commission: 100, dailyBudget: 20, searchBudgetLostIs: 28 },
    { date: '2026-03-03', impressions: 1000, clicks: 100, cost: 24, orderCount: 6, commission: 130, dailyBudget: 20, searchBudgetLostIs: 25 },
    { date: '2026-03-04', impressions: 1100, clicks: 110, cost: 26, orderCount: 7, commission: 150, dailyBudget: 20, searchBudgetLostIs: 22 },
    { date: '2026-03-05', impressions: 1200, clicks: 120, cost: 28, orderCount: 8, commission: 180, dailyBudget: 20, searchBudgetLostIs: 20 },
  ],
  { profile: 'balanced' },
);
assert(increase.action === 'increase_budget', `expected increase_budget got ${increase.action}`);
assert(increase.suggestedBudget != null && increase.suggestedBudget > 20, 'budget should rise');
assert(increase.summary.roas > 2, 'roas high');

const empty = analyzeCampaignInsight([], { profile: 'balanced' });
assert(empty.action === 'maintain', 'empty maintain');
assert(empty.summary.days === 0, '0 days');

console.log('campaign-insight.util.test.ts: ok');
