import {
  buildRwDateChunks,
  fetchRewardooCommissionSummaryPages,
  postRewardooApi,
} from './rewardoo-api.util';

/**
 * Rewardoo Payments API 行。
 * @see https://admin.rewardoo.com — API Documents · Payments API
 * URL: mod=commission&op=payments
 * 官方返回字段无独立 Paid Date；withdrawn 时用 update_time 作为实付日近似。
 */
export interface RewardooPaymentRow {
  withdrawal_id?: string | number;
  withdrawal_time?: string;
  withdrawal_amount?: string | number;
  commission?: string | number;
  advertising_fee?: string | number;
  other_revenue?: string | number;
  status?: string;
  /** 提现后账户余额（官方字段） */
  account_balance?: string | number;
  update_time?: string;
  withdrawal_account?: string;
  bank_name?: string;
  recipient?: string;
  /** 兼容旧归一化字段 */
  payment_id?: string | number;
  amount?: string | number;
  Amount?: string | number;
  request_date?: string;
  paid_date?: string;
  payment_date?: string;
  payment_details?: string;
  payment_type?: string;
}

export interface RewardooPaymentHalfTotals {
  receivableH1: number;
  receivableH2: number;
  actualH1: number;
  actualH2: number;
}

function parseMoney(v: unknown): number {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function parseYmdFlexible(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || s.toLowerCase() === 'null' || s.startsWith('0000-00-00')) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})-(\d{2})-(\d{4})/);
  if (m) return `${m[3]}-${m[1]}-${m[2]}`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/**
 * Request Date：官方 withdrawal_time = Time of withdrawal request
 */
export function parseRewardooRequestDate(row: RewardooPaymentRow): string | null {
  for (const raw of [row.request_date, row.withdrawal_time]) {
    const ymd = parseYmdFlexible(raw);
    if (ymd) return ymd;
  }
  return null;
}

/**
 * Paid Date：
 * - 官方 Payments API 无 paid_date
 * - withdrawn 时用 update_time（Update time of withdrawal）对齐后台 Paid Date
 */
export function parseRewardooPaidDate(row: RewardooPaymentRow): string | null {
  for (const raw of [row.paid_date, row.payment_date]) {
    const ymd = parseYmdFlexible(raw);
    if (ymd) return ymd;
  }
  const status = String(row.status ?? '').trim().toLowerCase();
  if (status === 'withdrawn' || status === 'paid' || status === 'success' || status === 'successed') {
    return parseYmdFlexible(row.update_time);
  }
  return null;
}

/** @deprecated 使用 parseRewardooRequestDate / parseRewardooPaidDate */
export function parseRewardooPaymentDate(row: RewardooPaymentRow): string | null {
  return parseRewardooRequestDate(row) ?? parseRewardooPaidDate(row);
}

export function isRewardooReceivableStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'processing' || s.includes('pending') || s.includes('progress') || s === 'unpaid';
}

export function isRewardooActualStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'withdrawn' || s === 'paid' || s === 'success' || s === 'successed';
}

/** 打款金额：优先 commission，其次 withdrawal_amount */
export function parseRewardooPaymentAmount(row: RewardooPaymentRow): number {
  return (
    parseMoney(row.commission) ||
    parseMoney(row.withdrawal_amount) ||
    parseMoney(row.Amount) ||
    parseMoney(row.amount)
  );
}

function paymentIdOf(row: RewardooPaymentRow): string {
  if (row.withdrawal_id != null && String(row.withdrawal_id).trim()) {
    return String(row.withdrawal_id).trim();
  }
  if (row.payment_id != null && String(row.payment_id).trim()) {
    return String(row.payment_id).trim();
  }
  return '';
}

function dedupeKey(row: RewardooPaymentRow): string {
  const id = paymentIdOf(row);
  if (id) return id;
  return `${parseRewardooRequestDate(row) ?? ''}|${parseRewardooPaidDate(row) ?? ''}|${parseRewardooPaymentAmount(row)}`;
}

const RW_IN_PROGRESS_AMOUNT_KEYS = [
  'payment_in_progress',
  'paymentInProgress',
  'processing_amount',
  'withdraw_processing',
  'payment_processing',
  'in_progress_amount',
] as const;

const RW_AVAILABLE_AMOUNT_KEYS = [
  'available_to_withdraw',
  'availableToWithdraw',
  'available_amount',
  'available_balance',
  'withdrawable',
  'withdrawable_amount',
  'balance_available',
] as const;

/**
 * 将 API 行规范为 PaymentRow
 */
