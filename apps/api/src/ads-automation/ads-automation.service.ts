import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import axios from 'axios';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import { MerchantsService } from '../merchants/merchants.service';
import { parseCampaignName, platformCodeFromAlias } from '../common/campaign-name.util';
import {
  AdCopyTranslations,
  AdDraft,
  assertCampaignNameCountry,
  buildCampaignName,
  buildSampleArticle,
  geoTargetForCountry,
  buildSampleDraft,
  buildTrackUrl,
  acceptedArticleImage,
  annotateAffiliateKeywords,
  affiliateKeywordDensity,
  firstHttpsImageFromHtml,
  pickArticleImages,
  sampleArticleHtml,
  isCustomerEligible,
  reviewDraftGate,
  sanitizeDraftForReview,
  stripKeywordDecorations,
  usdToMicros,
  isLengthValidationMessage,
  validateAdImages,
  validateDraft,
} from './ads-automation.util';
import { crawlMerchantAdContext, crawlMerchantImages, probeLandingPageUrl } from './merchant-page-images';
import { AiPersonaService } from './ai-persona.service';
import { resolveAdLanguage } from './market-language';
import { AdCopyFieldKind, rewriteAdField, writeAdCopy, writeArticle } from './modelgo-copy';
import { modelGoConfig } from './modelgo.client';
import { fetchPublicImageBuffer, prepareAdImageAssets } from './ad-image-assets';
import {
  buildAttachCampaignImagePayload,
  buildCreateCampaignPayload,
  describeMediaAttachResult,
} from './mutate-payload';
import {
  GoogleAdsClient,
  GoogleAdsCredentials,
  GoogleAdsRequestError,
  acknowledgePolicySave,
  buildGoogleAdsCredentials,
  googleAdsAppConfig,
  googleAdsAppReady,
  isVerificationBlocking,
  readCreatedResources,
} from './google-ads.client';
import {
  operationsFrom,
  packSubmitError,
  parsedErrorsFrom,
  resolveSubmitFieldErrors,
  unpackSubmitError,
} from './submit-field-error';
import {
  domainFromUrl,
  fetchDomainOrganicKeywords,
  semrushConfigured,
} from './semrush.client';

interface SitePublishInput {
  publishUrl: string;
  token: string;
  title: string;
  bodyHtml: string;
  trackUrl: string;
  merchantUrl: string;
  merchantName: string;
  image?: string;
  images?: string[];
  /** 内容站展示用的发布时间 */
  publishedAt?: Date | string;
}

/**
 * 把文章交给内容站。地址或密钥为空时不发请求，文章地址保持为空。
 * 返回的 url 是博客文章地址，不是商家网址，也不是联盟跟踪链接。
 */
