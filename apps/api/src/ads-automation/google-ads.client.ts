import { Injectable } from '@nestjs/common';
import axios from 'axios';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ADS_ROOT = 'https://googleads.googleapis.com';

export interface GoogleAdsAppConfig {
  developerToken: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  loginCustomerId: string;
  apiVersion: string;
}

export interface GoogleAdsCredentials {
  developerToken: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  loginCustomerId: string;
  apiVersion: string;
}

export interface GoogleChildAccount {
  customerId: string;
  /** Google Ads 子账号名称。没有时为空字符串。 */
  descriptiveName: string;
  googleStatus: string;
  currencyCode: string;
  timeZone: string;
  manager: boolean;
}

export interface GoogleIdentityVerification {
  /** NOT_REQUIRED / SUCCESS / PENDING_USER_ACTION / PENDING_REVIEW / FAILURE / UNKNOWN */
  programStatus: string;
  completionDeadline: string;
  actionUrl: string;
}

/** Google Ads 系列日指标（结算/日报入库用） */
export interface GoogleAdsCampaignDailyMetric {
  date: string;
  customerId: string;
  campaignId: string;
  campaignName: string;
  campaignStatus: string;
  currency: string;
  impressions: number;
  clicks: number;
  cost: number;
  campaignBudget: number;
  avgCpc: number;
}

/**
 * 未完成或失败的广告客户验证，不能拿来投放。
 */
export function isVerificationBlocking(programStatus: string): boolean {
  return programStatus === 'PENDING_USER_ACTION' || programStatus === 'FAILURE';
}

/**
 * 应用级 Google Ads 配置。刷新令牌和经理账号客户号可以只配在某一条 MCC 连接上。
 */
export function googleAdsAppConfig(env: NodeJS.ProcessEnv = process.env): GoogleAdsAppConfig {
  return {
    developerToken: (env.GOOGLE_ADS_DEVELOPER_TOKEN ?? '').trim(),
    clientId: (env.GOOGLE_ADS_CLIENT_ID ?? '').trim(),
    clientSecret: (env.GOOGLE_ADS_CLIENT_SECRET ?? '').trim(),
    refreshToken: (env.GOOGLE_ADS_REFRESH_TOKEN ?? '').trim(),
    loginCustomerId: digitsOnly(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID ?? ''),
    apiVersion: (env.GOOGLE_ADS_API_VERSION ?? '').trim() || 'v26',
  };
}

/**
 * 开发者令牌和 OAuth 客户端是否已经配齐。刷新令牌可以来自 MCC 连接。
 */
export function googleAdsAppReady(config = googleAdsAppConfig()): boolean {
  return Boolean(config.developerToken && config.clientId && config.clientSecret);
}

/** MCC 连接上已解密的鉴权字段（可选覆盖环境变量） */
export type GoogleAdsConnectionAuth = {
  mccCustomerId: string;
  loginCustomerId: string;
  /** 已解密的 refresh token；空则在非自定义模式下可回退环境变量 */
  refreshToken: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
  developerToken?: string;
};

/**
 * 组装调用凭据：连接上三套自定义都齐 → 用连接的；否则用环境变量（旧行为不变）。
 * 自定义模式下 refresh token 必须来自本连接，避免和别的项目的 token 混用。
 */
export function buildGoogleAdsCredentials(
  app: GoogleAdsAppConfig,
  connection: GoogleAdsConnectionAuth,
): GoogleAdsCredentials | null {
  const customClientId = (connection.oauthClientId ?? '').trim();
  const customClientSecret = (connection.oauthClientSecret ?? '').trim();
  const customDevToken = (connection.developerToken ?? '').trim();
  const hasCustom =
    Boolean(customClientId) && Boolean(customClientSecret) && Boolean(customDevToken);

  if (!hasCustom && !googleAdsAppReady(app)) return null;

  const refreshToken = hasCustom
    ? connection.refreshToken.trim()
    : connection.refreshToken.trim() || app.refreshToken;
  const fromKey = digitsOnly(connection.mccCustomerId);
  const loginCustomerId =
    digitsOnly(connection.loginCustomerId) ||
    (fromKey.length >= 10 ? fromKey : '') ||
    (hasCustom ? '' : app.loginCustomerId);

  if (!refreshToken || loginCustomerId.length < 10) return null;

  return {
    developerToken: hasCustom ? customDevToken : app.developerToken,
    clientId: hasCustom ? customClientId : app.clientId,
    clientSecret: hasCustom ? customClientSecret : app.clientSecret,
    refreshToken,
    loginCustomerId,
    apiVersion: app.apiVersion,
  };
}

