import { useCallback, useEffect, useMemo, useState, type Key } from 'react';
import { Button, Empty, Input, message, Pagination, Select, Spin, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { FileExcelOutlined } from '@ant-design/icons';
import { api, type ApiResult } from '../../api/client';
import {
  exportMerchantAnalysisExcel,
  type MerchantAnalysisDailyExportRow,
} from '../../utils/exportExcel';
import './AdminMerchantAnalysis.css';

interface CampaignRow {
  userId: number;
  username: string;
  campaignId: string;
  campaignName: string;
  affiliateAlias: string;
  campaignStatus: string;
  isOnline: boolean;
  activeDays: number;
  dailyBudget: number;
  impressions: number;
  clicks: number;
  cost: number;
  orderCount: number;
  commission: number;
  rejectedCommission: number;
  rejectionRate: number;
  affiliateClicks: number;
  cr: number;
  epc: number;
  cpc: number;
  roi: number;
}

interface CampaignDailyRow {
  date: string;
  campaignId: string;
  campaignName: string;
  affiliateAlias: string;
  merchantId: string;
  dailyBudget: number;
  impressions: number;
  clicks: number;
  cost: number;
  orderCount: number;
  commission: number;
  rejectedCommission?: number;
  affiliateClicks: number;
  epc: number;
  avgCpc: number;
  roi: number;
}

interface MerchantItem {
  rank: number;
  merchantId: string;
  totalBudget: number;
  totalCost: number;
  totalCommission: number;
  totalRejectedCommission: number;
  totalOrders: number;
  campaignCount: number;
  onlineCampaignCount: number;
  isOnline: boolean;
  maxActiveDays: number;
  rejectionRate: number;
  roi: number;
  campaigns: CampaignRow[];
}

interface MerchantAnalysisData {
  total: number;
  page: number;
  pageSize: number;
  items: MerchantItem[];
}

interface AdminMerchantAnalysisProps {
  /** 父级点击「查询」后提交的日期区间 */
  startDate: string;
  endDate: string;
}

/** ROI 颜色：正绿负红 */
function roiColor(v: number): string {
  if (v >= 1) return '#16a34a';
  if (v >= 0) return '#ca8a04';
  return '#dc2626';
}

function money(v: number): string {
  return `$${v.toFixed(2)}`;
}

/** 拒付率分级：0 淡、有拒付即提示、≥10 警告、≥25 危险 */
function rejectionTone(rate: number): 'ok' | 'mild' | 'warn' | 'danger' {
  if (rate >= 25) return 'danger';
  if (rate >= 10) return 'warn';
  if (rate > 0) return 'mild';
  return 'ok';
}

function rejectionRateText(rate: number) {
  const tone = rejectionTone(rate);
  return (
    <span className={`ma-rejection ma-rejection--${tone}`}>
      {Number(rate).toFixed(1)}%
    </span>
  );
}

function onlineTag(online: boolean) {
  return (
    <span className={`ma-status ${online ? 'is-on' : 'is-off'}`}>
      {online ? '在线' : '已暂停'}
    </span>
  );
}

function campaignRowKey(r: CampaignRow) {
  return `${r.userId}|${r.campaignName}|${r.affiliateAlias}`;
}

function formatDayLabel(dateStr: string) {
  const parts = dateStr.split('-');
  if (parts.length >= 3) return `${parts[1]}-${parts[2]}`;
  return dateStr;
}

function matchCampaignDaily(row: CampaignRow, d: CampaignDailyRow) {
  return (
    d.campaignName.trim().toLowerCase() === row.campaignName.trim().toLowerCase() &&
    (d.affiliateAlias || '').toLowerCase() === (row.affiliateAlias || '').toLowerCase()
  );
}

const dailyColumns: ColumnsType<CampaignDailyRow> = [
  {
    title: '日期',
    dataIndex: 'date',
    width: 72,
    align: 'center',
    render: (d: string) => <span className="ma-day">{formatDayLabel(d)}</span>,
  },
  {
    title: '预算',
    dataIndex: 'dailyBudget',
    width: 72,
    align: 'right',
    render: (v: number) => money(v),
  },
  {
    title: '展示',
    dataIndex: 'impressions',
    width: 72,
    align: 'right',
    render: (v: number) => v.toLocaleString(),
  },
  {
    title: '点击',
    dataIndex: 'clicks',
    width: 64,
    align: 'right',
    render: (v: number) => v.toLocaleString(),
  },
  {
    title: '广告费',
    dataIndex: 'cost',
    width: 88,
    align: 'right',
    render: (v: number) => money(v),
  },
  {
    title: '订单',
    dataIndex: 'orderCount',
    width: 56,
    align: 'right',
  },
  {
    title: '佣金',
    dataIndex: 'commission',
    width: 88,
    align: 'right',
    render: (v: number) => money(v),
  },
  {
    title: '拒付',
    dataIndex: 'rejectedCommission',
    width: 80,
    align: 'right',
    render: (v: number | undefined) => {
      const n = Number(v ?? 0);
      return n > 0 ? (
        <span className="ma-daily-reject">{money(n)}</span>
      ) : (
        <span className="ma-daily-muted">{money(0)}</span>
      );
    },
  },
  {
    title: '拒付率',
    width: 80,
    align: 'center',
    render: (_, r) => {
      const rejected = Number(r.rejectedCommission ?? 0);
      const rate = r.commission > 0 ? (rejected / r.commission) * 100 : 0;
      return rejectionRateText(rate);
    },
  },
  {
    title: 'ROI',
    dataIndex: 'roi',
    width: 64,
    align: 'right',
    render: (v: number) => (
      <span style={{ color: roiColor(v), fontWeight: 600 }}>{Number(v).toFixed(2)}</span>
    ),
  },
];

/** 按展示顺序判断是否换人，并打上同人浅底 band */
function campaignRowClassName(rows: CampaignRow[], index: number) {
  const record = rows[index];
  if (!record) return 'ma-campaign-row';
  const prev = index > 0 ? rows[index - 1] : null;
  const userChanged = !prev || prev.userId !== record.userId;
  let userOrd = 0;
  for (let i = 0; i <= index; i++) {
    if (i === 0 || rows[i].userId !== rows[i - 1].userId) userOrd += 1;
  }
  return `ma-campaign-row${userChanged ? ' ma-user-start' : ''} ma-user-band-${userOrd % 2}`;
}

/**
 * 系列表不提供列头排序：列排序会按 ROI 等打散「同一人」，人和广告就分不清。
 * 顺序由接口保证：用户名 → ROI。
 */
function buildCampaignColumns(rows: CampaignRow[]) {
  return [
  {
    title: '用户',
    dataIndex: 'username',
    width: 88,
    render: (name: string, _r: CampaignRow, index: number) => {
      const prev = index > 0 ? rows[index - 1] : null;
      const isStart = !prev || prev.userId !== rows[index]?.userId;
      return (
        <span className={`ma-user-name ${isStart ? 'is-start' : 'is-cont'}`}>
          {name || '—'}
        </span>
      );
    },
  },
  {
    title: '广告系列',
    dataIndex: 'campaignName',
    ellipsis: true,
    render: (name: string, r: CampaignRow) => (
      <span className="ma-campaign-name" title={name}>
        {name || r.campaignId}
        {r.affiliateAlias ? (
          <span className="ma-campaign-alias">{r.affiliateAlias}</span>
        ) : null}
      </span>
    ),
  },
  {
    title: '状态',
    dataIndex: 'isOnline',
    width: 80,
    align: 'center' as const,
    render: (online: boolean) => onlineTag(online),
  },
  {
    title: '投放天数',
    dataIndex: 'activeDays',
    width: 88,
    align: 'right' as const,
    render: (v: number) => `${v || 0}天`,
  },
  {
    title: '预算',
    dataIndex: 'dailyBudget',
    width: 72,
    align: 'right' as const,
    render: (v: number) => money(v),
  },
  {
    title: '展示',
    dataIndex: 'impressions',
    width: 72,
    align: 'right' as const,
    render: (v: number) => v.toLocaleString(),
  },
  {
    title: '点击',
    dataIndex: 'clicks',
    width: 72,
    align: 'right' as const,
    render: (v: number) => v.toLocaleString(),
  },
  {
    title: '广告费',
    dataIndex: 'cost',
    width: 88,
    align: 'right' as const,
    render: (v: number) => money(v),
  },
  {
    title: '订单',
    dataIndex: 'orderCount',
    width: 64,
    align: 'right' as const,
  },
  {
    title: '佣金',
    dataIndex: 'commission',
    width: 88,
    align: 'right' as const,
    render: (v: number) => money(v),
  },
  {
    title: '拒付率',
    dataIndex: 'rejectionRate',
    width: 88,
    align: 'center' as const,
    className: 'ma-col-rejection',
    render: (v: number) => rejectionRateText(v),
  },
  {
    title: 'CR',
    dataIndex: 'cr',
    width: 64,
    align: 'right' as const,
    render: (v: number) => `${v.toFixed(2)}%`,
  },
  {
    title: 'EPC',
    dataIndex: 'epc',
    width: 72,
    align: 'right' as const,
    render: (v: number) => money(v),
  },
  {
    title: 'CPC',
    dataIndex: 'cpc',
    width: 72,
    align: 'right' as const,
    render: (v: number) => money(v),
  },
  {
    title: 'ROI',
    dataIndex: 'roi',
    width: 64,
    align: 'right' as const,
    render: (v: number) => <span style={{ color: roiColor(v), fontWeight: 600 }}>{v.toFixed(2)}</span>,
  },
  ];
}

/**
 * 管理员全公司商家分析：按商家 ID 聚合，展示各员工广告系列明细
 */
export default function AdminMerchantAnalysis({
  startDate,
  endDate,
}: AdminMerchantAnalysisProps) {
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sortBy, setSortBy] = useState<'roi' | 'commission'>('roi');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [data, setData] = useState<MerchantAnalysisData | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);
  const [dailyByUser, setDailyByUser] = useState<Record<number, CampaignDailyRow[]>>({});
  const [dailyLoadingUsers, setDailyLoadingUsers] = useState<Record<number, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data: res } = await api.get<ApiResult<MerchantAnalysisData>>('/admin/merchant-analysis', {
        params: { startDate, endDate, search, page, pageSize, sortBy },
      });
      if (res.success) setData(res.data);
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, search, page, pageSize, sortBy]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setPage(1);
  }, [search, startDate, endDate, sortBy]);

  useEffect(() => {
    setDailyByUser({});
    setDailyLoadingUsers({});
    setExpandedKeys([]);
  }, [startDate, endDate]);

  const ensureUserDaily = useCallback(
    async (userId: number) => {
      if (dailyByUser[userId] || dailyLoadingUsers[userId]) return;
      setDailyLoadingUsers((prev) => ({ ...prev, [userId]: true }));
      try {
        const { data: res } = await api.get<ApiResult<{ rows: CampaignDailyRow[] }>>(
          '/reports/campaign-daily',
          {
            params: {
              userId,
              startDate,
              endDate,
              statusMode: 'all',
            },
          },
        );
        if (res.success) {
          setDailyByUser((prev) => ({ ...prev, [userId]: res.data.rows ?? [] }));
        }
      } catch {
        message.error('按天投放明细加载失败');
      } finally {
        setDailyLoadingUsers((prev) => ({ ...prev, [userId]: false }));
      }
    },
    [dailyByUser, dailyLoadingUsers, startDate, endDate],
  );

  const dailyForRow = useCallback(
    (row: CampaignRow) => {
      const rows = dailyByUser[row.userId] ?? [];
      return rows
        .filter((d) => matchCampaignDaily(row, d))
        .sort((a, b) => b.date.localeCompare(a.date));
    },
    [dailyByUser],
  );

  const onExpandChange = useCallback(
    (keys: readonly Key[]) => {
      const next = keys.map(String);
      setExpandedKeys(next);
      for (const key of next) {
        const userId = Number(String(key).split('|')[0]);
        if (Number.isFinite(userId)) void ensureUserDaily(userId);
      }
    },
    [ensureUserDaily],
  );

  const expandable = useMemo(
    () => ({
      expandedRowKeys: expandedKeys,
      onExpandedRowsChange: onExpandChange,
      expandRowByClick: false,
      expandedRowRender: (row: CampaignRow) => {
        const loadingDaily = !!dailyLoadingUsers[row.userId] && !dailyByUser[row.userId];
        const days = dailyForRow(row);
        if (loadingDaily) {
          return (
            <div className="ma-daily-panel">
              <Spin size="small" tip="加载每日投放…" />
            </div>
          );
        }
        if (!days.length) {
          return (
            <div className="ma-daily-panel">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该区间没有这天投放明细" />
            </div>
          );
        }
        return (
          <div className="ma-daily-panel">
            <div className="ma-daily-panel__title">
              {row.username} · {row.campaignName || row.campaignId} · {startDate} ~ {endDate}（
              {days.length} 天）
            </div>
            <Table
              rowKey={(d) => `${d.date}|${d.campaignId}`}
              dataSource={days}
              columns={dailyColumns}
              pagination={false}
              size="small"
              scroll={{ x: 780 }}
            />
          </div>
        );
      },
    }),
    [
      expandedKeys,
      onExpandChange,
      dailyLoadingUsers,
      dailyByUser,
      dailyForRow,
      startDate,
      endDate,
    ],
  );

  const handleSearch = () => {
    setSearch(searchInput.trim());
    setPage(1);
  };

  /** 导出：商家汇总 + 同商家聚合 + 每日广告明细 */
  const handleExport = async () => {
    setExporting(true);
    try {
      const { data: res } = await api.get<ApiResult<MerchantAnalysisData>>('/admin/merchant-analysis', {
        params: { startDate, endDate, search, all: '1', sortBy },
      });
      if (!res.success || !res.data.items.length) {
        message.warning('暂无数据可导出');
        return;
      }

      const items = res.data.items;
      const userIds = [
        ...new Set(
          items.flatMap((m) => m.campaigns.map((c) => c.userId).filter((id) => Number.isFinite(id))),
        ),
      ] as number[];

      const dailyByUserId = new Map<number, CampaignDailyRow[]>();
      await Promise.all(
        userIds.map(async (userId) => {
          try {
            const { data: dailyRes } = await api.get<ApiResult<{ rows: CampaignDailyRow[] }>>(
              '/reports/campaign-daily',
              { params: { userId, startDate, endDate, statusMode: 'all' } },
            );
            if (dailyRes.success) {
              dailyByUserId.set(userId, dailyRes.data.rows ?? []);
            }
          } catch {
            // 单个员工失败不阻断整份导出
          }
        }),
      );

      const dailyExportRows: MerchantAnalysisDailyExportRow[] = [];
      for (const m of items) {
        for (const c of m.campaigns) {
          const rows = dailyByUserId.get(c.userId) ?? [];
          const matched = rows.filter(
            (d) =>
              d.campaignName.trim().toLowerCase() === c.campaignName.trim().toLowerCase() &&
              (d.affiliateAlias || '').toLowerCase() === (c.affiliateAlias || '').toLowerCase() &&
              (!(d.merchantId || '').trim() ||
                (d.merchantId || '').trim() === m.merchantId ||
                (d.merchantId || '').trim() === '—'),
          );
          for (const d of matched) {
            dailyExportRows.push({
              merchantId: m.merchantId,
              username: c.username,
              affiliateAlias: c.affiliateAlias,
              campaignName: c.campaignName || c.campaignId,
              campaignId: c.campaignId,
              date: d.date,
              dailyBudget: d.dailyBudget,
              impressions: d.impressions,
              clicks: d.clicks,
              cost: d.cost,
              orderCount: d.orderCount,
              commission: d.commission,
              rejectedCommission: d.rejectedCommission,
              roi: d.roi,
            });
          }
        }
      }

      await exportMerchantAnalysisExcel(items, startDate, endDate, dailyExportRows);
      const campaignCount = items.reduce((s, m) => s + m.campaigns.length, 0);
      message.success(
        `已导出三表：商家 ${items.length} · 系列 ${campaignCount} · 每日 ${dailyExportRows.length} 行`,
      );
    } catch {
      message.error('导出失败，请稍后重试');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div>
      <div className="merchant-analysis-toolbar">
        <Input.Search
          allowClear
          placeholder="搜索商家ID、用户名或广告系列..."
          style={{ width: 320 }}
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          onSearch={handleSearch}
        />
        {data && (
          <span style={{ color: '#64748b', fontSize: 13 }}>
            共 {data.total} 个商家，显示第 {(data.page - 1) * data.pageSize + 1} –{' '}
            {Math.min(data.page * data.pageSize, data.total)} 条 · 点系列左侧展开看每日投放
          </span>
        )}
        <Select
          value={sortBy}
          style={{ width: 140 }}
          options={[
            { value: 'roi', label: '按 ROI 排序' },
            { value: 'commission', label: '按佣金排序' },
          ]}
          onChange={(v) => {
            setSortBy(v as 'roi' | 'commission');
            setPage(1);
          }}
        />
        <Select
          value={pageSize}
          style={{ width: 120, marginLeft: 'auto' }}
          options={[
            { value: 10, label: '10 条/页' },
            { value: 20, label: '20 条/页' },
            { value: 50, label: '50 条/页' },
          ]}
          onChange={(v) => {
            setPageSize(v);
            setPage(1);
          }}
        />
        <Button
          type="primary"
          className="merchant-export-btn"
          icon={<FileExcelOutlined />}
          loading={exporting}
          onClick={() => void handleExport()}
        >
          导出三表Excel
        </Button>
      </div>

      <Spin spinning={loading}>
        {!loading && data?.items.length === 0 && (
          <div className="merchant-analysis-empty">当前筛选条件下暂无商家数据</div>
        )}

        {data?.items.map((m) => (
          <div key={m.merchantId} className="merchant-analysis-card">
            <div className="merchant-analysis-card-header">
              <div className="merchant-analysis-card-title">
                <span className="ma-rank">#{m.rank}</span>
                <span className="ma-mid">商家ID {m.merchantId}</span>
                <span className={`ma-live ${m.isOnline ? 'is-on' : 'is-off'}`}>
                  <i />
                  {m.isOnline
                    ? `在线 ${m.onlineCampaignCount}/${m.campaignCount}`
                    : `已停 ${m.campaignCount}`}
                </span>
              </div>
              <div className="merchant-analysis-card-metrics">
                <span>
                  <em>最长投放</em>
                  <strong>{m.maxActiveDays}天</strong>
                </span>
                <span>
                  <em>预算</em>
                  <strong>{money(m.totalBudget)}</strong>
                </span>
                <span>
                  <em>广告费</em>
                  <strong>{money(m.totalCost)}</strong>
                </span>
                <span>
                  <em>佣金</em>
                  <strong>{money(m.totalCommission)}</strong>
                </span>
                <span className={`ma-metric-rejection ma-metric-rejection--${rejectionTone(m.rejectionRate)}`}>
                  <em>拒付率</em>
                  <strong>{m.rejectionRate.toFixed(1)}%</strong>
                </span>
                <span>
                  <em>ROI</em>
                  <strong style={{ color: roiColor(m.roi) }}>{m.roi.toFixed(2)}</strong>
                </span>
              </div>
            </div>
            <div className="merchant-analysis-card-body">
              <Table
                rowKey={campaignRowKey}
                dataSource={m.campaigns}
                columns={buildCampaignColumns(m.campaigns)}
                pagination={false}
                size="small"
                scroll={{ x: 1340 }}
                expandable={expandable}
                rowClassName={(_record, index) => campaignRowClassName(m.campaigns, index)}
              />
            </div>
          </div>
        ))}

        {data && data.total > 0 && (
          <Pagination
            current={page}
            pageSize={pageSize}
            total={data.total}
            showSizeChanger={false}
            style={{ marginTop: 8, textAlign: 'right' }}
            onChange={(p) => setPage(p)}
          />
        )}
      </Spin>
    </div>
  );
}
