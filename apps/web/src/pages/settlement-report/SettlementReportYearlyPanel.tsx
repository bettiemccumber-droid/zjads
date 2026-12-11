import { useCallback, useEffect, useState } from 'react';
import { Button, DatePicker, Empty, Select, Space, Spin, message } from 'antd';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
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

/** 未提现佣金 = 账面佣金 − 失效佣金 − 实收佣金 */
function unwithdrawnUsd(row: SettlementYearlyMonthRow) {
  return (
    Number(row.bookCommissionUsd || 0) -
    Number(row.rejectedCommissionUsd || 0) -
    Number(row.actualCommissionUsd || 0)
  );
}

function toneClass(value: number, tone: 'cost' | 'book' | 'in' | 'profit') {
  if (Math.abs(value) < 0.005) return 'sr-year-zero';
  if (tone === 'profit') return value < 0 ? 'sr-year-profit-neg' : 'sr-year-profit-pos';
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
  const yearUnwithdrawnUsd = yearTotal ? unwithdrawnUsd(yearTotal) : 0;

  const renderMoney = (value: number, tone: 'cost' | 'book' | 'in' | 'profit', asCny = false) => (
    <span className={toneClass(value, tone)}>{asCny ? moneyCnyAmount(value) : moneyUsd(value)}</span>
  );

  const profitCardClass = yearProfitCny < -0.005 ? 'is-neg' : yearProfitCny > 0.005 ? 'is-pos' : '';

  return (
    <div className="sr-year-page">
      <div className="sr-year-card">
        <div className="sr-year-head">
          <h2>年度收支</h2>
          <Space wrap>
            <DatePicker picker="year" value={year} onChange={(v) => v && setYear(v)} allowClear={false} />
            {isAdmin && (
              <Select
                style={{ minWidth: 160 }}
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
        </div>
        {report && <p className="sr-year-note">{report.rateNote}</p>}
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
                <div className="sr-year-kpi-label">失效佣金 ($)</div>
                <div className={`sr-year-kpi-value ${toneClass(yearTotal.rejectedCommissionUsd, 'cost')}`}>
                  {moneyUsd(yearTotal.rejectedCommissionUsd)}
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
                <div className="sr-year-kpi-label" title="账面佣金 − 失效佣金 − 实收佣金">
                  未提现佣金 ($)
                </div>
                <div className={`sr-year-kpi-value ${toneClass(yearUnwithdrawnUsd, yearUnwithdrawnUsd < -0.005 ? 'profit' : 'book')}`}>
                  {moneyUsd(yearUnwithdrawnUsd)}
                </div>
              </div>
              <div className={`sr-year-kpi ${profitCardClass}`}>
                <div className="sr-year-kpi-label">可分配利润 (¥)</div>
                <div className={`sr-year-kpi-value ${toneClass(yearProfitCny, 'profit')}`}>
                  {moneyCnyAmount(yearProfitCny)}
                </div>
              </div>
            </div>
          )}
          <div className="sr-year-table-wrap">
            <table className="sr-year-table">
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
                {months.map((row) => {
                  const rowProfitCny = profitUsd(row) * rate;
                  return (
                    <tr key={row.month}>
                      <td className="sr-year-month">{monthLabel(row.month)}</td>
                      <td align="right">{renderMoney(row.adSpendUsd, 'cost')}</td>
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
          <p className="sr-year-foot">
            未提现佣金 = 账面佣金 − 失效佣金 − 实收佣金。可分配利润 = 实收佣金 − 广告费。人民币按页头汇率折算。
          </p>
        </Spin>
      </div>
    </div>
  );
}
