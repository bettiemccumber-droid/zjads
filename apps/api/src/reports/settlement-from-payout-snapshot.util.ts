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
    /** 5 号那档是上半月，15 号及以后是下半月。15 号当天算下半月。 */
    if (day < 15) out.receivableH1 += amount;
    else out.receivableH2 += amount;
  } else if (day <= 15) out.actualH1 += amount;
  else out.actualH2 += amount;
}

/**
 * 将佣金打款缓存行按结算月拆成应收/实收上下半月。
 * 应收按申请日，付掉以后仍留在申请日。实收另按付款日。同一笔可以两边都有。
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

    const requestYmd = ymdInMonth(line.requestDate, month);
    const paidYmd = ymdInMonth(line.paidDate, month);
    const open = isPayoutSnapshotReceivableStatus(status);
    const paid = isPayoutSnapshotActualStatus(status);

    /**
     * 有申请日就记应收，已支付的不拿掉。
     * 在途行有时只有页面上的一个日期，落在 paidDate 上，这时用这个日期当申请日。
     */
    if (requestYmd) {
      addHalf(out, 'receivable', requestYmd, amount);
    } else if (open && paidYmd) {
      addHalf(out, 'receivable', paidYmd, amount);
    }

    if (paid && paidYmd) {
      addHalf(out, 'actual', paidYmd, amount);
    }
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  out.receivableH1 = round(out.receivableH1);
  out.receivableH2 = round(out.receivableH2);
  out.actualH1 = round(out.actualH1);
  out.actualH2 = round(out.actualH2);
  return out;
}

/**
 * 没有 Payment ID 的在途行，是把可提现误写成 Payment in Progress 的那条，不能当在途。
 */
export function dropMisfiledRewardooInProgressLines(
  lines: PayoutSnapshotPaymentLine[],
  availableUsd?: number | null,
): PayoutSnapshotPaymentLine[] {
  const available = availableUsd == null ? Number.NaN : Number(availableUsd);
  const hasAvailable = Number.isFinite(available) && available > 0;
  return lines.filter((line) => {
    const emptyId = !String(line.paymentId ?? '').trim();
    if (!emptyId || !isPayoutSnapshotReceivableStatus(line.status)) return true;
    if (!hasAvailable) return false;
    return Math.abs(Number(line.amountUsd) - available) >= 0.009;
  });
}

/**
 * Rewardoo 当前在途金额。只用快照上的 paymentInProgress。
 * 可提现（例如 $4.11）不是在途，不能拿来顶 Payment in Progress。
 */
export function rewardooOpenInProgressUsd(input: {
  lines: PayoutSnapshotPaymentLine[];
  paymentInProgressUsd: number;
  availableToWithdrawUsd: number | null;
}): number {
  const stored = Number(input.paymentInProgressUsd);
  if (!Number.isFinite(stored) || stored <= 0) return 0;
  const available =
    input.availableToWithdrawUsd == null ? 0 : Number(input.availableToWithdrawUsd);
  if (Number.isFinite(available) && available > 0 && Math.abs(stored - available) < 0.009) {
    return 0;
  }
  const onlyMisfiled = input.lines.some(
    (line) =>
      !String(line.paymentId ?? '').trim() &&
      isPayoutSnapshotReceivableStatus(line.status) &&
      Math.abs(Number(line.amountUsd) - stored) < 0.009,
  );
  if (onlyMisfiled && !input.lines.some((line) => String(line.paymentId ?? '').trim() && isPayoutSnapshotReceivableStatus(line.status))) {
    return 0;
  }
  return Math.round(stored * 100) / 100;
}

/**
 * 同一钱包的打款指纹。没有明细且在途为 0 时返回 null，不参与去重。
 */
export function payoutWalletFingerprint(
  lines: PayoutSnapshotPaymentLine[],
  paymentInProgressUsd: number,
): string | null {
  const open = Math.round((Number(paymentInProgressUsd) || 0) * 100);
  const parts = lines
    .map((line) =>
      [
        String(line.paymentId ?? '').trim(),
        String(line.status ?? '').trim().toLowerCase(),
        Math.round((Number(line.amountUsd) || 0) * 100),
        line.paidDate ?? '',
        line.requestDate ?? '',
      ].join(':'),
    )
    .sort();
  if (parts.length === 0 && open <= 0) return null;
  return `${open}|${parts.join(';')}`;
}

export interface SharedWalletChannelInput {
  id: number;
  ownerUserId: number;
  platformCode: string;
  /** 渠道账号上的联盟账号名 */
  accountName: string;
  /** 佣金打款里保存的后台登录名。空表示未保存。 */
  loginUsername: string;
  paymentIds: string[];
  /** 整份打款快照指纹。相同则是同一份缓存，账号名不同也只记一次。 */
  fingerprint: string | null;
  /** 本月应收加实收，用来留下更全的那一栏 */
  monthUsd: number;
  syncedAtMs: number;
}

/**
 * 打款单号。空的和 0 不是提现单，不拿来判断是不是同一个钱包。
 */
