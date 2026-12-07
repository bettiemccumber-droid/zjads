import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Empty,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Tooltip,
  message,
} from 'antd';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import {
  DownloadOutlined,
  ReloadOutlined,
  SaveOutlined,
  EditOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { api, type ApiResult } from '../../api/client';
import { exportSettlementMonthlyExcel } from '../../utils/exportSettlementMonthly';
import {
  buildDetailColumns,
  buildEmployeeAdSpendSummary,
  buildEmployeeSummaryColumns,
} from './settlement-company-summary.util';
import type { DisplayColumn } from './settlement-company-summary.util';
import './settlement-report.css';

export interface SettlementMonthlyAdSpendRow {
  mccLabel: string;
  currency: string;
  librarySpendUsd: number;
  adjustmentUsd: number;
  spendUsd: number;
  ownerUserId?: number;
  ownerUsername?: string;
  adSourceId: number;
  splitBindingPending?: boolean;
}

export interface SettlementMonthlyColumn {
  key: string;
  label: string;
  platformName: string;
  accountHint: string;
  ownerUserId?: number;
  ownerUsername?: string;
}

type CompanyMatrixMode = 'summary' | 'detail';

type CommissionHalfDraft = Record<string, { usdH1: number; usdH2: number }>;
type HalfDraftKind = 'actual' | 'receivable';

export interface SettlementMonthlyMatrixRow {
  rowKey: string;
  label: string;
  rowType: 'money' | 'text';
  values: Record<string, number>;
  textValues?: Record<string, string>;
  totalUsd: number;
}

export interface SettlementMonthlyReport {
  month: string;
  usdCnyRate: number;
  rateNote: string;
  usdCnyRateLive?: boolean;
  adSpendRows: SettlementMonthlyAdSpendRow[];
  adSpendTotalUsd: number;
  rebateAdSpendUsd: number;
  activeCampaignCount: number;
  columns: SettlementMonthlyColumn[];
  matrixRows: SettlementMonthlyMatrixRow[];
  distributableProfitBookUsd: number;
  distributableProfitBookCny: number;
  actualCommissionTotalUsd: number;
  canEditActualCommission: boolean;
  canEditAdSpend: boolean;
  canEditPayoutInfo?: boolean;
  adSpendSplitPending?: boolean;
  startDate?: string;
  endDate?: string;
}

export interface EmployeeOption {
  id: number;
  username: string;
}

export interface SettlementClassicMonthlyPanelProps {
  isAdmin: boolean;
  effectiveScopeUserId: number | null;
  employees: EmployeeOption[];
  scopeUserId: number | null;
  onScopeChange: (userId: number | null) => void;
}


type AdSpendDraftLine = {
  adSourceId: number;
  librarySpendUsd: number;
  adjustmentUsd: number;
  spendUsd: number;
};

type PayoutDraft = Record<string, { payeeName: string; bankAccount: string }>;

interface PaymentsSyncPlatformResult {
  platform: string;
  synced: number;
  failed: number;
  lines: Array<{
    displayName: string;
    affiliateAlias: string;
    receivableUsd: number;
    actualUsd: number;
    error?: string;
  }>;
}

interface PaymentsSyncResult {
  month: string;
  source?: 'commission_payout_snapshot' | 'live_api';
  /** 打款无应收时已用本月订单回填 */
  receivableFromOrders?: boolean;
  /** 联盟实收为空时已用佣金打款缓存 Paid 补实收 */
  actualFromPayoutCache?: boolean;
  platforms: PaymentsSyncPlatformResult[];
}

function fmtUsd(v: number) {
  return `$${Number(v).toFixed(2)}`;
}

/** $0 用淡色，有金额用深色，避免整表扫零 */
function moneyClass(base: string, value: number) {
  return Math.abs(Number(value) || 0) < 0.005 ? `${base} sr-money-empty` : `${base} sr-money-live`;
}

/**
 * 把打款同步结果收成一句短提示。
 */
function summarizePaymentsSync(result: PaymentsSyncResult): {
  type: 'success' | 'warning' | 'error';
  text: string;
} {
  const platforms = result.platforms ?? [];
  const synced = platforms.reduce((sum, p) => sum + (p.synced || 0), 0);
  const failed = platforms.reduce((sum, p) => sum + (p.failed || 0), 0);
  const recv = platforms.reduce(
    (sum, p) => sum + p.lines.reduce((s, line) => s + (line.receivableUsd || 0), 0),
    0,
  );
  const actual = platforms.reduce(
    (sum, p) => sum + p.lines.reduce((s, line) => s + (line.actualUsd || 0), 0),
    0,
  );
  const failedNames = platforms
    .filter((p) => p.failed > 0)
    .map((p) => p.platform)
    .slice(0, 4);
  const fromCache = result.source !== 'live_api' || result.actualFromPayoutCache;
  const sourceParts: string[] = [];
  if (result.actualFromPayoutCache) sourceParts.push('实收来自打款缓存 Paid');
  if (result.receivableFromOrders) sourceParts.push('应收来自本月订单');
  if (!sourceParts.length) {
    sourceParts.push(fromCache && result.source !== 'live_api' ? '佣金打款缓存' : '按月打联盟');
  }
  const sourceHint = `（${sourceParts.join('；')}）`;
  if (synced === 0 && failed === 0) {
    return { type: 'warning', text: '没有可同步的联盟账号打款数据' };
  }
  if (failed > 0 && synced === 0 && !result.receivableFromOrders && !result.actualFromPayoutCache) {
    return {
      type: 'error',
      text: result.source !== 'live_api'
        ? `未能从佣金打款缓存填入（${failedNames.join('、') || '全部'}）。请先打开「佣金打款情况」点同步，再回结算页重试。`
        : `打款同步失败（${failedNames.join('、') || '全部平台'}）。请检查账号 Token 后重试。`,
    };
  }
  const failHint = failed > 0 ? `；${failed} 个账号未写入（${failedNames.join('、')}）` : '';
  if (recv <= 0 && actual <= 0) {
    return {
      type: 'warning',
      text: `本月应收/实收仍为 $0。实收只认打款日：若「佣金打款」里钱在 9 月，请把结算月切到 2026-09 再点同步/一键核算。${failHint}`,
    };
  }
  const actualHint =
    actual <= 0
      ? '；实收 $0（本月无 Paid——有打款的月份例如 9 月请切换后再同步）'
      : '';
  return {
    type: failed > 0 || actual <= 0 ? 'warning' : 'success',
    text: `已填入${sourceHint}：应收 $${recv.toFixed(2)}，实收 $${actual.toFixed(2)}${actualHint}${failHint}`,
  };
}

function fmtCny(v: number, rate: number) {
  return `¥${(Number(v) * rate).toFixed(2)}`;
}

function profitClass(v: number) {
  if (v < 0) return 'sr-profit-negative';
  if (v > 0) return 'sr-profit-positive';
  return '';
}

/**
 * 竞品式月度结算报表（广告费表 + USD/CNY 双列佣金矩阵）
 */
export default function SettlementClassicMonthlyPanel({
  isAdmin,
  effectiveScopeUserId,
  employees,
  scopeUserId,
  onScopeChange,
}: SettlementClassicMonthlyPanelProps) {
  const [month, setMonth] = useState<Dayjs>(() => dayjs().startOf('month'));
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<SettlementMonthlyReport | null>(null);
  const [actualDraft, setActualDraft] = useState<CommissionHalfDraft>({});
  const [receivableDraft, setReceivableDraft] = useState<CommissionHalfDraft>({});
  const [savingActual, setSavingActual] = useState(false);
  const [savingReceivable, setSavingReceivable] = useState(false);
  const [generatedAt, setGeneratedAt] = useState<string>('');
  /** 全公司默认汇总；细分才展开各渠道列 */
  const [companyMatrixMode, setCompanyMatrixMode] = useState<CompanyMatrixMode>('summary');
  /** 打开/刷新报表时的基准值，用于恢复与手填高亮 */
  const [systemReceivable, setSystemReceivable] = useState<CommissionHalfDraft>({});
  const [systemActual, setSystemActual] = useState<CommissionHalfDraft>({});
  /** 最近一次成功写入后端的快照，用于判断是否需要保存 */
  const [persistedReceivable, setPersistedReceivable] = useState<CommissionHalfDraft>({});
  const [persistedActual, setPersistedActual] = useState<CommissionHalfDraft>({});
  /** 格式 kind:colKey:usdH1|usdH2 */
  const [activeCommissionCell, setActiveCommissionCell] = useState<string | null>(null);
  /** 格式 colKey:payeeName|bankAccount */
  const [activePayoutCell, setActivePayoutCell] = useState<string | null>(null);
  /** 本次会话内改过的半月格，保证保存前后手填样式一致 */
  const [localManualHalfKeys, setLocalManualHalfKeys] = useState<Set<string>>(() => new Set());
  const [adSpendDraft, setAdSpendDraft] = useState<AdSpendDraftLine[]>([]);
  const [rebateDraft, setRebateDraft] = useState(0);
  const [savingAdSpend, setSavingAdSpend] = useState(false);
  const [payoutDraft, setPayoutDraft] = useState<PayoutDraft>({});
  const [savingPayout, setSavingPayout] = useState(false);
  const [syncingPayments, setSyncingPayments] = useState(false);
  const [syncingAdSpend, setSyncingAdSpend] = useState(false);
  const [syncingAccount, setSyncingAccount] = useState(false);
  const [paymentsSyncNote, setPaymentsSyncNote] = useState<{
    type: 'success' | 'warning' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [adSpendSyncNote, setAdSpendSyncNote] = useState<{
    type: 'success' | 'warning' | 'error' | 'info';
    text: string;
  } | null>(null);

  const monthStr = month.format('YYYY-MM');

  const loadReport = useCallback(async (refreshFx = false) => {
    setLoading(true);
    try {
      const params: Record<string, string> = { month: monthStr };
      if (effectiveScopeUserId != null) {
        params.userId = String(effectiveScopeUserId);
      }
      if (refreshFx) {
        params.refreshFx = '1';
      }
      const { data } = await api.get<ApiResult<SettlementMonthlyReport>>(
        '/reports/settlement-monthly',
        { params },
      );
      if (!data.success) {
        message.error(data.message || '加载失败');
        return;
      }
      setReport(data.data);
      setGeneratedAt(dayjs().format('YYYY-MM-DD HH:mm:ss'));
    } catch {
      message.error('加载结算报表失败');
    } finally {
      setLoading(false);
    }
  }, [monthStr, effectiveScopeUserId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  useEffect(() => {
    setPaymentsSyncNote(null);
    setAdSpendSyncNote(null);
  }, [monthStr, effectiveScopeUserId]);

  /**
   * 从 Google Ads API 拉本月广告费，写入后再刷新报表。
   * 全员会串行打很多子账号，可能很久；建议按员工同步。
   */
  const syncGoogleAdsSpend = useCallback(async () => {
    const companyWide = isAdmin && scopeUserId == null;
    if (companyWide) {
      const ok = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: '全员同步 Google 广告费？',
          content:
            '会逐个拉全部员工的 Google 子账号，可能要很久并一直转圈。建议上方改选某个员工再同步。仍要全员继续吗？',
          okText: '继续全员同步',
          cancelText: '取消',
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        });
      });
      if (!ok) return;
    }
    setSyncingAdSpend(true);
    setAdSpendSyncNote({
      type: 'info',
      text: companyWide
        ? '正在为全员同步 Google 广告费（较慢，请耐心等待）…'
        : '正在从 Google Ads API 同步广告费…',
    });
    try {
      const body: { month: string; userId?: string } = { month: monthStr };
      if (effectiveScopeUserId != null) {
        body.userId = String(effectiveScopeUserId);
      }
      const { data } = await api.post<
        ApiResult<{
          upserted: number;
          costUsd: number;
          syncedCount: number;
          noPermissionCount: number;
          failedCount: number;
          customers: Array<{
            customerId: string;
            upserted: number;
            costUsd: number;
            status: 'synced' | 'no_permission' | 'failed' | 'skipped';
            error?: string;
          }>;
        }>
      >('/reports/settlement-monthly/sync-google-ads-spend', body, { timeout: 300_000 });
      if (!data.success) {
        setAdSpendSyncNote({ type: 'error', text: data.message || '广告费同步失败' });
        message.error(data.message || '广告费同步失败');
        return;
      }
      const synced = data.data.syncedCount ?? 0;
      const noPerm = data.data.noPermissionCount ?? 0;
      const failed = data.data.failedCount ?? 0;
      const cost = Number(data.data.costUsd ?? 0).toFixed(2);
      const parts = [`API 成功 ${synced} 个（$${cost}）`];
      if (noPerm > 0) parts.push(`无权限沿用 Sheet ${noPerm} 个`);
      if (failed > 0) parts.push(`其它失败 ${failed} 个`);
      const text = parts.join('；');
      const noteType = failed > 0 ? 'error' : noPerm > 0 ? 'warning' : 'success';
      setAdSpendSyncNote({ type: noteType, text });
      if (failed > 0) message.error(text);
      else if (noPerm > 0) message.warning(text);
      else message.success(text);
      await loadReport();
    } catch (error) {
      const raw =
        typeof error === 'object' && error && 'response' in error
          ? (error as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      const text = typeof raw === 'string' && raw ? raw : '广告费同步失败或超时，请稍后重试';
      setAdSpendSyncNote({ type: 'error', text });
      message.error(text);
    } finally {
      setSyncingAdSpend(false);
    }
  }, [isAdmin, scopeUserId, monthStr, effectiveScopeUserId, loadReport]);

  /**
   * 从各联盟 Payment API 拉应收/实收，写入后再刷新报表。
   */
  const syncPayments = useCallback(async () => {
    setSyncingPayments(true);
    const companyWide = isAdmin && scopeUserId == null;
    setPaymentsSyncNote({
      type: 'info',
      text: companyWide
        ? '正在为全员填入：只读佣金打款缓存 + 本月订单补应收（不打联盟）…'
        : '正在填入：实收优先佣金打款缓存；无该月 Paid 才打联盟；应收按本月订单补…',
    });
    try {
      const body: { month: string; userId?: string } = { month: monthStr };
      if (effectiveScopeUserId != null) {
        body.userId = String(effectiveScopeUserId);
      }
      const { data } = await api.post<ApiResult<PaymentsSyncResult>>(
        '/reports/settlement-monthly/sync-all-payments',
        body,
        { timeout: companyWide ? 120_000 : 300_000 },
      );
      if (!data.success) {
        setPaymentsSyncNote({ type: 'error', text: data.message || '打款同步失败' });
        message.error(data.message || '打款同步失败');
        return;
      }
      const summary = summarizePaymentsSync(data.data);
      setPaymentsSyncNote(summary);
      if (summary.type === 'success') message.success(summary.text);
      else if (summary.type === 'warning') message.warning(summary.text);
      else message.error(summary.text);
      await loadReport();
    } catch (error) {
      const raw =
        typeof error === 'object' && error && 'response' in error
          ? (error as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      const text = typeof raw === 'string' && raw ? raw : '打款同步失败或超时，请稍后重试';
      setPaymentsSyncNote({ type: 'error', text });
      message.error(text);
    } finally {
      setSyncingPayments(false);
    }
  }, [effectiveScopeUserId, isAdmin, loadReport, monthStr, scopeUserId]);

  /**
   * 一键核算：单员工 = Google 广告费 + 应收/实收；全公司跳过 Google API（防卡死），只填应收/实收。
   */
  const syncAccount = useCallback(async () => {
    setSyncingAccount(true);
    const companyWide = isAdmin && scopeUserId == null;
    setSyncingAdSpend(!companyWide);
    setSyncingPayments(true);
    if (companyWide) {
      setAdSpendSyncNote({
        type: 'info',
        text: '全员一键核算不拉 Google 广告费（沿用库内）；正在填应收/实收…',
      });
      setPaymentsSyncNote({
        type: 'info',
        text: '正在为全员填应收/实收（只读打款缓存 + 订单补应收，不打联盟）…',
      });
    } else {
      setAdSpendSyncNote({ type: 'info', text: '正在同步 Google 广告费…' });
      setPaymentsSyncNote({
        type: 'info',
        text: '广告费完成后填应收/实收（实收先读打款缓存；无 Paid 才打联盟）…',
      });
    }
    try {
      const body: { month: string; userId?: string } = { month: monthStr };
      if (effectiveScopeUserId != null) {
        body.userId = String(effectiveScopeUserId);
      }
      const { data } = await api.post<
        ApiResult<{
          skippedGoogleAdsApi?: boolean;
          adSpend: {
            syncedCount: number;
            noPermissionCount: number;
            failedCount: number;
            costUsd: number;
            mccBoundCount: number;
          };
          payments: PaymentsSyncResult;
        }>
      >('/reports/settlement-monthly/sync-account', body, {
        timeout: companyWide ? 180_000 : 600_000,
      });
      if (!data.success) {
        setAdSpendSyncNote({ type: 'error', text: data.message || '核算失败' });
        setPaymentsSyncNote({ type: 'error', text: data.message || '核算失败' });
        message.error(data.message || '核算失败');
        return;
      }
      const skippedAds = Boolean(data.data.skippedGoogleAdsApi) || companyWide;
      const ad = data.data.adSpend;
      let adText: string;
      let adType: 'success' | 'warning' | 'error' = 'success';
      if (skippedAds) {
        adText = '广告费：沿用库内（全员未拉 Google API；要刷新请点「同步广告费」或选员工）';
        adType = 'warning';
      } else {
        const adParts = [`API ${ad.syncedCount} 个（$${Number(ad.costUsd ?? 0).toFixed(2)}）`];
        if (ad.mccBoundCount > 0) adParts.push(`新绑 MCC ${ad.mccBoundCount}`);
        if (ad.noPermissionCount > 0) adParts.push(`无权限沿用 Sheet ${ad.noPermissionCount}`);
        if (ad.failedCount > 0) adParts.push(`失败 ${ad.failedCount}`);
        adText = `广告费：${adParts.join('，')}`;
        adType = ad.failedCount > 0 ? 'error' : ad.noPermissionCount > 0 ? 'warning' : 'success';
      }
      setAdSpendSyncNote({ type: adType, text: adText });

      const paySummary = summarizePaymentsSync(data.data.payments);
      setPaymentsSyncNote(paySummary);

      const overall =
        (!skippedAds && ad.failedCount > 0) || paySummary.type === 'error'
          ? 'error'
          : skippedAds || ad.noPermissionCount > 0 || paySummary.type === 'warning'
            ? 'warning'
            : 'success';
      const overallText = `${adText}；${paySummary.text}`;
      if (overall === 'success') message.success(overallText);
      else if (overall === 'warning') message.warning(overallText);
      else message.error(overallText);
      await loadReport();
    } catch (error) {
      const raw =
        typeof error === 'object' && error && 'response' in error
          ? (error as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      const text = typeof raw === 'string' && raw ? raw : '一键核算失败或超时，请稍后重试';
      setAdSpendSyncNote({ type: 'error', text });
      setPaymentsSyncNote({ type: 'error', text });
      message.error(text);
    } finally {
      setSyncingAccount(false);
      setSyncingAdSpend(false);
      setSyncingPayments(false);
    }
  }, [effectiveScopeUserId, isAdmin, loadReport, monthStr, scopeUserId]);

  useEffect(() => {
    if (!report) return;
    const actualH1 = report.matrixRows.find((r) => r.rowKey === 'actual_h1')?.values ?? {};
    const actualH2 = report.matrixRows.find((r) => r.rowKey === 'actual_h2')?.values ?? {};
    const recvH1 = report.matrixRows.find((r) => r.rowKey === 'recv_h1')?.values ?? {};
    const recvH2 = report.matrixRows.find((r) => r.rowKey === 'recv_h2')?.values ?? {};
    const actual: CommissionHalfDraft = {};
    const receivable: CommissionHalfDraft = {};
    for (const c of report.columns) {
      actual[c.key] = { usdH1: actualH1[c.key] ?? 0, usdH2: actualH2[c.key] ?? 0 };
      receivable[c.key] = { usdH1: recvH1[c.key] ?? 0, usdH2: recvH2[c.key] ?? 0 };
    }
    setActualDraft(actual);
    setReceivableDraft(receivable);
    const actualClone = JSON.parse(JSON.stringify(actual)) as CommissionHalfDraft;
    const receivableClone = JSON.parse(JSON.stringify(receivable)) as CommissionHalfDraft;
    setSystemActual(actualClone);
    setSystemReceivable(receivableClone);
    setPersistedActual(actualClone);
    setPersistedReceivable(receivableClone);
    setLocalManualHalfKeys(new Set());
    setAdSpendDraft(
      report.adSpendRows.map((r) => ({
        adSourceId: r.adSourceId,
        librarySpendUsd: r.librarySpendUsd,
        adjustmentUsd: r.adjustmentUsd,
        spendUsd: r.spendUsd,
      })),
    );
    setRebateDraft(report.rebateAdSpendUsd ?? 0);
    const payeeRow = report.matrixRows.find((r) => r.rowKey === 'payee');
    const bankRow = report.matrixRows.find((r) => r.rowKey === 'bank');
    const payout: PayoutDraft = {};
    for (const c of report.columns) {
      payout[c.key] = {
        payeeName: payeeRow?.textValues?.[c.key]?.trim() ?? '',
        bankAccount: bankRow?.textValues?.[c.key]?.trim() ?? '',
      };
    }
    setPayoutDraft(payout);
  }, [report]);

  const rate = report?.usdCnyRate ?? 6.7;
  const isCompanyWide = isAdmin && scopeUserId == null;
  const matrixMode: CompanyMatrixMode = isCompanyWide ? companyMatrixMode : 'detail';
  const isSummaryView = matrixMode === 'summary';
  const canEdit = (report?.canEditActualCommission ?? false) && !isSummaryView;
  const canEditAdSpend = (report?.canEditAdSpend ?? false) && !isSummaryView;
  const canEditPayout = (report?.canEditPayoutInfo ?? report?.canEditActualCommission ?? false) && !isSummaryView;
  const accountCols = report?.columns ?? [];

  const cols: DisplayColumn[] = useMemo(() => {
    if (!accountCols.length) return [];
    return isSummaryView
      ? buildEmployeeSummaryColumns(accountCols)
      : buildDetailColumns(accountCols);
  }, [accountCols, isSummaryView]);

  const sourceKeysByCol = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of cols) m.set(c.key, c.sourceKeys);
    return m;
  }, [cols]);

  const adSpendDisplayRows = useMemo(() => {
    const rows = report?.adSpendRows ?? [];
    if (!isSummaryView || !isCompanyWide) {
      return rows.map((r, i) => {
        const draft = adSpendDraft[i];
        return {
          key: String(r.adSourceId),
          mccLabel: r.mccLabel,
          currency: r.currency,
          librarySpendUsd: draft?.librarySpendUsd ?? r.librarySpendUsd,
          adjustmentUsd: draft?.adjustmentUsd ?? r.adjustmentUsd,
          spendUsd: draft?.spendUsd ?? r.spendUsd,
          ownerUserId: r.ownerUserId,
          mccCount: 1,
          adSourceId: r.adSourceId,
          splitBindingPending: r.splitBindingPending,
        };
      });
    }
    const draftBySourceId = new Map(
      adSpendDraft.map((d) => [d.adSourceId, d] as const),
    );
    return buildEmployeeAdSpendSummary(rows, draftBySourceId).map((r) => ({
      ...r,
      adSourceId: undefined as number | undefined,
      splitBindingPending: false,
    }));
  }, [adSpendDraft, isCompanyWide, isSummaryView, report?.adSpendRows]);

  const rowMap = useMemo(() => {
    const m = new Map<string, SettlementMonthlyMatrixRow>();
    for (const r of report?.matrixRows ?? []) {
      m.set(r.rowKey, r);
    }
    return m;
  }, [report?.matrixRows]);

  const actualTotalUsd = useMemo(
    () =>
      Object.values(actualDraft).reduce((s, h) => s + (h.usdH1 || 0) + (h.usdH2 || 0), 0),
    [actualDraft],
  );

  const receivableTotalUsd = useMemo(
    () =>
      Object.values(receivableDraft).reduce((s, h) => s + (h.usdH1 || 0) + (h.usdH2 || 0), 0),
    [receivableDraft],
  );

  const adSpendTotalDraft = useMemo(
    () => adSpendDraft.reduce((s, r) => s + (r.spendUsd || 0), 0),
    [adSpendDraft],
  );

  const bookCommissionTotal = rowMap.get('book')?.totalUsd ?? 0;
  const distributableBookUsd = bookCommissionTotal - adSpendTotalDraft;

  const distributableActualUsd = adSpendTotalDraft * -1 + actualTotalUsd;
  const distributableActualCny = distributableActualUsd * rate;

  const patchAdSpendLine = (adSourceId: number, patch: Partial<AdSpendDraftLine>) => {
    setAdSpendDraft((prev) =>
      prev.map((row) => (row.adSourceId === adSourceId ? { ...row, ...patch } : row)),
    );
  };

  const savePayoutInfo = async (opts?: { silent?: boolean }) => {
    if (!canEditPayout || !report) return;
    setSavingPayout(true);
    try {
      const lines = report.columns.map((c) => ({
        channelAccountId: Number(c.key),
        payeeName: payoutDraft[c.key]?.payeeName ?? '',
        bankAccount: payoutDraft[c.key]?.bankAccount ?? '',
      }));
      const body: { lines: typeof lines; userId?: string } = { lines };
      if (effectiveScopeUserId != null) {
        body.userId = String(effectiveScopeUserId);
      }
      const { data } = await api.put<ApiResult<{ saved: boolean }>>(
        '/reports/settlement-monthly/payout-info',
        body,
      );
      if (!data.success) {
        message.error(data.message || '保存失败');
        return;
      }
      if (!opts?.silent) {
        message.success('收款信息已保存');
        await loadReport();
      }
    } catch {
      message.error('保存收款信息失败');
    } finally {
      setSavingPayout(false);
    }
  };

  const saveAdSpend = async () => {
    if (!canEditAdSpend) return;
    setSavingAdSpend(true);
    try {
      const body: {
        month: string;
        lines: Array<{ adSourceId: number; adjustmentUsd: number; spendUsd: number }>;
        rebateAdSpendUsd: number;
        userId?: string;
      } = {
        month: monthStr,
        lines: adSpendDraft.map(({ adSourceId, adjustmentUsd, spendUsd }) => ({
          adSourceId,
          adjustmentUsd,
          spendUsd,
        })),
        rebateAdSpendUsd: rebateDraft,
      };
      if (effectiveScopeUserId != null) {
        body.userId = String(effectiveScopeUserId);
      }
      const { data } = await api.put<ApiResult<unknown>>('/reports/settlement-monthly/ad-spend', body);
      if (!data.success) {
        message.error(data.message || '保存失败');
        return;
      }
      message.success('广告费已保存');
      await loadReport();
    } catch {
      message.error('保存广告费失败');
    } finally {
      setSavingAdSpend(false);
    }
  };

  const cloneHalfDraft = (src: CommissionHalfDraft): CommissionHalfDraft =>
    JSON.parse(JSON.stringify(src)) as CommissionHalfDraft;

  const halfDraftsEqual = (a: CommissionHalfDraft, b: CommissionHalfDraft): boolean => {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      const x = a[key] ?? { usdH1: 0, usdH2: 0 };
      const y = b[key] ?? { usdH1: 0, usdH2: 0 };
      if (Math.abs(x.usdH1 - y.usdH1) > 0.0001 || Math.abs(x.usdH2 - y.usdH2) > 0.0001) {
        return false;
      }
    }
    return true;
  };

  const saveReceivable = async (opts?: {
    silent?: boolean;
    toast?: boolean;
    draft?: CommissionHalfDraft;
  }) => {
    if (!report?.canEditActualCommission) return;
    setSavingReceivable(true);
    try {
      const source = opts?.draft ?? receivableDraft;
      const halfValues: CommissionHalfDraft = {};
      for (const c of report.columns) {
        halfValues[c.key] = source[c.key] ?? { usdH1: 0, usdH2: 0 };
      }
      const body: { month: string; halfValues: CommissionHalfDraft; userId?: string } = {
        month: monthStr,
        halfValues,
      };
      if (effectiveScopeUserId != null) {
        body.userId = String(effectiveScopeUserId);
      }
      const { data } = await api.put<ApiResult<{ halfValues: CommissionHalfDraft }>>(
        '/reports/settlement-monthly/receivable-commission',
        body,
      );
      if (!data.success) {
        message.error(data.message || '保存失败');
        return false;
      }
      const saved = cloneHalfDraft(source);
      setPersistedReceivable(saved);
      if (opts?.toast) {
        message.success('保存成功');
      } else if (!opts?.silent) {
        message.success('应收佣金已保存');
        await loadReport();
      }
      return true;
    } catch {
      message.error('保存应收佣金失败');
      return false;
    } finally {
      setSavingReceivable(false);
    }
  };

  const saveActual = async (opts?: {
    silent?: boolean;
    toast?: boolean;
    draft?: CommissionHalfDraft;
  }) => {
    if (!report?.canEditActualCommission) return;
    setSavingActual(true);
    try {
      const source = opts?.draft ?? actualDraft;
      const halfValues: CommissionHalfDraft = {};
      for (const c of report.columns) {
        halfValues[c.key] = source[c.key] ?? { usdH1: 0, usdH2: 0 };
      }
      const body: { month: string; halfValues: CommissionHalfDraft; userId?: string } = {
        month: monthStr,
        halfValues,
      };
      if (effectiveScopeUserId != null) {
        body.userId = String(effectiveScopeUserId);
      }
      const { data } = await api.put<ApiResult<{ halfValues: CommissionHalfDraft }>>(
        '/reports/settlement-monthly/actual-commission',
        body,
      );
      if (!data.success) {
        message.error(data.message || '保存失败');
        return false;
      }
      const saved = cloneHalfDraft(source);
      setPersistedActual(saved);
      if (opts?.toast) {
        message.success('保存成功');
      } else if (!opts?.silent) {
        message.success('实收佣金已保存');
        await loadReport();
      }
      return true;
    } catch {
      message.error('保存实收佣金失败');
      return false;
    } finally {
      setSavingActual(false);
    }
  };

  const handleExport = () => {
    if (!report) return;
    exportSettlementMonthlyExcel({
      month: report.month,
      usdCnyRate: report.usdCnyRate,
      rateNote: report.rateNote,
      adSpendRows: adSpendDraft.map((r, i) => {
        const meta = report.adSpendRows[i];
        return {
          mccLabel: meta?.mccLabel ?? '',
          currency: meta?.currency ?? 'USD',
          librarySpendUsd: r.librarySpendUsd,
          adjustmentUsd: r.adjustmentUsd,
          spendUsd: r.spendUsd,
        };
      }),
      adSpendTotalUsd: adSpendTotalDraft,
      columns: report.columns,
      matrixRows: report.matrixRows
        .filter((r) => r.rowType === 'money' || r.rowType === 'text')
        .map((r) => {
          if (r.rowKey === 'payee') {
            return {
              ...r,
              textValues: Object.fromEntries(
                report.columns.map((c) => [c.key, payoutDraft[c.key]?.payeeName ?? '']),
              ),
            };
          }
          if (r.rowKey === 'bank') {
            return {
              ...r,
              textValues: Object.fromEntries(
                report.columns.map((c) => [c.key, payoutDraft[c.key]?.bankAccount ?? '']),
              ),
            };
          }
          return r;
        }),
      distributableProfitBookUsd: distributableBookUsd,
      distributableProfitBookCny: distributableBookUsd * rate,
    });
  };

  const draftFor = (kind: HalfDraftKind) =>
    kind === 'actual' ? actualDraft : receivableDraft;

  const setDraftFor = (kind: HalfDraftKind) =>
    kind === 'actual' ? setActualDraft : setReceivableDraft;

  const resolveSourceKeys = (colKey: string) => sourceKeysByCol.get(colKey) ?? [colKey];

  const cellUsd = (rowKey: string, colKey: string, kind: HalfDraftKind = 'actual') => {
    const draft = draftFor(kind);
    const keys = resolveSourceKeys(colKey);
    const sumDraft = (field: 'usdH1' | 'usdH2' | 'both') =>
      keys.reduce((s, k) => {
        if (field === 'both') return s + (draft[k]?.usdH1 ?? 0) + (draft[k]?.usdH2 ?? 0);
        return s + (draft[k]?.[field] ?? 0);
      }, 0);

    if (rowKey === 'actual_total' && kind === 'actual') return sumDraft('both');
    if (rowKey === 'recv_total' && kind === 'receivable') return sumDraft('both');
    if (rowKey === 'actual_h1' && kind === 'actual') return sumDraft('usdH1');
    if (rowKey === 'recv_h1' && kind === 'receivable') return sumDraft('usdH1');
    if (rowKey === 'actual_h2' && kind === 'actual') return sumDraft('usdH2');
    if (rowKey === 'recv_h2' && kind === 'receivable') return sumDraft('usdH2');

    const values = rowMap.get(rowKey)?.values ?? {};
    return Math.round(keys.reduce((s, k) => s + (values[k] ?? 0), 0) * 100) / 100;
  };

  const rowTotal = (rowKey: string, kind: HalfDraftKind = 'actual') => {
    const draft = draftFor(kind);
    if (kind === 'actual' && rowKey === 'actual_h1') {
      return Object.values(draft).reduce((s, h) => s + h.usdH1, 0);
    }
    if (kind === 'actual' && rowKey === 'actual_h2') {
      return Object.values(draft).reduce((s, h) => s + h.usdH2, 0);
    }
    if (kind === 'actual' && rowKey === 'actual_total') {
      return actualTotalUsd;
    }
    if (kind === 'receivable' && rowKey === 'recv_h1') {
      return Object.values(draft).reduce((s, h) => s + h.usdH1, 0);
    }
    if (kind === 'receivable' && rowKey === 'recv_h2') {
      return Object.values(draft).reduce((s, h) => s + h.usdH2, 0);
    }
    if (kind === 'receivable' && rowKey === 'recv_total') {
      return receivableTotalUsd;
    }
    return rowMap.get(rowKey)?.totalUsd ?? 0;
  };

  const systemDraftFor = (kind: HalfDraftKind) =>
    kind === 'actual' ? systemActual : systemReceivable;

  const commissionCellKey = (
    kind: HalfDraftKind,
    colKey: string,
    field: 'usdH1' | 'usdH2',
  ) => `${kind}:${colKey}:${field}`;

  const persistedFor = (kind: HalfDraftKind) =>
    kind === 'actual' ? persistedActual : persistedReceivable;

  const markHalfManualLocal = (kind: HalfDraftKind, colKey: string, field: 'usdH1' | 'usdH2') => {
    const key = commissionCellKey(kind, colKey, field);
    setLocalManualHalfKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const clearHalfManualLocal = (kind: HalfDraftKind, colKey: string, field: 'usdH1' | 'usdH2') => {
    const key = commissionCellKey(kind, colKey, field);
    setLocalManualHalfKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  const isHalfManual = (colKey: string, field: 'usdH1' | 'usdH2', kind: HalfDraftKind) => {
    const key = commissionCellKey(kind, colKey, field);
    const draft = draftFor(kind)[colKey]?.[field] ?? 0;
    const sys = systemDraftFor(kind)[colKey]?.[field] ?? 0;
    const persisted = persistedFor(kind)[colKey]?.[field] ?? 0;
    if (localManualHalfKeys.has(key)) return true;
    if (Math.abs(draft - sys) > 0.0001) return true;
    if (Math.abs(draft - persisted) > 0.0001) return true;
    return false;
  };

  const saveCommissionKind = async (
    kind: HalfDraftKind,
    opts?: { silent?: boolean; toast?: boolean; draft?: CommissionHalfDraft },
  ) => {
    if (kind === 'receivable') {
      await saveReceivable(opts);
    } else {
      await saveActual(opts);
    }
  };

  const resetCommissionHalf = (
    colKey: string,
    field: 'usdH1' | 'usdH2',
    kind: HalfDraftKind,
  ) => {
    const setDraft = setDraftFor(kind);
    const sys = systemDraftFor(kind)[colKey] ?? { usdH1: 0, usdH2: 0 };
    setDraft((prev) => {
      const next: CommissionHalfDraft = {
        ...prev,
        [colKey]: {
          usdH1: field === 'usdH1' ? sys.usdH1 : (prev[colKey]?.usdH1 ?? 0),
          usdH2: field === 'usdH2' ? sys.usdH2 : (prev[colKey]?.usdH2 ?? 0),
        },
      };
      if (!halfDraftsEqual(next, persistedFor(kind))) {
        void saveCommissionKind(kind, { silent: true, toast: true, draft: next });
      }
      return next;
    });
    clearHalfManualLocal(kind, colKey, field);
    setActiveCommissionCell(null);
  };

  type MatrixValueLayout = 'singleUsd' | 'usdCny';

  const renderEditableUsdCell = (
    cKey: string,
    rowKey: string,
    kind: HalfDraftKind,
    field: 'usdH1' | 'usdH2',
    layout: MatrixValueLayout,
  ) => {
    const draft = draftFor(kind);
    const setDraft = setDraftFor(kind);
    const usd = cellUsd(rowKey, cKey, kind);
    const canClickEdit = canEdit;
    const focusKey = commissionCellKey(kind, cKey, field);
    const isActive = activeCommissionCell === focusKey;
    const isTotalRow = rowKey === 'recv_total' || rowKey === 'actual_total';
    const manual = canClickEdit && isHalfManual(cKey, field, kind);
    const showReset = canClickEdit && !isTotalRow;
    const displayUsd = canClickEdit && !isTotalRow ? (draft[cKey]?.[field] ?? 0) : usd;
    const cellClass = [
      layout === 'singleUsd' ? 'sr-cell-single-usd' : undefined,
      canClickEdit ? 'sr-cell-clickable' : 'sr-cell-readonly',
      isActive ? 'sr-cell-editable' : undefined,
      manual ? 'sr-cell-manual' : undefined,
    ]
      .filter(Boolean)
      .join(' ');

    const inner = isActive ? (
      <div className="sr-cell-edit-wrap">
        <InputNumber
          autoFocus
          min={0}
          step={0.01}
          precision={2}
          size="small"
          value={draft[cKey]?.[field] ?? 0}
          onChange={(v) => {
            markHalfManualLocal(kind, cKey, field);
            setDraft((prev) => ({
              ...prev,
              [cKey]: {
                usdH1: prev[cKey]?.usdH1 ?? 0,
                usdH2: prev[cKey]?.usdH2 ?? 0,
                [field]: typeof v === 'number' ? v : 0,
              },
            }));
          }}
          onBlur={() => flushCommissionCellEdit(kind)}
          disabled={savingReceivable || savingActual}
        />
      </div>
    ) : (
      <div
        className="sr-cell-display"
        role={canClickEdit ? 'button' : undefined}
        tabIndex={canClickEdit ? 0 : undefined}
        onClick={() => {
          if (canClickEdit) setActiveCommissionCell(focusKey);
        }}
        onKeyDown={(e) => {
          if (canClickEdit && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setActiveCommissionCell(focusKey);
          }
        }}
      >
        <span className={moneyClass('sr-money-usd', displayUsd)}>{fmtUsd(displayUsd)}</span>
        {canClickEdit && !isTotalRow && (
          <EditOutlined className="sr-cell-action sr-cell-pencil" aria-hidden />
        )}
        {showReset && (
          <Tooltip title="清除手填，恢复系统计算值">
            <SyncOutlined
              className={`sr-cell-action sr-cell-reset${manual ? ' sr-cell-reset-active' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                resetCommissionHalf(cKey, field, kind);
              }}
            />
          </Tooltip>
        )}
      </div>
    );

    if (layout === 'singleUsd') {
      return (
        <td key={cKey} colSpan={2} align="right" className={cellClass}>
          {inner}
        </td>
      );
    }
    return (
      <Fragment key={cKey}>
        <td align="right" className={cellClass}>
          {inner}
        </td>
        <td align="right" className={cellClass}>
          <span className={moneyClass('sr-money-cny', displayUsd)}>{fmtCny(displayUsd, rate)}</span>
        </td>
      </Fragment>
    );
  };

  /** 对标站：合计列 USD 在上、CNY 在下（实收行）；账期/应收仅 USD */
  const renderTotalStackCell = (
    rowKey: string,
    kind: HalfDraftKind,
    layout: MatrixValueLayout,
  ) => {
    const usd = rowTotal(rowKey, kind);
    return (
      <td colSpan={2} align="right" className="sr-total-col sr-sticky-right sr-total-stack">
        <span className={moneyClass('sr-money-usd', usd)}>{fmtUsd(usd)}</span>
        {layout === 'usdCny' ? (
          <span className={moneyClass('sr-money-cny', usd)}>{fmtCny(usd, rate)}</span>
        ) : null}
      </td>
    );
  };

  /** 实收区块内 USD/CNY 子表头（对标站红框区域） */
  const renderActualCurrencyHeaderCells = () => (
    <>
      {cols.map((c) => (
        <Fragment key={`cur-${c.key}`}>
          <td className="sr-currency-head-cell sr-cur-usd">USD</td>
          <td className="sr-currency-head-cell sr-cur-cny">CNY</td>
        </Fragment>
      ))}
      <td colSpan={2} align="right" className="sr-total-col sr-sticky-right sr-total-stack sr-currency-head-total">
        <span className="sr-cur-usd">$</span>
        <span className="sr-cur-cny">¥</span>
      </td>
    </>
  );

  const renderMatrixMoneyCells = (
    rowKey: string,
    layout: MatrixValueLayout,
    editableHalf?: 'h1' | 'h2',
    kind: HalfDraftKind = 'actual',
  ) => {
    const field: 'usdH1' | 'usdH2' = editableHalf === 'h2' ? 'usdH2' : 'usdH1';
    const isEditableRow = Boolean(editableHalf && (kind === 'receivable' || kind === 'actual'));
    return (
      <>
        {cols.map((c) => {
          if (isEditableRow) {
            return renderEditableUsdCell(c.key, rowKey, kind, field, layout);
          }
          const usd = cellUsd(rowKey, c.key, kind);
          if (layout === 'singleUsd') {
            return (
              <td key={c.key} colSpan={2} align="right" className="sr-cell-readonly sr-cell-single-usd">
                <span className={moneyClass('sr-money-usd', usd)}>{fmtUsd(usd)}</span>
              </td>
            );
          }
          return (
            <Fragment key={c.key}>
              <td align="right" className="sr-cell-readonly">
                <span className={moneyClass('sr-money-usd', usd)}>{fmtUsd(usd)}</span>
              </td>
              <td align="right" className="sr-cell-readonly">
                <span className={moneyClass('sr-money-cny', usd)}>{fmtCny(usd, rate)}</span>
              </td>
            </Fragment>
          );
        })}
        {renderTotalStackCell(rowKey, kind, layout)}
      </>
    );
  };

  const flushCommissionCellEdit = (kind: HalfDraftKind) => {
    setActiveCommissionCell(null);
    if (!canEdit) return;
    const draft = draftFor(kind);
    if (halfDraftsEqual(draft, persistedFor(kind))) return;
    void saveCommissionKind(kind, { silent: true, toast: true });
  };

  const payoutCellKey = (colKey: string, field: 'payeeName' | 'bankAccount') =>
    `${colKey}:${field}`;

  const summarizePayoutText = (colKey: string, field: 'payeeName' | 'bankAccount') => {
    const keys = resolveSourceKeys(colKey);
    const vals = keys
      .map((k) => payoutDraft[k]?.[field]?.trim() ?? '')
      .filter(Boolean);
    if (!vals.length) return '';
    const uniq = [...new Set(vals)];
    return uniq.length === 1 ? uniq[0] : `多人(${uniq.length})`;
  };

  const renderTextCells = (field: 'payeeName' | 'bankAccount') => (
    <>
      {cols.map((c) => {
        const val = isSummaryView
          ? summarizePayoutText(c.key, field)
          : payoutDraft[c.key]?.[field]?.trim() ?? '';
        const focusKey = payoutCellKey(c.key, field);
        const isActive = activePayoutCell === focusKey;
        const tdClass = [
          'sr-payout-cell',
          canEditPayout ? 'sr-cell-clickable' : 'sr-cell-readonly',
          isActive ? 'sr-payout-cell-editing' : undefined,
        ]
          .filter(Boolean)
          .join(' ');

        const flushPayoutCell = () => {
          setActivePayoutCell(null);
          void savePayoutInfo({ silent: true });
        };

        return (
          <td key={c.key} colSpan={2} className={tdClass}>
            {canEditPayout && isActive ? (
              <Input
                autoFocus
                bordered={false}
                className="sr-payout-input"
                value={payoutDraft[c.key]?.[field] ?? ''}
                maxLength={field === 'payeeName' ? 120 : 80}
                onChange={(e) =>
                  setPayoutDraft((prev) => ({
                    ...prev,
                    [c.key]: {
                      payeeName: prev[c.key]?.payeeName ?? '',
                      bankAccount: prev[c.key]?.bankAccount ?? '',
                      [field]: e.target.value,
                    },
                  }))
                }
                onBlur={flushPayoutCell}
                onPressEnter={flushPayoutCell}
                disabled={savingPayout}
              />
            ) : canEditPayout ? (
              <div
                className="sr-payout-display"
                role="button"
                tabIndex={0}
                onClick={() => setActivePayoutCell(focusKey)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActivePayoutCell(focusKey);
                  }
                }}
              >
                {val ? <span className="sr-payout-text">{val}</span> : null}
              </div>
            ) : (
              val || null
            )}
          </td>
        );
      })}
      <td colSpan={2} className="sr-total-col sr-payout-total-gap" />
    </>
  );

  return (
    <div className="settlement-report-classic">
      <div className="sr-toolbar">
        <Space wrap>
          <DatePicker
            picker="month"
            value={month}
            onChange={(v) => v && setMonth(v)}
            allowClear={false}
          />
          {isAdmin && (
            <Select
              style={{ minWidth: 200 }}
              value={scopeUserId ?? 'company'}
              onChange={(v) => onScopeChange(v === 'company' ? null : (v as number))}
              options={[
                { value: 'company', label: '全公司' },
                ...employees.map((e) => ({ value: e.id, label: e.username })),
              ]}
            />
          )}
          {isCompanyWide && (
            <Segmented
              value={companyMatrixMode}
              onChange={(v) => setCompanyMatrixMode(v as CompanyMatrixMode)}
              options={[
                { label: '汇总', value: 'summary' },
                { label: '细分', value: 'detail' },
              ]}
            />
          )}
          <Button icon={<ReloadOutlined />} onClick={() => void loadReport(true)} loading={loading}>
            刷新
          </Button>
          <Tooltip
            title={
              isAdmin && scopeUserId == null
                ? '全公司：跳过 Google 广告费 API（沿用库内），只快填全员应收/实收；广告费请点「同步广告费」或选员工'
                : '同步 Google 广告费；实收先读佣金打款缓存，无该月 Paid 才打联盟；应收按本月订单补'
            }
          >
            <Button
              type="primary"
              icon={<SyncOutlined />}
              onClick={() => void syncAccount()}
              loading={syncingAccount}
              disabled={loading || syncingAdSpend || syncingPayments}
            >
              一键核算
              {isAdmin && scopeUserId == null ? '（全员）' : ''}
            </Button>
          </Tooltip>
          <Tooltip
            title={
              isAdmin && scopeUserId == null
                ? '全公司：只读佣金打款缓存 + 订单补应收，绝不打联盟；缺实收请先在「佣金打款」同步，或改选员工'
                : '实收默认取佣金打款缓存；无该月 Paid 才打联盟；应收按本月订单（与账期同月）补'
            }
          >
            <Button
              icon={<SyncOutlined />}
              onClick={() => void syncPayments()}
              loading={syncingPayments && !syncingAccount}
              disabled={loading || syncingAccount}
            >
              同步应收/实收
              {isAdmin && scopeUserId == null ? '（全员）' : ''}
            </Button>
          </Tooltip>
          <Button icon={<DownloadOutlined />} onClick={handleExport} disabled={!report}>
            导出 Excel
          </Button>
        </Space>
      </div>

      {report && (
        <div className="sr-meta-row">
          <div
            className={`sr-rate-bar ${report.usdCnyRateLive === false ? 'sr-rate-bar-fallback' : 'sr-rate-bar-live'}`}
          >
            {report.rateNote}
          </div>
          {generatedAt && <span className="sr-generated-at">生成于 {generatedAt}</span>}
        </div>
      )}

      <div className="sr-section">
        <div className="sr-section-head">
          <h3>广告费{isSummaryView && isCompanyWide ? '（按员工汇总）' : ''}</h3>
          {(report?.canEditAdSpend ?? false) && (
            <Space size={8}>
              <Button
                size="small"
                icon={<SyncOutlined />}
                loading={syncingAdSpend && !syncingAccount}
                disabled={syncingAccount}
                onClick={() => void syncGoogleAdsSpend()}
              >
                同步广告费
              </Button>
              <Button
                type="primary"
                size="small"
                icon={<SaveOutlined />}
                loading={savingAdSpend}
                disabled={isSummaryView}
                onClick={() => void saveAdSpend()}
              >
                保存广告费
              </Button>
            </Space>
          )}
        </div>
        <div className="sr-section-body">
          <Spin spinning={loading || syncingAdSpend}>
            {adSpendSyncNote && (
              <Alert
                type={adSpendSyncNote.type}
                showIcon
                closable
                style={{ margin: '0 0 12px' }}
                message={adSpendSyncNote.text}
                onClose={() => setAdSpendSyncNote(null)}
              />
            )}
            {report?.adSpendSplitPending && (
              <Alert
                type="warning"
                showIcon
                style={{ margin: '0 0 12px' }}
                message="MCC 子账号未绑定"
                description="广告费已临时汇总到第一个 MCC 行。请先在投放里同步各 MCC 子账号，再点「同步广告费」或「一键核算」自动绑定；也可导入 Sheet。"
              />
            )}
            <div className="sr-table-wrap">
              <table className="sr-table">
                <thead>
                  <tr>
                    <th>MCC</th>
                    <th>币种</th>
                    <th>Google广告费(原币)</th>
                    <th>补差额($)</th>
                    <th>广告费(原币,可改)</th>
                    <th>折美金($)</th>
                  </tr>
                </thead>
                <tbody>
                  {adSpendDisplayRows.map((r) => {
                    const library = r.librarySpendUsd;
                    const adjustment = r.adjustmentUsd;
                    const spend = r.spendUsd;
                    const canEditRow = canEditAdSpend && r.adSourceId != null;
                    return (
                      <tr key={r.key}>
                        <td className="sr-mcc-name">
                          {r.mccLabel}
                          {isSummaryView && isCompanyWide && r.mccCount > 1 ? (
                            <span className="sr-mcc-tag">{r.mccCount} 个 MCC</span>
                          ) : null}
                          {!isSummaryView &&
                            report?.adSpendSplitPending &&
                            library > 0 && <span className="sr-mcc-tag">临时汇总</span>}
                          {!isSummaryView &&
                            report?.adSpendSplitPending &&
                            library === 0 &&
                            r.splitBindingPending && (
                              <span className="sr-mcc-tag sr-mcc-tag-muted">待导入拆分</span>
                            )}
                        </td>
                        <td>
                          <span className="sr-currency-tag">
                            {r.currency === 'USD' ? '美金' : r.currency}
                          </span>
                        </td>
                        <td align="right">
                          <span className="sr-money-usd">{fmtUsd(library)}</span>
                        </td>
                        <td align="right">
                          {canEditRow ? (
                            <InputNumber
                              size="small"
                              className="sr-input-money"
                              value={adjustment}
                              step={0.01}
                              onChange={(v) => {
                                const adj = Number(v ?? 0);
                                patchAdSpendLine(r.adSourceId!, {
                                  adjustmentUsd: adj,
                                  spendUsd: Math.round((library + adj) * 100) / 100,
                                });
                              }}
                            />
                          ) : (
                            <span className="sr-money-usd">{fmtUsd(adjustment)}</span>
                          )}
                        </td>
                        <td align="right">
                          {canEditRow ? (
                            <InputNumber
                              size="small"
                              className="sr-input-money"
                              value={spend}
                              min={0}
                              step={0.01}
                              onChange={(v) => {
                                const sp = Number(v ?? 0);
                                patchAdSpendLine(r.adSourceId!, {
                                  spendUsd: sp,
                                  adjustmentUsd: Math.round((sp - library) * 100) / 100,
                                });
                              }}
                            />
                          ) : (
                            <span className="sr-money-usd">{fmtUsd(spend)}</span>
                          )}
                        </td>
                        <td align="right">
                          <span className="sr-money-usd">{fmtUsd(spend)}</span>
                        </td>
                      </tr>
                    );
                  })}
                  {!adSpendDisplayRows.length && (
                    <tr>
                      <td colSpan={6}>
                        <Empty description="暂无广告数据源" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                      </td>
                    </tr>
                  )}
                </tbody>
                {report && (
                  <tfoot>
                    <tr>
                      <td colSpan={2}>广告费合计</td>
                      <td align="right">
                        <span className="sr-money-usd">{fmtUsd(adSpendTotalDraft)}</span>
                      </td>
                      <td>核算广告费</td>
                      <td align="right">
                        {(report?.canEditAdSpend ?? false) && !isSummaryView ? (
                          <InputNumber
                            size="small"
                            className="sr-input-money"
                            value={rebateDraft}
                            min={0}
                            step={0.01}
                            onChange={(v) => setRebateDraft(Number(v ?? 0))}
                          />
                        ) : (
                          <span className="sr-money-usd">{fmtUsd(rebateDraft)}</span>
                        )}
                      </td>
                      <td align="center">在投广告数 {report.activeCampaignCount}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </Spin>
        </div>
      </div>

      <div className="sr-section sr-section-commission">
        <div className="sr-section-head">
          <div className="sr-section-title">
            <h3>佣金明细</h3>
            <span className="sr-section-kpis">
              <span className={moneyClass('sr-kpi sr-kpi-recv', receivableTotalUsd)}>
                应收合计 {fmtUsd(receivableTotalUsd)}
              </span>
              <span className={moneyClass('sr-kpi sr-kpi-actual', actualTotalUsd)}>
                实收合计 {fmtUsd(actualTotalUsd)}
              </span>
            </span>
          </div>
          {(report?.canEditActualCommission ?? false) && (
            <Space size={8}>
              <Tooltip title="先读打款缓存；无该月 Request/Paid 时自动按月打联盟">
                <Button
                  type="primary"
                  size="small"
                  icon={<SyncOutlined />}
                  loading={syncingPayments && !syncingAccount}
                  disabled={loading || syncingAccount}
                  onClick={() => void syncPayments()}
                >
                  同步应收/实收
                </Button>
              </Tooltip>
            </Space>
          )}
        </div>
        <div className="sr-section-body">
          <Spin spinning={loading || syncingPayments}>
            {paymentsSyncNote && (
              <Alert
                type={paymentsSyncNote.type}
                showIcon
                closable
                onClose={() => setPaymentsSyncNote(null)}
                style={{ margin: '12px 16px 0' }}
                message={paymentsSyncNote.text}
              />
            )}
            {isCompanyWide && (
              <Alert
                type="info"
                showIcon
                style={{ margin: '12px 16px 0' }}
                message={isSummaryView ? '全公司汇总（按员工）' : '全公司细分（各渠道列）'}
                description={
                  isSummaryView
                    ? '默认按员工汇总广告费与佣金，避免列过多。需要改数或看单渠道时，切到「细分」或上方改选该员工。'
                    : '正在展开全部渠道列。数据多时可切回「汇总」，或只选某个员工查看。'
                }
              />
            )}
            {(report?.canEditActualCommission ?? false) &&
              receivableTotalUsd <= 0 &&
              actualTotalUsd <= 0 &&
              !syncingPayments &&
              !paymentsSyncNote && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ margin: '12px 16px 0' }}
                  message="应收/实收尚未填入"
                  description={
                    isCompanyWide
                      ? '点「同步应收/实收（全员）」或「一键核算（全员）」可为全部员工写入本月应收/实收。'
                      : '账期/失效来自订单。应收/实收：点「同步应收/实收」或「一键核算」。'
                  }
                  action={
                    <Button size="small" type="primary" onClick={() => void syncPayments()}>
                      立即同步
                    </Button>
                  }
                />
              )}
            {!cols.length ? (
              <Empty description="暂无平台账号" style={{ padding: 24 }} />
            ) : (
              <div className="sr-table-wrap">
                <table className="sr-table sr-matrix">
                  <thead>
                    <tr>
                      <th colSpan={2} className="sr-head-side sr-sticky-left">
                        {isSummaryView ? '员工' : '广告联盟'}
                      </th>
                      {cols.map((c) => (
                        <th key={c.key} colSpan={2} className="sr-channel-head">
                          {c.label}
                        </th>
                      ))}
                      <th colSpan={2} rowSpan={2} className="sr-total-col sr-sticky-right sr-total-head">
                        <div className="sr-total-head-stack">
                          <span>佣金合计</span>
                          <span className="sr-total-head-cur">
                            <span className="sr-cur-usd">$</span>
                            <span className="sr-cur-cny"> / ¥</span>
                          </span>
                        </div>
                      </th>
                    </tr>
                    <tr>
                      <th colSpan={2} className="sr-head-side sr-sticky-left">
                        {isSummaryView ? '渠道数' : '账号名称'}
                      </th>
                      {cols.map((c) => (
                        <th key={`${c.key}-acc`} colSpan={2} className="sr-channel-sub">
                          <div className="sr-account-hint">{c.accountHint || c.platformName || '—'}</div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="sr-row-book">
                      <td colSpan={2} className="sr-label sr-sticky-left">
                        账期佣金 (美金)
                      </td>
                      {renderMatrixMoneyCells('book', 'singleUsd')}
                    </tr>
                    <tr className="sr-row-rejected">
                      <td colSpan={2} className="sr-label sr-sticky-left">
                        失效佣金 (美金)
                      </td>
                      {renderMatrixMoneyCells('rejected', 'singleUsd')}
                    </tr>
                    <tr className="sr-row-recv">
                      <td rowSpan={3} className="sr-group sr-group-recv sr-sticky-left">
                        <Tooltip title="尚未按打款日入账的可收佣金。联盟有申请/在途时用那笔；否则按本月订单（下单日，approved+pending，与账期同月）拆上下半月。不是银行到账。">
                          <span>
                            应收佣金
                            <br />
                            (美金)
                            <div className="sr-sub">未打款可收</div>
                          </span>
                        </Tooltip>
                      </td>
                      <td className="sr-sublabel sr-sticky-sub">5号 · 上半月</td>
                      {renderMatrixMoneyCells('recv_h1', 'singleUsd', 'h1', 'receivable')}
                    </tr>
                    <tr className="sr-row-recv">
                      <td className="sr-sublabel sr-sticky-sub">15号 · 下半月</td>
                      {renderMatrixMoneyCells('recv_h2', 'singleUsd', 'h2', 'receivable')}
                    </tr>
                    <tr className="sr-row-recv sr-row-recv-total">
                      <td className="sr-sublabel sr-sticky-sub">合计</td>
                      {renderMatrixMoneyCells('recv_total', 'singleUsd', undefined, 'receivable')}
                    </tr>
                    <tr className="sr-currency-head-row sr-row-actual">
                      <td rowSpan={4} className="sr-group sr-group-actual sr-sticky-left">
                        <Tooltip title="联盟已经打出的钱，按打款日（Paid / Withdrawn）归入本月上下半月。该月后台没有打款记录时整行是 $0，灰色表示空；可点单元格手工改。">
                          <span>
                            实收佣金
                            <div className="sr-sub">已打款；无记录为 0</div>
                          </span>
                        </Tooltip>
                      </td>
                      <td className="sr-sublabel sr-sticky-sub sr-currency-head-gap" />
                      {renderActualCurrencyHeaderCells()}
                    </tr>
                    <tr className="sr-row-actual">
                      <td className="sr-sublabel sr-sticky-sub">10号 · 上半月</td>
                      {renderMatrixMoneyCells('actual_h1', 'usdCny', 'h1', 'actual')}
                    </tr>
                    <tr className="sr-row-actual">
                      <td className="sr-sublabel sr-sticky-sub">20号 · 下半月</td>
                      {renderMatrixMoneyCells('actual_h2', 'usdCny', 'h2', 'actual')}
                    </tr>
                    <tr className="sr-row-actual sr-row-actual-total">
                      <td className="sr-sublabel sr-sticky-sub">合计</td>
                      {renderMatrixMoneyCells('actual_total', 'usdCny', undefined, 'actual')}
                    </tr>
                    <tr className="sr-payout-row">
                      <td colSpan={2} className="sr-label sr-sticky-left">
                        收款人
                      </td>
                      {renderTextCells('payeeName')}
                    </tr>
                    <tr className="sr-payout-row sr-payout-row-bank">
                      <td colSpan={2} className="sr-label sr-sticky-left">
                        收款卡号
                      </td>
                      {renderTextCells('bankAccount')}
                    </tr>
                    <tr className="sr-profit-row">
                      <td colSpan={2} className="sr-label sr-sticky-left">
                        可分配利润
                        <div className="sr-profit-sub">实收佣金合计 − 上方广告费合计</div>
                      </td>
                      {cols.map((c) => (
                        <td key={`profit-${c.key}`} colSpan={2} />
                      ))}
                      <td
                        colSpan={2}
                        align="right"
                        className="sr-total-col sr-sticky-right sr-total-stack sr-profit-total"
                      >
                        <span className={`sr-money-usd ${profitClass(distributableActualUsd)}`}>
                          {fmtUsd(distributableActualUsd)}
                        </span>
                        <span className={`sr-money-cny ${profitClass(distributableActualCny)}`}>
                          {fmtCny(distributableActualUsd, rate)}
                        </span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </Spin>
          <p className="sr-tip">
            <strong>账期</strong>是下单月佣金；<strong>失效</strong>是拒付。
            <strong>应收</strong>优先联盟在途申请；没有则按本月订单（与账期同月，不含拒付）回填。
            <strong>实收</strong>按打款日归月：该月没 Paid 就是 $0。
            全公司默认「汇总」按员工收拢；「细分」才展开各渠道。浅色为空、深色为有数；改数请切细分或选员工。收款人见{' '}
            <Link to="/channel-accounts">平台账号</Link>。
          </p>
        </div>
      </div>
    </div>
  );
}
