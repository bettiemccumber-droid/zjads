import { postRewardooApi } from './rewardoo-api.util';

/**
 * Rewardoo / PartnerBoost 系打款行。
 * 主路径：commission/payments（快）；有需要时再单次尝试 medium/payment_summary 补 Paid Date。
 */
export interface RewardooPaymentRow {
  withdrawal_id?: string | number;
  payment_id?: string | number;
  withdrawal_time?: string;
  withdrawal_amount?: string | number;
  commission?: string | number;
  amount?: string | number;
  Amount?: string | number;
  advertising_fee?: string | number;
  other_revenue?: string | number;
  status?: string;
  account_balance?: string | number;
  update_time?: string;
  request_date?: string;
  paid_date?: string;
  payment_date?: string;
  withdrawal_account?: string;
  payment_details?: string;
  payment_type?: string;
  bank_name?: string;
  recipient?: string;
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
 * 解析申请/在途日期（对齐后台 Request Date）
 */
export function parseRewardooRequestDate(row: RewardooPaymentRow): string | null {
  for (const raw of [row.request_date, row.withdrawal_time, row.update_time]) {
    const ymd = parseYmdFlexible(raw);
    if (ymd) return ymd;
  }
  return null;
}

/**
 * 解析实付日期（对齐后台 Paid Date）。
 */
export function parseRewardooPaidDate(row: RewardooPaymentRow): string | null {
  for (const raw of [row.paid_date, row.payment_date]) {
    const ymd = parseYmdFlexible(raw);
    if (ymd) return ymd;
  }
  return null;
}

/** @deprecated 使用 parseRewardooRequestDate / parseRewardooPaidDate */
export function parseRewardooPaymentDate(row: RewardooPaymentRow): string | null {
  return parseRewardooRequestDate(row) ?? parseRewardooPaidDate(row);
}

export function isRewardooReceivableStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return (
    s === 'processing' ||
    s.includes('pending') ||
    s.includes('progress') ||
    s === 'unpaid'
  );
}

export function isRewardooActualStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'withdrawn' || s === 'paid' || s === 'success' || s === 'successed';
}

/** 打款金额 */
export function parseRewardooPaymentAmount(row: RewardooPaymentRow): number {
  return (
    parseMoney(row.commission) ||
    parseMoney(row.Amount) ||
    parseMoney(row.amount) ||
    parseMoney(row.withdrawal_amount)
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
  'can_withdraw',
  'withdraw_available',
  'available_commission',
] as const;

/**
 * 将 PartnerBoost / Rewardoo 打款行规范为统一结构。
 */
export function normalizeRewardooPaymentRow(raw: Record<string, unknown>): RewardooPaymentRow | null {
  const paymentId = raw.payment_id ?? raw.withdrawal_id;
  const hasPaymentShape =
    paymentId != null ||
    raw.paid_date != null ||
    raw.request_date != null ||
    raw.Amount != null ||
    raw.amount != null ||
    raw.commission != null ||
    raw.withdrawal_amount != null ||
    raw.payment_type != null;

  if (!hasPaymentShape && raw.status == null && raw.account_balance == null) {
    return null;
  }

  const paidDate =
    raw.paid_date ??
    raw.payment_date ??
    raw.paidDate ??
    raw.Paid_Date ??
    raw.paid_time ??
    raw.pay_time ??
    raw.pay_date ??
    raw.complete_time ??
    raw.completed_time ??
    raw.finish_time ??
    raw.success_time ??
    raw.withdraw_date ??
    raw.withdraw_paid_date;
  const amount =
    parseMoney(raw.Amount) ||
    parseMoney(raw.amount) ||
    parseMoney(raw.commission) ||
    parseMoney(raw.withdrawal_amount);

  let status = String(raw.status ?? '').trim();
  if (!status) {
    status = paidDate ? 'withdrawn' : amount > 0 ? 'processing' : '';
  }

  const asMoneyField = (v: unknown): string | number | undefined => {
    if (v == null || v === '') return undefined;
    if (typeof v === 'number' || typeof v === 'string') return v;
    return undefined;
  };

  return {
    withdrawal_id: paymentId != null ? String(paymentId) : undefined,
    payment_id: paymentId != null ? String(paymentId) : undefined,
    paid_date: paidDate != null ? String(paidDate) : undefined,
    payment_date: raw.payment_date != null ? String(raw.payment_date) : undefined,
    request_date: raw.request_date != null ? String(raw.request_date) : undefined,
    withdrawal_time: raw.withdrawal_time != null ? String(raw.withdrawal_time) : undefined,
    update_time: raw.update_time != null ? String(raw.update_time) : undefined,
    commission: amount > 0 ? amount : asMoneyField(raw.commission),
    amount: asMoneyField(raw.amount),
    Amount: asMoneyField(raw.Amount),
    withdrawal_amount: asMoneyField(raw.withdrawal_amount),
    status: status || undefined,
    payment_type: raw.payment_type != null ? String(raw.payment_type) : undefined,
    payment_details: raw.payment_details != null ? String(raw.payment_details) : undefined,
    withdrawal_account:
      raw.payment_details != null
        ? String(raw.payment_details)
        : raw.withdrawal_account != null
          ? String(raw.withdrawal_account)
          : undefined,
    bank_name: raw.bank_name != null ? String(raw.bank_name) : undefined,
    account_balance: asMoneyField(raw.account_balance),
    recipient: raw.recipient != null ? String(raw.recipient) : undefined,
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
        normalized.paid_date ||
        normalized.request_date ||
        isRewardooActualStatus(String(normalized.status ?? '')) ||
        isRewardooReceivableStatus(String(normalized.status ?? '')))
    ) {
      out.push(normalized);
      continue;
    }

    let matched = false;
    for (const key of RW_IN_PROGRESS_AMOUNT_KEYS) {
      const amt = parseMoney(r[key]);
      if (amt > 0) {
        out.push({
          status: 'processing',
          commission: amt,
          update_time: String(
            r.last_update ?? r.last_updated ?? r.update_time ?? r.updated_at ?? '',
          ),
          request_date: String(r.request_date ?? r.request_time ?? ''),
        });
        matched = true;
        break;
      }
    }
    for (const key of RW_AVAILABLE_AMOUNT_KEYS) {
      const amt = parseMoney(r[key]);
      if (amt > 0) {
        out.push({
          status: 'available_card',
          account_balance: amt,
          update_time: String(
            r.last_update ?? r.last_updated ?? r.update_time ?? r.updated_at ?? '',
          ),
        });
        matched = true;
        break;
      }
    }
    if (!matched) {
      const bal = parseMoney(r.account_balance ?? r.balance ?? r.available);
      if (bal > 0 && r.withdrawal_id == null && r.payment_id == null) {
        out.push({ status: 'available_card', account_balance: bal });
      }
    }
  }
  return out;
}

