import axios from 'axios';
import {
  isPartnermaticPortalOpen,
  parsePartnermaticPortalCards,
  parsePartnermaticPortalHistory,
  type PartnermaticPortalCards,
  type PartnermaticPortalLine,
} from './partnermatic-portal';

/**
 * 和 PartnerMatic 同一套后台。密码登录没有验证码。
 * appId 来自各站前端写死的 Number("…")。
 */
export const NETWORK_V2_PORTALS = {
  ultrainfluence: { api: 'https://api.ultrainfluence.com', appId: 40, label: 'UltraInfluence' },
  famesta: { api: 'https://api.famesta.com', appId: 50, label: 'Famesta' },
  collabglow: { api: 'https://api.collabglow.com', appId: 36, label: 'CollabGlow' },
  brandsparkhub: { api: 'https://api.brandsparkhub.com', appId: 39, label: 'Brandsparkhub' },
} as const;

export type NetworkV2PortalCode = keyof typeof NETWORK_V2_PORTALS;

export type NetworkV2PortalLine = PartnermaticPortalLine;
export type NetworkV2PortalCards = PartnermaticPortalCards;

/**
 * 和 PartnerMatic 同一套判断：有提现单号、有申请日、没有付款日、状态未付。
 */
export function isNetworkV2PortalOpen(line: NetworkV2PortalLine): boolean {
  return isPartnermaticPortalOpen(line);
}

export const parseNetworkV2PortalCards = parsePartnermaticPortalCards;
export const parseNetworkV2PortalHistory = parsePartnermaticPortalHistory;

interface PortalBody<T> {
  code?: number | string;
  message?: string;
  data?: T;
}

/**
 * 用联盟后台账号密码登录，返回当次 auth_token。
 * 调用方用完即丢，不写 cookie。
 */
export async function signInNetworkV2Portal(
  code: NetworkV2PortalCode,
  account: string,
  password: string,
): Promise<string> {
  const site = NETWORK_V2_PORTALS[code];
  const body = await portalPost<{ auth_token?: string }>(site, '/auth/sign_in', '', {
    platform_code: '',
    account: account.trim(),
    password,
  });
  const token = body.data?.auth_token?.trim() ?? '';
  if (!token) throw new Error(body.message || `${site.label} 登录没有返回 token`);
  return token;
}

/**
 * 读取登录后的 Summary 三张卡。可提现用 Available，不拿它去填在途。
 */
export async function fetchNetworkV2PortalCards(
  code: NetworkV2PortalCode,
  token: string,
): Promise<NetworkV2PortalCards> {
  const body = await portalPost<unknown>(NETWORK_V2_PORTALS[code], '/payment/summary', token, {});
  return parsePartnermaticPortalCards(body.data);
}

/**
 * 读取登录后的 Payment History，按页取完。
 */
export async function fetchNetworkV2PortalHistory(
  code: NetworkV2PortalCode,
  token: string,
): Promise<NetworkV2PortalLine[]> {
  const site = NETWORK_V2_PORTALS[code];
  const pageSize = 100;
  const lines: NetworkV2PortalLine[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const body = await portalPost<{ list?: unknown; total?: number }>(
      site,
      '/payment/history',
      token,
      { export: 0 },
      { number: page, size: pageSize },
    );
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
async function portalPost<T>(
  site: (typeof NETWORK_V2_PORTALS)[NetworkV2PortalCode],
  path: string,
  token: string,
  filter: Record<string, unknown>,
  page?: { number: number; size: number },
): Promise<PortalBody<T>> {
  const { data } = await axios.post<PortalBody<T>>(
    `${site.api}${path}`,
    {
      appId: site.appId,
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
  const status = data?.code;
  if (status !== 0 && status !== '0') {
    throw new Error(data?.message || `${site.label} ${path} 失败`);
  }
  return data;
}
