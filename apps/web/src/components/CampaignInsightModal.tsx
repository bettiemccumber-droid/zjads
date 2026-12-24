import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Modal, Select, Space, Table, Tag, Typography, message } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { api, type ApiResult } from '../api/client';

type InsightProfile = 'balanced' | 'aggressive' | 'conservative';

interface InsightSourceDaily {
  date: string;
  impressions?: number;
  clicks?: number;
  cost?: number;
  orderCount?: number;
  commission?: number;
  dailyBudget?: number;
  searchBudgetLostIs?: number;
  searchRankLostIs?: number;
  avgCpc?: number;
  maxCpc?: number;
}

interface InsightSourceRow {
  campaignName: string;
  dailyBudget?: number;
  daily?: InsightSourceDaily[];
}

interface CampaignInsightResult {
  action: string;
  actionLabel: string;
  confidence: 'low' | 'medium' | 'high';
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
    ctrPct: number;
    cpc: number;
    cvrPct: number;
    cpa: number;
    roas: number;
    lostIsBudgetPct: number;
    lostIsRankPct: number;
    lowSample: boolean;
    highVolatility: boolean;
    anomalyDates: string[];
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
    searchBudgetLostIs: number;
    searchRankLostIs: number;
  }>;
  report: string;
}

const PROFILE_OPTIONS = [
  { value: 'balanced' as const, label: '平衡版' },
  { value: 'aggressive' as const, label: '激进版' },
  { value: 'conservative' as const, label: '保守版' },
];

const ACTION_COLOR: Record<string, string> = {
  pause: 'error',
  maintain: 'success',
  increase_budget: 'processing',
  decrease_budget: 'warning',
  optimize: 'orange',
};

function money(n: number) {
  return `$${(n ?? 0).toFixed(2)}`;
}

interface Props {
  open: boolean;
  row: InsightSourceRow | null;
  onClose: () => void;
}

/**
 * 单系列多维分析弹窗。只调用只读计算接口，不改系列状态/预算。
 */