async function fetchCommissionPaymentsOnce(
  apiToken: string,
  dateParams: Record<string, string>,
): Promise<RewardooPaymentRow[]> {
  const parsed = await postRewardooApi('commission', 'payments', {
    token: apiToken.trim(),
    ...dateParams,
  });
  if (parsed.code !== 0) {
    throw new Error(parsed.message || `Rewardoo Payments API 错误 code=${parsed.code}`);
  }
  return coerceRewardooPaymentRows(parsed.rows);
}

/**
 * 单次尝试 medium/payment_summary（失败立刻返回，不再串多 op/GET）。
 */
async function tryMediumPaymentSummaryOnce(
  apiToken: string,
  dateParams: Record<string, string>,
): Promise<RewardooPaymentRow[]> {
  const parsed = await postRewardooApi('medium', 'payment_summary', {
    token: apiToken.trim(),
    type: 'json',
    ...dateParams,
  });
  if (parsed.code !== 0) return [];
  return coerceRewardooPaymentRows(parsed.rows);
}

/**
 * 拉取 Rewardoo 打款（偏快）：
 * 1) commission/payments 一次拿列表
 * 2) medium/payment_summary 至多一次补 Paid Date / Available
 * 不再串一堆无效重试。
 */
export async function fetchRewardooPayments(
  apiToken: string,
  rangeBegin: string,
  rangeEnd: string,
): Promise<RewardooPaymentRow[]> {
  const merged = new Map<string, RewardooPaymentRow>();
  let lastError: Error | null = null;

  /** 主路径：无日期参数常能直接返回全部提现列表 */
  try {
    for (const row of await fetchCommissionPaymentsOnce(apiToken, {})) {
      merged.set(dedupeKey(row), row);
    }
  } catch (err) {
    lastError = err instanceof Error ? err : new Error(String(err));
  }

  if (merged.size === 0) {
    try {
      for (const row of await fetchCommissionPaymentsOnce(apiToken, {
        request_begin: rangeBegin,
        request_end: rangeEnd,
      })) {
        merged.set(dedupeKey(row), row);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  const missingPaid = [...merged.values()].some(
    (r) => isRewardooActualStatus(String(r.status ?? '')) && !parseRewardooPaidDate(r),
  );

  if (missingPaid || merged.size === 0) {
    try {
      const mediumRows = await tryMediumPaymentSummaryOnce(apiToken, {
        paid_date_begin: rangeBegin,
        paid_date_end: rangeEnd,
      });
      for (const row of mediumRows) {
        const key = dedupeKey(row);
        const prev = merged.get(key);
        if (!prev) {
          merged.set(key, row);
          continue;
        }
        merged.set(key, {
          ...prev,
          paid_date: parseRewardooPaidDate(row) ? row.paid_date : prev.paid_date,
          payment_date: row.payment_date ?? prev.payment_date,
          request_date: row.request_date ?? prev.request_date,
          payment_type: row.payment_type ?? prev.payment_type,
          payment_details: row.payment_details ?? prev.payment_details,
          status: row.status || prev.status,
          account_balance: row.account_balance ?? prev.account_balance,
        });
      }
    } catch {
      /* medium 不可用则保持 commission/payments 结果 */
    }
  }

  if (merged.size === 0 && lastError) {
    throw lastError;
  }

  return [...merged.values()];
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
      let dateStr = parseRewardooRequestDate(row);
      if (!dateStr) {
        dateStr = parseYmdFlexible(row.update_time);
      }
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
      let dateStr = parseRewardooRequestDate(row);
      if (!dateStr) dateStr = parseYmdFlexible(row.update_time);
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