export function normalizeRewardooPaymentRow(raw: Record<string, unknown>): RewardooPaymentRow | null {
  const paymentId = raw.withdrawal_id ?? raw.payment_id;
  const hasPaymentShape =
    paymentId != null ||
    raw.withdrawal_time != null ||
    raw.commission != null ||
    raw.withdrawal_amount != null ||
    raw.status != null;

  if (!hasPaymentShape && raw.account_balance == null) {
    return null;
  }

  const asMoneyField = (v: unknown): string | number | undefined => {
    if (v == null || v === '') return undefined;
    if (typeof v === 'number' || typeof v === 'string') return v;
    return undefined;
  };

  return {
    withdrawal_id: paymentId != null ? String(paymentId) : undefined,
    payment_id: paymentId != null ? String(paymentId) : undefined,
    withdrawal_time: raw.withdrawal_time != null ? String(raw.withdrawal_time) : undefined,
    update_time: raw.update_time != null ? String(raw.update_time) : undefined,
    commission: asMoneyField(raw.commission),
    withdrawal_amount: asMoneyField(raw.withdrawal_amount),
    advertising_fee: asMoneyField(raw.advertising_fee),
    other_revenue: asMoneyField(raw.other_revenue),
    status: raw.status != null ? String(raw.status).trim() : undefined,
    account_balance: asMoneyField(raw.account_balance),
    withdrawal_account: raw.withdrawal_account != null ? String(raw.withdrawal_account) : undefined,
    bank_name: raw.bank_name != null ? String(raw.bank_name) : undefined,
    recipient: raw.recipient != null ? String(raw.recipient) : undefined,
    request_date: raw.request_date != null ? String(raw.request_date) : undefined,
    paid_date: raw.paid_date != null ? String(raw.paid_date) : undefined,
    payment_date: raw.payment_date != null ? String(raw.payment_date) : undefined,
    amount: asMoneyField(raw.amount),
    Amount: asMoneyField(raw.Amount),
  };
}

/**
 * 将 API 行或 summary 对象规范为 PaymentRow
 */
export function coerceRewardooPaymentRows(rows: unknown[]): RewardooPaymentRow[] {
  const out: RewardooPaymentRow[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;

    const normalized = normalizeRewardooPaymentRow(r);
    if (
      normalized &&
      (paymentIdOf(normalized) ||
        normalized.withdrawal_time ||
        isRewardooActualStatus(String(normalized.status ?? '')) ||
        isRewardooReceivableStatus(String(normalized.status ?? '')))
    ) {
      out.push(normalized);
      continue;
    }

    for (const key of RW_IN_PROGRESS_AMOUNT_KEYS) {
      const amt = parseMoney(r[key]);
      if (amt > 0) {
        out.push({
          status: 'processing',
          commission: amt,
          update_time: String(r.last_update ?? r.update_time ?? ''),
        });
        break;
      }
    }
    for (const key of RW_AVAILABLE_AMOUNT_KEYS) {
      const amt = parseMoney(r[key]);
      if (amt > 0) {
        out.push({ status: 'available_card', account_balance: amt });
        break;
      }
    }
  }
  return out;
}

/**
 * 拉取 Rewardoo 打款。
 * 官方参数：payment_begin / payment_end；单次跨度不得超过 62 天，超长区间按窗口切分。
 */
