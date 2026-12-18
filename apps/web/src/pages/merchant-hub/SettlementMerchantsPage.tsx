import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Drawer,
  Empty,
  Input,
  Select,
  Slider,
  Table,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { Dayjs } from 'dayjs';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type ApiResult } from '../../api/client';
import { useAuth } from '../../hooks/useAuth';
import { parseScopedViewUserId } from '../../utils/team-scope.util';
import { lastNDaysToYesterday } from '../../utils/date-range.util';
import './chargeback-merchants.css';

const { RangePicker } = DatePicker;

interface SettlementRow {
  merchantId: string;
  merchantName: string;
  platformName: string;
  platformCode: string;
  affiliateAlias: string;
  channelDisplayName?: string;
  ownerUserId?: number;
  ownerUsername?: string;
  orderCount: number;
  totalCommission: number;
  confirmedCommission: number;
  pendingCommission: number;
  rejectedCommission: number;
  rejectionRate: number;
  settlementRate: number;
}

interface EmployeeOption {
  id: number;
  username: string;
}

/** 结算商家默认回溯天数（含昨天） */
const DEFAULT_LOOKBACK_DAYS = 90;
/** 结算率阈值默认 0%：有已结算佣金的都显示，可再上调筛选 */
const DEFAULT_SETTLEMENT_THRESHOLD = 0;

const DATE_PRESETS: { label: string; days: number }[] = [
  { label: '近7天', days: 7 },
  { label: '近30天', days: 30 },
  { label: '近90天', days: 90 },
  { label: '近半年', days: 180 },
  { label: '近一年', days: 365 },
];

function defaultSettlementRange(): [Dayjs, Dayjs] {
  return lastNDaysToYesterday(DEFAULT_LOOKBACK_DAYS);
}

const PLATFORM_SHORT: Record<string, string> = {
  partnermatic: 'PM',
  linkhaitao: 'LH',
  linkbux: 'LB',
  rewardoo: 'RW',
  collabglow: 'CG',
  ultrainfluence: 'UI',
  famesta: 'FS',
  brandsparkhub: 'BSH',
};

const KNOWN_PLATFORM_CODES = new Set(Object.keys(PLATFORM_SHORT));

function money(v: number) {
  return `$${Number(v).toFixed(2)}`;
}

function pct(v: number) {
  return `${Number(v).toFixed(2)}%`;
}

function PlatformBadge({ platformCode }: { platformCode: string }) {
  const cls = KNOWN_PLATFORM_CODES.has(platformCode) ? platformCode : 'default';
  const label =
    PLATFORM_SHORT[platformCode] ?? platformCode.toUpperCase().slice(0, 4);
  return <span className={`cb-platform-badge ${cls}`}>{label}</span>;
}

/** 结算率环形指示（绿色） */
function SettlementRateCell({ rate }: { rate: number }) {
  const visual = Math.min(Math.max(rate, 0), 100);
  const deg = `${(visual / 100) * 360}deg`;
  return (
    <span className="cb-rate-cell cb-rate-cell--ok">
      <span
        className="cb-rate-ring cb-rate-ring--ok"
        style={{ '--cb-rate-deg': deg } as CSSProperties}
        aria-hidden
      />
      <span className="cb-rate-text cb-rate-text--ok">{pct(rate)}</span>
    </span>
  );
}

