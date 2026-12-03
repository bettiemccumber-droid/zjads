import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  DatePicker,
  Empty,
  Row,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { CloudSyncOutlined, ReloadOutlined } from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import { api, type ApiResult } from '../api/client';
import { useAuth } from '../hooks/useAuth';

interface PaymentLine {
  paymentId: string;
  paidDate: string | null;
  requestDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

interface AccountBlock {
  channelAccountId: number;
  displayName: string;
  affiliateAlias: string;
  availableToWithdrawUsd: number | null;
  paymentInProgressUsd: number;
  paidInMonthUsd: number;
  paidInWindowUsd: number;
  payments: PaymentLine[];
  orderSide: {
    bookUsd: number;
    approvedUsd: number;
    pendingUsd: number;
    rejectedUsd: number;
  };
  error?: string;
  note?: string;
}

interface PayoutOverview {
  platform: string;
  platformName: string;
  month: string;
  startDate: string;
  endDate: string;
  accounts: AccountBlock[];
  totals: {
    availableToWithdrawUsd: number | null;
    paymentInProgressUsd: number;
    paidInMonthUsd: number;
    paidInWindowUsd: number;
    bookUsd: number;
    approvedUsd: number;
    pendingUsd: number;
    rejectedUsd: number;
  };
  notes: string[];
  fromCache: boolean;
  lastSyncedAt: string | null;
}

interface EmployeeOption {
  id: number;
  username: string;
}

interface SyncAllResult {
  platforms: Array<{
    platform: string;
    platformName: string;
    ok: boolean;
    accountCount: number;
    paymentCount: number;
    error?: string;
  }>;
  okCount: number;
  failCount: number;
  current: PayoutOverview;
}

function fmtUsd(v: number | null | undefined) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `$${Number(v).toFixed(2)}`;
}

function fmtSyncedAt(iso: string | null | undefined) {
  if (!iso) return '尚未同步';
  const d = dayjs(iso);
  return d.isValid() ? d.format('YYYY-MM-DD HH:mm') : iso;
}

/**
 * 佣金打款：默认全量列表（对齐 LB）；月份可选筛 Paid Date。
 */
