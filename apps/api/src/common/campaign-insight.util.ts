/**
 * 广告系列多维分析（只读计算，不写库）。
 * ROAS = 佣金/花费；与列表里 profit-ROI=(佣金-花费)/花费 不同。
 */

export type InsightProfile = 'balanced' | 'aggressive' | 'conservative';

export type InsightAction = 'pause' | 'maintain' | 'increase_budget' | 'decrease_budget' | 'optimize';

export type InsightConfidence = 'low' | 'medium' | 'high';

export type TrendDirection = 'up' | 'down' | 'flat';

export interface CampaignInsightDayInput {
  date: string;
  impressions: number;
  clicks: number;
  cost: number;
  orderCount: number;
  commission: number;
  dailyBudget?: number;
  searchBudgetLostIs?: number;
  searchRankLostIs?: number;
  avgCpc?: number;
  maxCpc?: number;
}

export interface InsightThresholds {
  targetRoas: number;
  pauseRoas: number;
  maintainRoasMin: number;
  maintainRoasMax: number;
  increaseRoas: number;
  increaseLostIs: number;
  pauseLostIsMax: number;
  lowOrderSample: number;
  lowClickSample: number;
  highCvPct: number;
  anomalyRoasPct: number;
  lowCtrPct: number;
  lowCvrPct: number;
  cpaVsCommissionRatio: number;
  maxBudgetIncreasePct: number;
  maxBudgetDecreasePct: number;
}

export interface CampaignInsightResult {
  action: InsightAction;
  actionLabel: string;
  confidence: InsightConfidence;
  reasons: string[];
  tips: string[];
  suggestedBudget: number | null;
  budgetChangePct: number | null;
  currentBudget: number;
  profile: InsightProfile;
  summary: {
    days: number;
    impressions: number;
    clicks: number;
    cost: number;
    orderCount: number;
    commission: number;
    profit: number;
    profitMarginPct: number;
    ctrPct: number;
    cpc: number;
    cvrPct: number;
    cpa: number;
    roas: number;
    commissionPerOrder: number;
    budgetUtilization: number;
    lostIsBudgetPct: number;
    lostIsRankPct: number;
    lowSample: boolean;
    highVolatility: boolean;
    trends: {
      ctr: TrendDirection;
      cpc: TrendDirection;
      cvr: TrendDirection;
      roas: TrendDirection;
    };
    anomalyDates: string[];
    incremental: {
      potentialImpressions: number;
      incrementalImpressions: number;
      incrementalClicks: number;
      incrementalOrders: number;
      incrementalCommission: number;
      incrementalCost: number;
      incrementalRoas: number;
    } | null;
  };
  daily: Array<{
    date: string;
    impressions: number;
    clicks: number;
    cost: number;
    orderCount: number;
    commission: number;
    roi: number;
    roas: number;
    avgCpc: number;
    maxCpc: number;
    ctrPct: number;
    cvrPct: number;
    searchBudgetLostIs: number;
    searchRankLostIs: number;
  }>;
  report: string;
}