/**
 * 从 Google Ads 错误体里取出可展示的原因（尽量带上字段路径）。
 */
export function googleAdsErrorMessage(data: unknown, fallback: string): string {
  const error = asRecord(data).error;
  const details = asRecord(error).details;
  const messages: string[] = [];
  if (Array.isArray(details)) {
    for (const detail of details) {
      const errors = asRecord(detail).errors;
      if (!Array.isArray(errors)) continue;
      for (const item of errors) {
        const row = asRecord(item);
        const message = typeof row.message === 'string' ? row.message.trim() : '';
        const location = asRecord(row.location);
        const paths = Array.isArray(location.fieldPathElements)
          ? location.fieldPathElements
              .map((part) => {
                const field = asRecord(part);
                const name = typeof field.fieldName === 'string' ? field.fieldName : '';
                const index = field.index;
                return typeof index === 'number' ? `${name}[${index}]` : name;
              })
              .filter(Boolean)
              .join('.')
          : '';
        const code = asRecord(row.errorCode);
        const codeText = Object.entries(code)
          .filter(([, value]) => value != null && value !== '')
          .map(([key, value]) => `${key}:${String(value)}`)
          .join(',');
        const parts = [message, paths ? `@${paths}` : '', codeText ? `(${codeText})` : ''].filter(Boolean);
        if (parts.length) messages.push(parts.join(' '));
      }
    }
  }
  if (messages.length) return [...new Set(messages)].join('；');
  const top = asRecord(error).message;
  if (typeof top === 'string' && top.trim()) return top.trim();
  return fallback;
}

/** Google Ads 单条失败：操作下标、字段路径，以及策略详情里的违规原文。 */
export interface GoogleAdsParsedError {
  message: string;
  operationIndex: number | null;
  path: Array<{ name: string; index?: number }>;
  errorCode: string;
  violatingText: string;
  policyName: string;
  policyDescription: string;
  /** PolicyFindingError 里列出的策略主题。网页上这些主题仍可先保存。 */
  policyTopics: string[];
  /** 仅 isExemptible 为 true 的豁免键。 */
  exemptKeys: GoogleAdsPolicyExemptKey[];
}

/** 可随请求带回的豁免键。 */
export interface GoogleAdsPolicyExemptKey {
  policyName: string;
  violatingText: string;
}

/**
 * 带上原始响应和本次请求体，便于把 mutate_operations[n] 对回具体文案。
 */
export class GoogleAdsRequestError extends Error {
  readonly responseData: unknown;

  readonly requestBody: unknown;

  constructor(message: string, responseData: unknown, requestBody: unknown = null) {
    super(message);
    this.name = 'GoogleAdsRequestError';
    this.responseData = responseData;
    this.requestBody = requestBody;
  }
}

/**
 * 从 Google Ads 错误体拆出每一条失败，保留操作下标和策略违规原文。
 */
