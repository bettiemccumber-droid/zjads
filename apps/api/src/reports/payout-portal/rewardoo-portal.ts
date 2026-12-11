import axios from 'axios';

const LOGIN_URL = 'https://account.rewardoo.com/api';
const ACCOUNT_ORIGIN = 'https://account.rewardoo.com';
const APP_ORIGIN = 'https://www.rewardoo.com';
/** 后台前端写进 Cookie、再放到 Authorization 上的名字。 */
const TOKEN_COOKIE = 'monarch-admin-token';

/**
 * 登录后 Payment 列表的一行。
 * 在途要有提现单号和申请日，Paid Date 不是日期。
 */
export interface RewardooPortalLine {
  paymentId: string;
  requestDate: string | null;
  paidDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

/**
 * Payment 页三张卡。0 是读到了 0，不是没读到。
 */
export interface RewardooPortalCards {
  availableToWithdrawUsd: number | null;
  paymentInProgressUsd: number | null;
  totalCommissionPaidUsd: number | null;
}

/**
 * 登录后要选的一个站点。slug 是网址最后一段，例如 storyunfolded。
 */
export interface RewardooPortalSiteOption {
  slug: string;
  label: string;
  /** 选站点页上的原始地址。可能带一次性参数，进站时要原样打开。 */
  href?: string;
}

/**
 * 一次登录能接着拉 Payment 列表的会话。用完即丢。
 */
export interface RewardooPortalSession {
  token: string;
  site: string;
  cookie: string;
  /** 按主机分开的登录 Cookie。读取打款时按请求地址再取一次。 */
  jar: HostCookies;
}

interface WithdrawPayload {
  lines: RewardooPortalLine[];
  cards: RewardooPortalCards;
  count: number;
}

/**
 * 有申请日、没有付款日的未付提现。
 * @param line Payment 列表解析后的一行
 */
export function isRewardooPortalOpen(line: RewardooPortalLine): boolean {
  if (!/^\d+$/.test(line.paymentId) || line.paymentId === '0') return false;
  if (!line.requestDate || line.paidDate) return false;
  if (!(line.amountUsd > 0)) return false;
  const compact = line.status.replace(/[\s_-]/g, '').toLowerCase();
  return compact === 'tobepaid' || compact === 'pending' || compact === 'inprogress';
}

const RESERVED_SITE_SLUGS = new Set([
  'login',
  'signup',
  'privacy',
  'terms',
  'imprint',
  'public',
  'api',
  'dashboard',
  'app',
  'creator',
  'assets',
  'forgot',
  'pricing',
  'why-rewardoo',
  'index',
  'home',
]);

/**
 * 从登录跳转地址里取出站点名。路径是 /{site}/creator/...。
 * @param raw redirect_url，可以是绝对地址或站内路径
 */
export function rewardooPortalSiteFromRedirect(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text, APP_ORIGIN);
  } catch {
    return null;
  }
  const parts = url.pathname.split('/').filter(Boolean);
  const creatorAt = parts.indexOf('creator');
  if (creatorAt > 0) return decodeURIComponent(parts[creatorAt - 1] ?? '') || null;
  return null;
}

/**
 * 把 Payment 列表的 data 解析成打款行和三张卡。
 * 只认 withdraws，不把佣金汇总塞进在途。
 * @param data get_withdraw_list 的 data
 */
export function parseRewardooPortalPayload(data: unknown): WithdrawPayload {
  const row = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const user = row.user && typeof row.user === 'object' ? (row.user as Record<string, unknown>) : {};
  const list = Array.isArray(row.withdraws) ? row.withdraws : [];
  const lines: RewardooPortalLine[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const withdraw = item as Record<string, unknown>;
    const paymentId = String(withdraw.id ?? withdraw.withdraw_id ?? '').trim();
    if (!/^\d+$/.test(paymentId) || paymentId === '0') continue;
    const requestDate = parsePortalDate(withdraw.created_date ?? withdraw.createdDate);
    const paidDate = parsePortalDate(withdraw.updated_date ?? withdraw.updatedDate);
    lines.push({
      paymentId,
      requestDate,
      paidDate,
      amountUsd: parsePortalMoney(withdraw.amount ?? withdraw.withdrawal_amount),
      status: paidDate ? 'paid' : 'to be paid',
      type: rewardooPaymentType(withdraw.atype ?? withdraw.payment_type),
    });
  }
  return {
    lines,
    cards: {
      availableToWithdrawUsd: parsePortalMoneyOrNull(user.balance),
      paymentInProgressUsd: parsePortalMoneyOrNull(row.pendingWithdrawAmount),
      totalCommissionPaidUsd: parsePortalMoneyOrNull(row.totalPaidAmount),
    },
    count: Number(row.count ?? lines.length) || lines.length,
  };
}

