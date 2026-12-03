import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Empty,
  Row,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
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
}

interface EmployeeOption {
  id: number;
  username: string;
}

function fmtUsd(v: number | null | undefined) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `$${Number(v).toFixed(2)}`;
}

/**
 * 佣金打款情况：先做 LinkBux。打款按 Paid Date；交易侧按 orderDate 对照。
 */
export default function CommissionPayoutPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [month, setMonth] = useState<Dayjs>(() => dayjs().startOf('month'));
  const [platform, setPlatform] = useState('linkbux');
  const [scopeUserId, setScopeUserId] = useState<number | null>(null);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [loading, setLoading] = useState(false);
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

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = {
        platform,
        month: monthStr,
      };
      if (scopeUserId != null) params.userId = String(scopeUserId);
      const { data: res } = await api.get<ApiResult<PayoutOverview>>('/reports/commission-payout', {
        params,
        timeout: 180_000,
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
  }, [monthStr, platform, scopeUserId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Typography.Title level={4} style={{ margin: 0 }}>
        佣金打款情况
      </Typography.Title>
      <Alert
        type="info"
        showIcon
        message="按平台核对打款。已支付按 Paid Date 归入所选月；可提现/在途为当前时点。结算报表后续只做汇总。"
      />

      <Space wrap>
        <DatePicker
          picker="month"
          value={month}
          allowClear={false}
          onChange={(v) => v && setMonth(v)}
        />
        <Select
          style={{ width: 160 }}
          value={platform}
          onChange={setPlatform}
          options={[{ value: 'linkbux', label: 'LinkBux' }]}
        />
        {isAdmin && (
          <Select
            style={{ minWidth: 180 }}
            value={scopeUserId ?? 'self'}
            onChange={(v) => setScopeUserId(v === 'self' ? null : (v as number))}
            options={[
              { value: 'self', label: '当前范围' },
              ...employees.map((e) => ({ value: e.id, label: e.username })),
            ]}
          />
        )}
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
          刷新
        </Button>
      </Space>

      <Spin spinning={loading}>
        {data ? (
          <>
            <Card size="small" title={`${data.platformName} · ${data.month} 汇总`}>
              <Row gutter={[16, 16]}>
                <Col xs={12} md={6}>
                  <Statistic title="可提现（时点）" value={fmtUsd(data.totals.availableToWithdrawUsd)} />
                </Col>
                <Col xs={12} md={6}>
                  <Statistic title="在途" value={fmtUsd(data.totals.paymentInProgressUsd)} />
                </Col>
                <Col xs={12} md={6}>
                  <Statistic title="本月已支付（Paid Date）" value={fmtUsd(data.totals.paidInMonthUsd)} />
                </Col>
                <Col xs={12} md={6}>
                  <Statistic title="累计已支付（窗口/接口）" value={fmtUsd(data.totals.paidInWindowUsd)} />
                </Col>
              </Row>
              <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
                交易侧对照（orderDate）：账面 {fmtUsd(data.totals.bookUsd)} · approved{' '}
                {fmtUsd(data.totals.approvedUsd)} · pending {fmtUsd(data.totals.pendingUsd)} · 拒付{' '}
                {fmtUsd(data.totals.rejectedUsd)}
              </Typography.Paragraph>
            </Card>

            {data.notes?.length ? (
              <Alert
                type="warning"
                showIcon
                message="口径说明"
                description={
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {data.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                }
              />
            ) : null}

            {!data.accounts.length ? (
              <Empty description="当前范围没有 LinkBux 渠道账号" />
            ) : (
              data.accounts.map((account) => (
                <Card
                  key={account.channelAccountId}
                  size="small"
                  title={
                    <Space wrap>
                      <span>{account.displayName}</span>
                      <Tag>{account.affiliateAlias || '无序号'}</Tag>
                      {account.error ? <Tag color="error">异常</Tag> : null}
                    </Space>
                  }
                >
                  {account.error ? (
                    <Alert type="error" showIcon message={account.error} style={{ marginBottom: 12 }} />
                  ) : null}
                  {account.note ? (
                    <Alert
                      type={account.error ? 'info' : 'warning'}
                      showIcon
                      message={account.note}
                      style={{ marginBottom: 12 }}
                    />
                  ) : null}
                  <Row gutter={[16, 16]} style={{ marginBottom: 12 }}>
                    <Col xs={12} md={6}>
                      <Statistic title="可提现" value={fmtUsd(account.availableToWithdrawUsd)} />
                    </Col>
                    <Col xs={12} md={6}>
                      <Statistic title="在途" value={fmtUsd(account.paymentInProgressUsd)} />
                    </Col>
                    <Col xs={12} md={6}>
                      <Statistic title="本月已支付" value={fmtUsd(account.paidInMonthUsd)} />
                    </Col>
                    <Col xs={12} md={6}>
                      <Statistic
                        title="交易账面 / 拒付"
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
                        render: (v: number) => fmtUsd(v),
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
                </Card>
              ))
            )}
          </>
        ) : (
          !loading && <Empty description="暂无数据" />
        )}
      </Spin>
    </Space>
  );
}
