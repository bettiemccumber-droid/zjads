import axios from 'axios';
import type { NetworkV2PaymentHalfTotals } from './network-v2-payment-details.util';

/** V2 Payment Summary 单行（与 PM/UI 后台 Payments Summary 一致） */
export interface NetworkV2PaymentSummaryRow {
  payment_id?: string | number;
  amount?: string | number;
  payment_amount?: string | number;
  total?: string | number;
  status?: string;
  request_date?: string;
  paid_date?: string | null;
  payment_date?: string | null;
  date?: string;
  create_date?: string;
  payment_type?: string;
  type?: string;
  payment_details?: string;
}

export interface NetworkV2PaymentSummaryConfig {
  summaryUrl: string;
  source: string;
  networkLabel: string;
}

const throttleByHost = new Map<string, number>();
const MIN_REQUEST_INTERVAL_MS = 6500;

async function throttleSummaryRequest(hostKey: string) {
  const last = throttleByHost.get(hostKey) ?? 0;
  const now = Date.now();
  const wait = last + MIN_REQUEST_INTERVAL_MS - now;
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
  throttleByHost.set(hostKey, Date.now());
}

function parseMoney(v: unknown): number {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function parseYmdFlexible(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/) ?? s.match(/^(\d{2})-(\d{2})-(\d{4})/);
  if (m) return `${m[3]}-${m[1]}-${m[2]}`;
  return null;
}

export function parseNetworkV2SummaryRequestDate(row: NetworkV2PaymentSummaryRow): string | null {
  for (const raw of [row.request_date, row.date, row.create_date]) {
    const ymd = parseYmdFlexible(raw);
    if (ymd) return ymd;
  }
  return null;
}

export function parseNetworkV2SummaryPaidDate(row: NetworkV2PaymentSummaryRow): string | null {
  for (const raw of [row.paid_date, row.payment_date]) {
    const ymd = parseYmdFlexible(raw);
    if (ymd) return ymd;
  }
  return null;
}

function assertV2SummarySuccess(body: unknown, networkLabel: string): void {
  const root = body as Record<string, unknown>;
  const code = root.code;
  if (code === 0 || code === '0') return;
  const msg = String(root.message ?? root.msg ?? `${networkLabel} API 错误`);
  throw new Error(`${msg} (code=${String(code)})`);
}

function extractSummaryList(body: unknown): NetworkV2PaymentSummaryRow[] {
  const root = body as Record<string, unknown>;
  const data = root.data as Record<string, unknown> | undefined;
  if (data && Array.isArray(data.list)) return data.list as NetworkV2PaymentSummaryRow[];
  if (Array.isArray(root.list)) return root.list as NetworkV2PaymentSummaryRow[];
  if (Array.isArray(root.data)) return root.data as NetworkV2PaymentSummaryRow[];
  return [];
}

async function fetchSummaryPage(
  config: NetworkV2PaymentSummaryConfig,
  token: string,
  body: Record<string, string | number>,
): Promise<NetworkV2PaymentSummaryRow[]> {
  await throttleSummaryRequest(config.summaryUrl);
  const all: NetworkV2PaymentSummaryRow[] = [];
  let page = 1;
  let totalPages = 1;

  while (page <= totalPages && page <= 200) {
    /**
     * Payment Summary 文档/示例使用 camelCase（paidDateBegin 等）；
     * 勿转 snake_case，否则 PM/UI 系返回 30220 MANDATORY。
     */
    const payload = {
      source: config.source,
      token: token.trim(),
      curPage: page,
      perPage: 2000,
      ...body,
    };

    const { data } = await axios.post(config.summaryUrl, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 120000,
      validateStatus: () => true,
    });

    assertV2SummarySuccess(data, config.networkLabel);
    const list = extractSummaryList(data);
    all.push(...list);

    const dataObj = (data as Record<string, unknown>).data as Record<string, unknown> | undefined;
    const totalItems = Number(dataObj?.total_items ?? list.length);
    const perPage = Number(dataObj?.limit ?? 2000) || 2000;
    totalPages = Math.max(1, Math.ceil(totalItems / perPage) || 1);
    if (!list.length || list.length < 2000) break;
    page += 1;
  }

  return all;
}

function dedupeSummaryKey(row: NetworkV2PaymentSummaryRow): string {
  if (row.payment_id != null && String(row.payment_id).trim()) {
    return String(row.payment_id);
  }
  return `${parseNetworkV2SummaryRequestDate(row) ?? ''}|${parseNetworkV2SummaryPaidDate(row) ?? ''}|${parseMoney(row.amount)}`;
}

/**
 * 拉取 Payment Summary（合并付款日 + 申请日区间，避免漏掉 Payment in Progress）
 */