const PROFILE_THRESHOLDS: Record<InsightProfile, InsightThresholds> = {
  balanced: {
    targetRoas: 2,
    pauseRoas: 1,
    maintainRoasMin: 1,
    maintainRoasMax: 1.9,
    increaseRoas: 2,
    increaseLostIs: 15,
    pauseLostIsMax: 10,
    lowOrderSample: 5,
    lowClickSample: 100,
    highCvPct: 0.3,
    anomalyRoasPct: 0.4,
    lowCtrPct: 2,
    lowCvrPct: 1,
    cpaVsCommissionRatio: 0.5,
    maxBudgetIncreasePct: 0.5,
    maxBudgetDecreasePct: 0.4,
  },
  aggressive: {
    targetRoas: 1.5,
    pauseRoas: 0.8,
    maintainRoasMin: 0.8,
    maintainRoasMax: 1.5,
    increaseRoas: 1.5,
    increaseLostIs: 10,
    pauseLostIsMax: 12,
    lowOrderSample: 3,
    lowClickSample: 60,
    highCvPct: 0.35,
    anomalyRoasPct: 0.5,
    lowCtrPct: 1.5,
    lowCvrPct: 0.8,
    cpaVsCommissionRatio: 0.6,
    maxBudgetIncreasePct: 0.6,
    maxBudgetDecreasePct: 0.3,
  },
  conservative: {
    targetRoas: 2.5,
    pauseRoas: 1.2,
    maintainRoasMin: 1.2,
    maintainRoasMax: 2.4,
    increaseRoas: 2.5,
    increaseLostIs: 20,
    pauseLostIsMax: 8,
    lowOrderSample: 8,
    lowClickSample: 150,
    highCvPct: 0.25,
    anomalyRoasPct: 0.35,
    lowCtrPct: 2.5,
    lowCvrPct: 1.2,
    cpaVsCommissionRatio: 0.4,
    maxBudgetIncreasePct: 0.3,
    maxBudgetDecreasePct: 0.5,
  },
};

const ACTION_LABEL: Record<InsightAction, string> = {
  pause: '建议暂停',
  maintain: '维持现状',
  increase_budget: '建议加预算',
  decrease_budget: '建议减预算',
  optimize: '建议先优化',
};

function safeDiv(n: number, d: number): number {
  return d > 0 ? n / d : 0;
}

function round(n: number, digits = 4): number {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

function pct(n: number): number {
  return round(n * 100, 2);
}

/** 线性斜率；不足 2 点返回 0 */
export function linearSlope(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i += 1) {
    sumX += i;
    sumY += values[i];
    sumXY += i * values[i];
    sumXX += i * i;
  }
  const den = n * sumXX - sumX * sumX;
  if (Math.abs(den) < 1e-12) return 0;
  return (n * sumXY - sumX * sumY) / den;
}

export function trendFromSlope(slope: number, meanAbs: number): TrendDirection {
  const scale = Math.max(meanAbs, 1e-6);
  const rel = slope / scale;
  if (rel > 0.05) return 'up';
  if (rel < -0.05) return 'down';
  return 'flat';
}

export function coefficientOfVariation(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (Math.abs(mean) < 1e-9) return 0;
  const variance =
    values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / Math.abs(mean);
}

function trendLabel(t: TrendDirection): string {
  if (t === 'up') return '上升';
  if (t === 'down') return '下降';
  return '稳定';
}

function normalizeLostIs(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  // 库内约定 0–100；若误传 0–1 则放大
  if (raw <= 1) return raw * 100;
  return Math.min(raw, 100);
}

export function resolveInsightThresholds(
  profile: InsightProfile = 'balanced',
  overrides?: Partial<InsightThresholds>,
): InsightThresholds {
  return { ...PROFILE_THRESHOLDS[profile], ...overrides };
}

/**
 * 对单系列按日数据做多维分析，输出可执行建议（加/减预算幅度、暂停、优化等）。
 */
