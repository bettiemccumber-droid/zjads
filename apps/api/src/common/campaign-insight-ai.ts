import {
  type CampaignInsightResult,
  type InsightAction,
  type InsightProfile,
} from './campaign-insight.util';
import { completeModelGoChat, modelGoConfig } from '../ads-automation/modelgo.client';

const PROFILE_LABEL: Record<InsightProfile, string> = {
  balanced: '平衡版',
  aggressive: '激进版',
  conservative: '保守版',
};

const ACTION_LABEL: Record<InsightAction, string> = {
  pause: '建议暂停',
  maintain: '维持现状',
  increase_budget: '建议加预算',
  decrease_budget: '建议减预算',
  optimize: '建议先优化',
};

/**
 * 规则结论的短标题（无 AI 时也用这个）。
 */
export function buildOperationHeadline(insight: CampaignInsightResult): string {
  const { action, suggestedBudget, currentBudget } = insight;
  if (action === 'increase_budget' && suggestedBudget != null) {
    return `提高预算至 $${suggestedBudget.toFixed(2)}`;
  }
  if (action === 'decrease_budget' && suggestedBudget != null) {
    return `降低预算至 $${suggestedBudget.toFixed(2)}`;
  }
  if (action === 'pause') return '建议暂停系列';
  if (action === 'optimize') return '建议先优化再调预算';
  if (action === 'maintain') {
    if (currentBudget > 0) return `维持预算 $${currentBudget.toFixed(2)}`;
    return '维持现状';
  }
  return insight.actionLabel;
}

/**
 * 无 AI 时的短决策 Markdown（对齐参考图结构）。
 */
export function buildDecisionMarkdown(insight: CampaignInsightResult): string {
  const profile = PROFILE_LABEL[insight.profile] ?? insight.profile;
  const target =
    insight.suggestedBudget != null
      ? `$${insight.suggestedBudget.toFixed(2)}`
      : insight.action === 'pause'
        ? '暂停'
        : '维持';
  const lines = [
    '## 决策结果',
    '',
    `- **策略**：${profile}`,
    `- **最终决策**：${shortDecisionWord(insight.action)}`,
    `- **目标值**：${target}`,
  ];
  if (insight.reasons[0]) {
    lines.push('', `> ${insight.reasons[0]}`);
  }
  return lines.join('\n');
}

function shortDecisionWord(action: InsightAction): string {
  if (action === 'increase_budget') return '加预算';
  if (action === 'decrease_budget') return '减预算';
  if (action === 'pause') return '暂停';
  if (action === 'optimize') return '先优化';
  return '维持';
}

export type CampaignInsightAiPayload = CampaignInsightResult & {
  operationHeadline: string;
  decisionMarkdown: string;
  aiUsed: boolean;
  analyzedAt: string;
};

type AiDecisionJson = {
  action?: string;
  suggestedBudget?: number | null;
  headline?: string;
  decision?: string;
  targetLabel?: string;
  reason?: string;
};

/**
 * AI 综合「规则引擎信号 + 广告日数据」独立给出建议。
 * 规则结果仅作参考输入，不是最终答案；AI 失败时回退规则结论。
 */
export async function enrichCampaignInsightWithAi(
  insight: CampaignInsightResult,
): Promise<CampaignInsightAiPayload> {
  const fallbackHeadline = buildOperationHeadline(insight);
  const fallbackMd = buildDecisionMarkdown(insight);
  const analyzedAt = new Date().toISOString();

  if (!modelGoConfig().enabled) {
    return {
      ...insight,
      operationHeadline: fallbackHeadline,
      decisionMarkdown: fallbackMd,
      aiUsed: false,
      analyzedAt,
    };
  }

  const s = insight.summary;
  const system = `你是资深 Google Ads / 联盟投放分析师。
你会收到两块输入：
1) 广告投放数据（按日 + 汇总指标）
2) 规则引擎的参考信号（阈值命中、趋势、样本、粗算预算建议）——仅供参考，不要照抄。

请你自己综合分析后给出最终操作建议。

必须只输出一段 JSON（不要 Markdown 围栏、不要其它文字），字段：
{
  "action": "pause|maintain|increase_budget|decrease_budget|optimize",
  "suggestedBudget": 数字或 null,
  "headline": "操作建议短句，如 降低预算至 $4.90",
  "decision": "加预算|减预算|暂停|维持|先优化",
  "targetLabel": "$4.90 或 暂停 或 维持",
  "reason": "不超过40字的一句依据"
}

约束：
- 策略口吻跟随 profile（平衡/激进/保守）。
- 改预算时 suggestedBudget 必须是正数美元，且相对当前预算加减幅度一般不超过 50%。
- 低样本/高波动时偏向 maintain 或 optimize，勿大幅加预算。
- 有花费、点击够、长期零订单可 pause。
- LostIS(预算)高且 ROAS 好才倾向加预算；ROAS 差却 LostIS 高则先 optimize。
- 不要输出长报告。`;

  const user = JSON.stringify(
    {
      profile: PROFILE_LABEL[insight.profile],
      currentBudget: insight.currentBudget,
      adSummary: {
        days: s.days,
        impressions: s.impressions,
        clicks: s.clicks,
        cost: s.cost,
        orderCount: s.orderCount,
        commission: s.commission,
        profit: s.profit,
        roas: s.roas,
        ctrPct: s.ctrPct,
        cpc: s.cpc,
        cvrPct: s.cvrPct,
        cpa: s.cpa,
        commissionPerOrder: s.commissionPerOrder,
        budgetUtilization: s.budgetUtilization,
        lostIsBudgetPct: s.lostIsBudgetPct,
        lostIsRankPct: s.lostIsRankPct,
        lowSample: s.lowSample,
        highVolatility: s.highVolatility,
        trends: s.trends,
        anomalyDates: s.anomalyDates,
        incremental: s.incremental,
      },
      daily: insight.daily.map((d) => ({
        date: d.date,
        impressions: d.impressions,
        clicks: d.clicks,
        cost: d.cost,
        orders: d.orderCount,
        commission: d.commission,
        roas: d.roas,
        avgCpc: d.avgCpc,
        isBgt: d.searchBudgetLostIs,
        isRnk: d.searchRankLostIs,
      })),
      ruleEngineReference: {
        action: insight.action,
        actionLabel: insight.actionLabel,
        suggestedBudget: insight.suggestedBudget,
        budgetChangePct: insight.budgetChangePct,
        confidence: insight.confidence,
        reasons: insight.reasons,
        tips: insight.tips.slice(0, 3),
        note: '仅供参考，请基于广告数据独立判断',
      },
    },
    null,
    0,
  );

  try {
    const text = await completeModelGoChat(
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      { maxTokens: 400, timeoutMs: 60000 },
    );
    const parsed = parseAiDecisionJson(text);
    if (!parsed) {
      return {
        ...insight,
        operationHeadline: fallbackHeadline,
        decisionMarkdown: fallbackMd,
        aiUsed: false,
        analyzedAt,
      };
    }

    const merged = applyAiDecision(insight, parsed);
    return {
      ...merged,
      operationHeadline: merged.operationHeadline,
      decisionMarkdown: merged.decisionMarkdown,
      aiUsed: true,
      analyzedAt,
    };
  } catch {
    return {
      ...insight,
      operationHeadline: fallbackHeadline,
      decisionMarkdown: fallbackMd,
      aiUsed: false,
      analyzedAt,
    };
  }
}