export function googleAdsParsedErrors(data: unknown): GoogleAdsParsedError[] {
  const details = asRecord(asRecord(data).error).details;
  if (!Array.isArray(details)) return [];
  const parsed: GoogleAdsParsedError[] = [];
  for (const detail of details) {
    const errors = asRecord(detail).errors;
    if (!Array.isArray(errors)) continue;
    for (const item of errors) {
      const row = asRecord(item);
      const message = typeof row.message === 'string' ? row.message.trim() : '';
      const location = asRecord(row.location);
      const path = Array.isArray(location.fieldPathElements)
        ? location.fieldPathElements.flatMap((part) => {
            const field = asRecord(part);
            const name = typeof field.fieldName === 'string' ? field.fieldName : '';
            if (!name) return [];
            const index = field.index;
            return [typeof index === 'number' ? { name, index } : { name }];
          })
        : [];
      const operation = path.find((part) => part.name === 'mutate_operations' || part.name === 'mutateOperations');
      const code = asRecord(row.errorCode);
      const errorCode = Object.entries(code)
        .filter(([, value]) => value != null && value !== '')
        .map(([key, value]) => `${key}:${String(value)}`)
        .join(',');
      const details = asRecord(row.details);
      const policy = asRecord(details.policyViolationDetails);
      const key = asRecord(policy.key);
      const trigger = asRecord(row.trigger);
      const violatingText = firstText(key.violatingText, trigger.stringValue);
      const policyName = typeof key.policyName === 'string' ? key.policyName.trim() : '';
      const policyDescription = firstText(policy.externalPolicyDescription, policy.externalPolicyName);
      const policyTopics = policyTopicsFrom(details);
      const exemptKeys = policy.isExemptible === true && policyName
        ? [{ policyName, violatingText }]
        : [];
      if (!message && operation?.index == null && !errorCode) continue;
      parsed.push({
        message,
        operationIndex: typeof operation?.index === 'number' ? operation.index : null,
        path,
        errorCode,
        violatingText,
        policyName,
        policyDescription,
        policyTopics,
        exemptKeys,
      });
    }
  }
  return parsed;
}

/**
 * 把 Google 返回的可保存策略主题写回同一次创建请求。
 * 网页后台遇到这些主题会先建成系列；接口默认直接拒绝。
 * 字段必须按操作类型分开写：
 * - 广告：policyValidationParameter.ignorablePolicyTopics
 * - 关键词：exemptPolicyViolationKeys（操作顶层）
 * - 地区/语言、附加信息等：没有这些字段，绝不能塞
 * 没有可确认的主题时返回 null，调用方保持原失败。
 */
export function acknowledgePolicySave(
  body: Record<string, unknown>,
  responseData: unknown,
): { body: Record<string, unknown>; topics: string[] } | null {
  const parsed = googleAdsParsedErrors(responseData);
  const topics = uniqueStrings(parsed.flatMap((error) => error.policyTopics));
  const exemptKeys = mergeExemptKeys(parsed.flatMap((error) => error.exemptKeys));
  if (!topics.length && !exemptKeys.length) return null;
  const operations = body.mutateOperations;
  if (!Array.isArray(operations)) return null;
  let changed = false;
  const nextOps = operations.map((operation) => {
    const record = asRecord(operation);
    if (topics.length && record.adGroupAdOperation) {
      changed = true;
      const current = asRecord(record.adGroupAdOperation);
      const parameter = asRecord(current.policyValidationParameter);
      const ignorablePolicyTopics = uniqueStrings([
        ...stringList(parameter.ignorablePolicyTopics),
        ...topics,
      ]);
      return {
        ...record,
        adGroupAdOperation: {
          ...current,
          policyValidationParameter: {
            ...parameter,
            ignorablePolicyTopics,
          },
        },
      };
    }
    if (exemptKeys.length && record.adGroupCriterionOperation) {
      changed = true;
      const current = asRecord(record.adGroupCriterionOperation);
      const exemptPolicyViolationKeys = mergeExemptKeys([
        ...exemptList(current.exemptPolicyViolationKeys),
        ...exemptKeys,
      ]);
      return {
        ...record,
        adGroupCriterionOperation: {
          ...current,
          exemptPolicyViolationKeys,
        },
      };
    }
    return operation;
  });
  if (!changed) return null;
  return { body: { ...body, mutateOperations: nextOps }, topics };
}

/** 从 PolicyFindingDetails 取出主题名。 */
function policyTopicsFrom(details: Record<string, unknown>): string[] {
  const finding = asRecord(details.policyFindingDetails);
  const entries = finding.policyTopicEntries;
  if (!Array.isArray(entries)) return [];
  return uniqueStrings(entries.map((entry) => {
    const topic = asRecord(entry).topic;
    return typeof topic === 'string' ? topic.trim() : '';
  }));
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function exemptList(value: unknown): GoogleAdsPolicyExemptKey[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = asRecord(item);
    const policyName = typeof row.policyName === 'string' ? row.policyName.trim() : '';
    const violatingText = typeof row.violatingText === 'string' ? row.violatingText : '';
    return policyName ? [{ policyName, violatingText }] : [];
  });
}