/**
 * 从选站点页面里取出全部站点。同一个邮箱可以有 storyunfolded 和 storyfolded。
 * @param payload 页面 HTML 或接口 JSON
 */
export function parseRewardooPortalSiteOptions(payload: unknown): RewardooPortalSiteOption[] {
  const found: RewardooPortalSiteOption[] = [];
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? '');
  const anchor = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchor.exec(text))) {
    const slug = slugFromRewardooUrl(match[1] ?? '');
    if (!slug) continue;
    const label = (match[2] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    found.push({ slug, label: label || slug, href: match[1] });
  }
  const url = /https?:\/\/(?:www\.)?rewardoo\.com\/([a-z0-9][a-z0-9-]*)/gi;
  while ((match = url.exec(text))) {
    const slug = (match[1] ?? '').toLowerCase();
    if (!slug || RESERVED_SITE_SLUGS.has(slug)) continue;
    found.push({ slug, label: slug });
  }
  collectSiteFields(typeof payload === 'string' ? tryJson(payload) : payload, found);
  const deduped = new Map<string, RewardooPortalSiteOption>();
  for (const item of found) {
    const prev = deduped.get(item.slug);
    if (!prev) {
      deduped.set(item.slug, item);
      continue;
    }
    const incomingHasQuery = Boolean(item.href && item.href.includes('?'));
    const prevHasQuery = Boolean(prev.href && prev.href.includes('?'));
    if (!prevHasQuery && (incomingHasQuery || prev.label === prev.slug)) {
      deduped.set(item.slug, item);
    }
  }
  return [...deduped.values()];
}

/**
 * 渠道账号名能不能当作站点网址的最后一段。
 * @param name 渠道账号名，例如 storyunfolded
 */
export function rewardooPreferredSiteSlug(name: string): string | null {
  const slug = name.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(slug) || RESERVED_SITE_SLUGS.has(slug)) return null;
  return slug;
}

/**
 * 登录接口的相对地址留在 account.rewardoo.com，不要改到 www。
 * @param raw redirect_url
 * @param base 当前页地址
 */
export function rewardooRedirectUrl(raw: string, base = ACCOUNT_ORIGIN): string {
  const text = raw.trim();
  if (!text) return '';
  try {
    const url = new URL(text, base);
    if (url.protocol !== 'https:') return '';
    if (url.hostname !== 'rewardoo.com' && !url.hostname.endsWith('.rewardoo.com')) return '';
    return url.toString();
  } catch {
    return '';
  }
}

/**
 * 多个站点时按渠道账号名精确选。storyunfolded 不会选成 storyunfolded-8058113。
 * 只有一个站点时直接用它。
 * @param options 选站点页上的站点
 * @param preferredRaw 渠道账号名
 */