@Injectable()
export class ArticlePublisher {
  /**
   * 向内容站提交一篇文章，并取回公开地址。
   * Vercel Blob 偶发 ETag mismatch 时自动重试几次。
   */
  async publish(input: SitePublishInput): Promise<{ articleUrl: string }> {
    const publishUrl = input.publishUrl.trim();
    const token = input.token.trim();
    if (!publishUrl || !token) return { articleUrl: '' };
    const title = input.title.trim();
    const bodyHtml = input.bodyHtml.trim();
    if (!title || !bodyHtml) throw new BadRequestException('文章标题和正文不能为空');

    const publishedAt = toPublishedAtPayload_(input.publishedAt);
    const payload = {
      title,
      bodyHtml,
      excerpt: excerptFromHtml(bodyHtml),
      trackUrl: input.trackUrl,
      merchantUrl: input.merchantUrl,
      merchantName: input.merchantName,
      image: input.image?.trim() || '',
      images: (input.images ?? []).filter((url) => /^https?:\/\//i.test(url)).slice(0, 5),
      category: 'Product Review',
      author: 'Alex Jius',
      ...(publishedAt
        ? {
            publishedAt: publishedAt.iso,
            date: publishedAt.date,
            createdAt: publishedAt.iso,
          }
        : {}),
    };

    const maxAttempts = 3;
    let lastDetail = '';
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let response;
      try {
        response = await axios.post(publishUrl, payload, {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            // 避免中间层把重试当成同一条件写
            'X-Idempotency-Key': `${Date.now()}-${attempt}-${Math.random().toString(36).slice(2, 10)}`,
          },
          timeout: 30000,
          validateStatus: () => true,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : '内容站没有响应';
        throw new BadRequestException(`内容站没有响应：${message}`);
      }
      if (response.status >= 200 && response.status < 300) {
        return { articleUrl: readPublishedUrl(response.data) };
      }
      lastDetail = publishErrorText(response.data) || `HTTP ${response.status}`;
      if (attempt < maxAttempts && isTransientBlobConflict_(lastDetail)) {
        await sleepMs_(400 * attempt);
        continue;
      }
      break;
    }
    throw new BadRequestException(formatPublishFailure_(lastDetail));
  }

  /**
   * 按文章地址里的 slug 通知内容站删掉这篇。404 视为已经不在站上。
   * 没有公开地址、地址或密钥时不发请求。
   */
  async remove(input: { publishUrl: string; token: string; articleUrl: string }): Promise<void> {
    const publishUrl = input.publishUrl.trim().replace(/\/$/, '');
    const token = input.token.trim();
    const slug = slugFromArticleUrl(input.articleUrl);
    if (!publishUrl || !token || !slug) return;
    let response;
    try {
      response = await axios.delete(`${publishUrl}/${encodeURIComponent(slug)}`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 20000,
        validateStatus: () => true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '内容站没有响应';
      throw new BadRequestException(`内容站没有响应：${message}`);
    }
    if (response.status === 404) return;
    if (response.status < 200 || response.status >= 300) {
      const detail = publishErrorText(response.data);
      throw new BadRequestException(detail ? `内容站没能删除这篇文章：${detail}` : `内容站没能删除这篇文章（${response.status}）`);
    }
  }

  /**
   * 改内容站文章的发布日期。404 / 405 视为站点还不支持改日期。
   */
  async updatePublishedAt(input: {
    publishUrl: string;
    token: string;
    articleUrl: string;
    publishedAt: Date;
  }): Promise<{ synced: boolean; detail: string }> {
    const publishUrl = input.publishUrl.trim().replace(/\/$/, '');
    const token = input.token.trim();
    const slug = slugFromArticleUrl(input.articleUrl);
    if (!publishUrl || !token || !slug) {
      return { synced: false, detail: '内容站接口未配置或没有文章地址' };
    }
    const publishedAt = toPublishedAtPayload_(input.publishedAt);
    if (!publishedAt) return { synced: false, detail: '发布日期无效' };
    const payload = {
      publishedAt: publishedAt.iso,
      date: publishedAt.date,
      createdAt: publishedAt.iso,
    };
    let response;
    try {
      response = await axios.patch(`${publishUrl}/${encodeURIComponent(slug)}`, payload, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        timeout: 20000,
        validateStatus: () => true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '内容站没有响应';
      throw new BadRequestException(`内容站没有响应：${message}`);
    }
    if (response.status === 404 || response.status === 405) {
      return { synced: false, detail: `内容站暂不支持改日期（HTTP ${response.status}）` };
    }
    if (response.status < 200 || response.status >= 300) {
      const detail = publishErrorText(response.data) || `HTTP ${response.status}`;
      throw new BadRequestException(formatPublishFailure_(detail));
    }
    return { synced: true, detail: '' };
  }
}

@Injectable()
export class AdsAutomationService implements OnModuleInit {
  private readonly runningJobs = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly articles: ArticlePublisher,
    private readonly merchants: MerchantsService,
    private readonly crypto: CryptoService,
    private readonly personas: AiPersonaService,
    private readonly googleAds: GoogleAdsClient,
  ) {}

  /**
   * 重启后把没写完草稿的任务重新跑一遍。
   */
  async onModuleInit() {
    try {
      const pending = await this.prisma.adJob.findMany({
        where: { status: { in: ['PENDING', 'RUNNING'] } },
        select: { id: true, draft: true },
      });
      pending.filter((job) => job.draft == null).forEach((job) => this.kick(job.id));
    } catch (error) {
      console.error('[ads] 跳过未完成任务恢复', error);
    }
  }

  /**
   * 全部内容站。站点由管理员维护，员工绑定自己的联盟账号时共用这份列表。
   */
  async listSites() {
    const rows = await this.prisma.publishSite.findMany({
      orderBy: { id: 'desc' },
    });
    return rows.map((row) => this.siteView(row));
  }

  /**
   * 新增内容站。域名按小写保存，全库不重复。发布地址和密钥可以稍后补。
   */
  async createSite(ownerUserId: number, name: string, domain: string, publishUrl = '', token = '') {
    const trimmedName = (name ?? '').trim();
    const normalized = normalizeSiteDomain(domain);
    if (!trimmedName || !normalized) throw new BadRequestException('名称和域名不能为空');
    const existing = await this.prisma.publishSite.findFirst({ where: { domain: normalized } });
    if (existing) throw new ConflictException('这个域名已经有内容站');
    const row = await this.prisma.publishSite.create({
      data: {
        ownerUserId,
        name: trimmedName,
        domain: normalized,
        publishUrl: normalizePublishUrl(publishUrl),
        publishTokenEnc: this.encryptSiteToken(token),
      },
    });
    return this.siteView(row);
  }

  /**
   * 修改内容站名称、域名、发布地址和密钥。密钥留空表示沿用原来的。
   */
  async updateSite(
    id: number,
    input: { name?: string; domain?: string; publishUrl?: string; token?: string },
  ) {
    const row = await this.prisma.publishSite.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('内容站不存在');
    const data: {
      name?: string;
      domain?: string;
      publishUrl?: string;
      publishTokenEnc?: string;
    } = {};
    if (input.name != null) {
      const trimmedName = input.name.trim();
      if (!trimmedName) throw new BadRequestException('名称不能为空');
      data.name = trimmedName;
    }
    if (input.domain != null) {
      const normalized = normalizeSiteDomain(input.domain);
      if (!normalized) throw new BadRequestException('域名不能为空');
      if (normalized !== row.domain) {
        const existing = await this.prisma.publishSite.findFirst({
          where: { domain: normalized, NOT: { id } },
        });
        if (existing) throw new ConflictException('这个域名已经有内容站');
      }
      data.domain = normalized;
    }
    if (input.publishUrl != null) data.publishUrl = normalizePublishUrl(input.publishUrl);
    const token = input.token?.trim();
    if (token) data.publishTokenEnc = this.encryptSiteToken(token);
    const updated = await this.prisma.publishSite.update({ where: { id }, data });
    return this.siteView(updated);
  }

  /**
   * 删除内容站。已发文章仍挂着该站时禁止删；联盟账号上的绑定会自动清空。
   */
  async deleteSite(id: number) {
    const row = await this.prisma.publishSite.findUnique({
      where: { id },
      include: { _count: { select: { articles: true, channelAccounts: true } } },
    });
    if (!row) throw new NotFoundException('内容站不存在');
    if (row._count.articles > 0) {
      throw new BadRequestException(
        `这个内容站还有 ${row._count.articles} 篇文章，请先在文章管理里处理后再删`,
      );
    }
    await this.prisma.publishSite.delete({ where: { id } });
    return {
      id,
      unboundAccounts: row._count.channelAccounts,
    };
  }

  /**
   * 收款方式列表。
   */
  async listPaymentMethods(ownerUserId: number) {
    return this.prisma.paymentMethod.findMany({
      where: { ownerUserId },
      orderBy: { id: 'desc' },
    });
  }

  /**
   * 新增收款方式。
   */
  async createPaymentMethod(ownerUserId: number, name: string) {
    const trimmed = name.trim();
    if (!trimmed) throw new BadRequestException('收款方式名称不能为空');
    return this.prisma.paymentMethod.create({
      data: { ownerUserId, name: trimmed },
    });
  }

  /**
   * 当前员工名下的子账号。已登记的 MCC 账户带保存的 Google 状态；其余来自已导入日报。
   *
   * 配好 Google Ads 后只返回 MCC 当前子账号和接口里的账户状态、在投系列数。
   * 还没配好时仍用已导入日报，避免账户页空白。
   */
  async listAccountBoard(ownerUserId: number) {
    const connections = await this.prisma.googleAdsConnection.findMany({
      where: { ownerUserId },
      include: { customers: { orderBy: { id: 'desc' } } },
      orderBy: { id: 'desc' },
    });
    const invalidIds = connections.filter((row) => !isGoogleMccId(row.mccCustomerId)).map((row) => row.id);
    if (invalidIds.length) {
      await this.prisma.googleAdsConnection.deleteMany({ where: { id: { in: invalidIds } } });
    }
    const googleConnections = connections.filter((row) => isGoogleMccId(row.mccCustomerId));
    const liveConnections: typeof googleConnections = [];
    for (const row of googleConnections) {
      if (await this.resolveCredentials(row)) liveConnections.push(row);
    }
    if (liveConnections.length) return this.liveAccountBoard(liveConnections);
    const registered = new Map<string, {
      mccCustomerId: string;
      descriptiveName: string;
      googleStatus: string;
      availability: string;
      activeCampaignCount: number;
      updatedAt: Date;
    }>();
    for (const connection of googleConnections) {
      for (const customer of connection.customers) {
        registered.set(digits(customer.customerId), {
          mccCustomerId: connection.mccCustomerId,
          descriptiveName: customer.descriptiveName,
          googleStatus: customer.googleStatus,
          availability: customer.availability,
          activeCampaignCount: customer.activeCampaignCount,
          updatedAt: customer.updatedAt,
        });
      }
    }

    const daily = await this.prisma.adCampaignDaily.findMany({
      where: { ownerUserId },
      select: { customerId: true, campaignId: true, campaignStatus: true, date: true },
    });
    const fromSheet = new Map<string, { last: string; enabled: Set<string> }>();
    for (const row of daily) {
      if (!row.customerId || row.customerId === 'unknown') continue;
      const id = digits(row.customerId);
      const day = row.date.toISOString().slice(0, 10);
      let bucket = fromSheet.get(id);
      if (!bucket) {
        bucket = { last: day, enabled: new Set() };
        fromSheet.set(id, bucket);
      }
      if (day > bucket.last) {
        bucket.last = day;
        bucket.enabled.clear();
      }
      if (day === bucket.last && row.campaignStatus === 'ENABLED' && row.campaignId !== '__account_gap__') {
        bucket.enabled.add(row.campaignId);
      }
    }

    const sources = await this.prisma.adDataSource.findMany({
      where: { ownerUserId, isActive: true },
      select: { name: true, linkedCustomerIds: true },
    });
    const mccByCustomer = new Map<string, string[]>();
    for (const source of sources) {
      const linked = Array.isArray(source.linkedCustomerIds) ? source.linkedCustomerIds : [];
      for (const raw of linked) {
        const key = digits(String(raw));
        if (!key) continue;
        const names = mccByCustomer.get(key) ?? [];
        if (!names.includes(source.name)) names.push(source.name);
        mccByCustomer.set(key, names);
      }
    }
    const onlySourceName = sources.length === 1 ? sources[0].name : '';

    const ids = new Set<string>([...registered.keys(), ...fromSheet.keys()]);
    const rows = [...ids].map((customerId) => {
      const saved = registered.get(customerId);
      const sheet = fromSheet.get(customerId);
      const linkedName = (mccByCustomer.get(customerId) ?? []).join('、');
      return {
        id: customerId,
        mccCustomerId: saved?.mccCustomerId ?? '',
        mccLabel: linkedName || onlySourceName,
        descriptiveName: saved?.descriptiveName ?? '',
        customerId,
        googleStatus: saved?.googleStatus ?? 'UNKNOWN',
        availability: saved?.availability ?? 'unknown',
        activeCampaignCount: sheet ? sheet.enabled.size : saved?.activeCampaignCount ?? 0,
        updatedAt: sheet?.last ?? saved?.updatedAt.toISOString() ?? '',
      };
    }).map((row) => ({
      ...row,
      availability: accountAvailability(row.googleStatus, row.activeCampaignCount, row.availability),
    }));
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      live: false,
      summary: {
        total: rows.length,
        enabled: rows.filter((row) => row.googleStatus === 'ENABLED').length,
        suspended: rows.filter((row) => row.googleStatus === 'SUSPENDED').length,
        closed: rows.filter((row) => row.googleStatus === 'CANCELED' || row.googleStatus === 'CLOSED').length,
        unknown: rows.filter((row) => row.googleStatus === 'UNKNOWN').length,
      },
      rows,
    };
  }

  /**
   * 当前员工已生成的文章。文章地址要等内容站回写。
   */
  async listArticles(ownerUserId: number) {
    const rows = await this.prisma.article.findMany({
      where: { ownerUserId },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      include: { site: true },
    });
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      articleUrl: row.articleUrl,
      merchantUrl: row.merchantUrl,
      trackUrl: row.trackUrl,
      publishStatus: row.publishStatus,
      siteName: row.site.name,
      siteDomain: row.site.domain,
      publishedAt: row.publishedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /**
   * 修改文章发布日期；已发到内容站的会尽量 PATCH 同步。
   */
  async updateArticlePublishedAt(ownerUserId: number, id: number, publishedAtRaw: string) {
    const publishedAt = parsePublishedAtInput_(publishedAtRaw);
    if (!publishedAt) throw new BadRequestException('请填写有效的发布日期');
    const row = await this.prisma.article.findFirst({
      where: { id, ownerUserId },
      include: { site: true },
    });
    if (!row) throw new NotFoundException('文章不存在');

    let siteSync: { synced: boolean; detail: string } = { synced: false, detail: '' };
    if (row.articleUrl && row.site.publishUrl && row.site.publishTokenEnc) {
      siteSync = await this.articles.updatePublishedAt({
        publishUrl: row.site.publishUrl,
        token: this.readSiteToken(row.site.publishTokenEnc),
        articleUrl: row.articleUrl,
        publishedAt,
      });
    }

    const updated = await this.prisma.article.update({
      where: { id: row.id },
      data: { publishedAt },
      include: { site: true },
    });
    return {
      id: updated.id,
      title: updated.title,
      articleUrl: updated.articleUrl,
      merchantUrl: updated.merchantUrl,
      trackUrl: updated.trackUrl,
      publishStatus: updated.publishStatus,
      siteName: updated.site.name,
      siteDomain: updated.site.domain,
      publishedAt: updated.publishedAt.toISOString(),
      createdAt: updated.createdAt.toISOString(),
      siteSynced: siteSync.synced,
      siteSyncDetail: siteSync.detail,
    };
  }

  /**
   * 把文章交给内容站。站点接口未接上时文章地址保持为空。
   */
  async publishArticle(ownerUserId: number, id: number) {
    const row = await this.prisma.article.findFirst({
      where: { id, ownerUserId },
      include: { site: true },
    });
    if (!row) throw new NotFoundException('文章不存在');
    const published = await this.publishToSite(row.site, {
      title: row.title,
      bodyHtml: row.body,
      trackUrl: row.trackUrl,
      merchantUrl: row.merchantUrl,
      merchantName: row.title,
      publishedAt: row.publishedAt,
    });
    const articleUrl = published.articleUrl.trim();
    const updated = await this.prisma.article.update({
      where: { id: row.id },
      data: {
        articleUrl,
        publishStatus: articleUrl ? 'published' : 'pending_site',
      },
      include: { site: true },
    });
    return {
      id: updated.id,
      title: updated.title,
      articleUrl: updated.articleUrl,
      publishStatus: updated.publishStatus,
      siteName: updated.site.name,
      siteDomain: updated.site.domain,
      publishedAt: updated.publishedAt.toISOString(),
      accepted: Boolean(articleUrl),
    };
  }

  /**
   * 删掉员工自己的文章。已发布的先从内容站撤下，撤不掉就不删本地记录。
   * 只发文章、没有广告系列的任务一并删掉，避免留下空任务。
   */
  async deleteArticle(ownerUserId: number, id: number) {
    const row = await this.prisma.article.findFirst({
      where: { id, ownerUserId },
      include: { site: true, job: { include: { campaign: true } } },
    });
    if (!row) throw new NotFoundException('文章不存在');
    await this.removeFromSite(row.site, row.articleUrl);
    if (row.job.step === 'ARTICLE_ONLY' && !row.job.campaign) {
      await this.prisma.adJob.delete({ where: { id: row.adJobId } });
    } else {
      await this.prisma.article.delete({ where: { id: row.id } });
    }
    return { id };
  }

  /**
   * 发文可选商家。只取这个员工最近一天仍在投放的广告系列，不从订单里另找商家。
   */
  async searchArticleMerchants(ownerUserId: number, q: string) {
    const query = q.trim().toLowerCase();
    const latest = await this.prisma.adCampaignDaily.findFirst({
      where: { ownerUserId, source: 'sheet' },
      orderBy: { date: 'desc' },
      select: { date: true },
    });
    if (!latest) return [];
    const campaigns = await this.prisma.adCampaignDaily.findMany({
      where: {
        ownerUserId,
        date: latest.date,
        campaignStatus: 'ENABLED',
        campaignId: { not: '__account_gap__' },
      },
      select: { campaignName: true, merchantId: true, affiliateAlias: true },
    });
    const accounts = await this.prisma.channelAccount.findMany({
      where: { ownerUserId },
      include: { platform: true, site: true },
    });
    const accountByAlias = new Map(
      accounts
        .filter((account) => account.affiliateAlias)
        .map((account) => [account.affiliateAlias.toLowerCase(), account]),
    );
    const drafts = campaigns.map((campaign) => {
      const parsed = parseCampaignName(campaign.campaignName);
      const parts = campaignMerchantParts(campaign.campaignName);
      const mid = (campaign.merchantId || parsed.merchantId).trim();
      const alias = (campaign.affiliateAlias || parsed.affiliateAlias).trim().toLowerCase();
      return { mid, alias, name: parts.name, countryCode: parts.countryCode };
    });
    const mids = [...new Set(drafts.map((row) => row.mid).filter(Boolean))];
    const [catalogs, orderNames] = await Promise.all([
      mids.length
        ? this.prisma.catalogMerchant.findMany({
            where: { ownerUserId, mid: { in: mids }, blockReason: 'none' },
          })
        : Promise.resolve([]),
      mids.length
        ? this.prisma.affiliateOrder.findMany({
            where: {
              channelAccount: { ownerUserId },
              merchantId: { in: mids },
              merchantName: { not: '' },
            },
            select: { merchantId: true, merchantName: true },
            orderBy: { id: 'desc' },
            take: 300,
          })
        : Promise.resolve([]),
    ]);
    const catalogByMid = new Map(catalogs.map((row) => [row.mid, row]));
    const nameByMid = new Map<string, string>();
    for (const row of orderNames) {
      const mid = (row.merchantId || '').trim();
      const name = (row.merchantName || '').trim();
      if (mid && name && !nameByMid.has(mid)) nameByMid.set(mid, name);
    }
    const seen = new Set<string>();
    const rows: Array<{
      key: string;
      catalogMerchantId: number | null;
      channelAccountId: number;
      name: string;
      mid: string;
      merchantUrl: string;
      countryCode: string;
      platformCode: string;
      siteId: number | null;
      siteName: string | null;
      siteDomain: string | null;
      label: string;
    }> = [];
    for (const draft of drafts) {
      if (!draft.mid && !draft.name) continue;
      const dedupe = `${draft.alias}:${draft.mid || draft.name}`;
      if (seen.has(dedupe)) continue;
      const account = accountByAlias.get(draft.alias) ?? onlyAccountForAlias(accounts, draft.alias);
      const catalog = draft.mid ? catalogByMid.get(draft.mid) : undefined;
      const name = nameByMid.get(draft.mid) || draft.name;
      if (!name) continue;
      const platformCode = account?.platform.code || platformCodeFromAlias(draft.alias);
      const label = articleMerchantLabel(name, platformCode || draft.alias, draft.mid);
      const haystack = `${name} ${draft.mid} ${label}`.toLowerCase();
      if (query && !haystack.includes(query)) continue;
      seen.add(dedupe);
      rows.push({
        key: `ad:${dedupe}`,
        catalogMerchantId: catalog?.id ?? null,
        channelAccountId: account?.id ?? 0,
        name,
        mid: draft.mid,
        merchantUrl: catalog?.merchantUrl ?? '',
        countryCode: (catalog?.countryCode || draft.countryCode || 'US').toUpperCase(),
        platformCode,
        siteId: account?.siteId ?? null,
        siteName: account?.site?.name ?? null,
        siteDomain: account?.site?.domain ?? null,
        label,
      });
      if (rows.length >= 20) break;
    }
    return rows;
  }

  /**
   * 打开商家网址，返回页面上能用的配图。没有图片时列表为空。
   * 多源：官网深爬、社媒、可选 Google CSE。
   */
  async crawlArticleImages(merchantUrl: string) {
    try {
      return await crawlMerchantImages(merchantUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : '抓取商家页面失败';
      throw new BadRequestException(message);
    }
  }

  /**
   * 批量探测站内链接落地页是否可打开。最多 8 条并行。
   */
  async verifySitelinkUrls(urls: string[]) {
    const unique = [...new Set((urls ?? []).map((item) => item.trim()).filter(Boolean))].slice(0, 8);
    if (!unique.length) {
      throw new BadRequestException('请至少提供一个落地页网址');
    }
    const results = await Promise.all(unique.map((url) => probeLandingPageUrl(url)));
    return { results };
  }

  /**
   * 生成后自动探测站内链接；打不开的保持未验证，仍可手动再验。
   */
  private async autoVerifyDraftSitelinks_(draft: AdDraft): Promise<AdDraft> {
    if (!draft.sitelinks.length) return draft;
    const results = await Promise.all(
      draft.sitelinks.map((link) => probeLandingPageUrl(link.finalUrl)),
    );
    return {
      ...draft,
      sitelinks: draft.sitelinks.map((link, index) => {
        const result = results[index];
        const ok = result?.ok === true;
        return {
          ...link,
          verified: ok || Boolean(link.manuallyVerified),
          verifyMessage: result?.message,
          verifyStatus: result?.status ?? 0,
          manuallyVerified: Boolean(link.manuallyVerified),
        };
      }),
    };
  }

  /**
   * 代理商家图，供预览页 canvas 裁切正方形（避免跨域污染）。
   */
  async proxyArticleImage(imageUrl: string) {
    try {
      return await fetchPublicImageBuffer(imageUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : '下载图片失败';
      throw new BadRequestException(message);
    }
  }

  /**
   * 选中在投商家后，向对应联盟平台要商家网址。
   */
  async lookupArticleMerchant(ownerUserId: number, channelAccountId: number, mid: string) {
    return this.merchants.lookupMerchantSite(ownerUserId, channelAccountId, mid);
  }

  /**
   * 预览示例文章，不落库。跟踪链接可手动覆盖，否则按联盟账号规则生成。
   */
  async previewComposedArticle(ownerUserId: number, input: ArticleComposeInput) {
    const prepared = await this.prepareComposedArticle(ownerUserId, input);
    const density = affiliateKeywordDensity(prepared.sample);
    return {
      title: prepared.sample.title,
      intro: prepared.sample.intro,
      sections: prepared.sample.sections,
      merchantUrl: prepared.merchantUrl,
      trackUrl: prepared.trackUrl,
      needsTrackUrl: samePageUrl(prepared.trackUrl, prepared.merchantUrl),
      affiliateKeywords: density.keywords,
      affiliateDensity: Math.round(density.ratio * 1000) / 10,
      siteId: prepared.account.siteId,
      siteName: prepared.account.site?.name ?? '',
      siteDomain: prepared.account.site?.domain ?? '',
    };
  }

  /**
   * 保存一篇文章。不创建广告系列，内容站未回写时文章地址为空。
   */
  async publishComposedArticle(ownerUserId: number, input: ArticleComposeInput) {
    const prepared = await this.prepareComposedArticle(ownerUserId, input);
    if (!/^https?:\/\//i.test(prepared.trackUrl.trim())) {
      throw new BadRequestException('请填写跟踪链接（可用联盟链，或商家官网兜底）');
    }
    if (!prepared.account.siteId || !prepared.account.site) {
      throw new BadRequestException('请先在我的平台账号里绑定内容站');
    }
    if (input.siteId && input.siteId !== prepared.account.siteId) {
      throw new BadRequestException('发布站点要和联盟账号绑定的内容站一致');
    }
    const mid = prepared.mid || midFromUrl(prepared.merchantUrl);
    const catalog = prepared.merchant ?? await this.prisma.catalogMerchant.upsert({
      where: {
        ownerUserId_channelAccountId_mid: {
          ownerUserId,
          channelAccountId: prepared.account.id,
          mid,
        },
      },
      create: {
        ownerUserId,
        channelAccountId: prepared.account.id,
        platformCode: prepared.account.platform.code,
        mid,
        name: prepared.name,
        merchantUrl: prepared.merchantUrl,
        countryCode: prepared.countryCode,
        blockReason: 'none',
      },
      update: {},
    });
    if (catalog.blockReason !== 'none') throw new BadRequestException('这个商家不能发文');
    const pickedImages = pickArticleImages(prepared.imageUrls);
    const body = sampleArticleHtml(prepared.sample, prepared.name, prepared.trackUrl, prepared.imageUrls);
    const httpsBodyImages = pickedImages.body.filter((url) => /^https?:\/\//i.test(url));
    // 内容站封面只收 https；本地上传的 base64 不会进卡片
    const cover =
      pickedImages.cover
      || firstHttpsImageFromHtml(body)
      || httpsBodyImages[0]
      || '';
    const publishedAt = new Date();
    const published = await this.publishToSite(prepared.account.site, {
      title: prepared.sample.title,
      bodyHtml: body,
      trackUrl: prepared.trackUrl,
      merchantUrl: prepared.merchantUrl,
      merchantName: prepared.name,
      image: cover,
      images: httpsBodyImages,
      publishedAt,
    });
    const articleUrl = published.articleUrl.trim();
    const article = await this.prisma.$transaction(async (tx) => {
      const job = await tx.adJob.create({
        data: {
          ownerUserId,
          catalogMerchantId: catalog.id,
          channelAccountId: prepared.account.id,
          status: 'COMPLETED',
          step: 'ARTICLE_ONLY',
          progress: 100,
          progressMessage: articleUrl ? '内容站已回写文章地址' : '文章已保存，等待内容站回写',
          mccCustomerId: '',
          customerId: '',
          campaignName: prepared.sample.title.slice(0, 255),
          targetCountry: prepared.countryCode,
          languageCode: prepared.languageCode,
          input: {
            kind: 'article',
            merchantUrl: prepared.merchantUrl,
            languageCode: prepared.languageCode,
          },
        },
      });
      return tx.article.create({
        data: {
          ownerUserId,
          siteId: prepared.account.siteId!,
          adJobId: job.id,
          title: prepared.sample.title.slice(0, 255),
          body,
          trackUrl: prepared.trackUrl,
          merchantUrl: prepared.merchantUrl,
          articleUrl,
          publishStatus: articleUrl ? 'published' : 'pending_site',
          publishedAt,
        },
        include: { site: true },
      });
    });
    return {
      id: article.id,
      title: article.title,
      intro: prepared.sample.intro,
      sections: prepared.sample.sections,
      merchantUrl: article.merchantUrl,
      trackUrl: article.trackUrl,
      articleUrl: article.articleUrl,
      publishStatus: article.publishStatus,
      publishedAt: article.publishedAt.toISOString(),
      siteName: article.site.name,
      siteDomain: article.site.domain,
      accepted: Boolean(articleUrl),
    };
  }

  /**
   * 可领取商家列表。
   */
  async listMerchants(ownerUserId: number) {
    return this.prisma.catalogMerchant.findMany({
      where: { ownerUserId },
      orderBy: { id: 'desc' },
    });
  }

  /**
   * 我的商家：这个员工已经投过广告的商家。日报里出现过的，以及在这里领取后生成过广告的。
   * 状态和展开的系列都看这个商家自己最近一天，更早的启用不算还在投。
   */
  async listAdvertisedMerchants(ownerUserId: number, includeLogos = false) {
    const sheetWhere = {
      ownerUserId,
      source: 'sheet',
      campaignId: { not: '__account_gap__' },
      merchantId: { not: '' },
    };
    const [latestDates, jobs, accounts, catalogs, localCampaigns] = await Promise.all([
      this.prisma.adCampaignDaily.groupBy({
        by: ['merchantId'],
        where: sheetWhere,
        _max: { date: true },
      }),
      this.prisma.adJob.findMany({
        where: { ownerUserId, step: { not: 'ARTICLE_ONLY' } },
        orderBy: { createdAt: 'desc' },
        include: { catalogMerchant: true },
      }),
      this.prisma.channelAccount.findMany({
        where: { ownerUserId },
        include: { platform: true },
      }),
      this.prisma.catalogMerchant.findMany({ where: { ownerUserId, blockReason: 'none' } }),
      this.prisma.adAutomationCampaign.findMany({
        where: { ownerUserId },
        orderBy: { id: 'desc' },
        select: {
          id: true,
          campaignName: true,
          customerId: true,
          status: true,
          job: { select: { catalogMerchant: { select: { mid: true } } } },
        },
      }),
    ]);
    const sheetCampaigns = latestDates.length
      ? await this.prisma.adCampaignDaily.findMany({
          where: {
            ...sheetWhere,
            OR: latestDates.flatMap((row) => (
              row._max.date ? [{ merchantId: row.merchantId, date: row._max.date }] : []
            )),
          },
          select: {
            merchantId: true,
            affiliateAlias: true,
            campaignName: true,
            customerId: true,
            campaignStatus: true,
          },
        })
      : [];
    const campaignsByMid = new Map<string, AdvertisedCampaignRow[]>();
    for (const row of sheetCampaigns) {
      pushAdvertisedCampaign(campaignsByMid, row.merchantId, {
        campaignName: row.campaignName,
        customerId: row.customerId,
        status: row.campaignStatus || 'PAUSED',
        localId: null,
      });
    }
    for (const row of localCampaigns) {
      pushAdvertisedCampaign(campaignsByMid, row.job.catalogMerchant?.mid || '', {
        campaignName: row.campaignName,
        customerId: row.customerId,
        status: row.status,
        localId: row.id,
      });
    }
    const accountByAlias = new Map(
      accounts.filter((account) => account.affiliateAlias).map((account) => [account.affiliateAlias.toLowerCase(), account]),
    );
    const catalogByMid = new Map(catalogs.map((row) => [row.mid, row]));
    const rows = new Map<string, {
      name: string;
      mid: string;
      platformCode: string;
      merchantUrl: string;
      countryCode: string;
      channelAccountId: number;
      enabled: boolean;
      campaigns: AdvertisedCampaignRow[];
      logo: string;
    }>();

    for (const row of sheetCampaigns) {
      const parsed = parseCampaignName(row.campaignName);
      const mid = (row.merchantId || parsed.merchantId).trim();
      if (!mid || rows.has(mid)) continue;
      const alias = (row.affiliateAlias || parsed.affiliateAlias).trim().toLowerCase();
      const parts = campaignMerchantParts(row.campaignName);
      const account = accountByAlias.get(alias) ?? onlyAccountForAlias(accounts, alias);
      const catalog = catalogByMid.get(mid);
      const campaigns = sortAdvertisedCampaigns(campaignsByMid.get(mid) ?? []);
      rows.set(mid, {
        name: catalog?.name || parts.name || mid,
        mid,
        platformCode: catalog?.platformCode || account?.platform.code || platformCodeFromAlias(alias),
        merchantUrl: catalog?.merchantUrl || '',
        countryCode: catalog?.countryCode || parts.countryCode || 'US',
        channelAccountId: catalog?.channelAccountId || account?.id || 0,
        enabled: campaigns.some((item) => item.localId == null && item.status === 'ENABLED'),
        campaigns,
        logo: '',
      });
    }

    for (const job of jobs) {
      const merchant = job.catalogMerchant;
      if (!merchant || rows.has(merchant.mid)) continue;
      rows.set(merchant.mid, {
        name: merchant.name,
        mid: merchant.mid,
        platformCode: merchant.platformCode,
        merchantUrl: merchant.merchantUrl,
        countryCode: merchant.countryCode,
        channelAccountId: merchant.channelAccountId,
        enabled: job.status !== 'FAILED',
        campaigns: sortAdvertisedCampaigns(campaignsByMid.get(merchant.mid) ?? []),
        logo: '',
      });
    }

    const listed = [...rows.values()];
    const logoItems = listed.map((row) => ({
      channelAccountId: row.channelAccountId,
      mid: row.mid,
      platformCode: row.platformCode,
    }));
    const lookedUp = await this.merchants.lookupMerchantLogos(
      ownerUserId,
      logoItems,
      includeLogos ? undefined : { cacheOnly: true },
    );
    const offers = this.merchants.readCachedOffers(listed.map((row) => row.mid));
    const advertiserCounts = await this.countLatestAdvertisers(listed.map((row) => row.mid));
    return listed.map((row) => {
      const offer = offers.get(row.mid);
      return {
        ...row,
        logo: lookedUp.logos.get(row.mid) || '',
        categories: offer?.categories || '',
        commRate: offer?.commRate || '',
        advertiserCount: advertiserCounts.get(`${row.platformCode}:${row.mid}`) ?? 0,
      };
    });
  }

  /**
   * 每个商家按员工自己最近一天的日报，统计仍有启用系列的人数。
   */
  private async countLatestAdvertisers(merchantIds: string[]): Promise<Map<string, number>> {
    const ids = [...new Set(merchantIds.map((mid) => mid.trim()).filter(Boolean))];
    if (!ids.length) return new Map();
    const latestByMerchant = await this.prisma.adCampaignDaily.groupBy({
      by: ['ownerUserId', 'merchantId'],
      where: {
        source: 'sheet',
        campaignId: { not: '__account_gap__' },
        merchantId: { in: ids },
      },
      _max: { date: true },
    });
    const dated = latestByMerchant.filter((row) => row._max.date);
    if (!dated.length) return new Map();
    const rows = await this.prisma.adCampaignDaily.findMany({
      where: {
        source: 'sheet',
        campaignStatus: 'ENABLED',
        campaignId: { not: '__account_gap__' },
        OR: dated.map((row) => ({
          ownerUserId: row.ownerUserId,
          merchantId: row.merchantId,
          date: row._max.date as Date,
        })),
      },
      select: { ownerUserId: true, merchantId: true, affiliateAlias: true },
    });
    const owners = new Map<string, Set<number>>();
    for (const row of rows) {
      const platform = platformCodeFromAlias(row.affiliateAlias);
      const key = platform ? `${platform}:${row.merchantId}` : row.merchantId;
      const set = owners.get(key) ?? new Set<number>();
      set.add(row.ownerUserId);
      owners.set(key, set);
    }
    return new Map([...owners.entries()].map(([key, set]) => [key, set.size]));
  }

  /**
   * 登记一个可领取商家。成人、禁止、违规会记下来，领取时拒绝。
   */
  async createMerchant(
    ownerUserId: number,
    input: {
      channelAccountId: number;
      mid: string;
      name: string;
      merchantUrl: string;
      countryCode: string;
      blockReason?: string;
    },
  ) {
    const account = await this.prisma.channelAccount.findFirst({
      where: { id: input.channelAccountId, ownerUserId },
      include: { platform: true },
    });
    if (!account) throw new NotFoundException('渠道账号不存在');
    if (!/^https?:\/\//i.test(input.merchantUrl)) {
      throw new BadRequestException('商家网址需要以 http 或 https 开头');
    }
    const blockReason = input.blockReason?.trim() || 'none';
    const mid = input.mid.trim();
    const data = {
      platformCode: account.platform.code,
      name: input.name.trim(),
      merchantUrl: input.merchantUrl.trim(),
      countryCode: (input.countryCode.trim() || 'US').toUpperCase().slice(0, 8),
      blockReason,
    };
    return this.prisma.catalogMerchant.upsert({
      where: {
        ownerUserId_channelAccountId_mid: {
          ownerUserId,
          channelAccountId: account.id,
          mid,
        },
      },
      create: {
        ownerUserId,
        channelAccountId: account.id,
        mid,
        ...data,
      },
      update: data,
    });
  }

  /**
   * 取消领取。已经生成过广告任务的商家留在库里，避免把任务上的商家拆掉。
   */
  async releaseMerchant(ownerUserId: number, id: number) {
    const row = await this.prisma.catalogMerchant.findFirst({
      where: { id, ownerUserId },
      include: { _count: { select: { adJobs: true } } },
    });
    if (!row) throw new NotFoundException('商家不存在');
    if (row._count.adJobs > 0) {
      throw new BadRequestException('这个商家已经有广告任务，不能取消领取');
    }
    await this.prisma.catalogMerchant.delete({ where: { id: row.id } });
    return { id: row.id };
  }

  /**
   * 联盟商家库翻页。选取之前先在这里找到带网址的商家。
   */
  async discoverMerchants(
    ownerUserId: number,
    query: { channelAccountId?: number; platformCode?: string; q?: string; page?: number; pageSize?: number },
  ) {
    return this.merchants.browseMerchantCatalog(ownerUserId, query);
  }

  /**
   * 登记 MCC。
   * - useSharedApiProfile=true：用公司级第二套凭据（marshall），各人只填自己的 MCC 号即可
   * - 默认 false：走环境变量（bettie）；可选本条覆盖仍保留给高级用法
   */
  async createConnection(
    ownerUserId: number,
    input: {
      mccCustomerId: string;
      loginCustomerId?: string;
      refreshToken?: string;
      useSharedApiProfile?: boolean;
      oauthClientId?: string;
      oauthClientSecret?: string;
      developerToken?: string;
    },
  ) {
    const mcc = normalizeMccKey(input.mccCustomerId);
    if (!/^\d{6,16}$/.test(mcc)) {
      throw new BadRequestException('请填写 Google 经理账号客户号（10 位数字），不要选广告数据源');
    }
    const login = digits(input.loginCustomerId ?? '') || mcc;
    const useShared = Boolean(input.useSharedApiProfile);
    if (useShared) {
      const shared = await this.credentialsFromSharedProfile(login);
      if (!shared) {
        throw new BadRequestException('请先在上方保存公司级第二套 API 凭据（marshall），再勾选使用');
      }
    }

    const token = input.refreshToken?.trim() ?? '';
    const oauthClientId = input.oauthClientId?.trim() ?? '';
    const oauthClientSecret = input.oauthClientSecret?.trim() ?? '';
    const developerToken = input.developerToken?.trim() ?? '';
    const customParts = [oauthClientId, oauthClientSecret, developerToken].filter(Boolean).length;
    if (!useShared && customParts > 0 && customParts < 3) {
      throw new BadRequestException(
        '使用本条独立凭据时，请同时填写 OAuth Client ID、Client Secret 和开发者令牌',
      );
    }
    if (!useShared && customParts === 3 && !token) {
      const existing = await this.prisma.googleAdsConnection.findUnique({
        where: { ownerUserId_mccCustomerId: { ownerUserId, mccCustomerId: mcc } },
      });
      if (!existing?.refreshTokenEnc) {
        throw new BadRequestException('本条独立凭据须同时填写刷新令牌');
      }
    }

    const row = await this.prisma.googleAdsConnection.upsert({
      where: { ownerUserId_mccCustomerId: { ownerUserId, mccCustomerId: mcc } },
      create: {
        ownerUserId,
        mccCustomerId: mcc,
        loginCustomerId: login,
        useSharedApiProfile: useShared,
        refreshTokenEnc: !useShared && token ? this.encryptRefreshToken(token) : '',
        oauthClientId: !useShared && oauthClientId ? oauthClientId : '',
        oauthClientSecretEnc:
          !useShared && oauthClientSecret ? this.encryptSecret(oauthClientSecret) : '',
        developerTokenEnc: !useShared && developerToken ? this.encryptSecret(developerToken) : '',
      },
      update: {
        loginCustomerId: login,
        useSharedApiProfile: useShared,
        ...(useShared
          ? {
              // 改走共享凭据时清掉本条覆盖，避免误用
              refreshTokenEnc: '',
              oauthClientId: '',
              oauthClientSecretEnc: '',
              developerTokenEnc: '',
            }
          : {
              ...(token ? { refreshTokenEnc: this.encryptRefreshToken(token) } : {}),
              ...(customParts === 3
                ? {
                    oauthClientId,
                    oauthClientSecretEnc: this.encryptSecret(oauthClientSecret),
                    developerTokenEnc: this.encryptSecret(developerToken),
                  }
                : {}),
            }),
      },
    });
    return this.connectionView(row);
  }

  /** 公司级第二套凭据（只返回是否已配置，不回传密钥） */
  async getSharedApiProfile() {
    const row = await this.prisma.googleAdsSharedApiProfile.findUnique({ where: { id: 1 } });
    return {
      configured: Boolean(
        row &&
          row.oauthClientId.trim() &&
          row.oauthClientSecretEnc &&
          row.developerTokenEnc &&
          row.refreshTokenEnc,
      ),
      label: row?.label || 'marshall',
      oauthClientId: row?.oauthClientId || '',
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** 管理员保存公司级第二套 API 凭据（marshall）；全公司 MCC 可勾选复用 */
  async upsertSharedApiProfile(input: {
    label?: string;
    oauthClientId: string;
    oauthClientSecret: string;
    developerToken: string;
    refreshToken: string;
  }) {
    const oauthClientId = input.oauthClientId.trim();
    const oauthClientSecret = input.oauthClientSecret.trim();
    const developerToken = input.developerToken.trim();
    const refreshToken = input.refreshToken.trim();
    if (!oauthClientId || !oauthClientSecret || !developerToken || !refreshToken) {
      throw new BadRequestException('请填写 Client ID、Client Secret、开发者令牌和刷新令牌');
    }
    const row = await this.prisma.googleAdsSharedApiProfile.upsert({
      where: { id: 1 },
      create: {
        id: 1,
        label: (input.label ?? 'marshall').trim() || 'marshall',
        oauthClientId,
        oauthClientSecretEnc: this.encryptSecret(oauthClientSecret),
        developerTokenEnc: this.encryptSecret(developerToken),
        refreshTokenEnc: this.encryptRefreshToken(refreshToken),
      },
      update: {
        label: (input.label ?? 'marshall').trim() || 'marshall',
        oauthClientId,
        oauthClientSecretEnc: this.encryptSecret(oauthClientSecret),
        developerTokenEnc: this.encryptSecret(developerToken),
        refreshTokenEnc: this.encryptRefreshToken(refreshToken),
      },
    });
    return {
      configured: true,
      label: row.label,
      oauthClientId: row.oauthClientId,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * 删除一条 MCC 连接及其同步下来的子账号（例如测错的 s23）。
   */
  async deleteConnection(ownerUserId: number, mccCustomerId: string) {
    const mcc = normalizeMccKey(mccCustomerId);
    const existing = await this.prisma.googleAdsConnection.findUnique({
      where: { ownerUserId_mccCustomerId: { ownerUserId, mccCustomerId: mcc } },
    });
    if (!existing) throw new NotFoundException('MCC 连接不存在');
    await this.prisma.googleAdsConnection.delete({ where: { id: existing.id } });
    return { mccCustomerId: mcc };
  }

  /**
   * 信用卡结算时 API 读不到广告客户验证。从验证中心复制 CID 后在此标记，避免误当成可投放。
   */
  async markVerificationStatus(
    ownerUserId: number,
    input: { customerIds: string[]; status: 'PENDING_USER_ACTION' | 'CLEAR' },
  ) {
    const ids = [...new Set((input.customerIds ?? []).map((item) => digits(item)).filter((item) => item.length >= 6))];
    if (!ids.length) throw new BadRequestException('请粘贴至少一个 CID');
    const connections = await this.prisma.googleAdsConnection.findMany({
      where: { ownerUserId },
      select: { id: true },
    });
    if (!connections.length) throw new BadRequestException('请先同步 MCC');
    const connectionIds = connections.map((row) => row.id);
    const verificationStatus = input.status === 'CLEAR' ? 'UNKNOWN' : 'PENDING_USER_ACTION';
    const availability = input.status === 'CLEAR' ? undefined : 'disabled';
    const result = await this.prisma.googleAdsCustomer.updateMany({
      where: { connectionId: { in: connectionIds }, customerId: { in: ids } },
      data: {
        verificationStatus,
        ...(availability ? { availability } : {}),
      },
    });
    if (!result.count) {
      throw new BadRequestException('没有匹配到已同步的 CID，请先同步对应 MCC 再标记');
    }
    // 清除标记时，若账户本身是 ENABLED，恢复为 available，便于下次同步前也能投放判断。
    if (input.status === 'CLEAR') {
      await this.prisma.googleAdsCustomer.updateMany({
        where: {
          connectionId: { in: connectionIds },
          customerId: { in: ids },
          googleStatus: 'ENABLED',
        },
        data: { availability: 'available' },
      });
    }
    return { updated: result.count, status: verificationStatus };
  }

  /**
   * 告诉页面 Google Ads 应用配置缺哪几项，不返回令牌原文。
   */
  async googleAdsSetup(ownerUserId: number) {
    const app = googleAdsAppConfig();
    const missing: string[] = [];
    if (!app.developerToken) missing.push('GOOGLE_ADS_DEVELOPER_TOKEN');
    if (!app.clientId) missing.push('GOOGLE_ADS_CLIENT_ID');
    if (!app.clientSecret) missing.push('GOOGLE_ADS_CLIENT_SECRET');
    const connections = await this.prisma.googleAdsConnection.findMany({
      where: { ownerUserId },
      orderBy: { id: 'desc' },
      include: { _count: { select: { customers: true } } },
    });
    // 清掉历史误登记的数据源占位（如 s23），只保留真实 Google MCC。
    const invalidIds = connections.filter((row) => !isGoogleMccId(row.mccCustomerId)).map((row) => row.id);
    if (invalidIds.length) {
      await this.prisma.googleAdsConnection.deleteMany({ where: { id: { in: invalidIds } } });
    }
    const valid = connections.filter((row) => isGoogleMccId(row.mccCustomerId));
    const sharedProfile = await this.getSharedApiProfile();
    return {
      appReady: googleAdsAppReady(app),
      hasEnvRefreshToken: Boolean(app.refreshToken),
      hasEnvLoginCustomerId: Boolean(app.loginCustomerId),
      apiVersion: app.apiVersion,
      missing,
      sharedProfile,
      connections: valid.map((row) => ({
        id: row.id,
        mccCustomerId: row.mccCustomerId,
        loginCustomerId: row.loginCustomerId,
        hasRefreshToken: Boolean(row.refreshTokenEnc),
        hasCustomOAuth: this.hasCustomOAuth(row),
        useSharedApiProfile: Boolean(row.useSharedApiProfile),
        customerCount: row._count.customers,
      })),
    };
  }

  /**
   * 拉取子账号。可指定单个 MCC；不传则同步当前用户下全部已配置的 MCC。
   * 多个 MCC 时某个失败不阻断其它，返回成功与失败明细。
   */
  async syncGoogleAds(ownerUserId: number, mccCustomerId?: string) {
    const where = mccCustomerId?.trim()
      ? { ownerUserId, mccCustomerId: normalizeMccKey(mccCustomerId) }
      : { ownerUserId };
    const connections = await this.prisma.googleAdsConnection.findMany({ where });
    if (!connections.length) {
      throw new BadRequestException(
        mccCustomerId?.trim()
          ? '找不到这条 MCC 连接，请先保存'
          : '请先保存至少一个 MCC 客户号。刷新令牌可以写在环境变量，也可以按 MCC 单独保存',
      );
    }
    const appReady = googleAdsAppReady();
    const synced: Array<{ mccCustomerId: string; loginCustomerId: string; customerCount: number }> = [];
    const failed: Array<{ mccCustomerId: string; message: string }> = [];
    for (const connection of connections) {
      const creds = await this.resolveCredentials(connection);
      if (!creds) {
        failed.push({
          mccCustomerId: connection.mccCustomerId,
          message: appReady
            ? '缺少刷新令牌或经理账号客户号，无法调用 Google Ads（可让已配置独立项目的同事先保存该 MCC）'
            : '请先在环境变量配置 Google Ads，或由管理员在该 MCC 上保存完整独立项目凭据',
        });
        continue;
      }
      try {
        const customerCount = await this.syncConnection(connection, creds);
        synced.push({
          mccCustomerId: connection.mccCustomerId,
          loginCustomerId: creds.loginCustomerId,
          customerCount,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : '同步 Google Ads 失败';
        failed.push({ mccCustomerId: connection.mccCustomerId, message: reason });
      }
    }
    if (!synced.length) {
      throw new BadRequestException(
        failed.map((item) => `${item.mccCustomerId}: ${item.message}`).join('；') || '同步失败',
      );
    }
    const flushed = await this.flushHeld(ownerUserId);
    return { connections: synced, failed, flushed };
  }

  /**
   * 某个 MCC 下的子账户。
   */
  async listCustomers(ownerUserId: number, mccCustomerId: string) {
    const connection = await this.mustConnection(ownerUserId, mccCustomerId);
    return this.prisma.googleAdsCustomer.findMany({
      where: { connectionId: connection.id },
      orderBy: { activeCampaignCount: 'asc' },
    });
  }

  /**
   * 手工登记子账户，供发布时挑选。
   */
  async createCustomer(
    ownerUserId: number,
    input: {
      mccCustomerId: string;
      customerId: string;
      googleStatus?: string;
      availability?: string;
      currencyCode?: string;
      timeZone?: string;
      activeCampaignCount?: number;
    },
  ) {
    const connection = await this.mustConnection(ownerUserId, input.mccCustomerId);
    return this.prisma.googleAdsCustomer.upsert({
      where: {
        connectionId_customerId: {
          connectionId: connection.id,
          customerId: digits(input.customerId),
        },
      },
      create: {
        connectionId: connection.id,
        customerId: digits(input.customerId),
        googleStatus: input.googleStatus ?? 'ENABLED',
        availability: input.availability ?? 'available',
        currencyCode: input.currencyCode ?? 'USD',
        timeZone: input.timeZone ?? 'Asia/Shanghai',
        activeCampaignCount: input.activeCampaignCount ?? 0,
      },
      update: {
        googleStatus: input.googleStatus ?? 'ENABLED',
        availability: input.availability ?? 'available',
        currencyCode: input.currencyCode ?? 'USD',
        timeZone: input.timeZone ?? 'Asia/Shanghai',
        activeCampaignCount: input.activeCampaignCount ?? 0,
      },
    });
  }

  /**
   * 领取商家并开始生成。禁止类商家直接拒绝。
   */
  async claim(
    ownerUserId: number,
    input: { catalogMerchantId: number; mccCustomerId: string; targetCountry: string; languageCode?: string; bidding?: 'MAXIMIZE_CLICKS' | 'MANUAL_CPC'; dailyBudgetUsd?: string; cpcBidCeilingUsd?: string },
  ) {
    const merchant = await this.prisma.catalogMerchant.findFirst({
      where: { id: input.catalogMerchantId, ownerUserId },
    });
    if (!merchant) throw new NotFoundException('商家不存在');
    if (merchant.blockReason === 'adult' || merchant.blockReason === 'prohibited' || merchant.blockReason === 'violation') {
      throw new BadRequestException('该商家禁止投放');
    }
    const mcc = normalizeMccKey(input.mccCustomerId);
    if (!isGoogleMccId(mcc)) {
      throw new BadRequestException('请选择已绑定的 Google MCC 账户，不要选广告数据源');
    }
    const existingMcc = await this.prisma.googleAdsConnection.findUnique({
      where: { ownerUserId_mccCustomerId: { ownerUserId, mccCustomerId: mcc } },
    });
    if (!existingMcc) {
      throw new BadRequestException('请先在账户状态页绑定 MCC，再领取商家');
    }
    const country = input.targetCountry.trim().toUpperCase();
    const languageCode = resolveAdLanguage(country, input.languageCode);
    const channelAccount = await this.prisma.channelAccount.findFirst({
      where: { id: merchant.channelAccountId, ownerUserId },
      select: { affiliateAlias: true },
    });
    const affiliateAlias = (channelAccount?.affiliateAlias || '').trim().toLowerCase()
      || merchant.platformCode.trim().toLowerCase()
      || 'ads';
    const job = await this.prisma.adJob.create({
      data: {
        ownerUserId,
        catalogMerchantId: merchant.id,
        channelAccountId: merchant.channelAccountId,
        status: 'PENDING',
        step: 'COMPETITOR_CREATIVES',
        progress: 0,
        progressMessage: '排队中',
        mccCustomerId: mcc,
        targetCountry: country,
        languageCode,
        input: {
          merchantName: merchant.name,
          merchantUrl: merchant.merchantUrl,
          mid: merchant.mid,
          platformCode: merchant.platformCode,
          affiliateAlias,
          countryCode: country,
          languageCode,
          bidding: input.bidding === 'MANUAL_CPC' ? 'MANUAL_CPC' : 'MAXIMIZE_CLICKS',
          dailyBudgetUsd: input.dailyBudgetUsd?.trim() || '3.00',
          cpcBidCeilingUsd: input.cpcBidCeilingUsd?.trim() || '',
        },
      },
    });
    await this.addEvent(job.id, 'PENDING', 'COMPETITOR_CREATIVES', '排队中');
    this.kick(job.id);
    return this.getJob(ownerUserId, job.id);
  }

  /**
   * 查询任务进度。
   */
  async getJob(ownerUserId: number, id: string) {
    let job = await this.prisma.adJob.findFirst({
      where: { id, ownerUserId },
      include: { article: true, campaign: true },
    });
    if (!job) throw new NotFoundException('任务不存在');
    if (job.status === 'FAILED') {
      job = await this.openEditableDraft(job);
    }
    const naming = await this.suggestCampaignName(ownerUserId, job);
    const storedError = unpackSubmitError(job.errorMessage);
    return {
      ...job,
      errorMessage: storedError.summary || null,
      fieldErrors: storedError.fieldErrors,
      campaign: job.campaign ? this.campaignJson(job.campaign) : null,
      nextSequence: naming.sequence,
      suggestedCampaignName: naming.name,
      affiliateAlias: naming.alias,
    };
  }

  /**
   * 任务列表。
   */
  async listJobs(ownerUserId: number) {
    const jobs = await this.prisma.adJob.findMany({
      where: { ownerUserId, step: { not: 'ARTICLE_ONLY' } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { campaign: true },
    });
    return jobs.map((job) => ({
      id: job.id,
      status: job.status,
      step: job.step,
      progress: job.progress,
      progressMessage: job.progressMessage,
      campaignName: job.campaignName,
      errorMessage: unpackSubmitError(job.errorMessage).summary || null,
      campaign: job.campaign ? this.campaignJson(job.campaign) : null,
    }));
  }

  /**
   * 保存人工修改。超长文案允许留在草稿里，确认发布时才拒绝。
   */
  async patchDraft(ownerUserId: number, id: string, patch: Partial<AdDraft>) {
    const job = await this.mustJob(ownerUserId, id);
    if (job.status !== 'READY_FOR_REVIEW') {
      throw new BadRequestException('只有待确认的任务可以修改草稿');
    }
    const current = this.readDraft(job.draft);
    const next = this.ensureGeoTarget({ ...current, ...stripEmpty(patch) }, job.targetCountry);
    await this.prisma.adJob.update({
      where: { id },
      data: { draft: next as unknown as Prisma.InputJsonValue },
    });
    return this.getJob(ownerUserId, id);
  }

  /**
   * 用 Semrush domain_organic 拉词并写入草稿关键词（不自动发布）。
   */
  async importSemrushKeywords(ownerUserId: number, id: string, limit = 30) {
    if (!semrushConfigured()) {
      throw new BadRequestException('未配置 SEMRUSH_API_KEY，请先在环境变量中填写');
    }
    const job = await this.mustJob(ownerUserId, id);
    if (job.status !== 'READY_FOR_REVIEW') {
      throw new BadRequestException('只有待确认的任务可以导入关键词');
    }
    const draft = this.readDraft(job.draft);
    const input = (job.input ?? {}) as { merchantUrl?: string; countryCode?: string };
    const domain = domainFromUrl(draft.merchantUrl || input.merchantUrl || '');
    const rows = await fetchDomainOrganicKeywords({
      domain,
      countryCode: job.targetCountry || input.countryCode || 'US',
      limit,
    });
    if (!rows.length) {
      throw new BadRequestException('Semrush 未返回关键词，请换域名或国家后再试');
    }
    const keywords = rows.slice(0, Math.min(40, rows.length)).map((row) => ({
      text: stripKeywordDecorations(row.keyword).slice(0, 80),
      matchType: 'PHRASE' as const,
    })).filter((item) => item.text);
    const next: AdDraft = { ...draft, keywords: keywords.length ? keywords : draft.keywords };
    await this.prisma.adJob.update({
      where: { id },
      data: { draft: next as unknown as Prisma.InputJsonValue },
    });
    return {
      job: await this.getJob(ownerUserId, id),
      imported: keywords.length,
      domain,
      suggestions: rows.slice(0, 40),
    };
  }

  /**
   * 确认发布。Google Ads 已配置时直接创建搜索广告；否则仍只写入待提交队列。
   * mccCustomerId 可选：任务上若是数据源占位（如 s23），用已绑定的真实 MCC 覆盖。
   */
  async publish(
    ownerUserId: number,
    id: string,
    customerId?: string,
    campaignNameInput?: string,
    mccCustomerId?: string,
  ) {
    let job = await this.mustJob(ownerUserId, id);
    const requestedMcc = mccCustomerId?.trim() ? normalizeMccKey(mccCustomerId) : '';
    if (requestedMcc) {
      if (!isGoogleMccId(requestedMcc)) {
        throw new BadRequestException('请选择已绑定的 Google MCC 账户');
      }
      await this.mustConnection(ownerUserId, requestedMcc);
      if (job.mccCustomerId !== requestedMcc) {
        job = await this.prisma.adJob.update({
          where: { id: job.id },
          data: { mccCustomerId: requestedMcc },
          include: { article: true, campaign: true },
        });
      }
    } else if (!isGoogleMccId(job.mccCustomerId)) {
      throw new BadRequestException('请选择已绑定的 Google MCC 账户后再发布');
    }
    const connection = await this.prisma.googleAdsConnection.findUnique({
      where: { ownerUserId_mccCustomerId: { ownerUserId, mccCustomerId: job.mccCustomerId } },
    });
    const creds = connection
      ? await this.resolveCredentials(connection)
      : await this.credentialsForCampaign(ownerUserId, job.mccCustomerId);
    if (creds && connection && job.campaign && (job.campaign.status === 'WAITING_SUBMIT' || job.campaign.status === 'SUBMIT_FAILED')) {
      const ready = await this.prisma.googleAdsCustomer.count({ where: { connectionId: connection.id } });
      if (!ready) await this.syncConnection(connection, creds);
      await this.submitCreate(ownerUserId, job.campaign.id, creds);
      return this.getJob(ownerUserId, id);
    }
    if (job.status === 'COMPLETED' && job.campaign) {
      return this.getJob(ownerUserId, id);
    }
    if (job.status !== 'READY_FOR_REVIEW') {
      throw new BadRequestException('文案尚未生成完成');
    }
    const draft = this.ensureGeoTarget(this.readDraft(job.draft), job.targetCountry);
    const errors = [...validateDraft(draft), ...validateAdImages(draft)];
    if (errors.length) throw new BadRequestException(errors.join('；'));

    const account = await this.prisma.channelAccount.findFirst({
      where: { id: job.channelAccountId, ownerUserId },
      include: { platform: true, site: true },
    });
    if (!account) throw new BadRequestException('联盟账号不存在');

    if (creds && connection) {
      const ready = await this.prisma.googleAdsCustomer.count({ where: { connectionId: connection.id } });
      if (!ready) await this.syncConnection(connection, creds);
    }
    const customer = await this.pickCustomer(ownerUserId, job.mccCustomerId, customerId);
    const suggested = await this.suggestCampaignName(ownerUserId, job, account.affiliateAlias);
    let campaignName = suggested.name;
    if (campaignNameInput?.trim()) {
      try {
        campaignName = assertCampaignNameCountry(campaignNameInput, job.targetCountry);
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : '广告系列名无效');
      }
    }
    const idempotencyKey = `${customer.customerId}:${campaignName}`;
    const duplicate = await this.prisma.adJob.findFirst({
      where: { ownerUserId, idempotencyKey, status: 'COMPLETED' },
    });
    if (duplicate) return this.getJob(ownerUserId, duplicate.id);

    const imageAssets = (await prepareAdImageAssets(draft.imageUrls ?? [])).map((item) => ({
      name: item.name,
      data: item.data,
    }));
    const logoAssets = (await prepareAdImageAssets(draft.logoUrls ?? [])).map((item, index) => ({
      name: item.name.replace(/^ad-image/, 'logo') || `logo-${index + 1}`,
      data: item.data,
    }));
    const payload = buildCreateCampaignPayload({
      customerId: customer.customerId,
      campaignName,
      draft,
      imageAssets,
      logoAssets,
    });
    const budgetMicros = BigInt(usdToMicros(draft.dailyBudgetUsd));
    const ceilingRaw = draft.cpcBidCeilingUsd?.trim() || '';
    const ceilingMicros = ceilingRaw ? BigInt(usdToMicros(ceilingRaw)) : 0n;
    let campaignId = 0;

    await this.prisma.$transaction(async (tx) => {
      await tx.adJob.update({
        where: { id: job.id },
        data: {
          status: 'SUBMITTING',
          step: 'READY_FOR_REVIEW',
          progress: 90,
          progressMessage: creds ? '正在提交到 Google Ads' : '正在保存待提交记录',
          customerId: customer.customerId,
          campaignName,
          idempotencyKey,
          draft: draft as unknown as Prisma.InputJsonValue,
        },
      });
      const campaign = await tx.adAutomationCampaign.create({
        data: {
          ownerUserId,
          jobId: job.id,
          customerId: customer.customerId,
          mccCustomerId: job.mccCustomerId,
          campaignName,
          merchantUrl: draft.merchantUrl,
          finalUrlSuffix: draft.finalUrlSuffix,
          status: 'WAITING_SUBMIT',
          dailyBudgetMicros: budgetMicros,
          bidding: draft.bidding,
          cpcBidCeilingMicros: ceilingMicros,
        },
      });
      campaignId = campaign.id;
      await tx.adsOutbox.create({
        data: {
          ownerUserId,
          campaignId: campaign.id,
          kind: 'CREATE_CAMPAIGN',
          status: 'HELD',
          payload: payload as Prisma.InputJsonValue,
          snapshot: {} as Prisma.InputJsonValue,
        },
      });
      if (!creds) {
        await tx.adJob.update({
          where: { id: job.id },
          data: { status: 'COMPLETED', progress: 100, progressMessage: '待提交', errorMessage: null },
        });
        await tx.adJobEvent.create({
          data: {
            jobId: job.id,
            status: 'COMPLETED',
            step: 'READY_FOR_REVIEW',
            message: '已写入待提交队列。配置 Google Ads API 后会自动发出',
          },
        });
      }
    });

    if (creds) {
      await this.submitCreate(ownerUserId, campaignId, creds);
    }
    // 露出文改由前端跳到「快速发布文章」，人工选图并确认联盟跟踪链接后再发。
    return this.getJob(ownerUserId, id);
  }

  /**
   * 本地系列列表。状态是待提交、待暂停或待启用。
   */
  async listCampaigns(ownerUserId: number) {
    const rows = await this.prisma.adAutomationCampaign.findMany({
      where: { ownerUserId },
      orderBy: { id: 'desc' },
      include: { job: { include: { article: true } } },
    });
    return rows.map((row) => ({
      ...this.campaignJson(row),
      articleUrl: row.job.article?.articleUrl ?? '',
      articleStatus: row.job.article?.publishStatus ?? '',
    }));
  }

  /**
   * 数据采集页直接管系列：只改 Google Ads 状态/预算。
   * 绝不写入 ad_campaign_daily（花费、点击、佣金等报表数据保持不动）。
   * 若本系统有对应自动化系列记录，仅同步 status / dailyBudgetMicros。
   */
  async manageLiveCampaign(
    ownerUserId: number,
    input: {
      customerId: string;
      campaignId: string;
      status?: 'ENABLED' | 'PAUSED';
      dailyBudgetUsd?: string;
    },
  ) {
    const customerId = digits(input.customerId);
    const campaignId = digits(input.campaignId);
    if (customerId.length < 6 || !campaignId) {
      throw new BadRequestException('缺少有效的 Google 客户号或系列 ID');
    }
    if (campaignId === '0' || input.campaignId.includes('__')) {
      throw new BadRequestException('这条是报表补齐行，不能远程操作');
    }
    if (!input.status && !(input.dailyBudgetUsd ?? '').trim()) {
      throw new BadRequestException('请指定启用/暂停或新的日预算');
    }

    const child = await this.prisma.googleAdsCustomer.findFirst({
      where: {
        customerId,
        connection: { ownerUserId },
      },
      include: { connection: true },
    });
    if (!child) {
      throw new BadRequestException('找不到该客户号对应的 MCC 连接，请先同步广告账户');
    }
    const creds = await this.resolveCredentials(child.connection);
    if (!creds) {
      throw new BadRequestException('Google Ads API 未配置或 MCC 刷新令牌无效');
    }

    const campaignResource = `customers/${customerId}/campaigns/${campaignId}`;
    let nextStatus = input.status;
    let nextBudgetUsd = (input.dailyBudgetUsd ?? '').trim();
    let nextBudgetMicros = '';

    if (nextStatus) {
      await this.googleAds.mutate(
        customerId,
        {
          partialFailure: false,
          validateOnly: false,
          mutateOperations: [
            {
              campaignOperation: {
                update: { resourceName: campaignResource, status: nextStatus },
                updateMask: 'status',
              },
            },
          ],
        },
        creds,
      );
    }

    if (nextBudgetUsd) {
      nextBudgetMicros = usdToMicros(nextBudgetUsd);
      if (BigInt(nextBudgetMicros) <= 0n) throw new BadRequestException('日预算必须大于 0');
      const budgetResource = await this.googleAds.lookupCampaignBudgetResource(customerId, campaignId, creds);
      if (!budgetResource) {
        throw new BadRequestException('在 Google Ads 中找不到该系列的预算资源');
      }
      await this.googleAds.mutate(
        customerId,
        {
          partialFailure: false,
          validateOnly: false,
          mutateOperations: [
            {
              campaignBudgetOperation: {
                update: { resourceName: budgetResource, amountMicros: nextBudgetMicros },
                updateMask: 'amountMicros',
              },
            },
          ],
        },
        creds,
      );
    }

    // 可选：只同步本系统自动化系列元数据，绝不碰日报表花费/点击/佣金。
    const local = await this.prisma.adAutomationCampaign.findFirst({
      where: {
        ownerUserId,
        customerId,
        googleCampaignResource: campaignResource,
      },
    });
    if (local) {
      await this.prisma.adAutomationCampaign.update({
        where: { id: local.id },
        data: {
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(nextBudgetMicros ? { dailyBudgetMicros: BigInt(nextBudgetMicros) } : {}),
        },
      });
    }

    // 状态字段写入日报，刷新后「仅活跃/已暂停」才能跟上；不改 cost/clicks 等指标列。
    if (nextStatus) {
      await this.prisma.adCampaignDaily.updateMany({
        where: { ownerUserId, customerId, campaignId },
        data: { campaignStatus: nextStatus },
      });
    }

    return {
      customerId,
      campaignId,
      status: nextStatus ?? null,
      dailyBudgetUsd: nextBudgetUsd || null,
      touchedDailyReport: false,
    };
  }

  /**
   * 启用或暂停。已接通 Google Ads 时立刻改远程系列，否则记成待提交。
   */
  async updateStatus(ownerUserId: number, id: number, status: 'ENABLED' | 'PAUSED') {
    const row = await this.mustCampaign(ownerUserId, id);
    const creds = await this.credentialsForCampaign(ownerUserId, row.mccCustomerId);
    if (creds) {
      if (!row.googleCampaignResource) {
        throw new BadRequestException('这个系列还没有同步到 Google，不能改状态');
      }
      const payload = {
        partialFailure: false,
        validateOnly: false,
        mutateOperations: [
          {
            campaignOperation: {
              update: { resourceName: row.googleCampaignResource, status },
              updateMask: 'status',
            },
          },
        ],
      };
      await this.googleAds.mutate(row.customerId, payload, creds);
      const updated = await this.prisma.adAutomationCampaign.update({
        where: { id: row.id },
        data: { status },
      });
      await this.prisma.adsOutbox.create({
        data: {
          ownerUserId,
          campaignId: row.id,
          kind: 'UPDATE_STATUS',
          status: 'SENT',
          sentAt: new Date(),
          payload,
          snapshot: { status: row.status } as Prisma.InputJsonValue,
        },
      });
      return this.campaignJson(updated);
    }
    const next = status === 'PAUSED' ? 'WAITING_PAUSE' : 'WAITING_ENABLE';
    if (row.status === next) return this.campaignJson(row);
    const payload = {
      operations: [
        {
          update: { resourceName: `customers/${row.customerId}/campaigns/-`, status },
          updateMask: 'status',
        },
      ],
    };
    await this.prisma.$transaction([
      this.prisma.adAutomationCampaign.update({ where: { id: row.id }, data: { status: next } }),
      this.prisma.adsOutbox.create({
        data: {
          ownerUserId,
          campaignId: row.id,
          kind: 'UPDATE_STATUS',
          payload,
          snapshot: { status: row.status } as Prisma.InputJsonValue,
        },
      }),
    ]);
    return this.campaignJson({ ...row, status: next });
  }

  /**
   * 把日预算改成绝对值，并保留改前金额。
   */
  async updateBudget(ownerUserId: number, id: number, dailyBudgetUsd: string) {
    const amountMicros = usdToMicros(dailyBudgetUsd);
    if (BigInt(amountMicros) <= 0n) throw new BadRequestException('日预算必须大于 0');
    const row = await this.mustCampaign(ownerUserId, id);
    const creds = await this.credentialsForCampaign(ownerUserId, row.mccCustomerId);
    if (creds) {
      if (!row.googleBudgetResource) {
        throw new BadRequestException('这个系列还没有同步到 Google，不能改预算');
      }
      const payload = {
        partialFailure: false,
        validateOnly: false,
        mutateOperations: [
          {
            campaignBudgetOperation: {
              update: { resourceName: row.googleBudgetResource, amountMicros },
              updateMask: 'amountMicros',
            },
          },
        ],
      };
      await this.googleAds.mutate(row.customerId, payload, creds);
      const updated = await this.prisma.adAutomationCampaign.update({
        where: { id: row.id },
        data: { dailyBudgetMicros: BigInt(amountMicros) },
      });
      await this.prisma.adsOutbox.create({
        data: {
          ownerUserId,
          campaignId: row.id,
          kind: 'UPDATE_BUDGET',
          status: 'SENT',
          sentAt: new Date(),
          payload,
          snapshot: { dailyBudgetMicros: row.dailyBudgetMicros.toString() },
        },
      });
      return this.campaignJson(updated);
    }
    const payload = {
      operations: [
        {
          update: {
            resourceName: `customers/${row.customerId}/campaignBudgets/-`,
            amountMicros,
          },
          updateMask: 'amountMicros',
        },
      ],
    };
    const updated = await this.prisma.$transaction(async (tx) => {
      const campaign = await tx.adAutomationCampaign.update({
        where: { id: row.id },
        data: { dailyBudgetMicros: BigInt(amountMicros) },
      });
      await tx.adsOutbox.create({
        data: {
          ownerUserId,
          campaignId: row.id,
          kind: 'UPDATE_BUDGET',
          payload,
          snapshot: { dailyBudgetMicros: row.dailyBudgetMicros.toString() },
        },
      });
      return campaign;
    });
    return this.campaignJson(updated);
  }

  /**
   * 审核页单条重写：只让 AI 重生成某一条标题/描述/宣传信息/站内链接。
   */
  async regenerateField(
    ownerUserId: number,
    jobId: string,
    input: { kind: AdCopyFieldKind; index: number },
  ) {
    if (!modelGoConfig().enabled) {
      throw new BadRequestException('未配置文案模型，无法重新生成');
    }
    const job = await this.prisma.adJob.findFirst({
      where: { id: jobId, ownerUserId },
      include: { campaign: true },
    });
    if (!job) throw new NotFoundException('任务不存在');
    if (job.campaign || job.status === 'COMPLETED') {
      throw new BadRequestException('已发布的任务不能重新生成');
    }
    if (job.status !== 'READY_FOR_REVIEW') {
      throw new BadRequestException('请等文案生成完成后再单条重写');
    }
    const draft = this.readDraft(job.draft);
    const kind = input.kind;
    const index = Math.floor(Number(input.index));
    if (!Number.isFinite(index) || index < 0) {
      throw new BadRequestException('请指定要重写的条目');
    }
    const jobInput = (job.input ?? {}) as {
      merchantName?: string;
      merchantUrl?: string;
      countryCode?: string;
      languageCode?: string;
    };
    const merchantName = jobInput.merchantName || 'Merchant';
    const merchantUrl = draft.merchantUrl || jobInput.merchantUrl || '';
    const countryCode = jobInput.countryCode || job.targetCountry || 'US';
    const languageCode = draft.languageCode || jobInput.languageCode || job.languageCode || 'en';
    const personaPrompt = await this.personas.activePrompt(ownerUserId, 'ads');

    try {
      let next = { ...draft };
      if (kind === 'headline') {
        if (index >= draft.headlines.length) throw new BadRequestException('标题索引无效');
        const rewritten = await rewriteAdField({
          kind: 'headline',
          merchantName,
          merchantUrl,
          countryCode,
          languageCode,
          personaPrompt,
          siblings: draft.headlines.filter((_, i) => i !== index),
          currentText: draft.headlines[index],
        });
        if (!('text' in rewritten)) throw new BadRequestException('生成结果格式不对');
        const headlines = [...draft.headlines];
        headlines[index] = rewritten.text;
        next = {
          ...next,
          headlines,
          translations: patchTranslationList_(draft.translations, 'headlines', index, rewritten.zh),
        };
      } else if (kind === 'description') {
        if (index >= draft.descriptions.length) throw new BadRequestException('描述索引无效');
        const rewritten = await rewriteAdField({
          kind: 'description',
          merchantName,
          merchantUrl,
          countryCode,
          languageCode,
          personaPrompt,
          siblings: draft.descriptions.filter((_, i) => i !== index),
          currentText: draft.descriptions[index],
        });
        if (!('text' in rewritten)) throw new BadRequestException('生成结果格式不对');
        const descriptions = [...draft.descriptions];
        descriptions[index] = rewritten.text;
        next = {
          ...next,
          descriptions,
          translations: patchTranslationList_(draft.translations, 'descriptions', index, rewritten.zh),
        };
      } else if (kind === 'callout') {
        if (index >= draft.callouts.length) throw new BadRequestException('宣传信息索引无效');
        const rewritten = await rewriteAdField({
          kind: 'callout',
          merchantName,
          merchantUrl,
          countryCode,
          languageCode,
          personaPrompt,
          siblings: draft.callouts.filter((_, i) => i !== index),
          currentText: draft.callouts[index],
        });
        if (!('text' in rewritten)) throw new BadRequestException('生成结果格式不对');
        const callouts = [...draft.callouts];
        callouts[index] = rewritten.text;
        next = {
          ...next,
          callouts,
          translations: patchTranslationList_(draft.translations, 'callouts', index, rewritten.zh),
        };
      } else if (kind === 'sitelink') {
        if (index >= draft.sitelinks.length) throw new BadRequestException('站内链接索引无效');
        const current = draft.sitelinks[index];
        const rewritten = await rewriteAdField({
          kind: 'sitelink',
          merchantName,
          merchantUrl,
          countryCode,
          languageCode,
          personaPrompt,
          siblings: draft.sitelinks.filter((_, i) => i !== index).map((item) => item.linkText),
          currentSitelink: current,
        });
        if (!('sitelink' in rewritten)) throw new BadRequestException('生成结果格式不对');
        const sitelinks = [...draft.sitelinks];
        sitelinks[index] = {
          ...current,
          ...rewritten.sitelink,
          verified: false,
        };
        next = {
          ...next,
          sitelinks,
          translations: patchTranslationList_(draft.translations, 'sitelinks', index, rewritten.zh),
        };
      } else {
        throw new BadRequestException('不支持的重写类型');
      }

      const errors = validateDraft(next).filter((item) => !item.includes('尚未验证'));
      if (errors.length) {
        throw new BadRequestException(errors.slice(0, 3).join('；'));
      }

      await this.prisma.adJob.update({
        where: { id: jobId },
        data: {
          draft: next as unknown as Prisma.InputJsonValue,
          errorMessage: null,
          progressMessage: '已单条重写文案',
        },
      });
      await this.personas.markUsed(ownerUserId);
      await this.addEvent(jobId, 'READY_FOR_REVIEW', 'READY_FOR_REVIEW', `重写 ${kind} #${index + 1}`);
      return this.getJob(ownerUserId, jobId);
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      throw new BadRequestException(error instanceof Error ? error.message : '重新生成失败');
    }
  }

  /**
   * 配了 ModelGo 就按投放国家写文案，否则仍用示例草稿。
   * force：审核页重新生成时覆盖已有草稿，但仍保留图片与预算等设置。
   */
  private async generate(jobId: string, options?: { force?: boolean }) {
    const force = Boolean(options?.force);
    const useModel = modelGoConfig().enabled;
    const steps: Array<[string, number, string]> = useModel
      ? [['GENERATING', 40, force ? '正在重新生成文案' : '正在按投放国家生成文案']]
      : [
          ['COMPETITOR_CREATIVES', 15, '竞品在投创意'],
          ['BRAND_TERMS', 35, '品牌核心词'],
          ['CRAWLING', 55, '正在分析商家网站'],
          ['GENERATING', 80, force ? '正在重新生成文案' : 'AI 生成文案'],
        ];
    try {
      const job = await this.prisma.adJob.findUnique({ where: { id: jobId } });
      if (!job) return;
      if (job.draft && !force) return;
      if (job.status === 'COMPLETED') return;
      const previousDraft = job.draft && typeof job.draft === 'object' && !Array.isArray(job.draft)
        ? (job.draft as unknown as AdDraft)
        : null;
      const input = job.input as {
        merchantName: string;
        merchantUrl: string;
        countryCode: string;
        languageCode: string;
        bidding?: 'MAXIMIZE_CLICKS' | 'MANUAL_CPC';
        dailyBudgetUsd?: string;
        cpcBidCeilingUsd?: string;
      };
      for (const [step, progress, message] of steps) {
        await this.prisma.adJob.update({
          where: { id: jobId },
          data: { status: 'RUNNING', step, progress, progressMessage: message },
        });
        await this.addEvent(jobId, 'RUNNING', step, message);
      }
      const language = resolveAdLanguage(input.countryCode || job.targetCountry || 'US', input.languageCode);
      const personaPrompt = useModel ? await this.personas.activePrompt(job.ownerUserId, 'ads') : '';
      const siteContext = useModel
        ? await crawlMerchantAdContext(input.merchantUrl)
        : { pageLinks: [] as Array<{ url: string; label: string }>, pageTextHints: [] as string[], siteScan: 'unknown' as const };
      const pageLinks = siteContext.pageLinks;
      if (useModel && pageLinks.length) {
        await this.prisma.adJob.update({
          where: { id: jobId },
          data: {
            progressMessage: `已找到 ${pageLinks.length} 个站内页面，正在${force ? '重新' : ''}生成文案`,
          },
        });
      } else if (useModel && siteContext.siteScan === 'failed') {
        await this.prisma.adJob.update({
          where: { id: jobId },
          data: {
            progressMessage: `站点暂未抓取成功（不代表商家未做活动），正在${force ? '重新' : ''}生成文案`,
          },
        });
      }
      const bidding = previousDraft?.bidding || input.bidding;
      const dailyBudgetUsd = previousDraft?.dailyBudgetUsd?.trim() || input.dailyBudgetUsd;
      const cpcBidCeilingUsd = previousDraft?.cpcBidCeilingUsd?.trim() || input.cpcBidCeilingUsd;
      let draft = useModel
        ? await writeAdCopy({
            merchantName: input.merchantName,
            merchantUrl: input.merchantUrl,
            countryCode: input.countryCode,
            languageCode: language,
            bidding,
            dailyBudgetUsd,
            cpcBidCeilingUsd,
            personaPrompt,
            pageLinks,
            pageTextHints: siteContext.pageTextHints,
            siteScan: siteContext.siteScan,
            onProgress: async (message, progress) => {
              await this.prisma.adJob.update({
                where: { id: jobId },
                data: {
                  progressMessage: message,
                  ...(typeof progress === 'number' ? { progress } : {}),
                },
              });
            },
          })
        : buildSampleDraft({
            merchantName: input.merchantName,
            merchantUrl: input.merchantUrl,
            countryCode: input.countryCode,
            languageCode: language,
            bidding,
            dailyBudgetUsd,
            cpcBidCeilingUsd,
          });
      if (previousDraft) {
        draft = {
          ...draft,
          merchantUrl: previousDraft.merchantUrl || draft.merchantUrl,
          bidding: previousDraft.bidding || draft.bidding,
          dailyBudgetUsd: previousDraft.dailyBudgetUsd || draft.dailyBudgetUsd,
          cpcBidCeilingUsd: previousDraft.cpcBidCeilingUsd ?? draft.cpcBidCeilingUsd,
          finalUrlSuffix: previousDraft.finalUrlSuffix ?? draft.finalUrlSuffix,
          imageUrls: previousDraft.imageUrls?.length ? previousDraft.imageUrls : draft.imageUrls,
          logoUrls: previousDraft.logoUrls?.length ? previousDraft.logoUrls : draft.logoUrls,
        };
      }
      if (draft.sitelinks.length) {
        await this.prisma.adJob.update({
          where: { id: jobId },
          data: { progressMessage: '正在自动验证站内链接落地页…', progress: 75 },
        });
        draft = await this.autoVerifyDraftSitelinks_(draft);
      }
      if (useModel) await this.personas.markUsed(job.ownerUserId);
      const verifiedCount = draft.sitelinks.filter((item) => item.verified).length;
      const sitelinkNote = draft.sitelinks.length
        ? `（站内链接已自动验证 ${verifiedCount}/${draft.sitelinks.length}）`
        : '';
      const lengthWarnings = validateDraft(draft)
        .filter((message) => !/尚未验证/.test(message))
        .filter(isLengthValidationMessage);
      const lengthNote = lengthWarnings.length
        ? `文案超字数，请改短后发布：${lengthWarnings.slice(0, 5).join('；')}`
        : null;
      await this.prisma.adJob.update({
        where: { id: jobId },
        data: {
          status: 'READY_FOR_REVIEW',
          step: 'READY_FOR_REVIEW',
          progress: 80,
          progressMessage: lengthNote
            ? '已生成文案（有超字数项，请改短）'
            : force
              ? (useModel ? `已重新生成文案，请核对${sitelinkNote}` : `已重新生成示例文案，请核对${sitelinkNote}`)
              : (useModel ? `已按投放国家生成文案${sitelinkNote}` : `最终预览${sitelinkNote}`),
          languageCode: language,
          errorMessage: lengthNote,
          draft: draft as unknown as Prisma.InputJsonValue,
        },
      });
      await this.addEvent(
        jobId,
        'READY_FOR_REVIEW',
        'READY_FOR_REVIEW',
        lengthNote || (force ? '重新生成完成' : '最终预览'),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : '生成失败';
      try {
        const job = await this.prisma.adJob.findUnique({ where: { id: jobId } });
        if (!job) throw error;
        await this.openEditableDraft(job, message);
      } catch {
        await this.prisma.adJob.update({
          where: { id: jobId },
          data: { status: 'FAILED', errorMessage: message },
        });
        await this.addEvent(jobId, 'FAILED', 'GENERATING', message);
      }
    }
  }

  /**
   * 生成失败或政策校验不过时，仍打开可编辑草稿，避免卡在「生成失败」。
   */
  private async openEditableDraft(
    job: {
      id: string;
      input: Prisma.JsonValue;
      draft: Prisma.JsonValue;
      languageCode: string;
      targetCountry: string;
      errorMessage: string | null;
    },
    hint?: string,
  ) {
    const input = (job.input ?? {}) as {
      merchantName?: string;
      merchantUrl?: string;
      countryCode?: string;
      languageCode?: string;
      bidding?: 'MAXIMIZE_CLICKS' | 'MANUAL_CPC';
      dailyBudgetUsd?: string;
      cpcBidCeilingUsd?: string;
    };
    const language = input.languageCode || job.languageCode || 'en';
    const countryCode = input.countryCode || job.targetCountry || 'US';
    const fallback = buildSampleDraft({
      merchantName: input.merchantName || 'Merchant',
      merchantUrl: input.merchantUrl || 'https://example.com/',
      countryCode,
      languageCode: language,
      bidding: input.bidding,
      dailyBudgetUsd: input.dailyBudgetUsd,
      cpcBidCeilingUsd: input.cpcBidCeilingUsd,
    });
    const existing = job.draft && typeof job.draft === 'object' && !Array.isArray(job.draft)
      ? (job.draft as unknown as AdDraft)
      : null;
    const draft = existing ? sanitizeDraftForReview(existing, fallback) : fallback;
    const warning = (hint || job.errorMessage || '').trim();
    const updated = await this.prisma.adJob.update({
      where: { id: job.id },
      data: {
        status: 'READY_FOR_REVIEW',
        step: 'READY_FOR_REVIEW',
        progress: 80,
        progressMessage: warning
          ? '已打开可编辑草稿，部分文案已自动替换，请核对后发布'
          : '已打开可编辑草稿',
        errorMessage: warning || null,
        languageCode: language,
        draft: draft as unknown as Prisma.InputJsonValue,
      },
      include: { article: true, campaign: true },
    });
    await this.addEvent(
      job.id,
      'READY_FOR_REVIEW',
      'READY_FOR_REVIEW',
      warning ? `自动进入预览：${warning}` : '自动进入预览',
    );
    return updated;
  }

  /**
   * 异步执行生成，避免领取接口一直等到文案写完。
   */
  private kick(jobId: string, options?: { force?: boolean }) {
    if (this.runningJobs.has(jobId)) return;
    this.runningJobs.add(jobId);
    setImmediate(() => {
      void this.generate(jobId, options).finally(() => this.runningJobs.delete(jobId));
    });
  }

  /**
   * 预览/发布用的下一序号系列名。第二段优先渠道联盟序号。
   */
  private async suggestCampaignName(
    ownerUserId: number,
    job: {
      channelAccountId: number;
      catalogMerchantId: number;
      targetCountry: string;
      input?: unknown;
      campaignName?: string | null;
    },
    aliasHint = '',
  ) {
    if (job.campaignName?.trim()) {
      const alias = parseCampaignName(job.campaignName).affiliateAlias;
      return { sequence: 0, alias, name: job.campaignName.trim() };
    }
    const input = (job.input ?? {}) as {
      merchantName?: string;
      mid?: string;
      platformCode?: string;
      affiliateAlias?: string;
    };
    const account = await this.prisma.channelAccount.findFirst({
      where: { id: job.channelAccountId, ownerUserId },
      select: { affiliateAlias: true },
    });
    const merchant = await this.prisma.catalogMerchant.findFirst({
      where: { id: job.catalogMerchantId, ownerUserId },
      select: { name: true, mid: true, platformCode: true },
    });
    const alias = (aliasHint || input.affiliateAlias || account?.affiliateAlias || input.platformCode || merchant?.platformCode || 'ads')
      .trim()
      .toLowerCase() || 'ads';
    // 新序号从 001 起；旧 20xx 号段不参与递增，避免接着 2074 往下滚
    const existing = await this.prisma.adAutomationCampaign.findMany({
      where: { ownerUserId },
      select: { campaignName: true },
    });
    let maxSeq = 0;
    for (const row of existing) {
      const head = row.campaignName.split('-')[0]?.trim() ?? '';
      if (!/^\d{1,3}$/.test(head)) continue;
      const value = Number.parseInt(head, 10);
      if (Number.isFinite(value) && value >= 1 && value < 2000) {
        maxSeq = Math.max(maxSeq, value);
      }
    }
    const sequence = maxSeq + 1;
    const name = buildCampaignName({
      sequence,
      platformCode: alias,
      merchantName: input.merchantName || merchant?.name || 'Merchant',
      countryCode: job.targetCountry,
      mid: input.mid || merchant?.mid || '0',
    });
    return { sequence, alias, name };
  }

  /**
   * 在指定 MCC 下选择可投放的 CID。
   */
  private async pickCustomer(ownerUserId: number, mccCustomerId: string, requested?: string) {
    const connection = await this.mustConnection(ownerUserId, mccCustomerId);
    const customers = await this.prisma.googleAdsCustomer.findMany({
      where: { connectionId: connection.id },
      orderBy: { activeCampaignCount: 'asc' },
    });
    if (requested?.trim()) {
      const wanted = digits(requested);
      const found = customers.find((item) => item.customerId === wanted);
      if (!found || !isCustomerEligible(found)) {
        throw new BadRequestException('指定的 CID 不可用');
      }
      return found;
    }
    const eligible = customers.filter((item) => isCustomerEligible(item));
    if (!eligible.length) {
      throw new BadRequestException('该 MCC 下没有可投放的美元子账号。请先同步账户，并确认子账号已启用且币种为 USD');
    }
    return eligible[0];
  }

  /**
   * 列表里只说明有没有密钥，不把密钥原文返回。
   */
  private siteView(row: { id: number; name: string; domain: string; publishUrl: string; publishTokenEnc: string }) {
    return {
      id: row.id,
      name: row.name,
      domain: row.domain,
      publishUrl: row.publishUrl,
      hasToken: Boolean(row.publishTokenEnc),
    };
  }

  /**
   * 密钥加密后入库。空字符串表示还没配置。
   */
  private encryptSiteToken(token: string): string {
    const trimmed = token.trim();
    if (!trimmed) return '';
    return this.crypto.encrypt({ token: trimmed });
  }

  /**
   * 解出内容站密钥。解不开就当作没配置，避免把密文当成 Bearer 发出去。
   */
  private readSiteToken(payload: string): string {
    if (!payload) return '';
    try {
      return this.crypto.decrypt<{ token: string }>(payload).token.trim();
    } catch {
      return '';
    }
  }

  /**
   * 用站点上保存的地址和密钥，按文章公开地址删除对应 slug。
   */
  private removeFromSite(site: { publishUrl: string; publishTokenEnc: string }, articleUrl: string) {
    return this.articles.remove({
      publishUrl: site.publishUrl,
      token: this.readSiteToken(site.publishTokenEnc),
      articleUrl,
    });
  }

  private publishToSite(
    site: { publishUrl: string; publishTokenEnc: string },
    article: {
      title: string;
      bodyHtml: string;
      trackUrl: string;
      merchantUrl: string;
      merchantName: string;
      image?: string;
      images?: string[];
      publishedAt?: Date | string;
    },
  ) {
    return this.articles.publish({
      publishUrl: site.publishUrl,
      token: this.readSiteToken(site.publishTokenEnc),
      title: article.title,
      bodyHtml: article.bodyHtml,
      trackUrl: article.trackUrl,
      merchantUrl: article.merchantUrl,
      merchantName: article.merchantName,
      image: article.image,
      images: article.images,
      publishedAt: article.publishedAt,
    });
  }

  private async mustConnection(ownerUserId: number, mccCustomerId: string) {
    const key = normalizeMccKey(mccCustomerId);
    let connection = await this.prisma.googleAdsConnection.findUnique({
      where: { ownerUserId_mccCustomerId: { ownerUserId, mccCustomerId: key } },
    });
    const numeric = digits(mccCustomerId);
    if (!connection && numeric && numeric !== key) {
      connection = await this.prisma.googleAdsConnection.findUnique({
        where: { ownerUserId_mccCustomerId: { ownerUserId, mccCustomerId: numeric } },
      });
    }
    if (!connection) throw new NotFoundException('MCC 不存在');
    return connection;
  }

  /**
   * 已接通的 MCC 只展示接口同步下来的子账号。
   */
  private liveAccountBoard(connections: Array<{
    mccCustomerId: string;
    loginCustomerId: string;
    customers: Array<{
      customerId: string;
      descriptiveName?: string;
      googleStatus: string;
      availability: string;
      verificationStatus?: string;
      activeCampaignCount: number;
      updatedAt: Date;
    }>;
  }>) {
    const rows = connections.flatMap((connection) => connection.customers.map((customer) => {
      const customerId = digits(customer.customerId);
      const verificationStatus = customer.verificationStatus || 'UNKNOWN';
      return {
        id: customerId,
        mccCustomerId: connection.mccCustomerId,
        mccLabel: connection.mccCustomerId,
        descriptiveName: customer.descriptiveName?.trim() ?? '',
        customerId,
        googleStatus: customer.googleStatus,
        verificationStatus,
        availability: accountAvailability(
          customer.googleStatus,
          customer.activeCampaignCount,
          customer.availability,
          verificationStatus,
        ),
        activeCampaignCount: customer.activeCampaignCount,
        updatedAt: customer.updatedAt.toISOString(),
      };
    }));
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      live: true,
      summary: {
        total: rows.length,
        enabled: rows.filter((row) => row.googleStatus === 'ENABLED' && !isVerificationBlocking(row.verificationStatus)).length,
        suspended: rows.filter((row) => row.googleStatus === 'SUSPENDED' || isVerificationBlocking(row.verificationStatus)).length,
        closed: rows.filter((row) => row.googleStatus === 'CANCELED' || row.googleStatus === 'CLOSED').length,
        unknown: rows.filter((row) => row.googleStatus === 'UNKNOWN').length,
      },
      rows,
    };
  }

  private connectionView(row: {
    id: number;
    mccCustomerId: string;
    loginCustomerId: string;
    refreshTokenEnc: string;
    useSharedApiProfile?: boolean;
    oauthClientId?: string;
    oauthClientSecretEnc?: string;
    developerTokenEnc?: string;
  }) {
    return {
      id: row.id,
      mccCustomerId: row.mccCustomerId,
      loginCustomerId: row.loginCustomerId,
      hasRefreshToken: Boolean(row.refreshTokenEnc),
      hasCustomOAuth: this.hasCustomOAuth(row),
      useSharedApiProfile: Boolean(row.useSharedApiProfile),
    };
  }

  private hasCustomOAuth(connection: {
    oauthClientId?: string;
    oauthClientSecretEnc?: string;
    developerTokenEnc?: string;
  }): boolean {
    return Boolean(
      (connection.oauthClientId ?? '').trim() &&
        connection.oauthClientSecretEnc &&
        connection.developerTokenEnc,
    );
  }

  private async credentialsFromSharedProfile(
    loginCustomerId: string,
  ): Promise<GoogleAdsCredentials | null> {
    const row = await this.prisma.googleAdsSharedApiProfile.findUnique({ where: { id: 1 } });
    if (!row) return null;
    const login =
      digits(loginCustomerId) ||
      '';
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

  private credentialsFor(connection: {
    mccCustomerId: string;
    loginCustomerId: string;
    refreshTokenEnc: string;
    useSharedApiProfile?: boolean;
    oauthClientId?: string;
    oauthClientSecretEnc?: string;
    developerTokenEnc?: string;
  }): GoogleAdsCredentials | null {
    // 共享凭据走 resolveCredentials（异步读公司级配置）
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

  /**
   * 1) 勾选共享 → 公司级 marshall 凭据 + 本 MCC 登录号
   * 2) 本条自定义 / 环境变量
   * 3) 同 MCC 号下借用同事已保存的凭据（兼容旧数据）
   */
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
    const login =
      digits(connection.loginCustomerId) || digits(connection.mccCustomerId) || '';
    if (connection.useSharedApiProfile) {
      return this.credentialsFromSharedProfile(login);
    }

    const own = this.credentialsFor(connection);
    if (own) return own;

    const mcc = normalizeMccKey(connection.mccCustomerId);
    const numeric = digits(connection.mccCustomerId);
    const candidates = await this.prisma.googleAdsConnection.findMany({
      where: {
        OR: [
          { mccCustomerId: mcc },
          ...(numeric && numeric !== mcc ? [{ mccCustomerId: numeric }] : []),
        ],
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
      if (!this.hasCustomOAuth(row) && !row.refreshTokenEnc) continue;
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

  private async credentialsForCampaign(ownerUserId: number, mccCustomerId: string) {
    const connection = await this.prisma.googleAdsConnection.findUnique({
      where: { ownerUserId_mccCustomerId: { ownerUserId, mccCustomerId } },
    });
    if (connection) return this.resolveCredentials(connection);
    const mcc = normalizeMccKey(mccCustomerId);
    const shared = await this.prisma.googleAdsConnection.findFirst({
      where: { mccCustomerId: mcc },
      orderBy: { updatedAt: 'desc' },
    });
    return shared ? this.resolveCredentials(shared) : null;
  }

  private encryptRefreshToken(token: string): string {
    return this.crypto.encrypt({ refreshToken: token.trim() });
  }

  private encryptSecret(value: string): string {
    return this.crypto.encrypt({ value: value.trim() });
  }

  private readSecret(payload: string): string {
    if (!payload) return '';
    try {
      return this.crypto.decrypt<{ value: string }>(payload).value.trim();
    } catch {
      return '';
    }
  }

  private readRefreshToken(payload: string): string {
    if (!payload) return '';
    try {
      return this.crypto.decrypt<{ refreshToken: string }>(payload).refreshToken.trim();
    } catch {
      return '';
    }
  }

  /**
   * 用 customer_client 覆盖这条 MCC 下的子账号，并统计当前启用的系列。
   * 对仍显示 ENABLED 的号再查广告客户验证，避免「验证暂停」被当成空闲。
   */
  private async syncConnection(
    connection: {
      id: number;
      mccCustomerId: string;
      loginCustomerId: string;
      refreshTokenEnc: string;
      oauthClientId?: string;
      oauthClientSecretEnc?: string;
      developerTokenEnc?: string;
    },
    resolvedCreds?: GoogleAdsCredentials | null,
  ): Promise<number> {
    const creds = resolvedCreds ?? (await this.resolveCredentials(connection));
    if (!creds) throw new BadRequestException('这条 MCC 还不能调用 Google Ads');
    const children = await this.googleAds.listChildAccounts(creds);
    const seen = new Set<string>();
    for (const child of children) {
      seen.add(child.customerId);
      let activeCampaignCount = 0;
      let verificationStatus = 'UNKNOWN';
      const existing = await this.prisma.googleAdsCustomer.findUnique({
        where: { connectionId_customerId: { connectionId: connection.id, customerId: child.customerId } },
        select: { verificationStatus: true },
      });
      if (child.googleStatus === 'ENABLED') {
        try {
          activeCampaignCount = await this.googleAds.countEnabledCampaigns(child.customerId, creds);
        } catch {
          activeCampaignCount = 0;
        }
        try {
          const verification = await this.googleAds.getIdentityVerification(child.customerId, creds);
          verificationStatus = verification.programStatus || 'UNKNOWN';
        } catch {
          verificationStatus = 'UNKNOWN';
        }
        // 信用卡结算时 API 读不到验证；保留人工标记的待验证/失败。
        if (verificationStatus === 'API_UNAVAILABLE') {
          verificationStatus = isVerificationBlocking(existing?.verificationStatus || '')
            ? existing!.verificationStatus
            : 'API_UNAVAILABLE';
        }
        await sleep(80);
      } else if (isVerificationBlocking(existing?.verificationStatus || '')) {
        verificationStatus = existing!.verificationStatus;
      } else {
        verificationStatus = 'NOT_REQUIRED';
      }
      const blockedByVerification = isVerificationBlocking(verificationStatus);
      const availability =
        child.googleStatus === 'ENABLED' && !blockedByVerification ? 'available' : 'disabled';
      await this.prisma.googleAdsCustomer.upsert({
        where: { connectionId_customerId: { connectionId: connection.id, customerId: child.customerId } },
        create: {
          connectionId: connection.id,
          customerId: child.customerId,
          descriptiveName: child.descriptiveName,
          googleStatus: child.googleStatus,
          availability,
          verificationStatus,
          currencyCode: child.currencyCode || 'USD',
          timeZone: child.timeZone || 'UTC',
          activeCampaignCount,
        },
        update: {
          descriptiveName: child.descriptiveName,
          googleStatus: child.googleStatus,
          availability,
          verificationStatus,
          currencyCode: child.currencyCode || 'USD',
          timeZone: child.timeZone || 'UTC',
          activeCampaignCount,
        },
      });
    }
    if (seen.size === 0) {
      await this.prisma.googleAdsCustomer.deleteMany({ where: { connectionId: connection.id } });
    } else {
      await this.prisma.googleAdsCustomer.deleteMany({
        where: { connectionId: connection.id, customerId: { notIn: [...seen] } },
      });
    }
    return children.length;
  }

  /**
   * 把还没发出的队列按当前保存的资源名补发给 Google。
   */
  private async flushHeld(ownerUserId: number) {
    const pending = await this.prisma.adsOutbox.findMany({
      where: { ownerUserId, status: 'HELD' },
      orderBy: { id: 'asc' },
      include: { campaign: true },
    });
    const flushed: Array<{ id: number; ok: boolean; message: string }> = [];
    for (const row of pending) {
      const creds = await this.credentialsForCampaign(ownerUserId, row.campaign.mccCustomerId);
      if (!creds) continue;
      try {
        if (row.kind === 'CREATE_CAMPAIGN') {
          await this.submitCreate(ownerUserId, row.campaignId, creds);
        } else if (row.kind === 'UPDATE_STATUS') {
          const status = row.campaign.status === 'WAITING_PAUSE' ? 'PAUSED' : 'ENABLED';
          await this.updateStatus(ownerUserId, row.campaignId, status);
          await this.prisma.adsOutbox.update({
            where: { id: row.id },
            data: { status: 'SENT', sentAt: new Date(), errorMessage: null },
          });
        } else if (row.kind === 'UPDATE_BUDGET' && row.campaign.googleBudgetResource) {
          await this.googleAds.mutate(row.campaign.customerId, {
            partialFailure: false,
            validateOnly: false,
            mutateOperations: [
              {
                campaignBudgetOperation: {
                  update: {
                    resourceName: row.campaign.googleBudgetResource,
                    amountMicros: row.campaign.dailyBudgetMicros.toString(),
                  },
                  updateMask: 'amountMicros',
                },
              },
            ],
          }, creds);
          await this.prisma.adsOutbox.update({
            where: { id: row.id },
            data: { status: 'SENT', sentAt: new Date(), errorMessage: null },
          });
        }
        flushed.push({ id: row.id, ok: true, message: '已提交' });
      } catch (error) {
        const message = error instanceof Error ? error.message : '提交失败';
        await this.prisma.adsOutbox.update({
          where: { id: row.id },
          data: { status: 'FAILED', errorMessage: message },
        });
        flushed.push({ id: row.id, ok: false, message });
      }
    }
    return flushed;
  }

  /**
   * 发送创建系列的原子请求，并把 Google 返回的资源名记下来。
   */
  private async submitCreate(ownerUserId: number, campaignId: number, creds: GoogleAdsCredentials) {
    const campaign = await this.mustCampaign(ownerUserId, campaignId);
    if (campaign.googleCampaignResource) {
      await this.prisma.adAutomationCampaign.update({
        where: { id: campaign.id },
        data: { status: 'ENABLED' },
      });
      return;
    }
    const outbox = await this.prisma.adsOutbox.findFirst({
      where: { campaignId, ownerUserId, kind: 'CREATE_CAMPAIGN', status: { in: ['HELD', 'FAILED'] } },
      orderBy: { id: 'desc' },
    });
    if (!outbox) throw new BadRequestException('没有可提交的创建请求');
    // 失败重试时按当前草稿重建报文，避免沿用旧字段（如 maximizeClicks）。
    const job = await this.prisma.adJob.findFirst({
      where: { id: campaign.jobId, ownerUserId },
      select: { draft: true },
    });
    const draft = job ? this.readDraft(job.draft) : null;
    const imageAssets = draft
      ? (await prepareAdImageAssets(draft.imageUrls ?? [])).map((item) => ({
          name: item.name,
          data: item.data,
        }))
      : [];
    const logoAssets = draft
      ? (await prepareAdImageAssets(draft.logoUrls ?? [])).map((item, index) => ({
          name: item.name.replace(/^ad-image/, 'logo') || `logo-${index + 1}`,
          data: item.data,
        }))
      : [];
    const buildPayload = (
      images: Array<{ name: string; data: string }>,
      logos: Array<{ name: string; data: string }>,
    ) => {
      if (!draft) return null;
      return buildCreateCampaignPayload({
        customerId: campaign.customerId,
        campaignName: campaign.campaignName,
        draft: {
          ...draft,
          bidding: campaign.bidding === 'MANUAL_CPC' ? 'MANUAL_CPC' : draft.bidding,
          merchantUrl: campaign.merchantUrl || draft.merchantUrl,
          finalUrlSuffix: campaign.finalUrlSuffix || draft.finalUrlSuffix,
        },
        imageAssets: images,
        logoAssets: logos,
      });
    };
    const withMedia = buildPayload(imageAssets, logoAssets);
    const withoutMedia = buildPayload([], []);
    const primary = withMedia ?? withoutMedia ?? outbox.payload;
    if (!primary || typeof primary !== 'object' || Array.isArray(primary)) {
      throw new BadRequestException('创建请求无效');
    }
    await this.prisma.adsOutbox.update({
      where: { id: outbox.id },
      data: { payload: primary as Prisma.InputJsonValue },
    });
    try {
      let data: unknown;
      let mediaSkipped = false;
      let policyTopics: string[] = [];
      try {
        const sent = await this.mutateSavingLikeAdsUi(
          campaign.customerId,
          primary as Record<string, unknown>,
          creds,
        );
        data = sent.data;
        policyTopics = sent.policyTopics;
      } catch (mediaError) {
        // 图片/商标可选：素材被拒时去掉后重试，不能拖垮整条上广告
        const hasMedia = imageAssets.length > 0 || logoAssets.length > 0;
        if (!hasMedia || !withoutMedia) throw mediaError;
        const sent = await this.mutateSavingLikeAdsUi(
          campaign.customerId,
          withoutMedia as Record<string, unknown>,
          creds,
        );
        data = sent.data;
        policyTopics = sent.policyTopics;
        mediaSkipped = true;
        await this.prisma.adsOutbox.update({
          where: { id: outbox.id },
          data: { payload: withoutMedia as Prisma.InputJsonValue },
        });
      }
      const resources = readCreatedResources(data);
      if (!resources.campaign) throw new Error('Google Ads 没有返回广告系列编号');
      // 整包带图失败后已无图建好系列：再逐张补挂，坏图跳过，好图留下
      let attach = { attached: 0, skipped: 0, skipReasons: [] as string[] };
      if (mediaSkipped && (imageAssets.length > 0 || logoAssets.length > 0)) {
        attach = await this.attachCampaignMediaBestEffort(
          campaign.customerId,
          resources.campaign,
          imageAssets,
          logoAssets,
          creds,
        );
      }
      const attachNote = describeMediaAttachResult(attach);
      const policyNote = policyTopics.length ? '策略预检已按网页方式保存' : '';
      const doneMessage = [
        mediaSkipped
          ? attachNote
            ? `已在 Google Ads 创建系列 ${resources.campaign}（${attachNote}）`
            : `已在 Google Ads 创建系列 ${resources.campaign}（图片/商标未挂上，系列已正常创建）`
          : `已在 Google Ads 创建系列 ${resources.campaign}`,
        policyNote,
      ].filter(Boolean).join('；');
      const mediaWarn =
        mediaSkipped && attach.attached <= 0
          ? '图片或商标素材被拒，系列已创建成功，可稍后补图'
          : mediaSkipped && attach.skipped > 0
            ? `部分图片未挂上（已挂 ${attach.attached}，跳过 ${attach.skipped}）${
                attach.skipReasons[0] ? `：${attach.skipReasons[0]}` : ''
              }`
            : null;
      await this.prisma.$transaction(async (tx) => {
        await tx.adAutomationCampaign.update({
          where: { id: campaign.id },
          data: {
            status: 'ENABLED',
            googleCampaignResource: resources.campaign,
            googleBudgetResource: resources.budget,
          },
        });
        await tx.adsOutbox.update({
          where: { id: outbox.id },
          data: {
            status: 'SENT',
            sentAt: new Date(),
            errorMessage: mediaWarn,
          },
        });
        await tx.adJob.update({
          where: { id: campaign.jobId },
          data: {
            status: 'COMPLETED',
            progress: 100,
            progressMessage:
              mediaSkipped && attach.attached <= 0
                ? '已提交到 Google Ads（图片未挂上）'
                : mediaSkipped && attach.skipped > 0
                  ? `已提交到 Google Ads（部分图片已挂 ${attach.attached}/${attach.attached + attach.skipped}）`
                  : policyNote
                    ? `已提交到 Google Ads（${policyNote}）`
                    : '已提交到 Google Ads',
            errorMessage: mediaWarn,
          },
        });
        await tx.adJobEvent.create({
          data: {
            jobId: campaign.jobId,
            status: 'COMPLETED',
            step: 'READY_FOR_REVIEW',
            message: doneMessage,
          },
        });
        const customers = await tx.googleAdsCustomer.findMany({
          where: {
            customerId: campaign.customerId,
            connection: { ownerUserId, mccCustomerId: campaign.mccCustomerId },
          },
          select: { id: true },
        });
        if (customers.length) {
          await tx.googleAdsCustomer.updateMany({
            where: { id: { in: customers.map((item) => item.id) } },
            data: { activeCampaignCount: { increment: 1 } },
          });
        }
      });
    } catch (error) {
      const fallback = error instanceof Error ? error.message : '提交 Google Ads 失败';
      const located = draft
        ? resolveSubmitFieldErrors({
            draft,
            operations: operationsFrom(error),
            parsed: parsedErrorsFrom(error),
            fallback,
          })
        : { summary: fallback, fieldErrors: [] };
      const stored = packSubmitError(located.summary, located.fieldErrors);
      await this.prisma.adsOutbox.update({
        where: { id: outbox.id },
        data: { status: 'FAILED', errorMessage: stored },
      });
      await this.prisma.adAutomationCampaign.update({
        where: { id: campaign.id },
        data: { status: 'SUBMIT_FAILED' },
      });
      await this.prisma.adJob.update({
        where: { id: campaign.jobId },
        data: {
          status: 'READY_FOR_REVIEW',
          progress: 80,
          progressMessage: '提交 Google Ads 失败',
          errorMessage: stored,
        },
      });
      throw new BadRequestException(located.summary);
    }
  }

  /**
   * 先按原请求创建。Google 若只是返回网页上仍可保存的策略主题，带上这些主题再提交一次。
   * 第二次仍失败则把这次错误抛出，不继续重试。
   */
  private async mutateSavingLikeAdsUi(
    customerId: string,
    body: Record<string, unknown>,
    creds: GoogleAdsCredentials,
  ): Promise<{ data: unknown; policyTopics: string[] }> {
    try {
      const data = await this.googleAds.mutate(customerId, body, creds);
      return { data, policyTopics: [] };
    } catch (error) {
      const responseData = error instanceof GoogleAdsRequestError ? error.responseData : null;
      const acked = acknowledgePolicySave(body, responseData);
      if (!acked) throw error;
      const data = await this.googleAds.mutate(customerId, acked.body, creds);
      return { data, policyTopics: acked.topics };
    }
  }

  /**
   * 系列已存在时逐张补挂图片/商标：成功留下，失败跳过，不抛错拖垮创建结果。
   */
  private async attachCampaignMediaBestEffort(
    customerId: string,
    campaignResource: string,
    images: Array<{ name: string; data: string }>,
    logos: Array<{ name: string; data: string }>,
    creds: GoogleAdsCredentials,
  ): Promise<{ attached: number; skipped: number; skipReasons: string[] }> {
    let attached = 0;
    let skipped = 0;
    const skipReasons: string[] = [];
    let tempAssetId = -301;

    const tryOne = async (
      image: { name: string; data: string },
      fieldType: 'AD_IMAGE' | 'LOGO',
      label: string,
    ) => {
      if (!image.data) {
        skipped += 1;
        skipReasons.push(`${label}「${image.name || '?'}」无数据`);
        return;
      }
      const id = tempAssetId;
      tempAssetId -= 1;
      try {
        await this.googleAds.mutate(
          customerId,
          buildAttachCampaignImagePayload({
            customerId,
            campaignResource,
            image,
            fieldType,
            tempAssetId: id,
          }),
          creds,
        );
        attached += 1;
      } catch (error) {
        skipped += 1;
        const reason = error instanceof Error ? error.message : '未知错误';
        skipReasons.push(`${label}「${(image.name || '?').slice(0, 40)}」: ${reason.slice(0, 160)}`);
      }
    };

    for (const image of images.slice(0, 20)) {
      await tryOne(image, 'AD_IMAGE', '图片');
    }
    for (const logo of logos.slice(0, 5)) {
      await tryOne(logo, 'LOGO', '商标');
    }
    return { attached, skipped, skipReasons };
  }

  private async mustJob(ownerUserId: number, id: string) {
    const job = await this.prisma.adJob.findFirst({
      where: { id, ownerUserId },
      include: { campaign: true },
    });
    if (!job) throw new NotFoundException('任务不存在');
    return job;
  }

  private async mustCampaign(ownerUserId: number, id: number) {
    const row = await this.prisma.adAutomationCampaign.findFirst({ where: { id, ownerUserId } });
    if (!row) throw new NotFoundException('广告系列不存在');
    return row;
  }

  /**
   * 旧草稿在国家表缺 HK/TW/MO 时地区常量为空。能对上就补上，避免发布被拦住。
   */
  private ensureGeoTarget(draft: AdDraft, countryCode: string): AdDraft {
    if ((draft.geoTargetId || '').trim()) return draft;
    const geoTargetId = geoTargetForCountry(countryCode);
    if (!geoTargetId) return draft;
    return { ...draft, geoTargetId };
  }

  private readDraft(value: Prisma.JsonValue | null): AdDraft {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException('草稿不存在');
    }
    const draft = value as unknown as AdDraft;
    return {
      ...draft,
      callouts: draft.callouts ?? [],
      structuredSnippets: draft.structuredSnippets ?? [],
      promotion: draft.promotion ?? '',
      negativeKeywords: draft.negativeKeywords ?? [],
    };
  }

  private campaignJson(row: {
    id: number;
    customerId: string;
    mccCustomerId: string;
    campaignName: string;
    merchantUrl: string;
    finalUrlSuffix: string;
    status: string;
    dailyBudgetMicros: bigint;
    bidding: string;
    cpcBidCeilingMicros: bigint;
    jobId?: string;
  }) {
    return {
      id: row.id,
      jobId: row.jobId,
      customerId: row.customerId,
      mccCustomerId: row.mccCustomerId,
      campaignName: row.campaignName,
      merchantUrl: row.merchantUrl,
      finalUrlSuffix: row.finalUrlSuffix,
      status: row.status,
      dailyBudgetMicros: row.dailyBudgetMicros.toString(),
      bidding: row.bidding,
      cpcBidCeilingMicros: row.cpcBidCeilingMicros.toString(),
    };
  }

  private async addEvent(jobId: string, status: string, step: string, message: string) {
    await this.prisma.adJobEvent.create({ data: { jobId, status, step, message } });
  }

  /**
   * 模型失败时把原因交给页面，避免只显示 Internal server error。
   */
  private async articleFromModel(
    ownerUserId: number,
    merchantName: string,
    merchantUrl: string,
    countryCode: string,
    languageCode: string,
  ) {
    try {
      const personaPrompt = await this.personas.activePrompt(ownerUserId, 'article');
      // 抓站失败仍可写文章，只是少品类约束；不阻断发布链路
      const siteContext = await crawlMerchantAdContext(merchantUrl).catch(() => ({
        pageLinks: [] as Array<{ url: string; label: string }>,
        pageTextHints: [] as string[],
        siteScan: 'failed' as const,
      }));
      const article = await writeArticle({
        merchantName,
        merchantUrl,
        countryCode,
        languageCode,
        personaPrompt,
        pageLinks: siteContext.pageLinks,
        pageTextHints: siteContext.pageTextHints,
      });
      await this.personas.markUsed(ownerUserId);
      return article;
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : '生成文章失败');
    }
  }

  /**
   * 校验发文表单，并按联盟账号拼出跟踪链接和文章正文。
   */
  private async prepareComposedArticle(ownerUserId: number, input: ArticleComposeInput) {
    const account = await this.prisma.channelAccount.findFirst({
      where: { id: input.channelAccountId, ownerUserId },
      include: { platform: true, site: true },
    });
    if (!account) throw new NotFoundException('联盟账号不存在');
    const merchantUrl = input.merchantUrl.trim();
    if (!/^https?:\/\//i.test(merchantUrl)) {
      throw new BadRequestException('商家网址需要以 http 或 https 开头');
    }
    const merchant = input.catalogMerchantId
      ? await this.prisma.catalogMerchant.findFirst({
          where: { id: input.catalogMerchantId, ownerUserId },
        })
      : null;
    if (input.catalogMerchantId && !merchant) throw new NotFoundException('商家不存在');
    if (merchant && merchant.blockReason !== 'none') throw new BadRequestException('这个商家不能发文');
    const name = (input.name || merchant?.name || '').trim();
    if (!name) throw new BadRequestException('请填写商家名称');
    const mid = (input.mid || merchant?.mid || '').trim();
    const countryCode = input.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) throw new BadRequestException('目标国家用两位代码，例如 US');
    const languageCode = input.languageCode.trim() || 'en';
    const overrideTrack = (input.trackUrl ?? '').trim();
    if (overrideTrack && !/^https?:\/\//i.test(overrideTrack)) {
      throw new BadRequestException('跟踪链接需要以 http 或 https 开头');
    }
    const trackUrl = overrideTrack
      || buildTrackUrl(account.platform.code, merchantUrl, account.trackLinkPrefix);
    const rawSample = modelGoConfig().enabled
      ? await this.articleFromModel(ownerUserId, name, merchantUrl, countryCode, languageCode)
      : buildSampleArticle({ merchantName: name, merchantUrl, trackUrl, languageCode });
    const sample = annotateAffiliateKeywords(rawSample, name);
    const imageUrls = (input.imageUrls ?? [])
      .map((url) => url.trim())
      .filter((url, index, all) => acceptedArticleImage(url) && all.indexOf(url) === index)
      .slice(0, 8);
    return { account, merchant, name, mid, countryCode, languageCode, trackUrl, merchantUrl, sample, imageUrls };
  }
}

function samePageUrl(left: string, right: string): boolean {
  const norm = (value: string) => {
    try {
      const url = new URL(value);
      url.hash = '';
      const path = url.pathname.replace(/\/+$/, '') || '/';
      return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search}`.toLowerCase();
    } catch {
      return value.trim().toLowerCase().replace(/\/+$/, '');
    }
  };
  return norm(left) === norm(right);
}

/**
 * 可用性。暂停、取消、关闭、验证未完成/失败为禁用；有启用系列为占用；其余为空闲。
 */
function accountAvailability(
  googleStatus: string,
  activeCampaignCount: number,
  saved: string,
  verificationStatus = 'UNKNOWN',
): 'disabled' | 'occupied' | 'idle' {
  if (
    saved === 'disabled' ||
    googleStatus === 'SUSPENDED' ||
    googleStatus === 'CANCELED' ||
    googleStatus === 'CLOSED' ||
    isVerificationBlocking(verificationStatus)
  ) {
    return 'disabled';
  }
  return activeCampaignCount > 0 ? 'occupied' : 'idle';
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 只保留数字，用来对齐带横杠和不带横杠的客户号。
 */
function digits(value: string): string {
  return value.replace(/\D/g, '');
}

/**
 * MCC 键。数据源还没有 Google 客户号时用 s + 数据源 id，长度不超过 16。
 */
function normalizeMccKey(value: string): string {
  const trimmed = value.trim();
  if (/^[A-Za-z][A-Za-z0-9]{0,15}$/.test(trimmed)) return trimmed;
  const numeric = digits(trimmed).slice(0, 16);
  if (!numeric) throw new BadRequestException('请选择 MCC');
  return numeric;
}

/** 已绑定的 Google 经理账号客户号（纯数字，至少 6 位），排除 s23 这类数据源占位。 */
function isGoogleMccId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /^[A-Za-z]/.test(trimmed)) return false;
  return /^\d{6,16}$/.test(digits(trimmed));
}

/**
 * 草稿补丁里去掉 undefined，避免把已有字段覆盖掉。
 */
function stripEmpty(patch: Partial<AdDraft>): Partial<AdDraft> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<AdDraft>;
}

interface ArticleComposeInput {
  channelAccountId: number;
  siteId?: number | null;
  catalogMerchantId?: number | null;
  name?: string;
  mid?: string;
  merchantUrl: string;
  countryCode: string;
  languageCode: string;
  imageUrls?: string[];
  /** 手动填写时覆盖自动拼出的跟踪链接。 */
  trackUrl?: string;
}

/**
 * 下拉里的商家名称，带上平台和 MID。
 */
function articleMerchantLabel(name: string, platformCode: string, mid: string): string {
  const platform = platformCode ? ` [${platformCode}]` : '';
  const id = mid ? ` (MID: ${mid})` : '';
  return `${name}${platform}${id}`;
}

export interface AdvertisedCampaignRow {
  campaignName: string;
  customerId: string;
  status: string;
  localId: number | null;
}

/**
 * 同一个商家下，系列名和客户号相同只留一条。本地系列补上可暂停的编号。
 */
function patchTranslationList_(
  translations: AdCopyTranslations | undefined,
  key: 'headlines' | 'descriptions' | 'callouts' | 'sitelinks',
  index: number,
  zh?: string,
): AdCopyTranslations | undefined {
  if (!zh?.trim()) return translations;
  const current = translations ?? {};
  const list = [...(current[key] ?? [])];
  while (list.length <= index) list.push('');
  list[index] = zh.trim();
  return { ...current, [key]: list };
}

function pushAdvertisedCampaign(bucket: Map<string, AdvertisedCampaignRow[]>, mid: string, row: AdvertisedCampaignRow) {
  const key = mid.trim();
  if (!key || !row.campaignName) return;
  const list = bucket.get(key) ?? [];
  const index = list.findIndex((item) => item.campaignName === row.campaignName && item.customerId === row.customerId);
  if (index >= 0) {
    if (row.localId != null) list[index] = { ...list[index], localId: row.localId, status: row.status };
    bucket.set(key, list);
    return;
  }
  list.push(row);
  bucket.set(key, list);
}

/**
 * 在投系列排在前面。
 */
function sortAdvertisedCampaigns(rows: AdvertisedCampaignRow[]): AdvertisedCampaignRow[] {
  const rank = (status: string) => (status === 'ENABLED' || status === 'WAITING_SUBMIT' || status === 'WAITING_ENABLE' ? 0 : 1);
  return [...rows].sort((a, b) => rank(a.status) - rank(b.status) || a.campaignName.localeCompare(b.campaignName));
}

/**
 * 系列名第三段是商家，第四段是国家。编号-联盟序号-商家-国家-日期-商家ID。
 */
function campaignMerchantParts(campaignName: string): { name: string; countryCode: string } {
  const parsed = parseCampaignName(campaignName);
  return {
    name: parsed.merchantName,
    countryCode: parsed.countryCode || 'US',
  };
}

/**
 * 联盟序号对不上账号时，这个平台如果只有一个账号就用它。
 */
function onlyAccountForAlias<T extends { platform: { code: string } }>(accounts: T[], alias: string): T | undefined {
  const code = platformCodeFromAlias(alias);
  if (!code) return undefined;
  const matched = accounts.filter((account) => account.platform.code === code);
  return matched.length === 1 ? matched[0] : undefined;
}

/**
 * 按网址生成一个可登记的 MID。
 */
function midFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').slice(0, 64) || 'merchant';
  } catch {
    return 'merchant';
  }
}

/**
 * 域名去掉协议和路径。www 保留，避免和已保存的域名对不上。
 */
function normalizeSiteDomain(domain: string): string {
  return (domain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

/**
 * 发布地址必须是 https。空字符串表示还没接接口。
 */
function normalizePublishUrl(value: string): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return '';
  if (!/^https:\/\/\S+$/i.test(trimmed)) {
    throw new BadRequestException('发布地址需要以 https:// 开头');
  }
  return trimmed;
}

/**
 * 从正文里截一段纯文本当摘要。
 */
function excerptFromHtml(html: string): string {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.slice(0, 180);
}

/**
 * 从文章公开地址取出 slug。内容站详情页用 ?slug=，也兼容路径最后一段。
 */
function slugFromArticleUrl(articleUrl: string): string {
  const raw = articleUrl.trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    const query = url.searchParams.get('slug')?.trim();
    if (query) return query;
    const parts = url.pathname.split('/').filter(Boolean);
    return decodeURIComponent(parts[parts.length - 1] ?? '');
  } catch {
    return '';
  }
}

/**
 * 内容站成功响应里的文章地址。商家网址不会被当成文章地址。
 */
function readPublishedUrl(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const record = data as { url?: unknown; articleUrl?: unknown; data?: { url?: unknown } };
  const raw = record.url ?? record.articleUrl ?? record.data?.url;
  const url = typeof raw === 'string' ? raw.trim() : '';
  if (!/^https?:\/\//i.test(url)) return '';
  return url;
}

/**
 * 规范化发给内容站的发布日期。
 */
function toPublishedAtPayload_(value?: Date | string): { iso: string; date: string } | null {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return {
    iso: date.toISOString(),
    date: date.toISOString().slice(0, 10),
  };
}

/**
 * 解析员工填写的发布日期。
 */
function parsePublishedAtInput_(raw: string): Date | null {
  const text = (raw ?? '').trim();
  if (!text) return null;
  // 仅日期时按本地正午，避免时区把日期拨到前一天
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const local = new Date(`${text}T12:00:00`);
    return Number.isNaN(local.getTime()) ? null : local;
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * 把内容站的错误收成一句能看的话，不带请求密钥。
 */
function publishErrorText(data: unknown): string {
  if (!data) return '';
  if (typeof data === 'string') {
    if (/<!DOCTYPE html|<html[\s>]/i.test(data)) {
      if (/Security Checkpoint|vercel/i.test(data)) {
        return 'Vercel 安全验证页（接口被防火墙/Bot 防护拦住了）';
      }
      return '返回了网页 HTML，不是发布接口（请核对发布地址是否为 /api/posts）';
    }
    return data.slice(0, 200);
  }
  if (typeof data === 'object' && data) {
    const record = data as { message?: unknown; error?: unknown };
    const message = record.message ?? record.error;
    if (typeof message === 'string') return message.slice(0, 200);
    if (Array.isArray(message)) return message.map((item) => String(item)).join('；').slice(0, 200);
  }
  return '';
}

/**
 * 发布失败时的对外文案。
 */
function formatPublishFailure_(detail: string): string {
  if (isTransientBlobConflict_(detail)) {
    return `内容站存储冲突（可再点一次发布）：${detail}`;
  }
  if (/安全验证|防火墙|Bot/i.test(detail)) {
    return `内容站接口被拦截：${detail}。请在 Vercel Firewall 对 /api/posts 放行，或关闭 Attack Challenge。`;
  }
  if (/网页 HTML|发布地址/i.test(detail)) {
    return `内容站发布地址不对：${detail}`;
  }
  return `内容站拒绝了这篇文章：${detail}`;
}

/** Vercel Blob 条件写冲突，重试往往能过 */
function isTransientBlobConflict_(detail: string) {
  return /etag\s*mismatch|precondition failed|412|conflict/i.test(detail);
}

function sleepMs_(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
