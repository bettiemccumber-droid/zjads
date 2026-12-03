import { useCallback, useEffect, useState } from 'react';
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
 * 佣金打款情况：打开读缓存；「同步联盟」才打外部接口并落库。
 */
export default function CommissionPayoutPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [month, setMonth] = useState<Dayjs>(() => dayjs().startOf('month'));
  const [platform, setPlatform] = useState('linkbux');
  const [scopeUserId, setScopeUserId] = useState<number | null>(null);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [data, setData] = useState<PayoutOverview | null>(null);

  const monthStr = month.format('YYYY-MM');

  useEffect(() => {
    if (!isAdmin) return;
    const y = month.year();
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
  }, [isAdmin, month]);

  const buildParams = useCallback(() => {
    const params: Record<string, string> = {
      platform,
      month: monthStr,
    };
    if (scopeUserId != null) params.userId = String(scopeUserId);
    return params;
  }, [monthStr, platform, scopeUserId]);

  /** 快载：只读本地缓存 */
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

  /** 同步联盟：慢，写入缓存后刷新展示 */
  const sync = useCallback(async () => {
    setSyncing(true);
    try {
      const { data: res } = await api.post<ApiResult<PayoutOverview>>(
        '/reports/commission-payout/sync',
        null,
        { params: buildParams(), timeout: 180_000 },
      );
      if (!res.success) {
        message.error(res.message || '同步失败');
        return;
      }
      setData(res.data);
      message.success('已同步并写入本地缓存');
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

  useEffect(() => {
    void load();
  }, [load]);

  const needsSync =
    !!data?.accounts.length &&
    data.accounts.every((a) => !a.payments.length && (a.note?.includes('尚未同步') || !data.lastSyncedAt));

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
              打开读本地缓存 · 仅「同步联盟」才访问外部接口
            </Typography.Text>
          </div>
          <Space wrap>
            <DatePicker
              picker="month"
              value={month}
              allowClear={false}
              onChange={(v) => v && setMonth(v)}
            />
            <Select
              style={{ width: 140 }}
              value={platform}
              onChange={setPlatform}
              options={[{ value: 'linkbux', label: 'LinkBux' }]}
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
              同步联盟
            </Button>
          </Space>
        </div>

        <Spin spinning={loading || syncing}>
          {data ? (
            <Space direction="vertical" size={20} style={{ width: '100%' }}>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 10,
                  alignItems: 'center',
                }}
              >
                <Tag color={data.fromCache ? 'blue' : 'green'}>
                  {data.fromCache ? '本地缓存' : '刚刚同步'}
                </Tag>
                <Typography.Text type="secondary">
                  上次同步：{fmtSyncedAt(data.lastSyncedAt)}
                </Typography.Text>
                {needsSync ? (
                  <Tag color="orange">本月尚未同步，请点「同步联盟」</Tag>
                ) : null}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                  gap: 12,
                }}
              >
                <MetricTile label="可提现（时点）" value={fmtUsd(data.totals.availableToWithdrawUsd)} />
                <MetricTile label="在途" value={fmtUsd(data.totals.paymentInProgressUsd)} />
                <MetricTile
                  label="本月已支付"
                  value={fmtUsd(data.totals.paidInMonthUsd)}
                  emphasize
                />
                <MetricTile label="累计已支付" value={fmtUsd(data.totals.paidInWindowUsd)} />
              </div>

              <div
                style={{
                  padding: '12px 16px',
                  background: 'rgba(0,0,0,0.02)',
                  borderRadius: 8,
                  border: '1px solid rgba(0,0,0,0.06)',
                }}
              >
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  交易侧对照（orderDate · 实时）· 账面 {fmtUsd(data.totals.bookUsd)} · approved{' '}
                  {fmtUsd(data.totals.approvedUsd)} · pending {fmtUsd(data.totals.pendingUsd)} · 拒付{' '}
                  {fmtUsd(data.totals.rejectedUsd)}
                </Typography.Text>
              </div>

              {needsSync ? (
                <Alert
                  type="info"
                  showIcon
                  message="首次或换月请同步一次"
                  description="同步会调用联盟接口并写入数据库，可能需要一两分钟。之后打开本月几乎秒开。"
                />
              ) : null}

              {!data.accounts.length ? (
                <Empty description="当前范围没有 LinkBux 渠道账号" />
              ) : (
                data.accounts.map((account) => (
                  <AccountSection key={account.channelAccountId} account={account} />
                ))
              )}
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

function AccountSection(props: { account: AccountBlock }) {
  const { account } = props;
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
          本月已付 {fmtUsd(account.paidInMonthUsd)}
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

        <Row gutter={[16, 12]} style={{ marginBottom: 16 }}>
          <Col xs={12} sm={6}>
            <MiniStat label="可提现" value={fmtUsd(account.availableToWithdrawUsd)} />
          </Col>
          <Col xs={12} sm={6}>
            <MiniStat label="在途" value={fmtUsd(account.paymentInProgressUsd)} />
          </Col>
          <Col xs={12} sm={6}>
            <MiniStat label="本月已支付" value={fmtUsd(account.paidInMonthUsd)} />
          </Col>
          <Col xs={12} sm={6}>
            <MiniStat
              label="账面 / 拒付"
              value={`${fmtUsd(account.orderSide.bookUsd)} / ${fmtUsd(account.orderSide.rejectedUsd)}`}
            />
          </Col>
        </Row>

        <Table
          size="small"
          rowKey={(r) => `${r.paymentId}|${r.paidDate}|${r.amountUsd}|${r.status}`}
          pagination={false}
          dataSource={account.payments}
          locale={{ emptyText: '本月暂无打款明细' }}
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
    </section>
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
