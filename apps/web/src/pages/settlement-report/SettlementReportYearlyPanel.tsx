import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  DatePicker,
  Empty,
  Select,
  Space,
  Spin,
  Table,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import { ArrowDownOutlined, ArrowUpOutlined, DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { api, type ApiResult } from '../../api/client';
import { exportSettlementYearlyExcel } from '../../utils/exportSettlementYearly';

interface SettlementMonthlyAdSpendRow {
  mccLabel: string;
  currency: string;
  spendUsd: number;
}

interface SettlementMonthlyColumn {
  key: string;
  label: string;
  platformName: string;
  platformCode: string;
}

interface SettlementMonthlyMatrixRow {
  rowKey: string;
  label: string;
  values: Record<string, number>;
  totalUsd: number;
}

interface SettlementYearlyMonthRow {
  month: string;
  adSpendUsd: number;
  bookCommissionUsd: number;
  rejectedCommissionUsd: number;
  receivableCommissionUsd: number;
  actualCommissionUsd: number;
  distributableProfitUsd: number;
}

interface SettlementYearlyReport {
  year: string;
  usdCnyRate: number;
  rateNote: string;
  usdCnyRateLive?: boolean;
  notes: string[];
  monthlyRows: SettlementYearlyMonthRow[];
  yearTotal: SettlementYearlyMonthRow;
  adSpendRows: SettlementMonthlyAdSpendRow[];
  adSpendTotalUsd: number;
  columns: SettlementMonthlyColumn[];
  matrixRows: SettlementMonthlyMatrixRow[];
  distributableProfitBookUsd: number;
  distributableProfitBookCny: number;
}

interface EmployeeOption {
  id: number;
  username: string;
}

export interface SettlementReportYearlyPanelProps {
  isAdmin: boolean;
  effectiveScopeUserId: number | null;
  employees: EmployeeOption[];
  onScopeChange: (userId: number | null) => void;
  scopeUserId: number | null;
}

function finiteMoney(v: number) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function moneyUsd(v: number) {
  return `$${finiteMoney(v).toFixed(2)}`;
}

function moneyCny(v: number, rate: number) {
  return `¥${(finiteMoney(v) * finiteMoney(rate)).toFixed(2)}`;
}

function moneyCnyAmount(v: number) {
  return `¥${finiteMoney(v).toFixed(2)}`;
}

function monthLabel(month: string) {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  return m ? `${Number(m[2])}月` : month;
}

/** 可分配利润 = 实收佣金 − 广告费 */
function profitUsd(row: SettlementYearlyMonthRow) {
  return Number(row.actualCommissionUsd || 0) - Number(row.adSpendUsd || 0);
}

function toneClass(value: number, tone: 'cost' | 'book' | 'in' | 'profit') {
  if (Math.abs(value) < 0.005) return 'sr-year-zero';
  if (tone === 'profit') return value < 0 ? 'sr-profit-negative' : 'sr-profit-positive';
  if (tone === 'cost') return 'sr-year-cost';
  if (tone === 'book') return 'sr-year-book';
  return 'sr-year-in';
}

/**
 * 结算报表 · 年度 Tab
 */
export default function SettlementReportYearlyPanel({
  isAdmin,
  effectiveScopeUserId,
  employees,
  onScopeChange,
  scopeUserId,
}: SettlementReportYearlyPanelProps) {
  const [year, setYear] = useState<Dayjs>(() => dayjs().startOf('year'));
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<SettlementYearlyReport | null>(null);

  const yearStr = year.format('YYYY');

  const loadReport = useCallback(async (refreshFx = false) => {
    setLoading(true);
    try {
      const params: Record<string, string> = { year: yearStr };
      if (effectiveScopeUserId != null) {
        params.userId = String(effectiveScopeUserId);
      }
      if (refreshFx) {
        params.refreshFx = '1';
      }
      const { data } = await api.get<ApiResult<SettlementYearlyReport>>('/reports/settlement-yearly', {
        params,
      });
      if (!data.success) {
        message.error(data.message || '加载失败');
        return;
      }
      setReport(data.data);
    } catch {
      message.error('加载年度报表失败');
    } finally {
      setLoading(false);
    }
  }, [yearStr, effectiveScopeUserId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const adColumns: ColumnsType<SettlementMonthlyAdSpendRow> = [
    { title: 'MCC / 数据源', dataIndex: 'mccLabel', key: 'mccLabel' },
    { title: '币种', dataIndex: 'currency', key: 'currency', width: 80 },
    {
      title: '年度广告费 (USD)',
      dataIndex: 'spendUsd',
      key: 'spendUsd',
      align: 'right',
      render: moneyUsd,
    },
  ];

  const matrixColumns: ColumnsType<SettlementMonthlyMatrixRow> = useMemo(() => {
    const cols = report?.columns ?? [];
    const rate = report?.usdCnyRate ?? 6.7;
    const dynamic: ColumnsType<SettlementMonthlyMatrixRow> = cols.map((c) => ({
      title: (
        <span title={`${c.platformName} (${c.platformCode})`}>
          {c.label}
          <Typography.Text type="secondary" style={{ display: 'block', fontSize: 11 }}>
            USD / CNY
          </Typography.Text>
        </span>
      ),
      key: c.key,
      align: 'right' as const,
      width: 120,
      render: (_: unknown, row: SettlementMonthlyMatrixRow) => {
        const usd = row.values[c.key] ?? 0;
        return (
          <div>
            <div>{moneyUsd(usd)}</div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {moneyCny(usd, rate)}
            </Typography.Text>
          </div>
        );
      },
    }));
    return [
      { title: '项目', dataIndex: 'label', key: 'label', fixed: 'left', width: 200 },
      ...dynamic,
      {
        title: '合计 (USD)',
        dataIndex: 'totalUsd',
        key: 'totalUsd',
        fixed: 'right',
        width: 110,
        align: 'right',
        render: (v: number) => <Typography.Text strong>{moneyUsd(v)}</Typography.Text>,
      },
    ];
  }, [report?.columns, report?.usdCnyRate]);

  const handleExport = () => {
    if (!report) return;
    exportSettlementYearlyExcel({
      year: report.year,
      month: report.year,
      usdCnyRate: report.usdCnyRate,
      rateNote: report.rateNote,
      monthlyRows: report.monthlyRows,
      adSpendRows: report.adSpendRows,
      adSpendTotalUsd: report.adSpendTotalUsd,
      columns: report.columns,
      matrixRows: report.matrixRows,
      distributableProfitBookUsd: report.distributableProfitBookUsd,
      distributableProfitBookCny: report.distributableProfitBookCny,
    });
  };

  const rate = report?.usdCnyRate ?? 0;
  const months = report?.monthlyRows ?? [];
  const yearTotal = report?.yearTotal;
  const yearProfitUsd = yearTotal ? profitUsd(yearTotal) : 0;
  const yearProfitCny = yearProfitUsd * rate;

  /**
   * 广告费相对上月的涨跌。花费上升用红色，下降用绿色。
   */
  const renderSpend = (value: number, previous: number | null) => {
    let trend: 'up' | 'down' | null = null;
    if (previous != null && Math.abs(value - previous) >= 0.005) {
      trend = value > previous ? 'up' : 'down';
    }
    return (
      <span className="sr-year-trend">
        {trend === 'up' ? <ArrowUpOutlined className="sr-year-trend-up" /> : null}
        {trend === 'down' ? <ArrowDownOutlined className="sr-year-trend-down" /> : null}
        <span className={toneClass(value, 'cost')}>{moneyUsd(value)}</span>
      </span>
    );
  };

  const renderMoney = (value: number, tone: 'cost' | 'book' | 'in' | 'profit', asCny = false) => (
    <span className={toneClass(value, tone)}>{asCny ? moneyCnyAmount(value) : moneyUsd(value)}</span>
  );

  return (
    <div className="settlement-report-classic">
      <div className="sr-toolbar">
        <Space wrap>
          <DatePicker picker="year" value={year} onChange={(v) => v && setYear(v)} allowClear={false} />
          {isAdmin && (
            <Select
              style={{ minWidth: 200 }}
              placeholder="数据范围"
              value={scopeUserId ?? 'company'}
              onChange={(v) => onScopeChange(v === 'company' ? null : (v as number))}
              options={[
                { value: 'company', label: '全公司' },
                ...employees.map((e) => ({ value: e.id, label: e.username })),
              ]}
            />
          )}
          <Button icon={<ReloadOutlined />} onClick={() => void loadReport(true)} loading={loading}>
            刷新
          </Button>
          <Button type="primary" icon={<DownloadOutlined />} onClick={handleExport} disabled={!report}>
            导出 Excel
          </Button>
        </Space>
        {report && (
          <div className="sr-meta-row">
            <div className={report.usdCnyRateLive === false ? 'sr-rate-bar sr-rate-bar-fallback' : 'sr-rate-bar sr-rate-bar-live'}>
              {report.rateNote}
            </div>
          </div>
        )}
      </div>

      <div className="sr-section">
        <div className="sr-section-head">
          <h3>年度收支</h3>
        </div>
        <Spin spinning={loading}>
          {yearTotal && (
            <div className="sr-year-kpis">
              <div className="sr-year-kpi">
                <div className="sr-year-kpi-label">广告费 ($)</div>
                <div className={`sr-year-kpi-value ${toneClass(yearTotal.adSpendUsd, 'cost')}`}>
                  {moneyUsd(yearTotal.adSpendUsd)}
                </div>
              </div>
              <div className="sr-year-kpi">
                <div className="sr-year-kpi-label">广告费 (¥)</div>
                <div className={`sr-year-kpi-value ${toneClass(yearTotal.adSpendUsd, 'cost')}`}>
                  {moneyCny(yearTotal.adSpendUsd, rate)}
                </div>
              </div>
              <div className="sr-year-kpi">
                <div className="sr-year-kpi-label">账面佣金 ($)</div>
                <div className={`sr-year-kpi-value ${toneClass(yearTotal.bookCommissionUsd, 'book')}`}>
                  {moneyUsd(yearTotal.bookCommissionUsd)}
                </div>
              </div>
              <div className="sr-year-kpi">
                <div className="sr-year-kpi-label">实收佣金 ($)</div>
                <div className={`sr-year-kpi-value ${toneClass(yearTotal.actualCommissionUsd, 'in')}`}>
                  {moneyUsd(yearTotal.actualCommissionUsd)}
                </div>
              </div>
              <div className="sr-year-kpi">
                <div className="sr-year-kpi-label">实收佣金 (¥)</div>
                <div className={`sr-year-kpi-value ${toneClass(yearTotal.actualCommissionUsd, 'in')}`}>
                  {moneyCny(yearTotal.actualCommissionUsd, rate)}
                </div>
              </div>
              <div className="sr-year-kpi">
                <div className="sr-year-kpi-label">可分配利润 (¥)</div>
                <div className={`sr-year-kpi-value ${toneClass(yearProfitCny, 'profit')}`}>
                  {moneyCnyAmount(yearProfitCny)}
                </div>
              </div>
            </div>
          )}
          <div className="sr-table-wrap">
            <table className="sr-table sr-year-table">
              <thead>
                <tr>
                  <th>月份</th>
                  <th>广告费 ($)</th>
                  <th>广告费 (¥)</th>
                  <th>账面佣金 ($)</th>
                  <th>失效佣金 ($)</th>
                  <th>应收佣金 ($)</th>
                  <th>实收佣金 ($)</th>
                  <th>实收佣金 (¥)</th>
                  <th>可分配利润 (¥)</th>
                </tr>
              </thead>
              <tbody>
                {months.map((row, index) => {
                  const prev = index > 0 ? months[index - 1].adSpendUsd : null;
                  const rowProfitCny = profitUsd(row) * rate;
                  return (
                    <tr key={row.month}>
                      <td className="sr-year-month">{monthLabel(row.month)}</td>
                      <td align="right">{renderSpend(row.adSpendUsd, prev)}</td>
                      <td align="right">{renderMoney(row.adSpendUsd * rate, 'cost', true)}</td>
                      <td align="right">{renderMoney(row.bookCommissionUsd, 'book')}</td>
                      <td align="right">{renderMoney(row.rejectedCommissionUsd, 'cost')}</td>
                      <td align="right">{renderMoney(row.receivableCommissionUsd, 'in')}</td>
                      <td align="right">{renderMoney(row.actualCommissionUsd, 'in')}</td>
                      <td align="right">{renderMoney(row.actualCommissionUsd * rate, 'in', true)}</td>
                      <td align="right">{renderMoney(rowProfitCny, 'profit', true)}</td>
                    </tr>
                  );
                })}
                {!months.length && !loading && (
                  <tr>
                    <td colSpan={9}>
                      <Empty description="暂无年度数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                    </td>
                  </tr>
                )}
              </tbody>
              {yearTotal && (
                <tfoot>
                  <tr className="sr-year-total">
                    <td>年合计</td>
                    <td align="right">{renderMoney(yearTotal.adSpendUsd, 'cost')}</td>
                    <td align="right">{renderMoney(yearTotal.adSpendUsd * rate, 'cost', true)}</td>
                    <td align="right">{renderMoney(yearTotal.bookCommissionUsd, 'book')}</td>
                    <td align="right">{renderMoney(yearTotal.rejectedCommissionUsd, 'cost')}</td>
                    <td align="right">{renderMoney(yearTotal.receivableCommissionUsd, 'in')}</td>
                    <td align="right">{renderMoney(yearTotal.actualCommissionUsd, 'in')}</td>
                    <td align="right">{renderMoney(yearTotal.actualCommissionUsd * rate, 'in', true)}</td>
                    <td align="right">{renderMoney(yearProfitCny, 'profit', true)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <p className="sr-tip">
            可分配利润 = 实收佣金 − 广告费。人民币按页头汇率折算。广告费旁的箭头相对上月：花费上升为红，下降为绿。
            {report?.notes.length ? ` ${report.notes.join(' ')}` : ''}
          </p>
        </Spin>
      </div>

      <div className="sr-section">
        <div className="sr-section-head">
          <h3>广告费（MCC · 年度）</h3>
        </div>
        <Table
          rowKey={(r) => r.mccLabel}
          size="small"
          loading={loading}
          columns={adColumns}
          dataSource={report?.adSpendRows ?? []}
          pagination={false}
          locale={{ emptyText: <Empty description="暂无广告数据源或当年无花费" /> }}
          summary={() =>
            report ? (
              <Table.Summary.Row style={{ background: '#f6ffed' }}>
                <Table.Summary.Cell index={0}>
                  <Typography.Text strong>合计</Typography.Text>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={1} />
                <Table.Summary.Cell index={2} align="right">
                  <Typography.Text strong>{moneyUsd(report.adSpendTotalUsd)}</Typography.Text>
                </Table.Summary.Cell>
              </Table.Summary.Row>
            ) : null
          }
        />
      </div>

      <div className="sr-section">
        <div className="sr-section-head">
          <h3>佣金明细（整年）</h3>
        </div>
        <Table
          rowKey="rowKey"
          size="small"
          loading={loading}
          columns={matrixColumns}
          dataSource={report?.matrixRows ?? []}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: <Empty description="暂无平台账号或当年无订单" /> }}
        />
      </div>
    </div>
  );
}