function mergeExemptKeys(keys: GoogleAdsPolicyExemptKey[]): GoogleAdsPolicyExemptKey[] {
  const seen = new Set<string>();
  const merged: GoogleAdsPolicyExemptKey[] = [];
  for (const key of keys) {
    const id = `${key.policyName}\n${key.violatingText}`;
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(key);
  }
  return merged;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((item) => item.trim()).filter(Boolean))];
}

/**
 * 原子创建成功后，取出真实的系列和预算资源名。临时负数编号不算。
 */
export function readCreatedResources(data: unknown): { campaign: string; budget: string } {
  const responses = asRecord(data).mutateOperationResponses;
  let campaign = '';
  let budget = '';
  if (!Array.isArray(responses)) return { campaign, budget };
  for (const row of responses) {
    const record = asRecord(row);
    const budgetName = asRecord(record.campaignBudgetResult).resourceName;
    const campaignName = asRecord(record.campaignResult).resourceName;
    if (typeof budgetName === 'string' && isRealResource(budgetName)) budget = budgetName;
    if (typeof campaignName === 'string' && isRealResource(campaignName)) campaign = campaignName;
  }
  return { campaign, budget };
}

/**
 * 把 customer_client 查询结果收成可投放的子账号。经理账号自己不算。
 */
export function parseChildAccounts(results: unknown[]): GoogleChildAccount[] {
  const accounts: GoogleChildAccount[] = [];
  for (const row of results) {
    const client = asRecord(asRecord(row).customerClient);
    if (client.manager === true) continue;
    const customerId = customerIdFrom(client.clientCustomer) || digitsOnly(String(client.id ?? ''));
    if (customerId.length < 6) continue;
    const descriptiveName = typeof client.descriptiveName === 'string' ? client.descriptiveName.trim() : '';
    accounts.push({
      customerId,
      descriptiveName: descriptiveName.slice(0, 255),
      googleStatus: typeof client.status === 'string' ? client.status : 'UNKNOWN',
      currencyCode: typeof client.currencyCode === 'string' ? client.currencyCode : '',
      timeZone: typeof client.timeZone === 'string' ? client.timeZone : '',
      manager: false,
    });
  }
  return accounts;
}

/**
 * 调用 Google Ads REST。访问令牌按刷新令牌缓存在进程内。
 */
@Injectable()
export class GoogleAdsClient {
  private readonly tokens = new Map<string, { value: string; expiresAt: number }>();

  async listChildAccounts(credentials: GoogleAdsCredentials): Promise<GoogleChildAccount[]> {
    const query = [
      'SELECT customer_client.client_customer, customer_client.id, customer_client.descriptive_name, customer_client.status,',
      'customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.level',
      'FROM customer_client',
      'WHERE customer_client.level <= 1',
    ].join(' ');
    const results = await this.searchAll(credentials.loginCustomerId, query, credentials);
    return parseChildAccounts(results).filter((row) => row.customerId !== credentials.loginCustomerId);
  }

  async countEnabledCampaigns(customerId: string, credentials: GoogleAdsCredentials): Promise<number> {
    const results = await this.searchAll(
      customerId,
      "SELECT campaign.id FROM campaign WHERE campaign.status = 'ENABLED'",
      credentials,
    );
    return results.length;
  }