export function pickRewardooPortalSite(
  options: RewardooPortalSiteOption[],
  preferredRaw: string,
): string | null {
  const preferred = preferredRaw.trim().toLowerCase();
  const unique = new Map<string, RewardooPortalSiteOption>();
  for (const item of options) {
    const slug = item.slug.trim().toLowerCase();
    if (!slug || RESERVED_SITE_SLUGS.has(slug)) continue;
    if (!unique.has(slug)) unique.set(slug, { slug, label: item.label });
  }
  const list = [...unique.values()];
  if (!list.length) return null;
  if (preferred) {
    const exact = list.find((item) => {
      const label = item.label.trim().toLowerCase().replace(/\s*\(.*$/, '').trim();
      return item.slug === preferred || label === preferred;
    });
    if (exact) return exact.slug;
  }
  if (list.length === 1) return list[0]?.slug ?? null;
  return null;
}

/**
 * 用联盟后台邮箱和密码登录。邮箱下有多个站点时，按渠道账号名选择后再进 Payment。
 * 调用方用完即丢，不把密码写进订单采集。
 * @param account 后台登录邮箱
 * @param password 后台密码
 * @param preferredSite 渠道账号名，用来在选站点页里对应
 */
export async function signInRewardooPortal(
  account: string,
  password: string,
  preferredSite: string,
): Promise<RewardooPortalSession> {
  const email = account.trim();
  if (!email.includes('@')) {
    throw new Error('登录名要填邮箱。站点按渠道账号名选择，不要把站点名填在登录名里');
  }
  const jar = new HostCookies();
  const { data, headers } = await axios.post(
    LOGIN_URL,
    new URLSearchParams({
      act: 'login',
      email: account.trim(),
      password,
    }),
    {
      timeout: 60000,
      maxRedirects: 0,
      validateStatus: () => true,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
    },
  );
  absorbCookies(jar, LOGIN_URL, headers);
  const body = asRecord(data);
  const code = body.code;
  if (code !== 0 && code !== '0') {
    throw new Error(String(body.msg || body.message || 'Rewardoo 登录失败'));
  }
  const nested = asRecord(body.data);

  const redirects: string[] = [];
  let redirect = rewardooRedirectUrl(
    String(body.redirect_url ?? nested.redirect_url ?? ''),
    ACCOUNT_ORIGIN,
  );
  if (redirect) redirects.push(redirect);
  let token = jar.get(TOKEN_COOKIE) || tokenFromBody(body) || findSessionToken(body) || tokenFromUrl(redirect);
  const pages: unknown[] = [data];
  for (let hop = 0; hop < 5 && redirect; hop += 1) {
    const next = await axios.get(redirect, {
      timeout: 60000,
      maxRedirects: 0,
      validateStatus: () => true,
      headers: { Cookie: cookieHeader(jar, redirect), Accept: 'text/html,application/json' },
    });
    absorbCookies(jar, redirect, next.headers);
    pages.push(next.data);
    token = jar.get(TOKEN_COOKIE) || token || tokenFromBody(asRecord(next.data)) || tokenFromUrl(redirect);
    const location = rewardooRedirectUrl(String(next.headers.location ?? ''), redirect);
    token = token || tokenFromUrl(location);
    if (location) redirects.push(location);
    redirect = location;
  }

  let options = pages.flatMap((page) => parseRewardooPortalSiteOptions(page));
  if (!options.length) options = await loadRewardooSitesFromChooser(pages, jar);
  const picked = pickRewardooPortalSite(options, preferredSite);
  if (!picked && options.length > 1) {
    const names = [...new Set(options.map((item) => item.slug))].join('、');
    throw new Error(`这个邮箱有多个站点（${names}），没有和账号名「${preferredSite.trim()}」一致的`);
  }
  const directSite = redirects.map((item) => rewardooPortalSiteFromRedirect(item)).find((item) => item) ?? null;
  const site =
    picked ||
    directSite ||
    (options.length === 1 ? options[0]?.slug ?? null : null) ||
    (options.length === 0 ? rewardooPreferredSiteSlug(preferredSite) : null);

  const entryHref = options.find((item) => item.slug === site && item.href)?.href ?? '';
  const entryUrl = entryHref ? rewardooRedirectUrl(entryHref, APP_ORIGIN) : '';
  if (entryUrl) {
    const enteredSite = await axios.get(entryUrl, {
      timeout: 60000,
      maxRedirects: 0,
      validateStatus: () => true,
      headers: {
        Cookie: cookieHeader(jar, entryUrl),
        Accept: 'text/html,application/json',
      },
    });
    absorbCookies(jar, entryUrl, enteredSite.headers);
    token =
      jar.get(TOKEN_COOKIE) ||
      token ||
      tokenFromUrl(entryUrl) ||
      tokenFromUrl(String(enteredSite.headers.location ?? ''));
  }

  if (site) {
    let pageUrl = `${APP_ORIGIN}/${encodeURIComponent(site)}/creator/payment/list`;
    for (let hop = 0; hop < 4; hop += 1) {
      const entered = await axios.get(pageUrl, {
        timeout: 60000,
        maxRedirects: 0,
        validateStatus: () => true,
        headers: {
          Cookie: withAuthCookie(cookieHeader(jar, pageUrl), token),
          Accept: 'text/html,application/json',
          ...(token ? { Authorization: decodeCookie(token) } : {}),
        },
      });
      absorbCookies(jar, pageUrl, entered.headers);
      token = jar.get(TOKEN_COOKIE) || token || tokenFromUrl(String(entered.headers.location ?? ''));
      const next = rewardooRedirectUrl(String(entered.headers.location ?? ''), pageUrl);
      if (!next || entered.status < 300 || entered.status >= 400 || isLoginUrl(next)) break;
      pageUrl = next;
    }
  }

  token = decodeCookie(token || jar.get(TOKEN_COOKIE));
  if (!site) throw new Error('登录后要选择站点，但没有读到站点列表');
  if (!token) throw new Error('Rewardoo 登录没有返回会话');
  if (token) {
    for (const host of [new URL(APP_ORIGIN).hostname, new URL(ACCOUNT_ORIGIN).hostname]) {
      const header = jar.header(`https://${host}/`);
      const present = header
        .split(';')
        .some((part) => part.trim().toLowerCase().startsWith(`${TOKEN_COOKIE.toLowerCase()}=`));
      if (!present) jar.set(host, TOKEN_COOKIE, token);
    }
  }
  const withdrawUrl = rewardooWithdrawListUrl(site);
  const cookie = withAuthCookie(cookieHeader(jar, withdrawUrl), token);
  if (!token && !cookie) throw new Error('Rewardoo 登录没有返回 token');
  return { token, site, cookie, jar };
}

/**
 * Payment 列表和后台页面在同一个域名。account 上的同名地址会回 HTTP 206。
 * @param site 站点名
 */
export function rewardooWithdrawListUrl(site: string): string {
  return `${APP_ORIGIN}/${encodeURIComponent(site)}/creator/payments/get_withdraw_list`;
}

/**
 * 读取登录后的 Payment 列表，按页取完。
 * @param session 当次登录
 */
export async function fetchRewardooPortalPayments(
  session: RewardooPortalSession,
): Promise<{ lines: RewardooPortalLine[]; cards: RewardooPortalCards }> {
  const pageSize = 100;
  const lines: RewardooPortalLine[] = [];
  let cards: RewardooPortalCards = {
    availableToWithdrawUsd: null,
    paymentInProgressUsd: null,
    totalCommissionPaidUsd: null,
  };
  let url = rewardooWithdrawListUrl(session.site);
  for (let page = 1; page <= 20; page += 1) {
    const payload = { page, page_size: pageSize, order_field: '', order_seq: '' };
    let data: unknown = null;
    let status = 0;
    for (let hop = 0; hop < 4; hop += 1) {
      const origin = new URL(url).origin;
      const response = await axios.post(url, payload, {
        timeout: 60000,
        maxRedirects: 0,
        validateStatus: () => true,
        headers: {
          ...(session.token ? { Authorization: session.token } : {}),
          Cookie: withAuthCookie(session.jar.header(url), session.token),
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Origin: origin,
          Referer: `${APP_ORIGIN}/${encodeURIComponent(session.site)}/creator/payment/list`,
        },
      });
      absorbCookies(session.jar, url, response.headers);
      data = response.data;
      status = response.status;
      if (status < 300 || status >= 400) break;
      const next = rewardooRedirectUrl(String(response.headers.location ?? ''), url);
      if (next && next.includes('/creator/payments/get_withdraw_list') && !isLoginUrl(next)) {
        url = next;
        continue;
      }
      throw new Error('Rewardoo 登录会话没有被 Payment 页接受');
    }
    if (isHtmlPayload(data)) throw new Error('Rewardoo 登录会话没有被 Payment 页接受');
    const body = asRecord(data);
    const code = body.code;
    if ((status >= 300 && status !== 206) || (code !== 0 && code !== '0' && !hasWithdrawList(body))) {
      const detail = String(body.msg || body.message || '').trim() || `HTTP ${status}`;
      throw new Error(`Rewardoo Payment 读取失败：${detail}`);
    }
    const parsed = parseRewardooPortalPayload(body.data ?? body);
    if (page === 1) cards = parsed.cards;
    lines.push(...parsed.lines);
    if (parsed.lines.length === 0 || lines.length >= parsed.count) break;
  }
  return { lines, cards };
}

/**
 * @param value 支付方式编号。10 PayPal，11 Payoneer，12 Airwallex，其余是电汇。
 */
function rewardooPaymentType(value: unknown): string {
  const code = String(value ?? '').trim();
  if (code === '10') return 'PayPal';
  if (code === '11') return 'Payoneer';
  if (code === '12') return 'Airwallex';
  if (code && !/^\d+$/.test(code)) return code;
  return 'Bank Wire';
}

/**
 * @param value 页面金额，可以带美元符号和千分位
 */
function parsePortalMoney(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100) / 100;
  const text = String(value ?? '').replace(/[$,\s]/g, '');
  const amount = Number(text);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

/**
 * @param value 缺失时返回 null，读到 0 仍返回 0
 */
function parsePortalMoneyOrNull(value: unknown): number | null {
  if (value == null || value === '') return null;
  return parsePortalMoney(value);
}

/**
 * 收成 YYYY-MM-DD。to be paid、横线、空都不是付款日。
 * @param value 页面上的日期格子
 */
function parsePortalDate(value: unknown): string | null {
  const text = String(value ?? '').trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/**
 * @param raw 站点网址或站内路径
 */
function slugFromRewardooUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text || text.startsWith('javascript:')) return null;
  let url: URL;
  try {
    url = new URL(text, APP_ORIGIN);
  } catch {
    return null;
  }
  if (url.hostname !== 'rewardoo.com' && !url.hostname.endsWith('.rewardoo.com')) return null;
  const fromCreator = rewardooPortalSiteFromRedirect(url.toString());
  if (fromCreator) return fromCreator.toLowerCase();
  const first = decodeURIComponent(url.pathname.split('/').filter(Boolean)[0] ?? '').toLowerCase();
  if (!first || RESERVED_SITE_SLUGS.has(first) || !/^[a-z0-9][a-z0-9-]*$/.test(first)) return null;
  return first;
}