export function analyzeCampaignInsight(
  daysInput: CampaignInsightDayInput[],
  options?: {
    profile?: InsightProfile;
    thresholds?: Partial<InsightThresholds>;
    fallbackBudget?: number;
  },
): CampaignInsightResult {
  const profile = options?.profile ?? 'balanced';
  const th = resolveInsightThresholds(profile, options?.thresholds);

  const days = [...daysInput]
    .filter((d) => d?.date)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      date: d.date,
      impressions: Math.max(0, Number(d.impressions) || 0),
      clicks: Math.max(0, Number(d.clicks) || 0),
      cost: Math.max(0, Number(d.cost) || 0),
      orderCount: Math.max(0, Number(d.orderCount) || 0),
      commission: Math.max(0, Number(d.commission) || 0),
      dailyBudget: Math.max(0, Number(d.dailyBudget) || 0),
      searchBudgetLostIs: normalizeLostIs(Number(d.searchBudgetLostIs) || 0),
      searchRankLostIs: normalizeLostIs(Number(d.searchRankLostIs) || 0),
      avgCpc: Math.max(0, Number(d.avgCpc) || 0),
      maxCpc: Math.max(0, Number(d.maxCpc) || 0),
    }));

  const impressions = days.reduce((s, d) => s + d.impressions, 0);
  const clicks = days.reduce((s, d) => s + d.clicks, 0);
  const cost = days.reduce((s, d) => s + d.cost, 0);
  const orderCount = days.reduce((s, d) => s + d.orderCount, 0);
  const commission = days.reduce((s, d) => s + d.commission, 0);
  const profit = commission - cost;
  const profitMarginPct = pct(safeDiv(profit, commission));
  const ctrPct = pct(safeDiv(clicks, impressions));
  const cpc = safeDiv(cost, clicks);
  const cvrPct = pct(safeDiv(orderCount, clicks));
  const cpa = safeDiv(cost, orderCount);
  const roas = safeDiv(commission, cost);
  const commissionPerOrder = safeDiv(commission, orderCount);

  const budgetCandidates = days.map((d) => d.dailyBudget).filter((b) => b > 0);
  const currentBudget =
    budgetCandidates.length > 0
      ? Math.max(...budgetCandidates)
      : Math.max(0, Number(options?.fallbackBudget) || 0);
  const avgDailyCost = days.length > 0 ? cost / days.length : 0;
  const budgetUtilization = safeDiv(avgDailyCost, currentBudget);

  const lostIsBudgetPct = weightedAvg(
    days.map((d) => d.searchBudgetLostIs),
    days.map((d) => d.impressions),
  );
  const lostIsRankPct = weightedAvg(
    days.map((d) => d.searchRankLostIs),
    days.map((d) => d.impressions),
  );

  const dailyMetrics = days.map((d) => {
    const dayRoas = safeDiv(d.commission, d.cost);
    const dayRoi = d.cost > 0 ? (d.commission - d.cost) / d.cost : 0;
    const dayCpc = d.clicks > 0 ? d.cost / d.clicks : d.avgCpc;
    return {
      date: d.date,
      impressions: d.impressions,
      clicks: d.clicks,
      cost: round(d.cost, 4),
      orderCount: d.orderCount,
      commission: round(d.commission, 4),
      roi: round(dayRoi, 4),
      roas: round(dayRoas, 4),
      avgCpc: round(dayCpc, 4),
      maxCpc: round(d.maxCpc, 4),
      ctrPct: pct(safeDiv(d.clicks, d.impressions)),
      cvrPct: pct(safeDiv(d.orderCount, d.clicks)),
      searchBudgetLostIs: round(d.searchBudgetLostIs, 2),
      searchRankLostIs: round(d.searchRankLostIs, 2),
    };
  });

  const spendDays = dailyMetrics.filter((d) => d.cost > 0 || d.clicks > 0);
  const roasSeries = spendDays.map((d) => d.roas);
  const ctrSeries = spendDays.map((d) => d.ctrPct);
  const cpcSeries = spendDays.map((d) => d.avgCpc);
  const cvrSeries = spendDays.map((d) => d.cvrPct);

  const trends = {
    ctr: trendFromSlope(linearSlope(ctrSeries), meanAbs(ctrSeries)),
    cpc: trendFromSlope(linearSlope(cpcSeries), meanAbs(cpcSeries)),
    cvr: trendFromSlope(linearSlope(cvrSeries), meanAbs(cvrSeries)),
    roas: trendFromSlope(linearSlope(roasSeries), meanAbs(roasSeries)),
  };

  const lowSample =
    orderCount < th.lowOrderSample || clicks < th.lowClickSample;
  const highVolatility = coefficientOfVariation(roasSeries) > th.highCvPct;

  const meanRoas = roasSeries.length
    ? roasSeries.reduce((a, b) => a + b, 0) / roasSeries.length
    : 0;
  const anomalyDates = spendDays
    .filter((d) => meanRoas > 0 && Math.abs(d.roas - meanRoas) / meanRoas > th.anomalyRoasPct)
    .map((d) => d.date);

  let incremental: CampaignInsightResult['summary']['incremental'] = null;
  if (lostIsBudgetPct > 0 && lostIsBudgetPct < 100 && impressions > 0) {
    const potentialImpressions = impressions / (1 - lostIsBudgetPct / 100);
    const incrementalImpressions = Math.max(0, potentialImpressions - impressions);
    const incrementalClicks = incrementalImpressions * (ctrPct / 100);
    const incrementalOrders = incrementalClicks * (cvrPct / 100);
    const incrementalCommission = incrementalOrders * commissionPerOrder;
    const incrementalCost = incrementalClicks * cpc;
    const incrementalRoas = safeDiv(incrementalCommission, incrementalCost);
    incremental = {
      potentialImpressions: round(potentialImpressions, 0),
      incrementalImpressions: round(incrementalImpressions, 0),
      incrementalClicks: round(incrementalClicks, 1),
      incrementalOrders: round(incrementalOrders, 2),
      incrementalCommission: round(incrementalCommission, 2),
      incrementalCost: round(incrementalCost, 2),
      incrementalRoas: round(incrementalRoas, 2),
    };
  }

  const decision = decideAction({
    th,
    roas,
    cvrPct,
    cpa,
    cpc,
    commissionPerOrder,
    ctrPct,
    lostIsBudgetPct,
    lostIsRankPct,
    lowSample,
    highVolatility,
    trends,
    currentBudget,
    incrementalRoas: incremental?.incrementalRoas ?? 0,
    hasSpend: cost > 0,
    hasOrders: orderCount > 0,
    clicks,
  });

  const summary: CampaignInsightResult['summary'] = {
    days: days.length,
    impressions,
    clicks,
    cost: round(cost, 4),
    orderCount,
    commission: round(commission, 4),
    profit: round(profit, 4),
    profitMarginPct,
    ctrPct,
    cpc: round(cpc, 4),
    cvrPct,
    cpa: round(cpa, 4),
    roas: round(roas, 4),
    commissionPerOrder: round(commissionPerOrder, 4),
    budgetUtilization: round(budgetUtilization, 4),
    lostIsBudgetPct: round(lostIsBudgetPct, 2),
    lostIsRankPct: round(lostIsRankPct, 2),
    lowSample,
    highVolatility,
    trends,
    anomalyDates,
    incremental,
  };

  const report = buildReport({
    action: decision.action,
    actionLabel: ACTION_LABEL[decision.action],
    confidence: decision.confidence,
    reasons: decision.reasons,
    tips: decision.tips,
    suggestedBudget: decision.suggestedBudget,
    budgetChangePct: decision.budgetChangePct,
    currentBudget,
    summary,
  });

  return {
    action: decision.action,
    actionLabel: ACTION_LABEL[decision.action],
    confidence: decision.confidence,
    reasons: decision.reasons,
    tips: decision.tips,
    suggestedBudget: decision.suggestedBudget,
    budgetChangePct: decision.budgetChangePct,
    currentBudget: round(currentBudget, 2),
    profile,
    summary,
    daily: dailyMetrics,
    report,
  };
}