  /**
   * 广告客户验证状态。空响应表示当前不要求验证。
   * 该接口有单独配额，调用方应限流并缓存结果。
   */
  async getIdentityVerification(
    customerId: string,
    credentials: GoogleAdsCredentials,
  ): Promise<GoogleIdentityVerification> {
    try {
      const data = asRecord(
        await this.get(`customers/${digitsOnly(customerId)}/getIdentityVerification`, credentials),
      );
      const list = Array.isArray(data.identityVerification) ? data.identityVerification : [];
      if (!list.length) {
        return { programStatus: 'NOT_REQUIRED', completionDeadline: '', actionUrl: '' };
      }
      const first = asRecord(list[0]);
      const progress = asRecord(first.verificationProgress);
      const requirement = asRecord(first.identityVerificationRequirement);
      const programStatus =
        typeof progress.programStatus === 'string' && progress.programStatus
          ? progress.programStatus
          : 'UNKNOWN';
      return {
        programStatus,
        completionDeadline:
          typeof requirement.verificationCompletionDeadlineTime === 'string'
            ? requirement.verificationCompletionDeadlineTime
            : '',
        actionUrl: typeof progress.actionUrl === 'string' ? progress.actionUrl : '',
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      // 信用卡结算等账号 API 读不到验证状态，需人工标记。
      if (/BILLING_NOT_ON_MONTHLY_INVOICING/i.test(message)) {
        return { programStatus: 'API_UNAVAILABLE', completionDeadline: '', actionUrl: '' };
      }
      if (/PERMISSION_DENIED|CUSTOMER_NOT_ENABLED/i.test(message)) {
        return { programStatus: 'UNKNOWN', completionDeadline: '', actionUrl: '' };
      }
      return { programStatus: 'UNKNOWN', completionDeadline: '', actionUrl: '' };
    }
  }

  async mutate(customerId: string, body: Record<string, unknown>, credentials: GoogleAdsCredentials): Promise<unknown> {
    return this.post(`customers/${digitsOnly(customerId)}/googleAds:mutate`, body, credentials);
  }

  /**
   * 拉取子账号在日期区间内的系列日花费（含已移除系列历史花费）。
   */
  async queryCampaignDailyMetrics(
    customerId: string,
    startDate: string,
    endDate: string,
    credentials: GoogleAdsCredentials,
  ): Promise<GoogleAdsCampaignDailyMetric[]> {
    const cid = digitsOnly(customerId);
    if (!cid || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return [];
    }
    const query = [
      'SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros,',
      'segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.average_cpc,',
      'customer.currency_code',
      'FROM campaign',
      `WHERE segments.date BETWEEN '${startDate}' AND '${endDate}'`,
    ].join(' ');
    const results = await this.searchAll(cid, query, credentials);
    return parseCampaignDailyMetrics(results, cid);
  }

  /**
   * 查出系列绑定的预算资源名。只读 GAQL，不改任何本地报表数据。
   */
  async lookupCampaignBudgetResource(
    customerId: string,
    campaignId: string,
    credentials: GoogleAdsCredentials,
  ): Promise<string> {
    const cid = digitsOnly(customerId);
    const id = digitsOnly(campaignId);
    if (!cid || !id) return '';
    const results = await this.searchAll(
      cid,
      `SELECT campaign.campaign_budget FROM campaign WHERE campaign.id = ${id}`,
      credentials,
    );
    if (!results.length) return '';
    const campaign = asRecord(asRecord(results[0]).campaign);
    const budget = typeof campaign.campaignBudget === 'string' ? campaign.campaignBudget : '';
    return isRealResource(budget) ? budget : '';
  }

  private async get(path: string, credentials: GoogleAdsCredentials): Promise<unknown> {
    const accessToken = await this.accessToken(credentials);
    const url = `${ADS_ROOT}/${credentials.apiVersion}/${path}`;
    try {
      const response = await axios.get(url, {
        timeout: 30000,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'developer-token': credentials.developerToken,
          'login-customer-id': credentials.loginCustomerId,
        },
        validateStatus: () => true,
      });
      if (response.status >= 200 && response.status < 300) return response.data;
      throw new GoogleAdsRequestError(
        googleAdsErrorMessage(response.data, `Google Ads HTTP ${response.status}`),
        response.data,
      );
    } catch (error) {
      if (error instanceof GoogleAdsRequestError) throw error;
      if (error instanceof Error && !axios.isAxiosError(error)) throw error;
      const data = axios.isAxiosError(error) ? error.response?.data : undefined;
      const message = axios.isAxiosError(error) ? googleAdsErrorMessage(data, error.message) : 'Google Ads 请求失败';
      throw new GoogleAdsRequestError(message, data);
    }
  }

  private async searchAll(customerId: string, query: string, credentials: GoogleAdsCredentials): Promise<unknown[]> {
    const rows: unknown[] = [];
    let pageToken = '';
    for (let page = 0; page < 20; page += 1) {
      const data = asRecord(
        await this.post(
          `customers/${digitsOnly(customerId)}/googleAds:search`,
          pageToken ? { query, pageToken } : { query },
          credentials,
        ),
      );
      if (Array.isArray(data.results)) rows.push(...data.results);
      pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
      if (!pageToken) break;
    }
    return rows;
  }