export function payoutWalletPaymentIds(lines: PayoutSnapshotPaymentLine[]): string[] {
  const ids = new Set<string>();
  for (const line of lines) {
    const id = String(line.paymentId ?? '').trim();
    if (!/^\d+$/.test(id) || id === '0') continue;
    ids.add(id);
  }
  return [...ids];
}

/**
 * 多频道账号提现是一起的，报表只保留一栏应收/实收。
 * 同一员工、同一平台下，下面任一情况都算同一个钱包：
 * 打款单号有交集；整份打款快照相同；后台登录名相同；账号名相同且没有两个不同的登录名。
 * @returns 要清零的频道 id
 */
export function sharedWalletChannelIdsToZero(channels: SharedWalletChannelInput[]): number[] {
  const n = channels.length;
  if (n < 2) return [];
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    let cursor = i;
    while (parent[cursor] !== cursor) {
      const next = parent[cursor];
      parent[cursor] = root;
      cursor = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const norm = (value: string) => value.trim().toLowerCase();

  const loginBuckets = new Map<string, number>();
  const paymentBuckets = new Map<string, number>();
  const fingerprintBuckets = new Map<string, number>();
  const nameGroups = new Map<string, number[]>();

  for (let i = 0; i < n; i++) {
    const channel = channels[i];
    const scope = `${channel.ownerUserId}|${norm(channel.platformCode)}`;
    const login = norm(channel.loginUsername);
    if (login) {
      const key = `${scope}|${login}`;
      const prev = loginBuckets.get(key);
      if (prev == null) loginBuckets.set(key, i);
      else union(prev, i);
    }
    for (const id of channel.paymentIds) {
      const key = `${scope}|${id}`;
      const prev = paymentBuckets.get(key);
      if (prev == null) paymentBuckets.set(key, i);
      else union(prev, i);
    }
    if (channel.fingerprint) {
      const key = `${scope}|${channel.fingerprint}`;
      const prev = fingerprintBuckets.get(key);
      if (prev == null) fingerprintBuckets.set(key, i);
      else union(prev, i);
    }
    const name = norm(channel.accountName);
    if (!name) continue;
    const key = `${scope}|${name}`;
    const group = nameGroups.get(key);
    if (group) group.push(i);
    else nameGroups.set(key, [i]);
  }

  for (const group of nameGroups.values()) {
    if (group.length < 2) continue;
    const logins = new Set(
      group.map((index) => norm(channels[index].loginUsername)).filter(Boolean),
    );
    if (logins.size <= 1) {
      for (let i = 1; i < group.length; i++) union(group[0], group[i]);
      continue;
    }
    const byLogin = new Map<string, number>();
    for (const index of group) {
      const login = norm(channels[index].loginUsername);
      if (!login) continue;
      const prev = byLogin.get(login);
      if (prev == null) byLogin.set(login, index);
      else union(prev, index);
    }
  }

  const members = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = members.get(root);
    if (list) list.push(i);
    else members.set(root, [i]);
  }

  const zero: number[] = [];
  for (const list of members.values()) {
    if (list.length < 2) continue;
    let keep = list[0];
    for (const index of list.slice(1)) {
      if (preferSharedWalletChannel(channels[index], channels[keep])) keep = index;
    }
    for (const index of list) {
      if (index !== keep) zero.push(channels[index].id);
    }
  }
  return zero;
}

/**
 * 同一钱包里留下本月金额更大的频道。金额相同则留下同步更新的，再相同留下 id 更小的。
 */
function preferSharedWalletChannel(
  candidate: SharedWalletChannelInput,
  current: SharedWalletChannelInput,
): boolean {
  const amountGap = candidate.monthUsd - current.monthUsd;
  if (Math.abs(amountGap) > 0.009) return amountGap > 0;
  if (candidate.syncedAtMs !== current.syncedAtMs) return candidate.syncedAtMs > current.syncedAtMs;
  return candidate.id < current.id;
}

/**
 * 同一员工、同一平台、同一打款指纹只保留第一笔。
 * 多频道共用一个钱包时，后面的频道不再记这笔应收/实收。
 * @returns true 表示这笔要记入报表
 */
export function keepSharedWalletAmount(
  seen: Set<string>,
  ownerUserId: number,
  platformCode: string,
  fingerprint: string | null,
): boolean {
  if (!fingerprint) return true;
  const key = `${ownerUserId}|${platformCode}|${fingerprint}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

/**
 * 打款明细里没有落在本月的在途时，把快照上的在途合计放进锚点日所在半月。
 * 锚点日不在本月则返回 null，避免把当前在途灌进历史月。
 */
export function placeOpenInProgressInMonth(
  openUsd: number,
  month: string,
  anchorYmd: string | null,
): { usdH1: number; usdH2: number } | null {
  if (!Number.isFinite(openUsd) || openUsd <= 0) return null;
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  const ymd = (anchorYmd || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !ymd.startsWith(`${month}-`)) return null;
  const amount = Math.round(openUsd * 100) / 100;
  const day = Number(ymd.slice(8, 10));
  if (day <= 15) return { usdH1: amount, usdH2: 0 };
  return { usdH1: 0, usdH2: amount };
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
