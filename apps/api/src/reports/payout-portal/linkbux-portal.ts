import axios from 'axios';

const LB_ORIGIN = 'https://www.linkbux.com';

/**
 * 登录后 Payment Summary 的一行。
 * 在途只看页面状态：In Progress 即使 DATE 已写上，也没有付款日。
 */
export interface LinkbuxPortalLine {
  paymentId: string;
  requestDate: string | null;
  paidDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

/**
 * 登录后三张卡。没有读到的数字保持 null。
 */
export interface LinkbuxPortalCards {
  availableToWithdrawUsd: number | null;
  paymentInProgressUsd: number | null;
  totalCommissionPaidUsd: number | null;
}

interface LbLoginBody {
  code?: number | string;
  msg?: string;
  message?: string;
  payload?: {
    auth_token?: string;
    otp_check?: string | number;
  };
}

interface LbSummaryBody {
  status?: number;
  code?: number | string;
  msg?: string;
  message?: string;
  payload?: unknown;
}

/**
 * 页面状态是 In Progress 才算在途。Paid 即使日期相同也不算。
 */
export function isLinkbuxPortalOpen(line: LinkbuxPortalLine): boolean {
  if (!/^\d+$/.test(line.paymentId) || line.paymentId === '0') return false;
  if (!(line.amountUsd > 0)) return false;
  return compactStatus(line.status) === 'inprogress';
}

/**
 * 把 get_summary 的 payload 解析成卡片和提现行。
 * In Progress 的 DATE 记成申请日，不记成付款日。
 */
export function parseLinkbuxPortalPayload(payload: unknown): {
  cards: LinkbuxPortalCards;
  lines: LinkbuxPortalLine[];
  total: number | null;
} {
  const root = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const base = asRecord(root.baseInfo);
  const table = asRecord(root.table);
  const pagination = asRecord(table.pagination);
  const totalRaw = pagination.total ?? pagination.total_count;
  const total = totalRaw == null || totalRaw === '' ? null : Number(totalRaw);
  return {
    cards: {
      availableToWithdrawUsd: parseMoneyOrNull(base.balance),
      paymentInProgressUsd: parseMoneyOrNull(base.pending_amount),
      totalCommissionPaidUsd: parseMoneyOrNull(base.paid_amount),
    },
    lines: parseLines(table.info),
    total: total != null && Number.isFinite(total) ? total : null,
  };
}

/**
 * 用联盟后台账号密码登录，返回当次 auth_token。
 * 需要 6 位验证码时直接失败，不绕过。调用方用完即丢。
 */
export async function signInLinkbuxPortal(account: string, password: string): Promise<string> {
  const body = await postForm<LbLoginBody>(`${LB_ORIGIN}/api.php?mod=link_int&op=login`, {
    lang: 'en',
    type: '0',
    uname: account.trim(),
    password,
  });
  const code = String(body.code ?? '');
  const token = body.payload?.auth_token?.trim() ?? '';
  const otp = String(body.payload?.otp_check ?? '');
  if (code === '0' && otp === '1' && !token) {
    throw new Error('LinkBux 这次登录需要 6 位验证码，在途保持上次结果');
  }
  if (code !== '0' || !token) {
    throw new Error(body.msg || body.message || 'LinkBux 登录没有返回 token');
  }
  return token;
}

/**
 * 读取登录后的 Payment Summary，按页取完。
 */
export async function fetchLinkbuxPortalSummary(token: string): Promise<{
  cards: LinkbuxPortalCards;
  lines: LinkbuxPortalLine[];
}> {
  const pageSize = 100;
  const lines: LinkbuxPortalLine[] = [];
  let cards: LinkbuxPortalCards = {
    availableToWithdrawUsd: null,
    paymentInProgressUsd: null,
    totalCommissionPaidUsd: null,
  };
  for (let page = 1; page <= 20; page += 1) {
    const body = await postForm<LbSummaryBody>(
      `${LB_ORIGIN}/api2.php?mod=payment&op=get_summary`,
      { locale: 'en_US', page: String(page), per_page: String(pageSize) },
      token,
    );
    if (body.payload == null) {
      throw new Error(body.msg || body.message || 'LinkBux 提现列表没有返回');
    }
    const parsed = parseLinkbuxPortalPayload(body.payload);
    if (page === 1) cards = parsed.cards;
    lines.push(...parsed.lines);
    if (parsed.lines.length < pageSize) break;
    if (parsed.total != null && lines.length >= parsed.total) break;
  }
  return { cards, lines };
}

/**
 * 表单提交。密码只编码一次，和后台登录页一致。
 */
async function postForm<T>(
  url: string,
  fields: Record<string, string>,
  token?: string,
): Promise<T> {
  const body = Object.entries(fields)
    .filter(([, value]) => value !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (token) headers.Authorization = token;
  const { data } = await axios.post<T>(url, body, {
    headers,
    timeout: 60000,
    validateStatus: () => true,
  });
  if (!data || typeof data !== 'object') {
    throw new Error('LinkBux 没有返回数据');
  }
  return data;
}

function parseLines(list: unknown): LinkbuxPortalLine[] {
  if (!Array.isArray(list)) return [];
  const lines: LinkbuxPortalLine[] = [];
  for (const item of list) {
    const row = asRecord(item);
    const paymentId = String(row.withdraw_id ?? row.withdrawId ?? '').trim();
    if (!paymentId) continue;
    const status = String(row.status ?? '').trim();
    const date = parsePortalDate(row.date);
    const open = compactStatus(status) === 'inprogress';
    const paid = isPaidStatus(status);
    lines.push({
      paymentId,
      requestDate: date,
      paidDate: open || !paid ? null : date,
      amountUsd: parseMoney(row.amount),
      status: status || '—',
      type: String(row.type ?? '').trim() || '—',
    });
  }
  return lines;
}

function isPaidStatus(status: string): boolean {
  const compact = compactStatus(status);
  return (
    compact === 'paid' ||
    compact === 'success' ||
    compact === 'successed' ||
    compact === 'completed' ||
    compact === 'withdrawn'
  );
}

function compactStatus(status: string): string {
  return status.replace(/[\s_-]/g, '').toLowerCase();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function parseMoney(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100) / 100;
  const text = String(value ?? '').replace(/[$,\s]/g, '');
  const amount = Number(text);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

function parseMoneyOrNull(value: unknown): number | null {
  if (value == null || value === '') return null;
  return parseMoney(value);
}

/**
 * 收成 YYYY-MM-DD。空、横线视为没有这一天。
 * 页面日期有 12-07-2026 和 2026-12-07 两种。
 */
function parsePortalDate(value: unknown): string | null {
  if (value == null || value === '' || value === 0 || value === '0') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().slice(0, 10);
  }
  const text = String(value).trim();
  if (!text || text === '-' || text.startsWith('0000-00-00')) return null;
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const mdY = text.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
  if (mdY) {
    return `${mdY[3]}-${mdY[1].padStart(2, '0')}-${mdY[2].padStart(2, '0')}`;
  }
  const us = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (us) {
    return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  }
  return null;
}
