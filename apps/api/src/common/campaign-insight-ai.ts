import {
  type CampaignInsightResult,
  type InsightProfile,
} from './campaign-insight.util';
import { completeModelGoChat, modelGoConfig } from '../ads-automation/modelgo.client';

const PROFILE_LABEL: Record<InsightProfile, string> = {
  balanced: '平衡版',
  aggressive: '激进版',
  conservative: '保守版',
};

/**
 * 规则结论的短标题（无 AI 时也用这个）。
 */
export function buildOperationHeadline(insight: CampaignInsightResult): string {
  const { action, suggestedBudget, currentBudget, budgetChangePct } = insight;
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
  if (budgetChangePct != null && suggestedBudget != null) {
    return `调整预算至 $${suggestedBudget.toFixed(2)}`;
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
    `- **最终决策**：${insight.actionLabel}`,
    `- **目标值**：${target}`,
  ];
  if (insight.reasons[0]) {
    lines.push('', `> ${insight.reasons[0]}`);
  }
  return lines.join('\n');
}

export type CampaignInsightAiPayload = CampaignInsightResult & {
  operationHeadline: string;
  decisionMarkdown: string;
  aiUsed: boolean;
  analyzedAt: string;
};

/**
 * 用规则引擎结果作依据，调 GemAI 写成短决策文案。
 * 无密钥或失败时回退模板，不影响主流程。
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
  const system = `你是 Google Ads 投放顾问。根据给定的规则引擎结论与指标，输出极短中文决策，供运营一眼看懂。
要求：
1) 只输出 Markdown，不要其它解释。
2) 格式必须如下（可微调措辞，但保留这三个字段）：
## 决策结果

- **策略**：…
- **最终决策**：…
- **目标值**：…

3) 最终决策用短词：加预算 / 减预算 / 暂停 / 维持 / 先优化。
4) 目标值：改预算写美元金额如 $4.90；暂停写「暂停」；维持写当前预算或「维持」。
5) 最多再加一行引用说明（以 > 开头），不超过 40 字。
6) 不要写长报告、不要列表堆指标。`;

  const user = JSON.stringify(
    {
      profile: PROFILE_LABEL[insight.profile],
      ruleAction: insight.actionLabel,
      suggestedBudget: insight.suggestedBudget,
      currentBudget: insight.currentBudget,
      budgetChangePct: insight.budgetChangePct,
      confidence: insight.confidence,
      reason: insight.reasons[0] ?? '',
      metrics: {
        days: s.days,
        cost: s.cost,
        commission: s.commission,
        profit: s.profit,
        roas: s.roas,
        ctrPct: s.ctrPct,
        cpc: s.cpc,
        cvrPct: s.cvrPct,
        cpa: s.cpa,
        lostIsBudgetPct: s.lostIsBudgetPct,
        lostIsRankPct: s.lostIsRankPct,
        lowSample: s.lowSample,
        highVolatility: s.highVolatility,
        roasTrend: s.trends.roas,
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
      { maxTokens: 280, timeoutMs: 45000 },
    );
    const decisionMarkdown = text.trim() || fallbackMd;
    const operationHeadline =
      extractHeadlineFromMarkdown(decisionMarkdown, insight) || fallbackHeadline;
    return {
      ...insight,
      operationHeadline,
      decisionMarkdown,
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

function extractHeadlineFromMarkdown(
  md: string,
  insight: CampaignInsightResult,
): string | null {
  const decision = md.match(/\*\*最终决策\*\*[：:]\s*(.+)/)?.[1]?.trim();
  const target = md.match(/\*\*目标值\*\*[：:]\s*(.+)/)?.[1]?.trim();
  if (!decision) return null;
  if (target && /\$\s*[\d.]+/.test(target)) {
    const money = target.match(/\$\s*([\d.]+)/)?.[1];
    if (money) {
      if (/减|降低|下调/.test(decision)) return `降低预算至 $${Number(money).toFixed(2)}`;
      if (/加|提高|上调|增/.test(decision)) return `提高预算至 $${Number(money).toFixed(2)}`;
      return `调整预算至 $${Number(money).toFixed(2)}`;
    }
  }
  if (/暂停/.test(decision)) return '建议暂停系列';
  if (/优化/.test(decision)) return '建议先优化再调预算';
  if (/维持/.test(decision)) {
    return insight.currentBudget > 0
      ? `维持预算 $${insight.currentBudget.toFixed(2)}`
      : '维持现状';
  }
  return decision;
}