export async function fetchNetworkV2PaymentSummaryForRange(
  config: NetworkV2PaymentSummaryConfig,
  token: string,
  rangeBegin: string,
  rangeEnd: string,
): Promise<NetworkV2PaymentSummaryRow[]> {
  const variants: Record<string, string>[] = [
    { paidDateBegin: rangeBegin, paidDateEnd: rangeEnd },
    /**
     * 只传申请日会 30220（必须带付款日）。
     * 付款日放宽后仍带申请日，已发起、还没 paid_date 的提现才不会被付款日滤掉。
     */
    {
      paidDateBegin: '2000-01-01',
      paidDateEnd: '2099-12-31',
      requestDateBegin: rangeBegin,
      requestDateEnd: rangeEnd,
    },
    { paidDateBegin: '2000-01-01', paidDateEnd: rangeEnd },
  ];

  const merged = new Map<string, NetworkV2PaymentSummaryRow>();
  let lastError: Error | null = null;
  let hadSuccess = false;

  for (const body of variants) {
    try {
      const rows = await fetchSummaryPage(config, token, body);
      hadSuccess = true;
      for (const row of rows) {
        merged.set(dedupeSummaryKey(row), row);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  /** 任一变体成功（含 0 行）即不抛；仅全部失败才抛最后一次错误 */
  if (!hadSuccess && lastError) {
    throw lastError;
  }

  return [...merged.values()];
}

/**
 * 按提现单号拉 Payment Summary。
 * 没有付款日的 To be Paid 不能走付款日区间，只能传 paymentId。
 */
export async function fetchNetworkV2PaymentSummaryByPaymentId(
  config: NetworkV2PaymentSummaryConfig,
  token: string,
  paymentId: string,
): Promise<NetworkV2PaymentSummaryRow[]> {
  const id = paymentId.trim();
  if (!id) return [];
  return fetchSummaryPage(config, token, { paymentId: id });
}

/**
 * 在途：Payment in Progress、Pending、On Hold、To be Paid。
 * LinkHaitao 卡片写 On Hold，列表状态是 Pending。
 * PartnerMatic 已生成提现单、尚未付款时，列表状态是 To be Paid。
 */
export function isNetworkV2SummaryReceivableStatus(status: string): boolean {
  const s = status.toLowerCase();
  const compact = s.replace(/[\s_-]+/g, '');
  return (
    s.includes('pending') ||
    s.includes('progress') ||
    s.includes('processing') ||
    s.includes('hold') ||
    s === 'unpaid' ||
    compact === 'tobepaid'
  );
}

/** Paid / completed 等已打款状态 */
export function isNetworkV2SummaryActualStatus(status: string): boolean {
  const s = status.toLowerCase();
  return s === 'paid' || s === 'success' || s === 'successed' || s === 'completed';
}

/** Summary 行金额 */
export function parseNetworkV2SummaryAmount(row: NetworkV2PaymentSummaryRow): number {
  return parseMoney(row.amount) || parseMoney(row.payment_amount) || parseMoney(row.total);
}

/** 佣金打款页：Summary 行 → 列表字段 */
export interface NetworkV2PayoutPaymentLine {
  paymentId: string;
  paidDate: string | null;
  requestDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

/**
 * 在途只认付款列表里的 Pending / On Hold / Payment in Progress。
 * 没发起提现时，已核准未付仍是可提现，不能挪到在途。
 */
export function classifyV2UnpaidBalance(
  rowInProgressUsd: number,
  unpaidApprovedUsd: number,
): { availableUsd: number; inProgressUsd: number } {
  const round = (n: number) => Math.round(n * 100) / 100;
  const inRows = round(Math.max(0, Number(rowInProgressUsd) || 0));
  const unpaid = round(Math.max(0, Number(unpaidApprovedUsd) || 0));
  const available = round(unpaid - inRows);
  return {
    availableUsd: available > 0 ? available : 0,
    inProgressUsd: inRows,
  };
}

/**
 * 将 Payment Summary 拆成已付列表 + 在途合计（对齐后台 Payments）。
 */
export function splitNetworkV2SummaryForPayout(rows: NetworkV2PaymentSummaryRow[]): {
  payments: NetworkV2PayoutPaymentLine[];
  paymentInProgressUsd: number;
  paidTotalUsd: number;
} {
  const payments: NetworkV2PayoutPaymentLine[] = [];
  let paymentInProgressUsd = 0;

  for (const row of rows) {
    const amount = parseNetworkV2SummaryAmount(row);
    if (amount <= 0) continue;
    const status = String(row.status ?? '').trim();

    const rejected =
      status.toLowerCase().includes('reject') ||
      status.toLowerCase().includes('cancel') ||
      status.toLowerCase() === 'failed';
    if (rejected) continue;

    /**
     * 付款列表里的一行就是一笔提现。
     * 不是已付、也不是拒绝的，都算在途，不能因为状态文案对不上就丢掉。
     */
    if (!isNetworkV2SummaryActualStatus(status)) {
      paymentInProgressUsd += amount;
      payments.push({
        paymentId: row.payment_id != null ? String(row.payment_id) : '',
        paidDate: null,
        requestDate: parseNetworkV2SummaryRequestDate(row),
        amountUsd: Math.round(amount * 100) / 100,
        status: status || 'Pending',
        type: String(row.payment_type ?? row.type ?? '').trim() || '—',
      });
      continue;
    }

    payments.push({
      paymentId: row.payment_id != null ? String(row.payment_id) : '',
      paidDate: parseNetworkV2SummaryPaidDate(row),
      requestDate: parseNetworkV2SummaryRequestDate(row),
      amountUsd: Math.round(amount * 100) / 100,
      status: status || 'Paid',
      type: String(row.payment_type ?? row.type ?? '').trim() || '—',
    });
  }

  payments.sort((a, b) =>
    String(b.paidDate || b.requestDate || '').localeCompare(
      String(a.paidDate || a.requestDate || ''),
    ),
  );

  const paidTotalUsd =
    Math.round(
      payments
        .filter((p) => isNetworkV2SummaryActualStatus(p.status))
        .reduce((s, p) => s + p.amountUsd, 0) * 100,
    ) / 100;
  return {
    payments,
    paymentInProgressUsd: Math.round(paymentInProgressUsd * 100) / 100,
    paidTotalUsd,
  };
}

/**
 * Payment Summary → 结算上下半月（对齐 Payment in Progress / Paid）
 */
export function aggregateNetworkV2PaymentSummaryForSettlement(
  rows: NetworkV2PaymentSummaryRow[],
  month: string,
): NetworkV2PaymentHalfTotals {
  const out: NetworkV2PaymentHalfTotals = {
    receivableH1: 0,
    receivableH2: 0,
    actualH1: 0,
    actualH2: 0,
  };

  for (const row of rows) {
    const status = String(row.status ?? '').trim();
    const amount =
      parseMoney(row.amount) || parseMoney(row.payment_amount) || parseMoney(row.total);
    if (amount <= 0) continue;

    if (isNetworkV2SummaryReceivableStatus(status)) {
      const dateStr = parseNetworkV2SummaryRequestDate(row);
      if (!dateStr || !dateStr.startsWith(`${month}-`)) continue;
      const day = Number(dateStr.slice(8, 10));
      if (day <= 15) out.receivableH1 += amount;
      else out.receivableH2 += amount;
      continue;
    }

    if (isNetworkV2SummaryActualStatus(status)) {
      const dateStr = parseNetworkV2SummaryPaidDate(row) ?? parseNetworkV2SummaryRequestDate(row);
      if (!dateStr || !dateStr.startsWith(`${month}-`)) continue;
      const day = Number(dateStr.slice(8, 10));
      if (day <= 15) out.actualH1 += amount;
      else out.actualH2 += amount;
    }
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  out.receivableH1 = round(out.receivableH1);
  out.receivableH2 = round(out.receivableH2);
  out.actualH1 = round(out.actualH1);
  out.actualH2 = round(out.actualH2);
  return out;
}

function sumHalfTotals(t: NetworkV2PaymentHalfTotals): number {
  return t.receivableH1 + t.receivableH2 + t.actualH1 + t.actualH2;
}

/**
 * 优先 Payment Summary，无数据时回退 Payment Detail 汇总
 */
export function resolveV2SummaryOrDetailSettlement(
  summaryRows: NetworkV2PaymentSummaryRow[],
  detailAgg: NetworkV2PaymentHalfTotals,
  month: string,
): {
  receivable: { usdH1: number; usdH2: number };
  actual: { usdH1: number; usdH2: number };
  hasSummary: boolean;
} {
  const fromSummary = aggregateNetworkV2PaymentSummaryForSettlement(summaryRows, month);
  const hasSummary = summaryRows.length > 0 || sumHalfTotals(fromSummary) > 0;
  if (hasSummary) {
    return {
      receivable: { usdH1: fromSummary.receivableH1, usdH2: fromSummary.receivableH2 },
      actual: { usdH1: fromSummary.actualH1, usdH2: fromSummary.actualH2 },
      hasSummary: true,
    };
  }
  return {
    receivable: { usdH1: detailAgg.receivableH1, usdH2: detailAgg.receivableH2 },
    actual: { usdH1: detailAgg.actualH1, usdH2: detailAgg.actualH2 },
    hasSummary: false,
  };
}
