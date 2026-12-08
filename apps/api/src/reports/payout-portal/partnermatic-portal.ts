import axios from 'axios';

const PM_API = 'https://api.partnermatic.com';
/** 联盟后台前端写死的 appId。 */
const PM_APP_ID = 32;

/**
 * 登录后 Payment History 的一行。
 * 在途要同时有提现单号、申请日、金额，并且没有付款日。
 */
export interface PartnermaticPortalLine {
  paymentId: string;
  requestDate: string | null;
  paidDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

/**
 * 登录后 Summary 三张卡。没有读到的数字保持 null。
 */
export interface PartnermaticPortalCards {
  availableToWithdrawUsd: number | null;
  paymentInProgressUsd: number | null;
  totalCommissionPaidUsd: number | null;
}

interface PmBody<T> {
  code?: number | string;
  message?: string;
  data?: T;
}

/**
 * 有申请日、没有付款日，且状态是未付提现。
 */
export function isPartnermaticPortalOpen(line: PartnermaticPortalLine): boolean {
  if (!/^\d+$/.test(line.paymentId) || line.paymentId === '0') return false;
  if (!line.requestDate || line.paidDate) return false;
  if (!(line.amountUsd > 0)) return false;
  const compact = line.status.replace(/[\s_-]/g, '').toLowerCase();
  return (
    compact === 'tobepaid' ||
    compact === 'pending' ||
    compact === 'onhold' ||
    compact === 'inprogress' ||
    compact === 'paymentinprogress' ||
    compact === 'processing' ||
    compact === 'submitted'
  );
}

/**
 * 把 Payment History 的 list 解析成打款行。
 */
export function parsePartnermaticPortalHistory(list: unknown): PartnermaticPortalLine[] {
  if (!Array.isArray(list)) return [];
  const lines: PartnermaticPortalLine[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const paymentId = String(row.withdrawId ?? row.withdraw_id ?? '').trim();
    if (!paymentId) continue;
    const amount = parsePortalMoney(row.actualAmount ?? row.actual_amount ?? row.amount);
    lines.push({
      paymentId,
      requestDate: parsePortalDate(row.createdAt ?? row.created_at),
      paidDate: parsePortalDate(row.paymentTime ?? row.payment_time),
      amountUsd: amount,
      status: String(row.statusCn ?? row.status_cn ?? row.status ?? '').trim(),
      type: String(row.paymentMethod ?? row.payment_method ?? '').trim() || '—',
    });
  }
  return lines;
}

/**
 * 把 Summary 卡片解析成金额。
 */
export function parsePartnermaticPortalCards(data: unknown): PartnermaticPortalCards {
  const row = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  return {
    availableToWithdrawUsd: parsePortalMoneyOrNull(row.availableToWithdraw ?? row.available_to_withdraw),
    paymentInProgressUsd: parsePortalMoneyOrNull(row.paymentInProgress ?? row.payment_in_progress),
    totalCommissionPaidUsd: parsePortalMoneyOrNull(row.totalCommissionPaid ?? row.total_commission_paid),
  };
}

/**
 * 用联盟后台账号密码登录，返回当次 auth_token。
 * 调用方用完即丢，不写 cookie。
 */
export async function signInPartnermaticPortal(account: string, password: string): Promise<string> {
  const body = await pmPost<{ auth_token?: string }>('/auth/sign_in', '', {
    platform_code: '',
    account: account.trim(),
    password,
  });
  const token = body.data?.auth_token?.trim() ?? '';
  if (!token) throw new Error(body.message || 'PartnerMatic 登录没有返回 token');
  return token;
}

/**
 * 读取登录后的 Summary 三张卡。
 */
export async function fetchPartnermaticPortalCards(token: string): Promise<PartnermaticPortalCards> {
  const body = await pmPost<unknown>('/payment/summary', token, {});
  return parsePartnermaticPortalCards(body.data);
}

/**
 * 读取登录后的 Payment History，按页取完。
 */
export async function fetchPartnermaticPortalHistory(token: string): Promise<PartnermaticPortalLine[]> {
  const pageSize = 100;
  const lines: PartnermaticPortalLine[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const body = await pmPost<{ list?: unknown; total?: number }>('/payment/history', token, { export: 0 }, {
      number: page,
      size: pageSize,
    });
    const batch = parsePartnermaticPortalHistory(body.data?.list);
    lines.push(...batch);
    const total = Number(body.data?.total ?? lines.length);
    if (batch.length === 0 || lines.length >= total) break;
  }
  return lines;
}

/**
 * 按后台前端的请求包一层。token 放在 body，不放进订单采集的接口。
 */
async function pmPost<T>(
  path: string,
  token: string,
  filter: Record<string, unknown>,
  page?: { number: number; size: number },
): Promise<PmBody<T>> {
  const { data } = await axios.post<PmBody<T>>(
    `${PM_API}${path}`,
    {
      appId: PM_APP_ID,
      req: {
        header: { token },
        fields: [],
        attributes: {},
        filter,
        page,
      },
    },
    { timeout: 60000, validateStatus: () => true },
  );
  const code = data?.code;
  if (code !== 0 && code !== '0') {
    throw new Error(data?.message || `PartnerMatic ${path} 失败`);
  }
  return data;
}

function parsePortalMoney(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100) / 100;
  const text = String(value ?? '').replace(/[$,\s]/g, '');
  const amount = Number(text);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

function parsePortalMoneyOrNull(value: unknown): number | null {
  if (value == null || value === '') return null;
  return parsePortalMoney(value);
}

/**
 * 收成 YYYY-MM-DD。空、横线、全 0 视为没有这一天。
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
  const us = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (us) {
    return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  }
  return null;
}