function weightedAvg(values: number[], weights: number[]): number {
  let sum = 0;
  let w = 0;
  for (let i = 0; i < values.length; i += 1) {
    const weight = Math.max(0, weights[i] || 0);
    sum += values[i] * weight;
    w += weight;
  }
  return w > 0 ? sum / w : 0;
}

function meanAbs(values: number[]): number {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + Math.abs(b), 0) / values.length;
}

function decideAction(input: {
  th: InsightThresholds;
  roas: number;
  cvrPct: number;
  cpa: number;
  cpc: number;
  commissionPerOrder: number;
  ctrPct: number;
  lostIsBudgetPct: number;
  lostIsRankPct: number;
  lowSample: boolean;
  highVolatility: boolean;
  trends: CampaignInsightResult['summary']['trends'];
  currentBudget: number;
  incrementalRoas: number;
  hasSpend: boolean;
  hasOrders: boolean;
  clicks: number;
}): {
  action: InsightAction;
  confidence: InsightConfidence;
  reasons: string[];
  tips: string[];
  suggestedBudget: number | null;
  budgetChangePct: number | null;
} {
  const {
    th,
    roas,
    cvrPct,
    cpa,
    cpc,
    commissionPerOrder,
    ctrPct,
    lostIsBudgetPct,
    lostIsRankPct,
    lowSample,
    highVolatility,
    trends,
    currentBudget,
    incrementalRoas,
    hasSpend,
    hasOrders,
    clicks,
  } = input;

  const reasons: string[] = [];
  const tips: string[] = [];
  let action: InsightAction = 'maintain';
  let suggestedBudget: number | null = null;
  let budgetChangePct: number | null = null;

  if (!hasSpend && !hasOrders) {
    return {
      action: 'maintain',
      confidence: 'low',
      reasons: ['区间内无花费与订单，暂无法评估投放效率。'],
      tips: ['确认 Sheet/API 日报已导入，或扩大分析日期范围。'],
      suggestedBudget: null,
      budgetChangePct: null,
    };
  }

  const budgetCapped = lostIsBudgetPct >= th.increaseLostIs;
  const notBudgetLimited = lostIsBudgetPct < th.pauseLostIsMax;

  // 1) 暂停
  const pauseByRoasTrend =
    roas < th.pauseRoas && trends.roas === 'down' && notBudgetLimited && hasSpend;
  const pauseByCpa =
    hasOrders &&
    commissionPerOrder > 0 &&
    cpa > commissionPerOrder * th.cpaVsCommissionRatio &&
    cvrPct < th.lowCvrPct;
  // 点击已够、仍零订单：可判暂停（不因「订单样本不足」挡掉）
  const pauseNoOrders = hasSpend && !hasOrders && clicks >= th.lowClickSample;

  if (pauseByRoasTrend || pauseByCpa || pauseNoOrders) {
    action = 'pause';
    if (pauseNoOrders) reasons.push('有广告花费但无订单，继续投放可能持续亏损。');
    if (pauseByRoasTrend) {
      reasons.push(
        `ROAS ${roas.toFixed(2)} 低于 ${th.pauseRoas}，且 ROAS 趋势下降，预算丢失展示份额 ${lostIsBudgetPct.toFixed(1)}%（未明显受限）。`,
      );
    }
    if (pauseByCpa) {
      reasons.push(
        `CPA $${cpa.toFixed(2)} 高于单笔佣金 $${commissionPerOrder.toFixed(2)} 的 ${Math.round(th.cpaVsCommissionRatio * 100)}%，且 CVR ${cvrPct.toFixed(2)}% 偏低。`,
      );
    }
  }
  // 2) 加预算
  else if (
    budgetCapped &&
    roas >= th.increaseRoas &&
    (trends.roas === 'up' || trends.roas === 'flat') &&
    (incrementalRoas <= 0 || incrementalRoas >= th.targetRoas) &&
    !lowSample
  ) {
    action = 'increase_budget';
    const bump = Math.min((lostIsBudgetPct / 100) * 0.5, th.maxBudgetIncreasePct);
    budgetChangePct = round(bump * 100, 1);
    if (currentBudget > 0) {
      suggestedBudget = round(currentBudget * (1 + bump), 2);
    }
    reasons.push(
      `Lost IS(预算) ${lostIsBudgetPct.toFixed(1)}% ≥ ${th.increaseLostIs}%，ROAS ${roas.toFixed(2)} ≥ ${th.increaseRoas}，趋势${trendLabel(trends.roas)}，存在预算受限导致的机会损失。`,
    );
    if (incrementalRoas > 0) {
      reasons.push(`粗估增量 ROAS 约 ${incrementalRoas.toFixed(2)}（目标 ${th.targetRoas}）。`);
    }
  }
  // 3) 高 LostIS 但 ROAS 差 → 先优化
  else if (budgetCapped && roas < th.pauseRoas) {
    action = 'optimize';
    reasons.push(
      `预算丢失展示份额高（${lostIsBudgetPct.toFixed(1)}%），但 ROAS ${roas.toFixed(2)} 仍低于 ${th.pauseRoas}，先优化再考虑加预算。`,
    );
  }
  // 4) 减预算：盈利偏弱或趋势下滑，但未到暂停
  else if (
    hasSpend &&
    !lowSample &&
    roas >= th.pauseRoas &&
    roas < th.increaseRoas &&
    (trends.roas === 'down' || (cpa > 0 && commissionPerOrder > 0 && cpa > commissionPerOrder * 0.35))
  ) {
    action = 'decrease_budget';
    const severity = Math.min(
      th.maxBudgetDecreasePct,
      Math.max(0.15, (th.increaseRoas - roas) / Math.max(th.increaseRoas, 0.1) * 0.5),
    );
    budgetChangePct = -round(severity * 100, 1);
    if (currentBudget > 0) {
      suggestedBudget = round(currentBudget * (1 - severity), 2);
    }
    reasons.push(
      `ROAS ${roas.toFixed(2)} 未达加预算门槛（${th.increaseRoas}），且 ${trends.roas === 'down' ? 'ROAS 趋势下降' : 'CPA 相对单笔佣金偏高'}，建议收缩预算控制风险。`,
    );
  }
  // 5) 维持 / 低样本观察
  else if (
    lowSample ||
    (roas >= th.maintainRoasMin && roas <= th.maintainRoasMax) ||
    (roas >= th.pauseRoas && trends.roas !== 'down')
  ) {
    action = 'maintain';
    if (lowSample) {
      reasons.push('样本不足（订单或点击偏少），建议继续收集数据后再决策。');
    } else {
      reasons.push(
        `ROAS ${roas.toFixed(2)} 处于观察区间，趋势${trendLabel(trends.roas)}，维持现状并持续监测。`,
      );
    }
  } else if (roas < th.pauseRoas) {
    action = 'optimize';
    reasons.push(`ROAS ${roas.toFixed(2)} 偏低，但未同时满足「下降趋势 + 非预算受限」的暂停条件，建议先优化。`);
  } else {
    action = 'maintain';
    reasons.push(`综合 ROAS ${roas.toFixed(2)} 与趋势${trendLabel(trends.roas)}，建议维持并观察。`);
  }

  if (ctrPct > 0 && ctrPct < th.lowCtrPct) {
    tips.push(`CTR ${ctrPct.toFixed(2)}% < ${th.lowCtrPct}%：优化创意/关键词相关性（AB 文案、长尾词）。`);
  }
  if (cvrPct > 0 && cvrPct < th.lowCvrPct && action !== 'pause') {
    tips.push(`CVR ${cvrPct.toFixed(2)}% 偏低：检查着陆页与匹配意图，必要时收紧匹配或加否词。`);
  }
  if (cpc > 0 && cvrPct < th.lowCvrPct && hasSpend) {
    tips.push('CPC 相对转化偏低效率：可考虑调整出价、否词或匹配类型。');
  }
  if (lostIsRankPct >= th.increaseLostIs) {
    tips.push(`Lost IS(排名) ${lostIsRankPct.toFixed(1)}% 较高：提质量分/出价竞争力，而非只加预算。`);
  }
  if (highVolatility) {
    tips.push('ROAS 波动较大：检查设备/地域/时段，必要时分拆系列或调排期。');
  }

  tips.push('可基于搜索词报告加否词；提升质量分以降 CPC；优化着陆页提 CVR。');

  let confidence: InsightConfidence = 'medium';
  if (lowSample || highVolatility) confidence = 'low';
  else if (
    (action === 'increase_budget' || action === 'pause') &&
    !highVolatility &&
    !lowSample
  ) {
    confidence = 'high';
  }
  if (confidence === 'low' && action !== 'pause') {
    tips.unshift('信心较低：建议以「继续监测」为主，避免大幅调预算。');
  }

  return {
    action,
    confidence,
    reasons,
    tips: [...new Set(tips)],
    suggestedBudget,
    budgetChangePct,
  };
}