function exportSettlementCsv(rows: SettlementRow[]) {
  const headers = [
    '平台',
    'MID',
    '商家名称',
    '订单数',
    '总佣金',
    '已结算佣金',
    '待结算佣金',
    '结算率%',
  ];
  const lines = rows.map((r) =>
    [
      r.platformName || r.platformCode,
      r.merchantId,
      `"${(r.merchantName || '').replace(/"/g, '""')}"`,
      r.orderCount,
      r.totalCommission.toFixed(2),
      r.confirmedCommission.toFixed(2),
      r.pendingCommission.toFixed(2),
      r.settlementRate.toFixed(2),
    ].join(','),
  );
  const bom = '\uFEFF';
  const blob = new Blob([bom + [headers.join(','), ...lines].join('\n')], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `结算商家_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * 结算商家：全员有已结算佣金的商家，展示结算率（已结算 ÷ 总佣金）。
 */
export default function SettlementMerchantsPage() {
  const { user, isAdmin } = useAuth();
  const [searchParams] = useSearchParams();
  const scopedMemberId = parseScopedViewUserId(user, isAdmin, searchParams.get('userId'));

  const [range, setRange] = useState<[Dayjs, Dayjs]>(defaultSettlementRange);
  const [draftRange, setDraftRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [platformFilter, setPlatformFilter] = useState<string>('all');
  const [merchantSearch, setMerchantSearch] = useState('');
  const [draftSearch, setDraftSearch] = useState('');
  const [settlementThreshold, setSettlementThreshold] = useState(DEFAULT_SETTLEMENT_THRESHOLD);
  const [draftThreshold, setDraftThreshold] = useState(DEFAULT_SETTLEMENT_THRESHOLD);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<SettlementRow[]>([]);
  const [scopeUserId, setScopeUserId] = useState<number | null>(null);
  const effectiveScopeUserId = isAdmin ? scopeUserId : scopedMemberId ?? null;
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [breakdownTarget, setBreakdownTarget] = useState<SettlementRow | null>(null);
  const [breakdownRows, setBreakdownRows] = useState<SettlementRow[]>([]);
  const [breakdownTotals, setBreakdownTotals] = useState<SettlementRow | null>(null);
  const [breakdownLoading, setBreakdownLoading] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    void (async () => {
      const { data } = await api.get<
        ApiResult<Array<{ id: number; username: string; isActive: boolean }>>
      >('/admin/users/summary', {
        params: {
          startDate: range[0].format('YYYY-MM-DD'),
          endDate: range[1].format('YYYY-MM-DD'),
        },
      });
      if (data.success) {
        setEmployees(
          data.data.filter((u) => u.isActive).map((u) => ({ id: u.id, username: u.username })),
        );
      }
    })();
  }, [isAdmin, range]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get<ApiResult<{ items: SettlementRow[] }>>(
        '/orders/settlement/merchant-summary',
        {
          params: {
            startDate: range[0].format('YYYY-MM-DD'),
            endDate: range[1].format('YYYY-MM-DD'),
            ...(platformFilter !== 'all' ? { platformCode: platformFilter } : {}),
            ...(effectiveScopeUserId != null
              ? { userId: effectiveScopeUserId }
              : { orgWide: 'true' }),
          },
        },
      );
      if (data.success) {
        setItems(data.data.items);
      }
    } catch {
      message.error('结算商家数据加载失败');
    } finally {
      setLoading(false);
    }
  }, [range, platformFilter, effectiveScopeUserId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openBreakdown = useCallback(
    async (row: SettlementRow) => {
      setBreakdownTarget(row);
      setBreakdownOpen(true);
      setBreakdownLoading(true);
      setBreakdownRows([]);
      setBreakdownTotals(null);
      try {
        const { data } = await api.get<
          ApiResult<{
            items: SettlementRow[];
            breakdownTotals: SettlementRow | null;
          }>
        >('/orders/settlement/merchant-summary', {
          params: {
            breakdown: 'true',
            breakdownFocus: 'settlement',
            merchantId: row.merchantId,
            platformCode: row.platformCode,
            startDate: range[0].format('YYYY-MM-DD'),
            endDate: range[1].format('YYYY-MM-DD'),
            ...(effectiveScopeUserId != null
              ? { userId: effectiveScopeUserId }
              : { orgWide: 'true' }),
          },
        });
        if (data.success) {
          setBreakdownRows(data.data.items);
          setBreakdownTotals(data.data.breakdownTotals ?? null);
        }
      } catch {
        message.error('分别结算明细加载失败');
        setBreakdownOpen(false);
      } finally {
        setBreakdownLoading(false);
      }
    },
    [range, effectiveScopeUserId],
  );

  const breakdownColumns: ColumnsType<SettlementRow> = useMemo(
    () => [
      {
        title: '员工',
        dataIndex: 'ownerUsername',
        width: 96,
        render: (name: string) => name || '—',
      },
      {
        title: '渠道账号',
        dataIndex: 'channelDisplayName',
        ellipsis: true,
        render: (v: string, r) => v || r.affiliateAlias || '—',
      },
      { title: '订单数', dataIndex: 'orderCount', width: 80, align: 'right' },
      {
        title: '总佣金 (含待结算)',
        dataIndex: 'totalCommission',
        width: 132,
        align: 'right',
        render: (v: number) => <span className="cb-money">{money(v)}</span>,
      },
      {
        title: '已结算佣金',
        dataIndex: 'confirmedCommission',
        width: 112,
        align: 'right',
        render: (v: number) =>
          v > 0 ? (
            <span className="cb-money cb-money--ok">{money(v)}</span>
          ) : (
            <span className="cb-money cb-money--muted">{money(v)}</span>
          ),
      },
      {
        title: '结算率',
        dataIndex: 'settlementRate',
        width: 120,
        align: 'right',
        render: (v: number) => <SettlementRateCell rate={v} />,
      },
    ],
    [],
  );

  const platformOptions = useMemo(() => {
    const codes = [...new Set(items.map((i) => i.platformCode))].sort();
    return [
      { value: 'all', label: '全部平台' },
      ...codes.map((c) => ({
        value: c,
        label: items.find((i) => i.platformCode === c)?.platformName ?? c,
      })),
    ];
  }, [items]);

  const filteredRows = useMemo(() => {
    const q = merchantSearch.trim().toLowerCase();
    return items
      .filter((r) => r.confirmedCommission > 0)
      .filter((r) => r.settlementRate >= settlementThreshold)
      .filter((r) => {
        if (!q) return true;
        return (
          r.merchantId.toLowerCase().includes(q) ||
          (r.merchantName ?? '').toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          b.confirmedCommission - a.confirmedCommission ||
          b.settlementRate - a.settlementRate,
      );
  }, [items, merchantSearch, settlementThreshold]);

  const applyQuery = () => {
    if (draftRange) setRange(draftRange);
    setMerchantSearch(draftSearch);
    setSettlementThreshold(draftThreshold);
  };

  const resetFilters = () => {
    setDraftRange(null);
    setRange(defaultSettlementRange());
    setDraftSearch('');
    setMerchantSearch('');
    setDraftThreshold(DEFAULT_SETTLEMENT_THRESHOLD);
    setSettlementThreshold(DEFAULT_SETTLEMENT_THRESHOLD);
    setPlatformFilter('all');
  };

  const shownRange = draftRange ?? range;
  const activePresetDays = DATE_PRESETS.find((preset) => {
    const [start, end] = lastNDaysToYesterday(preset.days);
    return shownRange[0].isSame(start, 'day') && shownRange[1].isSame(end, 'day');
  })?.days;

  const columns: ColumnsType<SettlementRow> = [
    {
      title: '平台',
      width: 72,
      align: 'center',
      render: (_, r) => <PlatformBadge platformCode={r.platformCode} />,
    },
    {
      title: 'MID',
      dataIndex: 'merchantId',
      width: 88,
      render: (id: string) => <span className="cb-mid">{id}</span>,
    },
    {
      title: '商家名称',
      dataIndex: 'merchantName',
      ellipsis: true,
      render: (name: string, r) => (
        <span className="cb-merchant-name">{name || r.merchantId || '—'}</span>
      ),
    },
    {
      title: '订单数',
      dataIndex: 'orderCount',
      width: 88,
      align: 'right',
      sorter: (a, b) => a.orderCount - b.orderCount,
      render: (v: number) => <span className="cb-money">{v.toLocaleString()}</span>,
    },
    {
      title: '总佣金 (含待结算)',
      dataIndex: 'totalCommission',
      width: 148,
      align: 'right',
      sorter: (a, b) => a.totalCommission - b.totalCommission,
      render: (v: number) => <span className="cb-money">{money(v)}</span>,
    },
    {
      title: '已结算佣金',
      dataIndex: 'confirmedCommission',
      width: 120,
      align: 'right',
      defaultSortOrder: 'descend',
      sorter: (a, b) => a.confirmedCommission - b.confirmedCommission,
      render: (v: number) =>
        v > 0 ? (
          <span className="cb-money cb-money--ok">{money(v)}</span>
        ) : (
          <span className="cb-money cb-money--muted">{money(v)}</span>
        ),
    },
    {
      title: '待结算佣金',
      dataIndex: 'pendingCommission',
      width: 112,
      align: 'right',
      sorter: (a, b) => a.pendingCommission - b.pendingCommission,
      render: (v: number) =>
        v > 0 ? (
          <span className="cb-money">{money(v)}</span>
        ) : (
          <span className="cb-money cb-money--muted">{money(0)}</span>
        ),
    },
    {
      title: '结算率',
      dataIndex: 'settlementRate',
      width: 128,
      align: 'right',
      sorter: (a, b) => a.settlementRate - b.settlementRate,
      render: (v: number) => <SettlementRateCell rate={v} />,
    },
    {
      title: '操作',
      width: 96,
      align: 'center',
      fixed: 'right',
      render: (_, row) => (
        <Button type="link" className="cb-action-link" onClick={() => void openBreakdown(row)}>
          分别结算
        </Button>
      ),
    },
  ];

  return (
    <div className="chargeback-merchants">
      <Alert
        type="success"
        showIcon
        className="chargeback-merchants__banner"
        message="全员结算聚合"
        description={
          <>
            订单数、总佣金、已结算佣金与结算率均按<strong>本公司全部员工</strong>
            在同一平台、同一 MID 下合并汇总；同平台同订单号只计一次。结算率 =
            已结算佣金 ÷ 总佣金（含待结算与拒付）。数据以最后一次采集为准，状态变更请先在
            <Link to="/settlement"> 结算查询 </Link>
            重新采集。
          </>
        }
      />

      <div className="chargeback-merchants__toolbar">
        <div className="chargeback-merchants__toolbar-row">
          {isAdmin && (
            <Select
              style={{ width: 160 }}
              value={scopeUserId ?? 'all'}
              options={[
                { value: 'all', label: '全公司' },
                ...employees.map((e) => ({ value: e.id, label: e.username })),
              ]}
              onChange={(v) => setScopeUserId(v === 'all' ? null : (v as number))}
            />
          )}
          <RangePicker
            value={draftRange ?? range}
            onChange={(v) => v && setDraftRange(v as [Dayjs, Dayjs])}
          />
          {DATE_PRESETS.map((p) => (
            <Button
              key={p.days}
              size="small"
              type={activePresetDays === p.days ? 'primary' : 'default'}
              onClick={() => setDraftRange(lastNDaysToYesterday(p.days))}
            >
              {p.label}
            </Button>
          ))}
          <Select
            style={{ width: 132 }}
            value={platformFilter}
            options={platformOptions}
            onChange={setPlatformFilter}
          />
          <Input.Search
            allowClear
            placeholder="搜索商家名 / MID"
            style={{ width: 200 }}
            value={draftSearch}
            onChange={(e) => setDraftSearch(e.target.value)}
            onSearch={applyQuery}
          />
          <div className="chargeback-merchants__threshold">
            <span className="chargeback-merchants__threshold-label">结算率阈值</span>
            <Slider
              style={{ flex: 1, minWidth: 120, maxWidth: 160, margin: 0 }}
              min={0}
              max={100}
              value={draftThreshold}
              onChange={setDraftThreshold}
              tooltip={{ formatter: (v) => `≥ ${v}%` }}
            />
            <span className="chargeback-merchants__threshold-value">≥ {draftThreshold}%</span>
          </div>
          <Button type="primary" onClick={applyQuery}>
            查询
          </Button>
          <Button onClick={resetFilters}>重置</Button>
          <Button loading={loading} onClick={() => void loadData()}>
            刷新
          </Button>
          <Button
            disabled={!filteredRows.length}
            onClick={() => {
              exportSettlementCsv(filteredRows);
              message.success(`已导出 ${filteredRows.length} 条`);
            }}
          >
            导出
          </Button>
        </div>
        <Typography.Paragraph className="chargeback-merchants__summary">
          当前生效：{range[0].format('YYYY-MM-DD')} ~ {range[1].format('YYYY-MM-DD')}，已结算且结算率 ≥
          {settlementThreshold}%（共 {filteredRows.length} 个商家）
        </Typography.Paragraph>
      </div>

      <div className="chargeback-merchants__panel">
        <Table
          className="cb-table"
          rowKey={(r) => `${r.platformCode}|${r.merchantId}`}
          loading={loading}
          columns={columns}
          dataSource={filteredRows}
          size="middle"
          bordered
          scroll={{ x: 1180 }}
          pagination={{
            pageSize: 20,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 条`,
            size: 'default',
          }}
          locale={{
            emptyText: (
              <Empty description="该条件下暂无结算商家，可调低阈值或扩大日期后查询" />
            ),
          }}
        />
      </div>

      <Drawer
        className="chargeback-breakdown-drawer"
        title={
          breakdownTarget
            ? `分别结算 · ${breakdownTarget.merchantName || breakdownTarget.merchantId}`
            : '分别结算'
        }
        width={720}
        open={breakdownOpen}
        onClose={() => setBreakdownOpen(false)}
        destroyOnClose
      >
        {breakdownTarget && (
          <Typography.Paragraph type="secondary" className="chargeback-breakdown-drawer__meta">
            <PlatformBadge platformCode={breakdownTarget.platformCode} /> MID{' '}
            {breakdownTarget.merchantId} · {range[0].format('YYYY-MM-DD')} ~{' '}
            {range[1].format('YYYY-MM-DD')}
            {breakdownTotals && (
              <>
                {' '}
                · 全员合计已结算{' '}
                <Typography.Text type="success" strong>
                  {money(breakdownTotals.confirmedCommission)}
                </Typography.Text>{' '}
                / 总佣金 {money(breakdownTotals.totalCommission)}（结算率{' '}
                {pct(breakdownTotals.settlementRate)}，{breakdownRows.length} 条渠道/账号）
              </>
            )}
          </Typography.Paragraph>
        )}
        <Table
          className="cb-table"
          size="small"
          bordered
          loading={breakdownLoading}
          rowKey={(r) =>
            `${r.ownerUserId ?? 0}|${r.channelDisplayName ?? ''}|${r.affiliateAlias}|${r.orderCount}`
          }
          columns={breakdownColumns}
          dataSource={breakdownRows}
          pagination={false}
          locale={{
            emptyText: (
              <Empty description="该商家在本时段内无分渠道结算明细" />
            ),
          }}
        />
        <Typography.Paragraph type="secondary" style={{ marginTop: 16, marginBottom: 0 }}>
          按联盟渠道账号拆分，与列表「全员合并一行」互为下钻关系；同平台同订单号在合并行中只计一次。
          需改状态请至 <Link to="/settlement">结算查询</Link> 重新采集。
        </Typography.Paragraph>
      </Drawer>
    </div>
  );
}