/**
 * @param data 可能是 JSON 字符串
 */
function tryJson(data: unknown): unknown {
  if (typeof data !== 'string') return data;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return null;
  }
}

/**
 * 接口里只有站点名、没有完整网址时也能认出来。
 * @param value 页面 JSON
 * @param found 已收集的站点
 */
function collectSiteFields(value: unknown, found: RewardooPortalSiteOption[]): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectSiteFields(item, found);
    return;
  }
  const row = value as Record<string, unknown>;
  const url = String(row.url ?? row.site_url ?? row.siteUrl ?? row.href ?? '');
  const name = String(row.site_name ?? row.siteName ?? row.sitename ?? row.domain ?? '');
  const slug = slugFromRewardooUrl(url) || slugFromRewardooUrl(name) || rewardooPreferredSiteSlug(name);
  if (slug) found.push({ slug, label: name.trim() || slug });
  for (const child of Object.values(row)) collectSiteFields(child, found);
}

/**
 * 选站点页如果是脚本再去拉列表，就把页面里的 site/website 接口打一次。
 * @param pages 已经打开过的页面
 * @param jar 当次登录的 cookie
 */
async function loadRewardooSitesFromChooser(
  pages: unknown[],
  jar: HostCookies,
): Promise<RewardooPortalSiteOption[]> {
  const html = pages.map((page) => (typeof page === 'string' ? page : '')).join('\n');
  const acts = [...html.matchAll(/act['"]?\s*[:=]\s*['"]([a-z0-9_]+)['"]/gi)]
    .map((item) => item[1] ?? '')
    .filter((act) => /site|website|domain|channel/i.test(act));
  const found: RewardooPortalSiteOption[] = [];
  for (const act of [...new Set(acts)].slice(0, 4)) {
    const { data } = await axios.post(LOGIN_URL, new URLSearchParams({ act }), {
      timeout: 60000,
      validateStatus: () => true,
      headers: {
        Cookie: cookieHeader(jar, LOGIN_URL),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
    });
    found.push(...parseRewardooPortalSiteOptions(data));
  }
  return found;
}

/**
 * @param data axios 的 data。登录接口有时用 text/html 返回 JSON。
 */
function asRecord(data: unknown): Record<string, unknown> {
  if (typeof data === 'string') {
    try {
      const parsed = JSON.parse(data) as unknown;
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
    return {};
  }
  if (data && typeof data === 'object') return data as Record<string, unknown>;
  return {};
}

/**
 * @param body 登录 JSON
 */
function tokenFromBody(body: Record<string, unknown>): string {
  const nested = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : {};
  const candidates = [body.token, body.auth_token, nested.token, nested.auth_token];
  for (const item of candidates) {
    const text = String(item ?? '').trim();
    if (text && text !== 'undefined') return text;
  }
  return '';
}

/**
 * @param raw 跳转地址上可能带着 token
 */
function tokenFromUrl(raw: string): string {
  if (!raw.trim()) return '';
  try {
    const url = new URL(raw, APP_ORIGIN);
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    return (
      url.searchParams.get('token') ||
      url.searchParams.get('auth_token') ||
      hash.get('token') ||
      hash.get('auth_token') ||
      ''
    ).trim();
  } catch {
    return '';
  }
}

/**
 * Cookie 按作用域分开。主机自己的 Cookie 不串到另一个子域，Domain 覆盖的可以带上。
 */
class HostCookies {
  private readonly hosts = new Map<string, Map<string, string>>();

  /**
   * @param name Cookie 名
   */
  get(name: string): string {
    for (const jar of this.hosts.values()) {
      const value = jar.get(name);
      if (value) return value;
    }
    return '';
  }

  /**
   * @param scope 主机名，或 .rewardoo.com 这种父域
   * @param name Cookie 名
   * @param value Cookie 值
   */
  set(scope: string, name: string, value: string): void {
    const key = scope.trim().toLowerCase();
    const jar = this.hosts.get(key) ?? new Map<string, string>();
    jar.set(name, value);
    this.hosts.set(key, jar);
  }

  /**
   * 带上这个地址能用的 Cookie。父域在前，主机自己的覆盖同名项。
   * @param requestUrl 即将请求的地址
   */
  header(requestUrl: string): string {
    const host = new URL(requestUrl).hostname.toLowerCase();
    const matched = new Map<string, string>();
    const scopes = [...this.hosts.keys()];
    const ordered = [
      ...scopes.filter((scope) => scope.startsWith('.')),
      ...scopes.filter((scope) => !scope.startsWith('.')),
    ];
    for (const scope of ordered) {
      if (!cookieScopeMatches(host, scope)) continue;
      const jar = this.hosts.get(scope);
      if (!jar) continue;
      for (const [name, value] of jar) matched.set(name, value);
    }
    return [...matched.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

/**
 * @param jar 按主机分开的 Cookie
 * @param requestUrl 这次响应的地址
 * @param headers 响应头
 */
function absorbCookies(
  jar: HostCookies,
  requestUrl: string,
  headers: { 'set-cookie'?: unknown; getSetCookie?: () => string[] },
): void {
  const fromHelper = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  const raw = fromHelper.length ? fromHelper : headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const line of list) {
    const part = String(line).split(';')[0] ?? '';
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) jar.set(cookieScope(requestUrl, String(line)), name, value);
  }
}

/**
 * 跳到登录页就不要再跟了。
 * @param raw 重定向地址
 */
function isLoginUrl(raw: string): boolean {
  try {
    return /\/login\/?$/i.test(new URL(raw).pathname);
  } catch {
    return false;
  }
}

/**
 * 接口把网页当正文返回时，不能把它当成打款 JSON。
 * @param data axios 的 data
 */
function isHtmlPayload(data: unknown): boolean {
  if (typeof data !== 'string') return false;
  const text = data.trim().slice(0, 200).toLowerCase();
  return text.startsWith('<!doctype') || text.startsWith('<html') || text.startsWith('<head');
}

/**
 * 登录 JSON 里除了固定字段，会话也可能放在别的 token 字段。
 * @param body 登录响应
 */
function findSessionToken(body: Record<string, unknown>): string {
  const named = tokenFromNamedFields(body, 0);
  if (named) return named;
  return tokenFromJwtShape(body, 0);
}

/**
 * @param value 登录 JSON 的一层
 * @param depth 防止异常结构递归过深
 */
function tokenFromNamedFields(value: unknown, depth: number): string {
  if (depth > 4 || !value || typeof value !== 'object') return '';
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = tokenFromNamedFields(item, depth + 1);
      if (found) return found;
    }
    return '';
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (typeof child === 'string' && /token|auth/i.test(key)) {
      const text = child.trim();
      if (text.length > 15 && !text.includes('://')) return text;
    }
    const nested = tokenFromNamedFields(child, depth + 1);
    if (nested) return nested;
  }
  return '';
}

/**
 * @param value 登录 JSON 的一层
 * @param depth 防止异常结构递归过深
 */
function tokenFromJwtShape(value: unknown, depth: number): string {
  if (depth > 4 || value == null) return '';
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(text)) return text;
    return '';
  }
  if (typeof value !== 'object') return '';
  for (const child of Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)) {
    const found = tokenFromJwtShape(child, depth + 1);
    if (found) return found;
  }
  return '';
}

