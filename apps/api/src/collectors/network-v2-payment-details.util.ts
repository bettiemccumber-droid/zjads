/** LinkHaitao / Partnermatic 等同族 V2 Payment Detail 单行 */
export interface NetworkV2PaymentDetailRow {
  brand_id?: number | string;
  mcid?: string | null;
  amount?: string | number;
  validation_date?: string;
  type?: string;
  note?: string;
  settlement_id?: string;
  merchant_name?: string | null;
  payment_id?: string | number | null;
  paid_date?: string | null;
  sign_id?: string;
  date?: string;
}

export interface NetworkV2PaymentHalfTotals {
  receivableH1: number;
  receivableH2: number;
  actualH1: number;
  actualH2: number;
}

export function parseNetworkV2Money(v: unknown): number {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function parseNetworkV2Ymd(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})-(\d{2})-(\d{4})/);
  if (m) return `${m[3]}-${m[1]}-${m[2]}`;
  return null;
}

/**
 * 仅 paid_date 表示已实收。
 * 纯数字 payment_id 与 Payment Summary 的提现单号相同；没有单号的未付行仍是可提现。
 */
export function isNetworkV2PaidRow(row: NetworkV2PaymentDetailRow): boolean {
  return Boolean(parseNetworkV2Ymd(row.paid_date));
}

/** Payment Summary 上的提现单号是纯数字。哈希批次号不是提现。 */
export function isNetworkV2WithdrawalPaymentId(id: unknown): boolean {
  const s = String(id ?? '').trim();
  return /^\d+$/.test(s) && s !== '0';
}

/** 已进入提现、尚未打款的一笔 */
export interface NetworkV2OpenPaymentBatch {
  paymentId: string;
  amountUsd: number;
  /** 明细没有提现申请日时用同步日，避免把当前在途灌进历史月 */
  requestDate: string;
}

/**
 * 有纯数字提现单号、且没有 paid_date 的明细，按单号合成在途。
 * 没有单号的未付（还没发起提现）不在这里。已出现在已付列表里的单号也不重复计入。
 */
export function collectNetworkV2OpenPaymentBatches(
  rows: NetworkV2PaymentDetailRow[],
  paidPaymentIds: Iterable<string>,
  asOfYmd: string,
): NetworkV2OpenPaymentBatch[] {
  const paid = new Set(
    [...paidPaymentIds].map((id) => String(id).trim()).filter((id) => id.length > 0),
  );
  const seen = new Set<string>();
  const byId = new Map<string, number>();
  for (const row of rows) {
    if (isNetworkV2PaidRow(row)) continue;
    const id = String(row.payment_id ?? '').trim();
    if (!isNetworkV2WithdrawalPaymentId(id) || paid.has(id)) continue;
    const amount = parseNetworkV2Money(row.amount);
    if (amount <= 0) continue;
    const dedupe =
      String(row.sign_id ?? '').trim() ||
      `${row.settlement_id ?? ''}|${id}|${amount}|${row.validation_date ?? ''}|${row.date ?? ''}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    byId.set(id, (byId.get(id) ?? 0) + amount);
  }
  const requestDate = /^\d{4}-\d{2}-\d{2}/.test(asOfYmd) ? asOfYmd.slice(0, 10) : '';
  return [...byId.entries()].map(([paymentId, amount]) => ({
    paymentId,
    amountUsd: Math.round(amount * 100) / 100,
    requestDate,
  }));
}

/**
 * 汇总为结算报表上下半月应收/实收（USD）
 *
 * - 未打款（无 paid_date，含 LH Available for withdrawal）→ 应收，按 validation_date / Date 落月/半月
 * - 已打款且 paid_date 在结算月内 → 实收，按 paid_date 落半月
 */
export function aggregateNetworkV2PaymentDetailsForSettlement(
  paidRows: NetworkV2PaymentDetailRow[],
  validationRows: NetworkV2PaymentDetailRow[],
  month: string,
): NetworkV2PaymentHalfTotals {
  const out: NetworkV2PaymentHalfTotals = {
    receivableH1: 0,
    receivableH2: 0,
    actualH1: 0,
    actualH2: 0,
  };

  for (const row of paidRows) {
    if (!isNetworkV2PaidRow(row)) continue;
    const paid = parseNetworkV2Ymd(row.paid_date);
    if (!paid || !paid.startsWith(`${month}-`)) continue;
    const comm = parseNetworkV2Money(row.amount);
    if (comm <= 0) continue;
    const day = Number(paid.slice(8, 10));
    if (day <= 15) out.actualH1 += comm;
    else out.actualH2 += comm;
  }

  const seenReceivable = new Set<string>();
  for (const row of validationRows) {
    if (isNetworkV2PaidRow(row)) continue;
    const settled = parseNetworkV2Ymd(row.validation_date) ?? parseNetworkV2Ymd(row.date);
    if (!settled || !settled.startsWith(`${month}-`)) continue;
    const comm = parseNetworkV2Money(row.amount);
    if (comm <= 0) continue;
    const dedupeKey =
      String(row.sign_id ?? '').trim() ||
      `${row.settlement_id ?? ''}|${settled}|${comm}`;
    if (seenReceivable.has(dedupeKey)) continue;
    seenReceivable.add(dedupeKey);
    const day = Number(settled.slice(8, 10));
    if (day <= 15) out.receivableH1 += comm;
    else out.receivableH2 += comm;
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  out.receivableH1 = round(out.receivableH1);
  out.receivableH2 = round(out.receivableH2);
  out.actualH1 = round(out.actualH1);
  out.actualH2 = round(out.actualH2);
  return out;
}
