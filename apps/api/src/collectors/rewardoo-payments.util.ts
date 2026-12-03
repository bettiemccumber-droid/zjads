import axios from 'axios';
import { parseRwApiEnvelope, postRewardooApi, RW_API_BASE } from './rewardoo-api.util';

/**
 * Rewardoo / PartnerBoost 系打款行。
 * 主路径：mod=medium&op=payment_summary（含 request_date / paid_date）。
 * 兼容旧 commission/payments（withdrawal_id）。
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
 * 解析申请/在途日期（对齐后台 Request Date、Payment in Progress 更新时间）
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
 * 只用 paid_date / payment_date，避免把 Request Date 误当成 Paid Date。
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

/** 后台顶栏 Payment in Progress 等汇总字段 */
const RW_IN_PROGRESS_AMOUNT_KEYS = [
  'payment_in_progress',
  'paymentInProgress',
  'processing_amount',
  'withdraw_processing',
  'payment_processing',
  'in_progress_amount',
] as const;

/** 后台顶栏 Available to Withdraw */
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
 * 将 API 行或 summary 对象规范为 PaymentRow（含顶栏在途/可提现金额）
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

async function fetchMediumPaymentSummary(
  apiToken: string,
  dateParams: Record<string, string>,
): Promise<RewardooPaymentRow[]> {
  const ops = ['payment_summary', 'payments', 'payment'] as const;
  let lastError: Error | null = null;

  for (const op of ops) {
    try {
      const parsed = await postRewardooApi('medium', op, {
        token: apiToken.trim(),
        type: 'json',
        ...dateParams,
      });
      if (parsed.code === 0 && parsed.rows.length) {
        return coerceRewardooPaymentRows(parsed.rows);
      }
      if (parsed.code !== 0) {
        lastError = new Error(parsed.message || `Rewardoo medium/${op} 错误 code=${parsed.code}`);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }

    try {
      const { data } = await axios.get(RW_API_BASE, {
        params: {
          mod: 'medium',
          op,
          token: apiToken.trim(),
          type: 'json',
          ...dateParams,
        },
        timeout: 120000,
        validateStatus: () => true,
      });
      const parsed = parseRwApiEnvelope(data);
      if (parsed.code === 0 && parsed.rows.length) {
        return coerceRewardooPaymentRows(parsed.rows);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('Rewardoo medium payment_summary 无数据');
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
 * 拉取 Rewardoo 打款记录。
 * 优先 medium/payment_summary（对齐后台 Request/Paid Date），再回退 commission/payments。
 */
export async function fetchRewardooPayments(
  apiToken: string,
  rangeBegin: string,
  rangeEnd: string,
): Promise<RewardooPaymentRow[]> {
  const merged = new Map<string, RewardooPaymentRow>();
  let lastError: Error | null = null;

  const mediumVariants: Record<string, string>[] = [
    { paid_date_begin: rangeBegin, paid_date_end: rangeEnd },
    { request_date_begin: rangeBegin, request_date_end: rangeEnd },
    { begin_date: rangeBegin, end_date: rangeEnd },
  ];

  for (const params of mediumVariants) {
    try {
      const rows = await fetchMediumPaymentSummary(apiToken, params);
      for (const row of rows) {
        merged.set(dedupeKey(row), row);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  const legacyVariants: Record<string, string>[] = [
    { request_begin: rangeBegin, request_end: rangeEnd },
    { payment_begin: rangeBegin, payment_end: rangeEnd },
    { withdrawal_begin: rangeBegin, withdrawal_end: rangeEnd },
    {},
  ];

  for (const params of legacyVariants) {
    try {
      const rows = await fetchCommissionPaymentsOnce(apiToken, params);
      for (const row of rows) {
        const key = dedupeKey(row);
        const prev = merged.get(key);
        if (!prev) {
          merged.set(key, row);
          continue;
        }
        /** medium 已有 paid_date 时保留；否则用 legacy 补全 */
        if (!parseRewardooPaidDate(prev) && parseRewardooPaidDate(row)) {
          merged.set(key, { ...prev, ...row, paid_date: row.paid_date ?? prev.paid_date });
        }
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  for (const op of ['payment', 'payment_summary', 'withdraw'] as const) {
    try {
      const parsed = await postRewardooApi('commission', op, {
        token: apiToken.trim(),
        request_begin: rangeBegin,
        request_end: rangeEnd,
      });
      if (parsed.code !== 0) continue;
      for (const row of coerceRewardooPaymentRows(parsed.rows)) {
        const key = dedupeKey(row);
        if (!merged.has(key)) merged.set(key, row);
      }
    } catch {
      /* 部分站点无此 op */
    }
  }

  /** 区间查询拿不到 paid_date 时，按 payment_id 逐笔补齐（对齐后台 Paid Date） */
  await enrichPaidDatesByPaymentId(apiToken, merged);

  /** 尝试顶栏 Available to Withdraw */
  await enrichAvailableToWithdraw(apiToken, merged);

  if (merged.size === 0 && lastError) {
    throw lastError;
  }

  return [...merged.values()];
}

/**
 * 对缺少 paid_date 的行，用 medium/payment_summary?payment_id= 补全。
 */
async function enrichPaidDatesByPaymentId(
  apiToken: string,
  merged: Map<string, RewardooPaymentRow>,
): Promise<void> {
  for (const [key, row] of [...merged.entries()]) {
    if (parseRewardooPaidDate(row)) continue;
    const pid = paymentIdOf(row);
    if (!pid) continue;
    try {
      const enriched = await fetchMediumPaymentSummary(apiToken, { payment_id: pid });
      const hit =
        enriched.find((r) => paymentIdOf(r) === pid) ??
        enriched.find((r) => parseRewardooPaidDate(r)) ??
        null;
      if (!hit) continue;
      merged.set(key, {
        ...row,
        paid_date: hit.paid_date ?? row.paid_date,
        payment_date: hit.payment_date ?? row.payment_date,
        request_date: hit.request_date ?? row.request_date,
        payment_type: hit.payment_type ?? row.payment_type,
        payment_details: hit.payment_details ?? row.payment_details,
        status: hit.status || row.status,
        commission: parseRewardooPaymentAmount(hit) || row.commission,
      });
    } catch {
      /* 单笔失败不阻断 */
    }
  }
}

/**
 * 尝试从 payment_summary / payments 汇总对象读取 Available to Withdraw。
 */
async function enrichAvailableToWithdraw(
  apiToken: string,
  merged: Map<string, RewardooPaymentRow>,
): Promise<void> {
  const already = [...merged.values()].some(
    (r) => r.status === 'available_card' && parseMoney(r.account_balance) > 0,
  );
  if (already) return;

  const tries: Array<{ mod: string; op: string; params?: Record<string, string> }> = [
    { mod: 'medium', op: 'payment_summary', params: {} },
    { mod: 'commission', op: 'payments', params: {} },
    { mod: 'medium', op: 'payment', params: {} },
    { mod: 'commission', op: 'balance', params: {} },
    { mod: 'medium', op: 'balance', params: {} },
    { mod: 'medium', op: 'account', params: {} },
  ];

  for (const t of tries) {
    try {
      const parsed = await postRewardooApi(t.mod, t.op, {
        token: apiToken.trim(),
        type: 'json',
        ...(t.params ?? {}),
      });
      if (parsed.code !== 0) continue;
      const rows = coerceRewardooPaymentRows(parsed.rows);
      for (const row of rows) {
        if (row.status === 'available_card' && parseMoney(row.account_balance) > 0) {
          merged.set(`available:${parseMoney(row.account_balance)}`, row);
          return;
        }
      }
    } catch {
      /* 下一尝试 */
    }
  }
}

/**
 * 将打款记录汇总为结算报表上下半月应收/实收（USD）
 *
 * - 在途（processing / pending / Payment in Progress）→ 应收，按 Request Date
 * - withdrawn / paid → 实收，按 Paid Date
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

    /** 无 paid_date、状态非 withdrawn → 对齐顶栏 Payment in Progress */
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
