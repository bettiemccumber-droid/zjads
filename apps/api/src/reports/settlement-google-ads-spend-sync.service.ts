import { ForbiddenException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { parseLinkedCustomerIds } from '../ad-sources/linked-customer-ids.util';
import {
  GoogleAdsClient,
  GoogleAdsCredentials,
  buildGoogleAdsCredentials,
  googleAdsAppConfig,
  googleAdsAppReady,
} from '../ads-automation/google-ads.client';
import { parseCampaignName } from '../common/campaign-name.util';
import { AuthUser, isAdmin, isCompanyWideScope, resolveOwnerUserId } from '../common/ownership.util';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import { buildOrderDateRangeFilter } from '../common/order-date-range.util';
import { canEditSettlementActualCommission } from './settlement-report-scope.util';
import {
  googleAdsPermissionFallbackHint,
  isGoogleAdsPermissionError,
} from './settlement-google-ads-permission.util';
import { planMccCustomerBindings } from './settlement-mcc-binding.util';
import { monthToDateRange, roundMoney } from './settlement-monthly.util';

export type GoogleAdsSpendSyncStatus = 'synced' | 'no_permission' | 'failed' | 'skipped';

export interface GoogleAdsSpendSyncCustomerLine {
  customerId: string;
  ownerUserId: number;
  upserted: number;
  costUsd: number;
  /** synced=API 成功；no_permission=无权限沿用 Sheet；failed=其它错误；skipped=无凭证未拉 */
  status: GoogleAdsSpendSyncStatus;
  error?: string;
}

export interface GoogleAdsSpendSyncResult {
  month: string;
  startDate: string;
  endDate: string;
  customers: GoogleAdsSpendSyncCustomerLine[];
  upserted: number;
  costUsd: number;
  syncedCount: number;
  noPermissionCount: number;
  failedCount: number;
  /** 本次新写入的 MCC↔子账号绑定条数 */
  mccBoundCount: number;
}

interface CustomerTarget {
  customerId: string;
  credentialCandidates: GoogleAdsCredentials[];
}

/**
 * 从 Google Ads API 拉取自然月系列日花费，写入 adCampaignDaily（source=google_ads_api）。
 * 有权限的子账号以 API 为准；无权限/未授权的 MCC 保留 Sheet，不整批失败。
 */
@Injectable()
export class SettlementGoogleAdsSpendSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly googleAds: GoogleAdsClient,
  ) {}

  /**
   * 按结算月同步员工名下 Google 子账号日花费
   */
  async syncForMonth(
    user: AuthUser,
    month: string,
    queryUserId?: number,
  ): Promise<GoogleAdsSpendSyncResult> {
    if (!canEditSettlementActualCommission(user, queryUserId)) {
      throw new ForbiddenException('无权同步该范围的 Google 广告费');
    }

    const { startDate, endDate } = monthToDateRange(month);
    const ownerIds = await this.resolveOwnerUserIds(user, queryUserId);
    const empty: GoogleAdsSpendSyncResult = {
      month,
      startDate,
      endDate,
      customers: [],
      upserted: 0,
      costUsd: 0,
      syncedCount: 0,
      noPermissionCount: 0,
      failedCount: 0,
      mccBoundCount: 0,
    };
    if (!ownerIds.length) return empty;

    const appReady = googleAdsAppReady();
    const customers: GoogleAdsSpendSyncCustomerLine[] = [];
    let upserted = 0;
    let costUsd = 0;
    let mccBoundCount = 0;

    for (const ownerUserId of ownerIds) {
      mccBoundCount += await this.bindMccSourcesFromGoogle(ownerUserId);
      const targets = await this.resolveCustomerTargets(ownerUserId);
      const syncedOkIds: string[] = [];

      if (!targets.length) {
        customers.push({
          customerId: '-',
          ownerUserId,
          upserted: 0,
          costUsd: 0,
          status: 'no_permission',
          error: '未绑定可同步的 Google 子账号，已沿用 Sheet/库内广告费',
        });
        continue;
      }

      for (const target of targets) {
        if (!appReady || !target.credentialCandidates.length) {
          customers.push({
            customerId: target.customerId,
            ownerUserId,
            upserted: 0,
            costUsd: 0,
            status: 'no_permission',
            error: !appReady
              ? '服务端未配置 Google Ads API，已沿用 Sheet/库内广告费'
              : '该 MCC 未保存刷新令牌或登录客户号，无 API 权限，已沿用 Sheet/库内广告费',
          });
          continue;
        }

        const attempt = await this.fetchWithCredentialFallback(
          target.customerId,
          startDate,
          endDate,
          target.credentialCandidates,
        );

        if (attempt.ok) {
          const written = await this.persistCustomerMonth(
            ownerUserId,
            target.customerId,
            startDate,
            endDate,
            attempt.rows,
          );
          const lineCost = roundMoney(attempt.rows.reduce((s, r) => s + r.cost, 0));
          customers.push({
            customerId: target.customerId,
            ownerUserId,
            upserted: written,
            costUsd: lineCost,
            status: 'synced',
          });
          upserted += written;
          costUsd = roundMoney(costUsd + lineCost);
          syncedOkIds.push(target.customerId);
        } else if (attempt.permissionDenied) {
          /** 无权限：绝不删库内 Sheet，结算继续用原数据 */
          customers.push({
            customerId: target.customerId,
            ownerUserId,
            upserted: 0,
            costUsd: 0,
            status: 'no_permission',
            error: googleAdsPermissionFallbackHint(attempt.error),
          });
        } else {
          customers.push({
            customerId: target.customerId,
            ownerUserId,
            upserted: 0,
            costUsd: 0,
            status: 'failed',
            error: attempt.error || '同步失败',
          });
        }
        await sleep(80);
      }

      await this.refreshLinkedCustomerIds(ownerUserId, syncedOkIds);
    }

    const syncedCount = customers.filter((c) => c.status === 'synced').length;
    const noPermissionCount = customers.filter((c) => c.status === 'no_permission').length;
    const failedCount = customers.filter((c) => c.status === 'failed').length;

    return {
      month,
      startDate,
      endDate,
      customers,
      upserted,
      costUsd,
      syncedCount,
      noPermissionCount,
      failedCount,
      mccBoundCount,
    };
  }

  /**
   * 按 Google MCC 连接自动补全 AdDataSource.linkedCustomerIds，消除结算「临时汇总」
   */
  private async bindMccSourcesFromGoogle(ownerUserId: number): Promise<number> {
    const sources = await this.prisma.adDataSource.findMany({
      where: { ownerUserId, isActive: true },
      orderBy: { id: 'asc' },
      select: { id: true, name: true, linkedCustomerIds: true },
    });
    if (!sources.length) return 0;

    const connections = await this.prisma.googleAdsConnection.findMany({
      where: { ownerUserId },
      include: { customers: { select: { customerId: true } } },
      orderBy: { id: 'asc' },
    });
    if (!connections.length) return 0;

    const plan = planMccCustomerBindings(
      sources.map((s) => ({
        id: s.id,
        name: s.name,
        linkedCustomerIds: parseLinkedCustomerIds(s.linkedCustomerIds),
      })),
      connections.map((c) => ({
        mccCustomerId: c.mccCustomerId,
        customerIds: c.customers.map((x) => x.customerId),
      })),
    );

    for (const item of plan) {
      await this.prisma.adDataSource.update({
        where: { id: item.adSourceId },
        data: { linkedCustomerIds: item.linkedCustomerIds, updatedAt: new Date() },
      });
    }
    return plan.length;
  }

  /**
   * 依次尝试各 MCC 凭证；权限类错误换下一把，全部权限失败则回退 Sheet。
   */
  private async fetchWithCredentialFallback(
    customerId: string,
    startDate: string,
    endDate: string,
    candidates: GoogleAdsCredentials[],
  ): Promise<
    | { ok: true; rows: Awaited<ReturnType<GoogleAdsClient['queryCampaignDailyMetrics']>> }
    | { ok: false; permissionDenied: boolean; error: string }
  > {
    let lastPermissionError = '';
    let lastOtherError = '';

    for (let i = 0; i < candidates.length; i += 1) {
      try {
        const rows = await this.googleAds.queryCampaignDailyMetrics(
          customerId,
          startDate,
          endDate,
          candidates[i],
        );
        return { ok: true, rows };
      } catch (error) {
        const message = error instanceof Error ? error.message : '同步失败';
        if (isGoogleAdsPermissionError(message)) {
          lastPermissionError = message;
          continue;
        }
        lastOtherError = message;
        // 非权限错误若还有别的 MCC 凭证可试，继续；否则直接失败
        if (i < candidates.length - 1) continue;
        return { ok: false, permissionDenied: false, error: lastOtherError };
      }
    }

    if (lastPermissionError) {
      return { ok: false, permissionDenied: true, error: lastPermissionError };
    }
    return {
      ok: false,
      permissionDenied: false,
      error: lastOtherError || '同步失败',
    };
  }

  /**
   * 解析员工可拉取的子账号及可用 MCC 凭证列表
   */
  private async resolveCustomerTargets(ownerUserId: number): Promise<CustomerTarget[]> {
    const connections = await this.prisma.googleAdsConnection.findMany({
      where: { ownerUserId },
      include: { customers: true },
    });
    const credByCustomerId = new Map<string, GoogleAdsCredentials[]>();
    const allCreds: GoogleAdsCredentials[] = [];

    for (const connection of connections) {
      const creds = await this.resolveCredentials(connection);
      if (!creds) {
        // 连接在但无令牌：仍登记子账号，credentialCandidates 为空 → no_permission
        for (const child of connection.customers) {
          const id = digits(child.customerId);
          if (!id) continue;
          if (!credByCustomerId.has(id)) credByCustomerId.set(id, []);
        }
        continue;
      }
      allCreds.push(creds);
      for (const child of connection.customers) {
        const id = digits(child.customerId);
        if (!id) continue;
        const list = credByCustomerId.get(id) ?? [];
        list.push(creds);
        credByCustomerId.set(id, list);
      }
    }

    const sources = await this.prisma.adDataSource.findMany({
      where: { ownerUserId, isActive: true },
      select: { linkedCustomerIds: true },
    });
    const linked = new Set<string>();
    for (const src of sources) {
      for (const id of parseLinkedCustomerIds(src.linkedCustomerIds)) {
        const digitsId = digits(id);
        if (digitsId) linked.add(digitsId);
      }
    }

    const customerIds = new Set<string>([...credByCustomerId.keys(), ...linked]);
    const out: CustomerTarget[] = [];
    for (const customerId of customerIds) {
      const known = credByCustomerId.get(customerId);
      if (known && known.length) {
        out.push({ customerId, credentialCandidates: known });
        continue;
      }
      // Sheet 绑了子账号但未挂到有令牌的 MCC：用该员工全部可用 MCC 凭证轮试
      out.push({
        customerId,
        credentialCandidates: [...allCreds],
      });
    }
    return out.sort((a, b) => a.customerId.localeCompare(b.customerId));
  }

  /**
   * 写入 API 日报，并清除同区间同子账号的旧行（仅在 API 成功后调用）
   */
  private async persistCustomerMonth(
    ownerUserId: number,
    customerId: string,
    startDate: string,
    endDate: string,
    rows: Array<{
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
    }>,
  ): Promise<number> {
    const dateFilter = buildOrderDateRangeFilter(startDate, endDate);
    const cid = digits(customerId);
    const customerIdVariants = cid.length === 10
      ? [cid, `${cid.slice(0, 3)}-${cid.slice(3, 6)}-${cid.slice(6)}`]
      : [cid, customerId].filter(Boolean);
    /** Sheet 多为带横杠客户号，API 为纯数字；两种写法都清掉再写 API */
    await this.prisma.adCampaignDaily.deleteMany({
      where: {
        ownerUserId,
        customerId: { in: customerIdVariants },
        ...(dateFilter ? { date: dateFilter } : {}),
      },
    });

    let written = 0;
    for (const row of rows) {
      const parsed = parseCampaignName(row.campaignName);
      const rowCustomerId = digits(row.customerId) || cid || customerId;
      await this.prisma.adCampaignDaily.create({
        data: {
          ownerUserId,
          date: new Date(row.date),
          customerId: rowCustomerId,
          campaignId: row.campaignId,
          campaignName: row.campaignName,
          campaignStatus: row.campaignStatus,
          affiliateAlias: parsed.affiliateAlias,
          merchantId: parsed.merchantId,
          impressions: row.impressions,
          clicks: row.clicks,
          cost: row.cost,
          campaignBudget: row.campaignBudget,
          searchBudgetLostIs: 0,
          searchRankLostIs: 0,
          avgCpc: row.avgCpc,
          maxCpc: 0,
          currency: row.currency || 'USD',
          source: 'google_ads_api',
        },
      });
      written += 1;
    }

    return written;
  }

  /**
   * 单 MCC 且未绑定时，用本次 API 成功同步到的子账号补上 linkedCustomerIds
   */
  private async refreshLinkedCustomerIds(ownerUserId: number, customerIds: string[]): Promise<void> {
    if (!customerIds.length) return;
    const sources = await this.prisma.adDataSource.findMany({
      where: { ownerUserId, isActive: true },
      orderBy: { id: 'asc' },
    });
    if (sources.length !== 1) return;
    const src = sources[0];
    if (parseLinkedCustomerIds(src.linkedCustomerIds).length) return;
    await this.prisma.adDataSource.update({
      where: { id: src.id },
      data: { linkedCustomerIds: customerIds, updatedAt: new Date() },
    });
  }

  private credentialsFor(connection: {
    mccCustomerId: string;
    loginCustomerId: string;
    refreshTokenEnc: string;
    useSharedApiProfile?: boolean;
    oauthClientId?: string;
    oauthClientSecretEnc?: string;
    developerTokenEnc?: string;
  }): GoogleAdsCredentials | null {
    if (connection.useSharedApiProfile) return null;
    return buildGoogleAdsCredentials(googleAdsAppConfig(), {
      mccCustomerId: connection.mccCustomerId,
      loginCustomerId: connection.loginCustomerId,
      refreshToken: this.readRefreshToken(connection.refreshTokenEnc),
      oauthClientId: connection.oauthClientId,
      oauthClientSecret: this.readSecret(connection.oauthClientSecretEnc ?? ''),
      developerToken: this.readSecret(connection.developerTokenEnc ?? ''),
    });
  }

  private async credentialsFromSharedProfile(
    loginCustomerId: string,
  ): Promise<GoogleAdsCredentials | null> {
    const row = await this.prisma.googleAdsSharedApiProfile.findUnique({ where: { id: 1 } });
    if (!row) return null;
    const login = digits(loginCustomerId);
    if (login.length < 10) return null;
    return buildGoogleAdsCredentials(googleAdsAppConfig(), {
      mccCustomerId: login,
      loginCustomerId: login,
      refreshToken: this.readRefreshToken(row.refreshTokenEnc),
      oauthClientId: row.oauthClientId,
      oauthClientSecret: this.readSecret(row.oauthClientSecretEnc),
      developerToken: this.readSecret(row.developerTokenEnc),
    });
  }

  /** 共享凭据 / 本条 / 同 MCC 借用 */
  private async resolveCredentials(connection: {
    id?: number;
    mccCustomerId: string;
    loginCustomerId: string;
    refreshTokenEnc: string;
    useSharedApiProfile?: boolean;
    oauthClientId?: string;
    oauthClientSecretEnc?: string;
    developerTokenEnc?: string;
  }): Promise<GoogleAdsCredentials | null> {
    const login = digits(connection.loginCustomerId) || digits(connection.mccCustomerId);
    if (connection.useSharedApiProfile) {
      return this.credentialsFromSharedProfile(login);
    }
    const own = this.credentialsFor(connection);
    if (own) return own;
    const mcc = digits(connection.mccCustomerId);
    if (!mcc) return null;
    const candidates = await this.prisma.googleAdsConnection.findMany({
      where: {
        mccCustomerId: mcc,
        ...(connection.id ? { id: { not: connection.id } } : {}),
      },
      orderBy: { updatedAt: 'desc' },
    });
    for (const row of candidates) {
      if (row.useSharedApiProfile) {
        const shared = await this.credentialsFromSharedProfile(login || row.mccCustomerId);
        if (shared) return shared;
        continue;
      }
      const hasCustom =
        Boolean((row.oauthClientId ?? '').trim()) &&
        Boolean(row.oauthClientSecretEnc) &&
        Boolean(row.developerTokenEnc);
      if (!hasCustom && !row.refreshTokenEnc) continue;
      const creds = this.credentialsFor(row);
      if (creds) {
        return {
          ...creds,
          loginCustomerId: login || creds.loginCustomerId,
        };
      }
    }
    return null;
  }

  private readRefreshToken(payload: string): string {
    if (!payload) return '';
    try {
      return this.crypto.decrypt<{ refreshToken: string }>(payload).refreshToken.trim();
    } catch {
      return '';
    }
  }

  private readSecret(payload: string): string {
    if (!payload) return '';
    try {
      return this.crypto.decrypt<{ value: string }>(payload).value.trim();
    } catch {
      return '';
    }
  }

  private async resolveOwnerUserIds(user: AuthUser, queryUserId?: number): Promise<number[]> {
    if (isCompanyWideScope(user, queryUserId)) {
      if (!isAdmin(user)) return [];
      const employees = await this.prisma.user.findMany({
        where: { isActive: true, role: { not: UserRole.ADMIN } },
        select: { id: true },
      });
      return employees.map((e) => e.id);
    }
    return [resolveOwnerUserId(user, queryUserId)];
  }
}

function digits(value: string): string {
  return (value || '').replace(/\D/g, '');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