export default function CampaignInsightModal({ open, row, onClose }: Props) {
  const [profile, setProfile] = useState<InsightProfile>('balanced');
  const [loading, setLoading] = useState(false);
  const [insight, setInsight] = useState<CampaignInsightResult | null>(null);

  const runAnalyze = useCallback(async () => {
    if (!row) return;
    const days = (row.daily ?? []).map((d) => ({
      date: d.date,
      impressions: d.impressions ?? 0,
      clicks: d.clicks ?? 0,
      cost: d.cost ?? 0,
      orderCount: d.orderCount ?? 0,
      commission: d.commission ?? 0,
      dailyBudget: d.dailyBudget ?? row.dailyBudget ?? 0,
      searchBudgetLostIs: d.searchBudgetLostIs ?? 0,
      searchRankLostIs: d.searchRankLostIs ?? 0,
      avgCpc: d.avgCpc ?? 0,
      maxCpc: d.maxCpc ?? 0,
    }));
    setLoading(true);
    try {
      const { data } = await api.post<ApiResult<CampaignInsightResult>>('/reports/campaign-insight', {
        days,
        profile,
        fallbackBudget: row.dailyBudget ?? 0,
      });
      if (!data.success) {
        message.error(data.message || '分析失败');
        return;
      }
      setInsight(data.data);
    } catch (err) {
      const apiMessage = (err as { response?: { data?: { message?: string | string[] } } }).response
        ?.data?.message;
      message.error(Array.isArray(apiMessage) ? apiMessage.join('；') : apiMessage || '分析失败');
    } finally {
      setLoading(false);
    }
  }, [profile, row]);

  useEffect(() => {
    if (!open || !row) {
      setInsight(null);
      return;
    }
    void runAnalyze();
  }, [open, row, runAnalyze]);

  const confLabel =
    insight?.confidence === 'high' ? '高' : insight?.confidence === 'low' ? '低' : '中';

  return (
    <Modal
      title={row ? `广告分析 · ${row.campaignName}` : '广告分析'}
      open={open}
      onCancel={onClose}
      footer={null}
      width={960}
      destroyOnClose
      styles={{ body: { maxHeight: '75vh', overflowY: 'auto' } }}
    >
      {!row ? null : (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Space wrap>
            <Select
              value={profile}
              options={PROFILE_OPTIONS}
              style={{ width: 120 }}
              onChange={(v) => setProfile(v)}
            />
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void runAnalyze()}>
              重新分析
            </Button>
            <Typography.Text type="secondary">
              仅分析建议，不会自动改 Google 预算或状态
            </Typography.Text>
          </Space>

          {insight ? (
            <>
              <Alert
                type={
                  insight.action === 'pause'
                    ? 'error'
                    : insight.action === 'increase_budget'
                      ? 'info'
                      : insight.action === 'decrease_budget'
                        ? 'warning'
                        : 'success'
                }
                showIcon
                message={
                  <Space wrap>
                    <Tag color={ACTION_COLOR[insight.action] || 'default'}>{insight.actionLabel}</Tag>
                    <span>信心：{confLabel}</span>
                    {insight.suggestedBudget != null && insight.budgetChangePct != null ? (
                      <Typography.Text>
                        预算 {money(insight.currentBudget)} →{' '}
                        <strong>{money(insight.suggestedBudget)}</strong>（
                        {insight.budgetChangePct >= 0 ? '+' : ''}
                        {insight.budgetChangePct.toFixed(1)}%）
                      </Typography.Text>
                    ) : null}
                    {insight.summary.lowSample ? <Tag>低样本</Tag> : null}
                    {insight.summary.highVolatility ? <Tag color="orange">高波动</Tag> : null}
                  </Space>
                }
                description={
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                    {insight.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                }
              />

              <Table
                size="small"
                rowKey="date"
                pagination={false}
                scroll={{ x: 900 }}
                locale={{ emptyText: '区间内无投放数据' }}
                dataSource={insight.daily}
                columns={[
                  { title: '日期', dataIndex: 'date', width: 100 },
                  { title: '展示', dataIndex: 'impressions', width: 72 },
                  { title: '点击', dataIndex: 'clicks', width: 64 },
                  {
                    title: '花费',
                    dataIndex: 'cost',
                    width: 80,
                    render: (v: number) => money(v),
                  },
                  { title: '订单', dataIndex: 'orderCount', width: 56 },
                  {
                    title: '佣金',
                    dataIndex: 'commission',
                    width: 80,
                    render: (v: number) => money(v),
                  },
                  {
                    title: 'ROAS',
                    dataIndex: 'roas',
                    width: 64,
                    render: (v: number) => (v ?? 0).toFixed(2),
                  },
                  {
                    title: 'AvgCPC',
                    dataIndex: 'avgCpc',
                    width: 72,
                    render: (v: number) => money(v),
                  },
                  {
                    title: 'MaxCPC',
                    dataIndex: 'maxCpc',
                    width: 72,
                    render: (v: number) => money(v),
                  },
                  {
                    title: 'IS_Bgt',
                    dataIndex: 'searchBudgetLostIs',
                    width: 72,
                    render: (v: number) => `${(v ?? 0).toFixed(1)}%`,
                  },
                  {
                    title: 'IS_Rnk',
                    dataIndex: 'searchRankLostIs',
                    width: 72,
                    render: (v: number) => `${(v ?? 0).toFixed(1)}%`,
                  },
                ]}
              />

              <div>
                <Typography.Text strong>分析报告</Typography.Text>
                <pre
                  style={{
                    marginTop: 8,
                    padding: 12,
                    background: '#fafbfc',
                    border: '1px solid #eef1f5',
                    borderRadius: 8,
                    whiteSpace: 'pre-wrap',
                    fontSize: 13,
                    lineHeight: 1.55,
                  }}
                >
                  {insight.report || '暂无分析报告'}
                </pre>
              </div>

              {insight.tips.length ? (
                <div>
                  <Typography.Text strong>优化建议</Typography.Text>
                  <ul style={{ marginTop: 8 }}>
                    {insight.tips.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : (
            <Typography.Text type="secondary">
              {loading ? '分析中…' : '暂无分析结果，点击「重新分析」生成'}
            </Typography.Text>
          )}
        </Space>
      )}
    </Modal>
  );
}