export async function fetchRewardooPayments(
  apiToken: string,
  rangeBegin: string,
  rangeEnd: string,
): Promise<RewardooPaymentRow[]> {
  const merged = new Map<string, RewardooPaymentRow>();
  let lastError: Error | null = null;
  const token = apiToken.trim();
  const chunks = buildRwDateChunks(rangeBegin, rangeEnd);

  for (const chunk of chunks) {
    try {
      const parsed = await postRewardooApi('commission', 'payments', {
        token,
        payment_begin: chunk.begin,
        payment_end: chunk.end,
      });
      if (parsed.code !== 0) {
        lastError = new Error(
          parsed.message || `Rewardoo Payments API 错误 code=${parsed.code}`,
        );
        /** 参数错误常见于整段过长；切窗后仍失败则继续下一段 */
        continue;
      }
      for (const row of coerceRewardooPaymentRows(parsed.rows)) {
        merged.set(dedupeKey(row), row);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (merged.size === 0 && lastError) {
    throw lastError;
  }

  return [...merged.values()];
}

/**
 * 从打款行推断当前可提现：取 update_time 最新一行的 account_balance
 *（官方为「提现后余额」，对齐后台 Available to Withdraw）。
 */
export function inferRewardooAvailableBalance(rows: RewardooPaymentRow[]): number | null {
  let best: { ts: string; bal: number } | null = null;
  for (const row of rows) {
    const bal = parseMoney(row.account_balance);
    if (bal < 0 || !Number.isFinite(bal)) continue;
    if (row.status === 'available_card') {
      return Math.round(bal * 100) / 100;
    }
    const ts = String(row.update_time || row.withdrawal_time || '');
    if (!best || ts >= best.ts) {
      best = { ts, bal };
    }
  }
  return best ? Math.round(best.bal * 100) / 100 : null;
}

/**
 * Commission Summary 里还没打上已支付提现单的金额（withdrawal_id 为空或 0）。
 * 对齐后台 Payment in Progress，不是 Available to Withdraw。
 */
export function sumRewardooUnpaidCommissionSummary(rows: unknown[]): number {
  let sum = 0;
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const wid = String(r.withdrawal_id ?? r.payment_id ?? '').trim().toLowerCase();
    if (wid && wid !== '0' && wid !== 'null') continue;
    const amt =
      parseMoney(r.amount) ||
      parseMoney(r.commission) ||
      parseMoney(r.withdrawal_amount) ||
      parseMoney(r.sale_comm) ||
      parseMoney(r.cashback) ||
      parseMoney(r.comm);
    if (amt > 0) sum += amt;
  }
  return Math.round(sum * 100) / 100;
}

function shiftYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 拉取 Commission Summary，汇总尚未支付的提现，对齐后台 PAYMENT IN PROGRESS。
 */
export async function fetchRewardooPaymentInProgress(
  apiToken: string,
  asOfYmd = new Date().toISOString().slice(0, 10),
  lookbackDays = 400,
): Promise<number> {
  const begin = shiftYmd(asOfYmd, -Math.max(1, lookbackDays));
  const rows = await fetchRewardooCommissionSummaryPages(apiToken, begin, asOfYmd);
  return sumRewardooUnpaidCommissionSummary(rows);
}

/**
 * @deprecated 这个合计是 Payment in Progress，不是 Available。请用 {@link fetchRewardooPaymentInProgress}。
 */
export async function fetchRewardooAvailableToWithdraw(
  apiToken: string,
  asOfYmd = new Date().toISOString().slice(0, 10),
  lookbackDays = 400,
): Promise<number> {
  return fetchRewardooPaymentInProgress(apiToken, asOfYmd, lookbackDays);
}

/**
 * 将打款记录汇总为结算报表上下半月应收/实收（USD）
 */
export function aggregateRewardooPaymentsForSettlement(
  rows: RewardooPaymentRow[],
  month: string,
): RewardooPaymentHalfTotals {
  const out: RewardooPaymentHalfTotals = {
    receivableH1: 0,
    receivableH2: 0,
    actualH1: 0,
    actualH2: 0,
  };

  for (const row of rows) {
    const status = String(row.status ?? '').trim().toLowerCase();
    if (status === 'rejected') continue;

    const amount = parseRewardooPaymentAmount(row);
    if (amount <= 0) continue;

    if (isRewardooReceivableStatus(status)) {
      const dateStr = parseRewardooRequestDate(row) ?? parseYmdFlexible(row.update_time);
      if (!dateStr || !dateStr.startsWith(`${month}-`)) continue;
      const day = Number(dateStr.slice(8, 10));
      if (day <= 15) out.receivableH1 += amount;
      else out.receivableH2 += amount;
      continue;
    }

    if (isRewardooActualStatus(status)) {
      const dateStr = parseRewardooPaidDate(row);
      if (!dateStr || !dateStr.startsWith(`${month}-`)) continue;
      const day = Number(dateStr.slice(8, 10));
      if (day <= 15) out.actualH1 += amount;
      else out.actualH2 += amount;
      continue;
    }

    const paidYmd = parseRewardooPaidDate(row);
    if (!paidYmd) {
      const dateStr = parseRewardooRequestDate(row) ?? parseYmdFlexible(row.update_time);
      if (dateStr?.startsWith(`${month}-`)) {
        const day = Number(dateStr.slice(8, 10));
        if (day <= 15) out.receivableH1 += amount;
        else out.receivableH2 += amount;
      }
    }
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  out.receivableH1 = round(out.receivableH1);
  out.receivableH2 = round(out.receivableH2);
  out.actualH1 = round(out.actualH1);
  out.actualH2 = round(out.actualH2);
  return out;
}