export default function CommissionPayoutPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  /** null = 不按月筛选，展示全部已缓存打款 */
  const [month, setMonth] = useState<Dayjs | null>(null);
  const [platform, setPlatform] = useState('linkbux');
  const [scopeUserId, setScopeUserId] = useState<number | null>(null);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [data, setData] = useState<PayoutOverview | null>(null);

  const monthStr = month ? month.format('YYYY-MM') : undefined;

  useEffect(() => {
    if (!isAdmin) return;
    const y = dayjs().year();
    void api
      .get<ApiResult<Array<{ id: number; username: string; isActive: boolean }>>>('/admin/users/summary', {
        params: { startDate: `${y}-01-01`, endDate: `${y}-12-31` },
      })
      .then((res) => {
        if (!res.data.success) return;
        setEmployees(
          res.data.data.filter((u) => u.isActive).map((u) => ({ id: u.id, username: u.username })),
        );
      })
      .catch(() => {
        /* 管理员员工列表失败不阻塞本页 */
      });
  }, [isAdmin]);

  const buildParams = useCallback(() => {
    const params: Record<string, string> = { platform };
    if (monthStr) params.month = monthStr;
    if (scopeUserId != null) params.userId = String(scopeUserId);
    return params;
  }, [monthStr, platform, scopeUserId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data: res } = await api.get<ApiResult<PayoutOverview>>('/reports/commission-payout', {
        params: buildParams(),
        timeout: 30_000,
      });
      if (!res.success) {
        message.error(res.message || '加载失败');
        return;
      }
      setData(res.data);
    } catch (error) {
      const raw =
        typeof error === 'object' && error && 'response' in error
          ? (error as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      message.error(typeof raw === 'string' && raw ? raw : '加载打款情况失败');
    } finally {
      setLoading(false);
    }
  }, [buildParams]);

  const sync = useCallback(async () => {
    setSyncing(true);
    try {
      const { data: res } = await api.post<ApiResult<PayoutOverview>>(
        '/reports/commission-payout/sync',
        null,
        { params: buildParams(), timeout: 300_000 },
      );
      if (!res.success) {
        message.error(res.message || '同步失败');
        return;
      }
      setData(res.data);
      message.success('已同步打款列表并写入本地缓存');
    } catch (error) {
      const raw =
        typeof error === 'object' && error && 'response' in error
          ? (error as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      message.error(typeof raw === 'string' && raw ? raw : '同步联盟失败');
    } finally {
      setSyncing(false);
    }
  }, [buildParams]);

  const syncAll = useCallback(async () => {
    setSyncing(true);
    try {
      const { data: res } = await api.post<ApiResult<SyncAllResult>>(
        '/reports/commission-payout/sync-all',
        null,
        { params: buildParams(), timeout: 900_000 },
      );
      if (!res.success) {
        message.error(res.message || '全平台同步失败');
        return;
      }
      setData(res.data.current);
      if (res.data.failCount === 0) {
        message.success(`全平台同步完成（${res.data.okCount} 个平台）`);
      } else {
        const failed = res.data.platforms
          .filter((p) => !p.ok)
          .map((p) => p.platformName)
          .join('、');
        message.warning(
          `全平台同步结束：成功 ${res.data.okCount}，失败 ${res.data.failCount}（${failed}）`,
        );
      }
    } catch (error) {
      const raw =
        typeof error === 'object' && error && 'response' in error
          ? (error as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      message.error(typeof raw === 'string' && raw ? raw : '全平台同步失败');
    } finally {
      setSyncing(false);
    }
  }, [buildParams]);

  useEffect(() => {
    void load();
  }, [load]);

  const needsSync = !!data && !data.lastSyncedAt;
  const allPayments = useMemo(() => {
    const seen = new Set<string>();
    const out: PaymentLine[] = [];
    for (const line of (data?.accounts ?? []).flatMap((a) => a.payments)) {
      const key = `${line.paymentId}|${line.amountUsd}|${line.paidDate ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(line);
    }
    return out;
  }, [data]);

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto' }}>
      <Space direction="vertical" size={20} style={{ width: '100%' }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: 16,
          }}
        >
          <div>
            <Typography.Title level={3} style={{ margin: 0, letterSpacing: '-0.02em' }}>
              佣金打款
            </Typography.Title>
            <Typography.Text type="secondary">
              默认展示全部打款（对齐 LinkBux）· 月份可选筛选
            </Typography.Text>
          </div>
          <Space wrap>
            <DatePicker
              picker="month"
              value={month}
              allowClear
              placeholder="全部月份"
              onChange={(v) => setMonth(v)}
            />
            <Select
              style={{ width: 160 }}
              value={platform}
              onChange={setPlatform}
              options={[
                { value: 'linkbux', label: 'LinkBux' },
                { value: 'rewardoo', label: 'Rewardoo' },
                { value: 'linkhaitao', label: 'LinkHaitao' },
                { value: 'partnermatic', label: 'PartnerMatic' },
                { value: 'ultrainfluence', label: 'UltraInfluence' },
                { value: 'famesta', label: 'Famesta' },
                { value: 'collabglow', label: 'CollabGlow' },
                { value: 'brandsparkhub', label: 'Brandsparkhub' },
              ]}
            />
            {isAdmin && (
              <Select
                style={{ minWidth: 160 }}
                value={scopeUserId ?? 'self'}
                onChange={(v) => setScopeUserId(v === 'self' ? null : (v as number))}
                options={[
                  { value: 'self', label: '当前范围' },
                  ...employees.map((e) => ({ value: e.id, label: e.username })),
                ]}
              />
            )}
            <Button icon={<ReloadOutlined />} loading={loading} disabled={syncing} onClick={() => void load()}>
              刷新缓存
            </Button>
            <Button
              type="primary"
              icon={<CloudSyncOutlined />}
              loading={syncing}
              disabled={loading}
              onClick={() => void sync()}
            >
              同步当前
            </Button>
            <Button
              icon={<CloudSyncOutlined />}
              loading={syncing}
              disabled={loading}
              onClick={() => void syncAll()}
            >
              全平台同步
            </Button>
          </Space>
        </div>

        <Spin spinning={loading || syncing}>
          {data ? (
            <Space direction="vertical" size={20} style={{ width: '100%' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <Tag color={data.fromCache ? 'blue' : 'green'}>
                  {data.fromCache ? '本地缓存' : '刚刚同步'}
                </Tag>
                <Typography.Text type="secondary">
                  上次同步：{fmtSyncedAt(data.lastSyncedAt)}
                </Typography.Text>
                {monthStr ? <Tag>筛选 {monthStr}</Tag> : <Tag>全部打款</Tag>}
                {needsSync ? <Tag color="orange">尚未同步，请点「同步联盟」</Tag> : null}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 12,
                }}
              >
                <MetricTile label="可提现" value={fmtUsd(data.totals.availableToWithdrawUsd)} />
                <MetricTile label="在途" value={fmtUsd(data.totals.paymentInProgressUsd)} />
                <MetricTile
                  label="累计已支付"
                  value={fmtUsd(data.totals.paidInWindowUsd)}
                  emphasize
                />
                {monthStr ? (
                  <MetricTile label={`${monthStr} 已支付`} value={fmtUsd(data.totals.paidInMonthUsd)} />
                ) : null}
              </div>

              {needsSync ? (
                <Alert
                  type="info"
                  showIcon
                  message="先同步一次即可"
                  description="同步会拉取近期打款列表并写入数据库（可能要一两分钟）。之后打开页面直接显示，与 LinkBux 后台列表一致。"
                />
              ) : null}

              {!data.accounts.length ? (
                <Empty description={`当前范围没有 ${data.platformName} 渠道账号`} />
              ) : (
                data.accounts.map((account) => (
                  <AccountSection
                    key={account.channelAccountId}
                    account={account}
                    monthFilter={monthStr}
                    hidePayments={data.accounts.length > 1}
                  />
                ))
              )}

              {data.accounts.length === 1 ? null : allPayments.length > 0 ? (
                <PaymentTable
                  title="打款明细"
                  payments={allPayments}
                  emptyText="暂无打款明细"
                />
              ) : null}
            </Space>
          ) : (
            !loading && <Empty description="暂无数据" />
          )}
        </Spin>
      </Space>
    </div>
  );
}

function MetricTile(props: { label: string; value: string; emphasize?: boolean }) {
  return (
    <div
      style={{
        padding: '16px 18px',
        borderRadius: 10,
        background: props.emphasize ? 'rgba(22, 119, 255, 0.06)' : '#fff',
        border: props.emphasize
          ? '1px solid rgba(22, 119, 255, 0.2)'
          : '1px solid rgba(0,0,0,0.06)',
      }}
    >
      <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.45)', marginBottom: 6 }}>{props.label}</div>
      <div
        style={{
          fontSize: 22,
          fontWeight: 600,
          letterSpacing: '-0.03em',
          fontVariantNumeric: 'tabular-nums',
          color: props.emphasize ? '#1677ff' : 'rgba(0,0,0,0.88)',
        }}
      >
        {props.value}
      </div>
    </div>
  );
}

function AccountSection(props: {
  account: AccountBlock;
  monthFilter?: string;
  /** 多账号时明细在下方合并表展示 */
  hidePayments?: boolean;
}) {
  const { account, monthFilter, hidePayments } = props;
  return (
    <section
      style={{
        borderRadius: 12,
        border: '1px solid rgba(0,0,0,0.06)',
        background: '#fff',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          padding: '14px 18px',
          borderBottom: '1px solid rgba(0,0,0,0.06)',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Space wrap>
          <Typography.Text strong style={{ fontSize: 15 }}>
            {account.displayName}
          </Typography.Text>
          <Tag>{account.affiliateAlias || '无序号'}</Tag>
          {account.error ? <Tag color="error">异常</Tag> : null}
        </Space>
        <Typography.Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {monthFilter ? `${monthFilter} 已付 ` : '列表合计 '}
          {fmtUsd(monthFilter ? account.paidInMonthUsd : account.paidInWindowUsd)}
        </Typography.Text>
      </div>

      <div style={{ padding: 18 }}>
        {account.error ? (
          <Alert type="error" showIcon message={account.error} style={{ marginBottom: 12 }} />
        ) : null}
        {account.note ? (
          <Alert
            type={account.error ? 'info' : /尚未同步/.test(account.note) ? 'info' : 'warning'}
            showIcon
            message={account.note}
            style={{ marginBottom: 12 }}
          />
        ) : null}

        <Row gutter={[16, 12]} style={{ marginBottom: hidePayments ? 0 : 16 }}>
          <Col xs={12} sm={8}>
            <MiniStat label="可提现" value={fmtUsd(account.availableToWithdrawUsd)} />
          </Col>
          <Col xs={12} sm={8}>
            <MiniStat label="在途" value={fmtUsd(account.paymentInProgressUsd)} />
          </Col>
          <Col xs={12} sm={8}>
            <MiniStat label="累计已支付" value={fmtUsd(account.paidInWindowUsd)} />
          </Col>
        </Row>

        {!hidePayments ? (
          <PaymentTable
            payments={account.payments}
            emptyText={monthFilter ? '该月暂无打款明细' : '暂无打款明细'}
          />
        ) : null}
      </div>
    </section>
  );
}

function PaymentTable(props: {
  payments: PaymentLine[];
  emptyText: string;
  title?: string;
}) {
  return (
    <div
      style={
        props.title
          ? {
              borderRadius: 12,
              border: '1px solid rgba(0,0,0,0.06)',
              background: '#fff',
              padding: 18,
            }
          : undefined
      }
    >
      {props.title ? (
        <Typography.Text strong style={{ display: 'block', marginBottom: 12 }}>
          {props.title}
        </Typography.Text>
      ) : null}
      <Table
        size="small"
        rowKey={(r) => `${r.paymentId}|${r.paidDate}|${r.amountUsd}|${r.status}`}
        pagination={props.payments.length > 10 ? { pageSize: 10 } : false}
        dataSource={props.payments}
        locale={{ emptyText: props.emptyText }}
        columns={[
          { title: 'Payment ID', dataIndex: 'paymentId', render: (v: string) => v || '—' },
          { title: 'Paid Date', dataIndex: 'paidDate', render: (v: string | null) => v || '—' },
          { title: 'Request Date', dataIndex: 'requestDate', render: (v: string | null) => v || '—' },
          {
            title: '金额',
            dataIndex: 'amountUsd',
            align: 'right',
            render: (v: number) => (
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtUsd(v)}</span>
            ),
          },
          {
            title: '状态',
            dataIndex: 'status',
            render: (v: string) => (
              <Tag color={/paid/i.test(v) ? 'success' : /pending|progress/i.test(v) ? 'processing' : 'default'}>
                {v}
              </Tag>
            ),
          },
          { title: '类型', dataIndex: 'type' },
        ]}
      />
    </div>
  );
}

function MiniStat(props: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.45)' }}>{props.label}</div>
      <div style={{ fontSize: 15, fontWeight: 500, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
        {props.value}
      </div>
    </div>
  );
}