function parseAiDecisionJson(raw: string): AiDecisionJson | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as AiDecisionJson;
  } catch {
    return null;
  }
}

function normalizeAction(raw: string | undefined): InsightAction | null {
  if (!raw) return null;
  const t = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (t === 'pause' || /暂停/.test(raw)) return 'pause';
  if (t === 'increase_budget' || /加预算|提高预算|上调/.test(raw)) return 'increase_budget';
  if (t === 'decrease_budget' || /减预算|降低预算|下调/.test(raw)) return 'decrease_budget';
  if (t === 'optimize' || /优化/.test(raw)) return 'optimize';
  if (t === 'maintain' || /维持/.test(raw)) return 'maintain';
  return null;
}

function applyAiDecision(
  base: CampaignInsightResult,
  ai: AiDecisionJson,
): CampaignInsightResult & { operationHeadline: string; decisionMarkdown: string } {
  const action = normalizeAction(ai.action) ?? normalizeAction(ai.decision) ?? base.action;
  let suggestedBudget =
    ai.suggestedBudget != null && Number.isFinite(Number(ai.suggestedBudget))
      ? Number(ai.suggestedBudget)
      : null;

  if (
    suggestedBudget == null &&
    ai.targetLabel &&
    /\$\s*([\d.]+)/.test(ai.targetLabel)
  ) {
    suggestedBudget = Number(ai.targetLabel.match(/\$\s*([\d.]+)/)?.[1]);
  }

  if (action === 'pause' || action === 'optimize' || action === 'maintain') {
    if (action !== 'maintain') suggestedBudget = null;
  }

  if (suggestedBudget != null) {
    if (suggestedBudget <= 0) suggestedBudget = null;
    else if (base.currentBudget > 0) {
      const maxUp = base.currentBudget * 1.5;
      const minDown = base.currentBudget * 0.5;
      suggestedBudget = Math.min(maxUp, Math.max(minDown, suggestedBudget));
      suggestedBudget = Math.round(suggestedBudget * 100) / 100;
    }
  }

  const budgetChangePct =
    suggestedBudget != null && base.currentBudget > 0
      ? Math.round(((suggestedBudget - base.currentBudget) / base.currentBudget) * 1000) / 10
      : null;

  const reason = (ai.reason || base.reasons[0] || '').trim().slice(0, 80);
  const merged: CampaignInsightResult = {
    ...base,
    action,
    actionLabel: ACTION_LABEL[action],
    suggestedBudget:
      action === 'increase_budget' || action === 'decrease_budget'
        ? suggestedBudget
        : action === 'maintain'
          ? base.currentBudget || null
          : null,
    budgetChangePct:
      action === 'increase_budget' || action === 'decrease_budget' ? budgetChangePct : null,
    reasons: reason ? [reason, ...base.reasons.filter((r) => r !== reason).slice(0, 2)] : base.reasons,
    confidence: base.summary.lowSample || base.summary.highVolatility ? 'low' : base.confidence,
  };

  const profile = PROFILE_LABEL[merged.profile];
  const targetLabel =
    ai.targetLabel?.trim() ||
    (merged.suggestedBudget != null
      ? `$${merged.suggestedBudget.toFixed(2)}`
      : action === 'pause'
        ? '暂停'
        : '维持');
  const decisionWord = ai.decision?.trim() || shortDecisionWord(action);
  const headline =
    ai.headline?.trim() ||
    buildOperationHeadline(merged);

  const decisionMarkdown = [
    '## 决策结果',
    '',
    `- **策略**：${profile}`,
    `- **最终决策**：${decisionWord}`,
    `- **目标值**：${targetLabel}`,
    reason ? `\n> ${reason}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ...merged,
    operationHeadline: headline,
    decisionMarkdown,
  };
}