/**
 * 响应里已经有提现列表时，即使状态码不是 200 也读。
 * @param body 接口 JSON
 */
function hasWithdrawList(body: Record<string, unknown>): boolean {
  const data = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : body;
  return Array.isArray(data.withdraws);
}

/**
 * 请求里带上登录 Cookie。只在这个主机还没有它时补上。
 * @param header 已有 Cookie 头
 * @param token 登录令牌
 */
function withAuthCookie(header: string, token: string): string {
  const value = decodeCookie(token);
  if (!value) return header;
  const present = header.split(';').some((part) => part.trim().toLowerCase().startsWith(`${TOKEN_COOKIE.toLowerCase()}=`));
  if (present) return header;
  const pair = `${TOKEN_COOKIE}=${value}`;
  return header ? `${header}; ${pair}` : pair;
}

/**
 * Set-Cookie 写了父域就按父域存，否则只属于响应主机。
 * @param requestUrl 这次响应的地址
 * @param setCookieLine 一整条 Set-Cookie
 */
export function cookieScope(requestUrl: string, setCookieLine: string): string {
  const host = new URL(requestUrl).hostname.toLowerCase();
  const name = (setCookieLine.split(';')[0] ?? '').split('=')[0]?.trim() ?? '';
  if (name.startsWith('__Host-')) return host;
  const match = /(?:^|;)\s*Domain=([^;]+)/i.exec(setCookieLine);
  if (!match) return host;
  let domain = match[1].trim().toLowerCase();
  if (!domain.startsWith('.')) domain = `.${domain}`;
  return cookieScopeMatches(host, domain) ? domain : host;
}

/**
 * @param host 请求主机
 * @param scope 主机名或父域
 */
export function cookieScopeMatches(host: string, scope: string): boolean {
  const name = host.toLowerCase();
  const domain = scope.toLowerCase();
  if (!domain.startsWith('.')) return name === domain;
  const bare = domain.slice(1);
  return name === bare || name.endsWith(`.${bare}`);
}

/**
 * 只带目标主机自己的 Cookie。
 * @param jar 按主机分开的 Cookie
 * @param requestUrl 即将请求的地址
 */
function cookieHeader(jar: HostCookies, requestUrl: string): string {
  return jar.header(requestUrl);
}

/**
 * @param value Cookie 里可能是编码过的
 */
function decodeCookie(value: string): string {
  const text = value.trim().replace(/^"|"$/g, '');
  if (!text) return '';
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