function buildReport(input: {
  action: InsightAction;
  actionLabel: string;
  confidence: InsightConfidence;
  reasons: string[];
  tips: string[];
  suggestedBudget: number | null;
  budgetChangePct: number | null;
  currentBudget: number;
  summary: CampaignInsightResult['summary'];
}): string {
  const s = input.summary;
  const confLabel = input.confidence === 'high' ? '高' : input.confidence === 'low' ? '低' : '中';
  const lines: string[] = [];
  lines.push(`【结论】${input.actionLabel}（信心：${confLabel}）`);
  if (input.suggestedBudget != null && input.budgetChangePct != null) {
    const dir = input.budgetChangePct >= 0 ? '上调' : '下调';
    lines.push(
      `【预算】当前日预算 $${input.currentBudget.toFixed(2)} → 建议 $${input.suggestedBudget.toFixed(2)}（${dir} ${Math.abs(input.budgetChangePct).toFixed(1)}%）`,
    );
  } else if (input.currentBudget > 0) {
    lines.push(`【预算】当前日预算 $${input.currentBudget.toFixed(2)}（本次不建议改预算）`);
  }
  lines.push('');
  lines.push('【核心指标】');
  lines.push(
    `区间 ${s.days} 天｜花费 $${s.cost.toFixed(2)}｜佣金 $${s.commission.toFixed(2)}｜利润 $${s.profit.toFixed(2)}｜ROAS ${s.roas.toFixed(2)}`,
  );
  lines.push(
    `展示 ${s.impressions}｜点击 ${s.clicks}｜订单 ${s.orderCount}｜CTR ${s.ctrPct.toFixed(2)}%｜CPC $${s.cpc.toFixed(2)}｜CVR ${s.cvrPct.toFixed(2)}%｜CPA $${s.cpa.toFixed(2)}`,
  );
  lines.push(
    `预算触顶度 ${(s.budgetUtilization * 100).toFixed(0)}%｜LostIS 预算 ${s.lostIsBudgetPct.toFixed(1)}%｜LostIS 排名 ${s.lostIsRankPct.toFixed(1)}%`,
  );
  lines.push(
    `趋势：CTR ${trendLabel(s.trends.ctr)} / CPC ${trendLabel(s.trends.cpc)} / CVR ${trendLabel(s.trends.cvr)} / ROAS ${trendLabel(s.trends.roas)}`,
  );
  if (s.lowSample) lines.push('标记：低样本');
  if (s.highVolatility) lines.push('标记：高波动');
  if (s.anomalyDates.length) {
    lines.push(`异常日（ROAS 偏离均值>40%）：${s.anomalyDates.join('、')}`);
  }
  lines.push('');
  lines.push('【依据】');
  for (const r of input.reasons) lines.push(`- ${r}`);
  if (input.tips.length) {
    lines.push('');
    lines.push('【优化建议】');
    for (const t of input.tips) lines.push(`- ${t}`);
  }
  lines.push('');
  lines.push(
    '【局限】未含设备/地域/搜索词/质量分；佣金未区分退款与转化窗口延迟；外部促销/竞争未纳入。',
  );
  return lines.join('\n');
}