  private async post(path: string, body: Record<string, unknown>, credentials: GoogleAdsCredentials): Promise<unknown> {
    const accessToken = await this.accessToken(credentials);
    const url = `${ADS_ROOT}/${credentials.apiVersion}/${path}`;
    try {
      const response = await axios.post(url, body, {
        timeout: 60000,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'developer-token': credentials.developerToken,
          'login-customer-id': credentials.loginCustomerId,
          'Content-Type': 'application/json',
        },
        validateStatus: () => true,
      });
      if (response.status >= 200 && response.status < 300) return response.data;
      throw new GoogleAdsRequestError(
        googleAdsErrorMessage(response.data, `Google Ads HTTP ${response.status}`),
        response.data,
        body,
      );
    } catch (error) {
      if (error instanceof GoogleAdsRequestError) throw error;
      if (error instanceof Error && !axios.isAxiosError(error)) throw error;
      const data = axios.isAxiosError(error) ? error.response?.data : undefined;
      const message = axios.isAxiosError(error) ? googleAdsErrorMessage(data, error.message) : 'Google Ads 请求失败';
      throw new GoogleAdsRequestError(message, data, body);
    }
  }

  private async accessToken(credentials: GoogleAdsCredentials): Promise<string> {
    const cached = this.tokens.get(credentials.refreshToken);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
    });
    const response = await axios.post(TOKEN_URL, body.toString(), {
      timeout: 20000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      validateStatus: () => true,
    });
    const token = asRecord(response.data).access_token;
    if (response.status >= 300 || typeof token !== 'string' || !token) {
      const reason = asRecord(response.data).error_description ?? asRecord(response.data).error;
      throw new Error(typeof reason === 'string' && reason ? `Google 授权失败：${reason}` : 'Google 授权失败');
    }
    const expiresIn = Number(asRecord(response.data).expires_in ?? 3600);
    this.tokens.set(credentials.refreshToken, {
      value: token,
      expiresAt: Date.now() + Math.max(60, expiresIn - 120) * 1000,
    });
    return token;
  }
}

/**
 * 解析 googleAds:search 返回的系列日指标行。
 */
export function parseCampaignDailyMetrics(
  results: unknown[],
  fallbackCustomerId = '',
): GoogleAdsCampaignDailyMetric[] {
  const rows: GoogleAdsCampaignDailyMetric[] = [];
  for (const item of results) {
    const record = asRecord(item);
    const campaign = asRecord(record.campaign);
    const metrics = asRecord(record.metrics);
    const segments = asRecord(record.segments);
    const customer = asRecord(record.customer);
    const budget = asRecord(record.campaignBudget);
    const date = typeof segments.date === 'string' ? segments.date.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const campaignId = digitsOnly(String(campaign.id ?? ''));
    if (!campaignId) continue;
    const costMicros = Number(metrics.costMicros ?? 0);
    const avgCpcMicros = Number(metrics.averageCpc ?? 0);
    const budgetMicros = Number(budget.amountMicros ?? 0);
    const customerId =
      digitsOnly(String(customer.id ?? '')) || digitsOnly(fallbackCustomerId);
    rows.push({
      date,
      customerId,
      campaignId,
      campaignName: typeof campaign.name === 'string' ? campaign.name : '',
      campaignStatus: typeof campaign.status === 'string' ? campaign.status : '',
      currency:
        typeof customer.currencyCode === 'string' && customer.currencyCode
          ? customer.currencyCode.toUpperCase()
          : 'USD',
      impressions: Math.max(0, Math.round(Number(metrics.impressions ?? 0))),
      clicks: Math.max(0, Math.round(Number(metrics.clicks ?? 0))),
      cost: microsToAmount(costMicros),
      campaignBudget: microsToAmount(budgetMicros),
      avgCpc: microsToAmount(avgCpcMicros),
    });
  }
  return rows;
}

function microsToAmount(micros: number): number {
  if (!Number.isFinite(micros)) return 0;
  return Math.round((micros / 1_000_000) * 10000) / 10000;
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

function customerIdFrom(value: unknown): string {
  if (typeof value !== 'string') return '';
  const matched = value.match(/(\d+)\s*$/);
  return matched ? matched[1] : '';
}

function isRealResource(value: string): boolean {
  return value.includes('/') && !value.includes('/-');
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/** 取第一个非空字符串。 */
function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}
