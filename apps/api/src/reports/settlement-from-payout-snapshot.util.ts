/**
 * 从「佣金打款」缓存明细汇总结算报表上下半月应收/实收。
 */

export interface PayoutSnapshotPaymentLine {
  paymentId?: string;
  paidDate: string | null;
  requestDate: string | null;
  amountUsd: number;
  status: string;
  type?: string;
}

export interface SettlementHalfTotals {
  receivableH1: number;
  receivableH2: number;
  actualH1: number;
  actualH2: number;
}

/**
 * 在途/待付 → 应收
 */
export function isPayoutSnapshotReceivableStatus(status: string): boolean {
  const s = (status || '').trim().toLowerCase();
  if (!s || s === '—' || s === '-') return false;
  return (
    s.includes('pending') ||
    s.includes('progress') ||
    s.includes('processing') ||
    s === 'unpaid'
  );
}

/**
 * 已打款 → 实收
 */
export function isPayoutSnapshotActualStatus(status: string): boolean {
  const s = (status || '').trim().toLowerCase();
  return (
    s === 'paid' ||
    s === 'withdrawn' ||
    s === 'success' ||
    s === 'successed' ||
    s === 'completed'
  );
}

function isRejectedStatus(status: string): boolean {
  const s = (status || '').trim().toLowerCase();
  return s.includes('reject') || s.includes('cancel') || s === 'failed' || s === 'failure';
}

function ymdInMonth(ymd: string | null | undefined, month: string): string | null {
  const s = (ymd || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const day = s.slice(0, 10);
  return day.startsWith(`${month}-`) ? day : null;
}

function addHalf(
  out: SettlementHalfTotals,
  kind: 'receivable' | 'actual',
  ymd: string,
  amount: number,
): void {
  const day = Number(ymd.slice(8, 10));
  if (kind === 'receivable') {
    if (day <= 15) out.receivableH1 += amount;
    else out.receivableH2 += amount;
  } else if (day <= 15) out.actualH1 += amount;
  else out.actualH2 += amount;
}

/**
 * 将佣金打款缓存行按结算月拆成应收/实收上下半月。
 * 规则对齐各平台 Payment 同步：在途按 requestDate，已付按 paidDate。
 */
export function aggregatePayoutSnapshotForSettlement(
  lines: PayoutSnapshotPaymentLine[],
  month: string,
): SettlementHalfTotals {
  const out: SettlementHalfTotals = {
    receivableH1: 0,
    receivableH2: 0,
    actualH1: 0,
    actualH2: 0,
  };
  if (!/^\d{4}-\d{2}$/.test(month)) return out;

  for (const line of lines) {
    const amount = Number(line.amountUsd);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const status = String(line.status ?? '');
    if (isRejectedStatus(status)) continue;

    if (isPayoutSnapshotReceivableStatus(status)) {
      const ymd =
        ymdInMonth(line.requestDate, month) || ymdInMonth(line.paidDate, month);
      if (ymd) addHalf(out, 'receivable', ymd, amount);
      continue;
    }

    if (isPayoutSnapshotActualStatus(status)) {
      const ymd =
        ymdInMonth(line.paidDate, month) || ymdInMonth(line.requestDate, month);
      if (ymd) addHalf(out, 'actual', ymd, amount);
      continue;
    }

    // 状态不明：有当月 paidDate 算实收，否则 requestDate 算应收
    const paid = ymdInMonth(line.paidDate, month);
    if (paid) {
      addHalf(out, 'actual', paid, amount);
      continue;
    }
    const req = ymdInMonth(line.requestDate, month);
    if (req) addHalf(out, 'receivable', req, amount);
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  out.receivableH1 = round(out.receivableH1);
  out.receivableH2 = round(out.receivableH2);
  out.actualH1 = round(out.actualH1);
  out.actualH2 = round(out.actualH2);
  return out;
}

/**
 * 解析 commission_payout_snapshots.payments_json
 */
export function parsePayoutSnapshotPaymentsJson(raw: unknown): PayoutSnapshotPaymentLine[] {
  if (!Array.isArray(raw)) return [];
  const out: PayoutSnapshotPaymentLine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const amountUsd = Number(row.amountUsd);
    out.push({
      paymentId: row.paymentId != null ? String(row.paymentId) : '',
      paidDate: row.paidDate != null ? String(row.paidDate) : null,
      requestDate: row.requestDate != null ? String(row.requestDate) : null,
      amountUsd: Number.isFinite(amountUsd) ? amountUsd : 0,
      status: row.status != null ? String(row.status) : '',
      type: row.type != null ? String(row.type) : '',
    });
  }
  return out;
}
