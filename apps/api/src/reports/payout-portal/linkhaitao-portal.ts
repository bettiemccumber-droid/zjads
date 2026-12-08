import axios from 'axios';

const LH_API = 'https://api.linkhaitao.com';
/** 后台未注入环境变量时使用的 appId。 */
const LH_APP_ID = 2;

/**
 * 登录后提现记录的一行。
 */
export interface LinkhaitaoPortalLine {
  paymentId: string;
  requestDate: string | null;
  paidDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

/**
 * 登录后 Summary 三张卡。
 */
export interface LinkhaitaoPortalCards {
  availableToWithdrawUsd: number | null;
  paymentInProgressUsd: number | null;
  totalCommissionPaidUsd: number | null;
}

interface LhBody {
  code?: number | string;
  message?: string;
  msg?: string;
  data?: unknown;
  payload?: unknown;
}

const STATUS_LABEL: Record<string, string> = {
  successed: 'paid',
  'pending for verifing': 'pending',
  'pending for transaction': 'To be Paid',
};

/**
 * 有申请日、没有付款日，且状态仍是未付提现。
 */
export function isLinkhaitaoPortalOpen(line: LinkhaitaoPortalLine): boolean {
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
 * 把提现记录 list 解析成打款行。兼容后台原始字段和页面映射后的字段。
 */
export function parseLinkhaitaoPortalHistory(list: unknown): LinkhaitaoPortalLine[] {
  if (!Array.isArray(list)) return [];
  const lines: LinkhaitaoPortalLine[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const paymentId = String(row.withdrawId ?? row.withdraw_id ?? row.id ?? '').trim();
    if (!paymentId || paymentId === '0') continue;
    const rawStatus = String(row.statusCn ?? row.status_text ?? row.status ?? '').trim();
    const status = STATUS_LABEL[rawStatus.toLowerCase()] ?? rawStatus;
    lines.push({
      paymentId,
      requestDate: parsePortalDate(row.createdAt ?? row.created_date),
      paidDate: parsePortalDate(row.paymentTime ?? row.pay_time),
      amountUsd: parsePortalMoney(row.actualAmount ?? row.actual_amount ?? row.amount),
      status,
      type: portalType(row),
    });
  }
  return lines;
}

/**
 * 把 Summary 卡片解析成金额。
 */
export function parseLinkhaitaoPortalCards(data: unknown): LinkhaitaoPortalCards {
  const row = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  return {
    availableToWithdrawUsd: parsePortalMoneyOrNull(row.availableToWithdraw ?? row.balance),
    paymentInProgressUsd: parsePortalMoneyOrNull(row.paymentInProgress ?? row.on_hold),
    totalCommissionPaidUsd: parsePortalMoneyOrNull(row.totalCommissionPaid ?? row.total_paid),
  };
}

/**
 * 取这一次的验证码图片。调用方立刻拿去给人填写，不保存会话。
 */
export async function fetchLinkhaitaoCaptchaImage(): Promise<string> {
  const body = await lhPost('/common/verify_code', '');
  const bag = (body.data ?? body.payload) as { verifyContent?: unknown } | undefined;
  const image = typeof bag?.verifyContent === 'string' ? bag.verifyContent.trim() : '';
  if (!image.startsWith('data:image/')) throw new Error('LinkHaitao 没有返回验证码图片');
  return image;
}

/**
 * 用已存的账号密码和这一次的验证码登录，返回当次 token。
 */
export async function signInLinkhaitaoPortal(
  account: string,
  password: string,
  captchaCode: string,
): Promise<string> {
  const body = await lhPost('/auth/sign_in', '', {
    account: account.trim(),
    password,
    remember: '0',
    platform_code: '',
    code: captchaCode.trim(),
  });
  const bag = (body.payload ?? body.data) as { auth_token?: string } | undefined;
  const token = bag?.auth_token?.trim() ?? '';
  if (!token) throw new Error(body.message || body.msg || 'LinkHaitao 登录没有返回 token');
  return token;
}

/**
 * 读取登录后的 Summary 三张卡。
 */
export async function fetchLinkhaitaoPortalCards(token: string): Promise<LinkhaitaoPortalCards> {
  const body = await lhPost('/payment/summary', token, {});
  return parseLinkhaitaoPortalCards(body.data ?? body.payload);
}

/**
 * 读取登录后的提现记录，按页取完。
 */
export async function fetchLinkhaitaoPortalHistory(token: string): Promise<LinkhaitaoPortalLine[]> {
  const pageSize = 100;
  const lines: LinkhaitaoPortalLine[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const body = await lhPost(
      '/payment/history',
      token,
      {
        withdraw_id: '',
        create_time_start: '',
        create_time_end: '',
        pay_time_start: '',
        pay_time_end: '',
        status: '',
        export: 0,
      },
      { number: page, size: pageSize },
    );
    const bag = (body.payload ?? body.data) as { list?: unknown; total?: number } | undefined;
    const batch = parseLinkhaitaoPortalHistory(bag?.list);
    lines.push(...batch);
    const total = Number(bag?.total ?? lines.length);
    if (batch.length === 0 || lines.length >= total) break;
  }
  return lines;
}

/**
 * 按 LinkHaitao 后台的请求包一层。token 放在 body，不写进订单采集。
 */
async function lhPost(
  path: string,
  token: string,
  filter: Record<string, unknown> = {},
  page?: { number: number; size: number },
): Promise<LhBody> {
  const { data } = await axios.post<LhBody>(
    `${LH_API}${path}`,
    {
      appId: LH_APP_ID,
      req: {
        header: { token, lang: 'en' },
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
    throw new Error(data?.message || data?.msg || `LinkHaitao ${path} 失败`);
  }
  return data;
}

function portalType(row: Record<string, unknown>): string {
  const method = row.paymentMethod ?? row.payment_method;
  if (typeof method === 'string' && method.trim()) return method.trim();
  return '—';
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
  if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  return null;
}
