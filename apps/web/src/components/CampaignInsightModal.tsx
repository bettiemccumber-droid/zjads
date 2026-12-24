import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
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

export interface InsightSourceRow {
  campaignName: string;
  campaignId?: string;
  customerId?: string;
  linkedCustomerIds?: string[];
  dailyBudget?: number;
  campaignStatus?: string;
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
    cost: number;
    commission: number;
    profit: number;
    roas: number;
    ctrPct: number;
    cpc: number;
    cvrPct: number;
    lostIsBudgetPct: number;
    lowSample: boolean;
    highVolatility: boolean;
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
  operationHeadline: string;
  decisionMarkdown: string;
  aiUsed: boolean;
  analyzedAt: string;
}

const PROFILE_OPTIONS = [
  { value: 'balanced' as const, label: '平衡版' },
  { value: 'aggressive' as const, label: '激进版' },
  { value: 'conservative' as const, label: '保守版' },
];

function money(n: number) {
  return `$${(n ?? 0).toFixed(2)}`;
}

function formatAnalyzedAt(iso: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 把简短决策 Markdown 渲成可读块（不引额外依赖） */
function DecisionBlock({ markdown }: { markdown: string }) {
  const lines = markdown.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (
    <div className="campaign-insight-decision">
      {lines.map((line, idx) => {
        if (line.startsWith('## ')) {
          return (
            <Typography.Title key={idx} level={5} style={{ margin: '0 0 8px' }}>
              {line.replace(/^##\s*/, '')}
            </Typography.Title>
          );
        }
        if (line.startsWith('> ')) {
          return (
            <Typography.Paragraph key={idx} type="secondary" style={{ marginBottom: 0 }}>
              {line.replace(/^>\s*/, '')}
            </Typography.Paragraph>
          );
        }
        if (line.startsWith('- ')) {
          const raw = line.replace(/^-\s*/, '');
          const m = raw.match(/\*\*(.+?)\*\*[：:]\s*(.*)/);
          if (m) {
            return (
              <div key={idx} style={{ marginBottom: 4 }}>
                <Typography.Text type="secondary">{m[1]}：</Typography.Text>{' '}
                <Typography.Text>{m[2]}</Typography.Text>
              </div>
            );
          }
          return (
            <div key={idx} style={{ marginBottom: 4 }}>
              {raw}
            </div>
          );
        }
        return (
          <div key={idx} style={{ marginBottom: 4 }}>
            {line}
          </div>
        );
      })}
    </div>
  );
}

interface Props {
  open: boolean;
  row: InsightSourceRow | null;
  onClose: () => void;
  /** 可写时显示「一键执行」；执行改预算/暂停 */
  canExecute?: boolean;
  executing?: boolean;
  onExecute?: (insight: CampaignInsightResult) => Promise<void> | void;
}

/**
 * 对齐参考图：上半按日表，下半操作建议 + AI 短决策 + 重新分析 / 一键执行。
 */
export default function CampaignInsightModal({
  open,
  row,
  onClose,
  canExecute = false,
  executing = false,
  onExecute,
}: Props) {
  const [profile, setProfile] = useState<InsightProfile>('balanced');
  const [loading, setLoading] = useState(false);
  const [insight, setInsight] = useState<CampaignInsightResult | null>(null);

  const dateRange = useMemo(() => {
    const dates = (row?.daily ?? []).map((d) => d.date).filter(Boolean).sort();
    if (!dates.length) return '';
    return `${dates[0]} ~ ${dates[dates.length - 1]}`;
  }, [row]);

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
        useAi: true,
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

  const executable =
    canExecute &&
    insight &&
    (insight.action === 'increase_budget' ||
      insight.action === 'decrease_budget' ||
      insight.action === 'pause');

  return (
    <Modal
      title={
        <Space direction="vertical" size={0}>
          <span>广告分析{row ? ` — ${row.campaignName}` : ''}</span>
          {dateRange ? (
            <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
              {dateRange}
            </Typography.Text>
          ) : null}
        </Space>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={920}
      destroyOnClose
      styles={{ body: { paddingTop: 12 } }}
    >
      {!row ? null : (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Table
            size="small"
            rowKey="date"
            pagination={false}
            scroll={{ x: 860 }}
            locale={{ emptyText: '区间内无投放数据' }}
            dataSource={insight?.daily ?? []}
            loading={loading && !insight}
            columns={[
              { title: '日期', dataIndex: 'date', width: 100 },
              { title: '展示', dataIndex: 'impressions', width: 64 },
              { title: '点击', dataIndex: 'clicks', width: 56 },
              {
                title: '花费',
                dataIndex: 'cost',
                width: 72,
                render: (v: number) => money(v),
              },
              { title: '订单', dataIndex: 'orderCount', width: 48 },
              {
                title: '佣金',
                dataIndex: 'commission',
                width: 72,
                render: (v: number) => money(v),
              },
              {
                title: 'ROI',
                dataIndex: 'roi',
                width: 56,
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
                width: 64,
                render: (v: number) => `${(v ?? 0).toFixed(0)}%`,
              },
              {
                title: 'IS_Rnk',
                dataIndex: 'searchRankLostIs',
                width: 64,
                render: (v: number) => `${(v ?? 0).toFixed(0)}%`,
              },
            ]}
          />

          <div
            style={{
              border: '1px solid #f0f0f0',
              borderRadius: 8,
              padding: 16,
              background: '#fafafa',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                marginBottom: 12,
              }}
            >
              <Space wrap>
                <Typography.Text strong>操作建议</Typography.Text>
                {insight ? (
                  <Tag color="orange" style={{ fontSize: 14, padding: '2px 10px' }}>
                    {insight.operationHeadline || insight.actionLabel}
                  </Tag>
                ) : (
                  <Typography.Text type="secondary">分析中…</Typography.Text>
                )}
                {insight?.aiUsed ? <Tag color="blue">AI</Tag> : insight ? <Tag>规则</Tag> : null}
                {insight?.analyzedAt ? (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    更新于 {formatAnalyzedAt(insight.analyzedAt)}
                  </Typography.Text>
                ) : null}
              </Space>

              <Space wrap>
                <Select
                  value={profile}
                  options={PROFILE_OPTIONS}
                  style={{ width: 110 }}
                  onChange={(v) => setProfile(v)}
                />
                <Button
                  icon={<ReloadOutlined />}
                  loading={loading}
                  onClick={() => void runAnalyze()}
                >
                  重新分析
                </Button>
                <Button
                  type="primary"
                  icon={<ThunderboltOutlined />}
                  disabled={!executable}
                  loading={executing}
                  onClick={() => {
                    if (!insight || !onExecute) return;
                    void onExecute(insight);
                  }}
                >
                  一键执行
                </Button>
              </Space>
            </div>

            {insight ? (
              <DecisionBlock markdown={insight.decisionMarkdown || ''} />
            ) : (
              <Typography.Text type="secondary">
                {loading
                  ? 'AI 正在结合规则信号与投放数据进行分析…'
                  : '暂无分析结果，点击「重新分析」生成'}
              </Typography.Text>
            )}

            {!canExecute ? (
              <Typography.Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
                当前账号无法一键改预算；可按建议在表格中手动调整。
              </Typography.Text>
            ) : null}
          </div>
        </Space>
      )}
    </Modal>
  );
}
