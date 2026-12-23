import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { UserRole } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import { ok } from '../common/api-response';
import { AuthUser, resolveOwnerUserId } from '../common/ownership.util';
import { AdDraft, AdKeyword, AdSitelink } from './ads-automation.util';
import { AdsAutomationService } from './ads-automation.service';
import { AiPersonaService, PersonaScope } from './ai-persona.service';
import {
  MerchantOpsImportMode,
  MerchantOpsListService,
  MerchantOpsListType,
} from './merchant-ops-list.service';

class CreatePersonaBody {
  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  summary?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  systemPrompt?: string;

  @IsOptional()
  @IsIn(['ads', 'article', 'both'])
  scope?: PersonaScope;

  @IsOptional()
  @IsBoolean()
  activate?: boolean;
}

class MerchantOpsListRowBody {
  @IsString()
  platformCode!: string;

  @IsString()
  mid!: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  countryCode?: string;

  @IsOptional()
  @IsString()
  merchantUrl?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsString()
  epc?: string;

  @IsOptional()
  @IsString()
  commissionRate?: string;

  @IsOptional()
  @IsString()
  avgOrderValue?: string;
}

class ImportMerchantOpsListBody {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MerchantOpsListRowBody)
  rows!: MerchantOpsListRowBody[];

  /** merge 合并；replace_platforms 只覆盖本次平台；replace_all 整表替换 */
  @IsOptional()
  @IsIn(['merge', 'replace_platforms', 'replace_all'])
  mode?: MerchantOpsImportMode;

  /** listType=node 时必填，如 black_friday */
  @IsOptional()
  @IsString()
  nodeKey?: string;
}

class KeywordBody implements AdKeyword {
  @IsString()
  text!: string;

  @IsIn(['BROAD', 'PHRASE', 'EXACT'])
  matchType!: 'BROAD' | 'PHRASE' | 'EXACT';
}

class SitelinkBody implements AdSitelink {
  @IsString()
  linkText!: string;

  @IsString()
  description1!: string;

  @IsString()
  description2!: string;

  @IsString()
  finalUrl!: string;

  @IsBoolean()
  verified!: boolean;

  @IsOptional()
  @IsString()
  verifyMessage?: string;

  @IsOptional()
  @IsNumber()
  verifyStatus?: number;

  @IsOptional()
  @IsBoolean()
  manuallyVerified?: boolean;
}

class DraftPatchBody implements Partial<AdDraft> {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  headlines?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  descriptions?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => KeywordBody)
  keywords?: AdKeyword[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => KeywordBody)
  negativeKeywords?: AdKeyword[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SitelinkBody)
  sitelinks?: AdSitelink[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  callouts?: string[];

  @IsOptional()
  @IsArray()
  structuredSnippets?: AdDraft['structuredSnippets'];

  @IsOptional()
  @IsString()
  promotion?: string;

  @IsOptional()
  promotionAsset?: AdDraft['promotionAsset'];

  @IsOptional()
  translations?: AdDraft['translations'];

  @IsOptional()
  @IsString()
  merchantUrl?: string;

  /** 可选；空字符串表示不提交商家名称资产 */
  @IsOptional()
  @IsString()
  businessName?: string;

  @IsOptional()
  @IsString()
  finalUrlSuffix?: string;

  @IsOptional()
  @IsIn(['MAXIMIZE_CLICKS', 'MANUAL_CPC'])
  bidding?: 'MAXIMIZE_CLICKS' | 'MANUAL_CPC';

  @IsOptional()
  @IsString()
  dailyBudgetUsd?: string;

  @IsOptional()
  @IsString()
  cpcBidCeilingUsd?: string;

  @IsOptional()
  @IsString()
  languageCode?: string;

  @IsOptional()
  @IsString()
  geoTargetId?: string;
}

class ArticlePublishBody {
  @Type(() => Number)
  @IsInt()
  channelAccountId!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  siteId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  catalogMerchantId?: number;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  mid?: string;

  @IsString()
  merchantUrl!: string;

  @IsString()
  countryCode!: string;

  @IsString()
  languageCode!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  imageUrls?: string[];

  /** 手动覆盖跟踪链接；不传则按联盟账号前缀自动拼。 */
  @IsOptional()
  @IsString()
  trackUrl?: string;
}

/**
 * 内容站、收款方式、商家、任务和本地系列。
 * 路由都是新的，不替换现有报表和渠道账号接口。
 */
@Controller()
@UseGuards(AuthGuard('jwt'))
export class AdsAutomationController {
  constructor(
    private readonly ads: AdsAutomationService,
    private readonly personas: AiPersonaService,
    private readonly merchantLists: MerchantOpsListService,
  ) {}

  /** 即将到来的促销节点（倒计时）+ 各节点名单数量。 */
  @Get('promo-nodes')
  async listPromoNodes(@CurrentUser() user: AuthUser) {
    return ok(await this.merchantLists.listPromoNodes(user.organizationId));
  }

  /** 某个节点的官方推荐名单。 */
  @Get('promo-nodes/:nodeKey/merchants')
  async listPromoNodeMerchants(
    @CurrentUser() user: AuthUser,
    @Param('nodeKey') nodeKey: string,
  ) {
    return ok(await this.merchantLists.list(user.organizationId, 'node', nodeKey));
  }

  /** 管理员导入某个节点的推荐名单。 */
  @Post('promo-nodes/:nodeKey/import')
  async importPromoNodeMerchants(
    @CurrentUser() user: AuthUser,
    @Param('nodeKey') nodeKey: string,
    @Body() body: ImportMerchantOpsListBody,
  ) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以上传名单');
    }
    const mode = body.mode ?? 'merge';
    const data = await this.merchantLists.importRows(
      user.organizationId,
      'node',
      body.rows ?? [],
      mode,
      nodeKey,
    );
    const tip =
      mode === 'merge'
        ? `已合并导入 ${data.imported} 条`
        : mode === 'replace_platforms'
          ? `已覆盖平台 ${data.platforms.join('、')}，共 ${data.imported} 条`
          : `已整表替换为 ${data.imported} 条`;
    return ok(data, tip);
  }

  /** 清空某个节点名单，或只清某个平台。 */
  @Delete('promo-nodes/:nodeKey')
  async clearPromoNodeMerchants(
    @CurrentUser() user: AuthUser,
    @Param('nodeKey') nodeKey: string,
    @Query('platformCode') platformCode?: string,
  ) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以清空名单');
    }
    return ok(
      await this.merchantLists.clear(user.organizationId, 'node', platformCode, nodeKey),
      platformCode ? `已清空平台 ${platformCode}` : '节点名单已清空',
    );
  }

  /** 违规/推荐运营名单。员工只读。listType=node 时需带 nodeKey。 */
  @Get('merchant-ops-lists/:listType')
  async listMerchantOps(
    @CurrentUser() user: AuthUser,
    @Param('listType') listType: MerchantOpsListType,
    @Query('nodeKey') nodeKey?: string,
  ) {
    return ok(await this.merchantLists.list(user.organizationId, listType, nodeKey ?? ''));
  }

  /** 管理员导入违规或推荐名单。默认合并，可多次按平台上传。 */
  @Post('merchant-ops-lists/:listType/import')
  async importMerchantOps(
    @CurrentUser() user: AuthUser,
    @Param('listType') listType: MerchantOpsListType,
    @Body() body: ImportMerchantOpsListBody,
  ) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以上传名单');
    }
    const mode = body.mode ?? 'merge';
    const data = await this.merchantLists.importRows(
      user.organizationId,
      listType,
      body.rows ?? [],
      mode,
      body.nodeKey ?? '',
    );
    const tip =
      mode === 'merge'
        ? `已合并导入 ${data.imported} 条`
        : mode === 'replace_platforms'
          ? `已覆盖平台 ${data.platforms.join('、')}，共 ${data.imported} 条`
          : `已整表替换为 ${data.imported} 条`;
    return ok(data, tip);
  }

  /** 兼容旧前端：整表替换。 */
  @Post('merchant-ops-lists/:listType/replace')
  async replaceMerchantOps(
    @CurrentUser() user: AuthUser,
    @Param('listType') listType: MerchantOpsListType,
    @Body() body: ImportMerchantOpsListBody,
  ) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以上传名单');
    }
    return ok(
      await this.merchantLists.importRows(
        user.organizationId,
        listType,
        body.rows ?? [],
        body.mode ?? 'replace_all',
        body.nodeKey ?? '',
      ),
      '名单已更新',
    );
  }

  /** 清空名单，或只清某个平台。 */
  @Delete('merchant-ops-lists/:listType')
  async clearMerchantOps(
    @CurrentUser() user: AuthUser,
    @Param('listType') listType: MerchantOpsListType,
    @Query('platformCode') platformCode?: string,
    @Query('nodeKey') nodeKey?: string,
  ) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以清空名单');
    }
    return ok(
      await this.merchantLists.clear(user.organizationId, listType, platformCode, nodeKey ?? ''),
      platformCode ? `已清空平台 ${platformCode}` : '名单已清空',
    );
  }

  /** 当前员工可见的 AI 人设库。 */
  @Get('ai-personas')
  async listPersonas(@CurrentUser() user: AuthUser) {
    return ok(await this.personas.listForUser(user.id));
  }

  /** 新建人设；默认创建后激活。提示词可空，空则继承 Adrian。 */
  @Post('ai-personas')
  async createPersona(@CurrentUser() user: AuthUser, @Body() body: CreatePersonaBody) {
    this.assertWriter(user);
    const activate = body.activate !== false;
    return ok(
      await this.personas.create(user.id, {
        name: body.name,
        summary: body.summary,
        tags: body.tags ?? [],
        systemPrompt: body.systemPrompt,
        scope: body.scope,
        activate,
      }),
      activate ? '人设已创建并激活' : '人设已创建',
    );
  }

  /** 激活人设，之后生成广告/文章会带上其提示词。 */
  @Post('ai-personas/:id/activate')
  async activatePersona(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    this.assertWriter(user);
    return ok(await this.personas.activate(user.id, id), '已激活');
  }

  /** 删除自己建的人设。 */
  @Delete('ai-personas/:id')
  async removePersona(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    this.assertWriter(user);
    return ok(await this.personas.remove(user.id, id), '人设已删除');
  }

  @Get('publish-sites')
  async listSites() {
    return ok(await this.ads.listSites());
  }

  @Post('publish-sites')
  async createSite(
    @CurrentUser() user: AuthUser,
    @Body() body: { name: string; domain: string; publishUrl?: string; token?: string },
  ) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以添加内容站');
    }
    return ok(
      await this.ads.createSite(user.id, body.name, body.domain, body.publishUrl, body.token),
      '内容站已添加',
    );
  }

  @Patch('publish-sites/:id')
  async updateSite(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { name?: string; domain?: string; publishUrl?: string; token?: string },
  ) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以修改内容站');
    }
    return ok(await this.ads.updateSite(id, body), '内容站已更新');
  }

  @Delete('publish-sites/:id')
  async deleteSite(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以删除内容站');
    }
    return ok(await this.ads.deleteSite(id), '内容站已删除');
  }

  @Get('payment-methods')
  async listPaymentMethods(@CurrentUser() user: AuthUser) {
    return ok(await this.ads.listPaymentMethods(user.id));
  }

  @Post('payment-methods')
  async createPaymentMethod(@CurrentUser() user: AuthUser, @Body() body: { name: string }) {
    this.assertWriter(user);
    return ok(await this.ads.createPaymentMethod(user.id, body.name), '收款方式已添加');
  }

  @Get('catalog-merchants')
  async listMerchants(@CurrentUser() user: AuthUser, @Query('userId') userId?: string) {
    const ownerUserId = resolveOwnerUserId(user, userId ? Number(userId) : undefined, 'read');
    return ok(await this.ads.listMerchants(ownerUserId));
  }

  /**
   * 已经投过广告的商家。管理员可以带 userId 查看某位员工。
   * logos=1 时再向联盟补商标，默认只读缓存，让列表先返回。
   */
  @Get('catalog-merchants/advertised')
  async listAdvertisedMerchants(
    @CurrentUser() user: AuthUser,
    @Query('userId') userId?: string,
    @Query('logos') logos?: string,
  ) {
    const ownerUserId = resolveOwnerUserId(user, userId ? Number(userId) : undefined, 'read');
    return ok(await this.ads.listAdvertisedMerchants(ownerUserId, logos === '1'));
  }

  /** 从联盟商家库翻页查找，结果里带商家网址。可按平台或联盟账号筛选。 */
  @Get('catalog-merchants/discover')
  async discoverMerchants(
    @CurrentUser() user: AuthUser,
    @Query('channelAccountId') channelAccountId?: string,
    @Query('platformCode') platformCode?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('userId') userId?: string,
  ) {
    const ownerUserId = resolveOwnerUserId(user, userId ? Number(userId) : undefined, 'read');
    return ok(
      await this.ads.discoverMerchants(ownerUserId, {
        channelAccountId: channelAccountId ? Number(channelAccountId) : undefined,
        platformCode: platformCode?.trim() || undefined,
        q,
        page: page ? Number(page) : 1,
        pageSize: pageSize ? Number(pageSize) : 20,
      }),
    );
  }

  @Delete('catalog-merchants/:id')
  async releaseMerchant(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    this.assertWriter(user);
    return ok(await this.ads.releaseMerchant(user.id, id), '已取消领取');
  }

  @Post('catalog-merchants')
  async createMerchant(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      channelAccountId: number;
      mid: string;
      name: string;
      merchantUrl: string;
      countryCode: string;
      blockReason?: string;
    },
  ) {
    this.assertWriter(user);
    return ok(await this.ads.createMerchant(user.id, body));
  }

  @Get('google-ads/setup')
  async googleAdsSetup(@CurrentUser() user: AuthUser) {
    return ok(await this.ads.googleAdsSetup(user.id));
  }

  @Post('google-ads/connections')
  async createConnection(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      mccCustomerId: string;
      loginCustomerId?: string;
      refreshToken?: string;
      useSharedApiProfile?: boolean;
      oauthClientId?: string;
      oauthClientSecret?: string;
      developerToken?: string;
    },
  ) {
    this.assertWriter(user);
    return ok(await this.ads.createConnection(user.id, body));
  }

  @Get('google-ads/shared-api-profile')
  async getSharedApiProfile(@CurrentUser() user: AuthUser) {
    return ok(await this.ads.getSharedApiProfile());
  }

  @Post('google-ads/shared-api-profile')
  async upsertSharedApiProfile(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      label?: string;
      oauthClientId: string;
      oauthClientSecret: string;
      developerToken: string;
      refreshToken: string;
    },
  ) {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('只有管理员可以配置公司级 Google Ads 凭据');
    }
    return ok(await this.ads.upsertSharedApiProfile(body), '已保存公司级 API 凭据');
  }

  @Delete('google-ads/connections/:mccCustomerId')
  async deleteConnection(
    @CurrentUser() user: AuthUser,
    @Param('mccCustomerId') mccCustomerId: string,
  ) {
    this.assertWriter(user);
    return ok(await this.ads.deleteConnection(user.id, mccCustomerId), '已删除 MCC 连接');
  }

  @Post('google-ads/verification-flags')
  async markVerificationFlags(
    @CurrentUser() user: AuthUser,
    @Body() body: { customerIds: string[]; status: 'PENDING_USER_ACTION' | 'CLEAR' },
  ) {
    this.assertWriter(user);
    const result = await this.ads.markVerificationStatus(user.id, body);
    return ok(
      result,
      body.status === 'CLEAR' ? `已清除 ${result.updated} 个 CID 的验证标记` : `已标记 ${result.updated} 个 CID 为待验证`,
    );
  }

  @Post('google-ads/sync')
  async syncGoogleAds(
    @CurrentUser() user: AuthUser,
    @Body() body: { mccCustomerId?: string } = {},
  ) {
    this.assertWriter(user);
    const result = await this.ads.syncGoogleAds(user.id, body.mccCustomerId);
    const failHint = result.failed.length
      ? `；${result.failed.length} 个 MCC 失败：${result.failed.map((item) => item.mccCustomerId).join('、')}`
      : '';
    return ok(result, `已同步 ${result.connections.length} 个 MCC${failHint}`);
  }

  /**
   * 子账号列表。配好 Google Ads 后返回 MCC 当前子账号；否则仍读日报。
   */
  @Get('google-ads/accounts')
  async listAccountBoard(@CurrentUser() user: AuthUser) {
    return ok(await this.ads.listAccountBoard(user.id));
  }

  @Get('articles')
  async listArticles(@CurrentUser() user: AuthUser) {
    return ok(await this.ads.listArticles(user.id));
  }

  @Get('article-publish/merchants')
  async searchArticleMerchants(@CurrentUser() user: AuthUser, @Query('q') q?: string) {
    return ok(await this.ads.searchArticleMerchants(user.id, q ?? ''));
  }

  @Get('article-publish/images')
  async crawlArticleImages(@CurrentUser() user: AuthUser, @Query('merchantUrl') merchantUrl?: string) {
    this.assertWriter(user);
    return ok(await this.ads.crawlArticleImages(merchantUrl ?? ''));
  }

  @Get('article-publish/image-proxy')
  @Header('Cache-Control', 'private, max-age=300')
  async proxyArticleImage(
    @CurrentUser() user: AuthUser,
    @Query('url') url: string | undefined,
    @Res() res: Response,
  ) {
    this.assertWriter(user);
    const file = await this.ads.proxyArticleImage(url ?? '');
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(file.buffer);
  }

  @Get('article-publish/merchant-profile')
  async lookupArticleMerchant(
    @CurrentUser() user: AuthUser,
    @Query('channelAccountId') channelAccountId?: string,
    @Query('mid') mid?: string,
  ) {
    return ok(
      await this.ads.lookupArticleMerchant(user.id, Number(channelAccountId) || 0, mid ?? ''),
    );
  }

  @Post('article-publish/preview')
  async previewComposedArticle(@CurrentUser() user: AuthUser, @Body() body: ArticlePublishBody) {
    this.assertWriter(user);
    return ok(await this.ads.previewComposedArticle(user.id, body));
  }

  @Post('article-publish/publish')
  async publishComposedArticle(@CurrentUser() user: AuthUser, @Body() body: ArticlePublishBody) {
    this.assertWriter(user);
    return ok(await this.ads.publishComposedArticle(user.id, body), '文章已保存');
  }

  @Post('articles/:id/publish')
  async publishArticle(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    this.assertWriter(user);
    return ok(await this.ads.publishArticle(user.id, id), '已提交到内容站');
  }

  @Patch('articles/:id')
  async updateArticle(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { publishedAt?: string },
  ) {
    this.assertWriter(user);
    if (!body?.publishedAt) {
      throw new BadRequestException('请填写发布日期');
    }
    const row = await this.ads.updateArticlePublishedAt(user.id, id, body.publishedAt);
    return ok(
      row,
      row.siteSynced ? '发布日期已更新并同步到内容站' : '发布日期已更新',
    );
  }

  @Delete('articles/:id')
  async deleteArticle(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    this.assertWriter(user);
    return ok(await this.ads.deleteArticle(user.id, id), '文章已删除');
  }

  @Get('google-ads/customers')
  async listCustomers(@CurrentUser() user: AuthUser, @Query('mccCustomerId') mccCustomerId: string) {
    return ok(await this.ads.listCustomers(user.id, mccCustomerId));
  }

  @Post('google-ads/customers')
  async createCustomer(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      mccCustomerId: string;
      customerId: string;
      googleStatus?: string;
      availability?: string;
      currencyCode?: string;
      timeZone?: string;
      activeCampaignCount?: number;
    },
  ) {
    this.assertWriter(user);
    return ok(await this.ads.createCustomer(user.id, body));
  }

  @Get('ad-jobs')
  async listJobs(@CurrentUser() user: AuthUser) {
    return ok(await this.ads.listJobs(user.id));
  }

  @Post('ad-jobs')
  async claim(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      catalogMerchantId: number;
      mccCustomerId: string;
      targetCountry: string;
      languageCode?: string;
      bidding?: 'MAXIMIZE_CLICKS' | 'MANUAL_CPC';
      dailyBudgetUsd?: string;
      cpcBidCeilingUsd?: string;
    },
  ) {
    this.assertWriter(user);
    return ok(await this.ads.claim(user.id, body), '已开始生成');
  }

  @Get('ad-jobs/:id')
  async getJob(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return ok(await this.ads.getJob(user.id, id));
  }

  @Patch('ad-jobs/:id/draft')
  async patchDraft(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: DraftPatchBody,
  ) {
    this.assertWriter(user);
    return ok(await this.ads.patchDraft(user.id, id, body));
  }

  /** 审核页单条重写：标题 / 描述 / 宣传信息 / 站内链接。 */
  @Post('ad-jobs/:id/regenerate-field')
  async regenerateField(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { kind?: 'headline' | 'description' | 'callout' | 'sitelink'; index?: number },
  ) {
    this.assertWriter(user);
    const kind = body.kind;
    if (kind !== 'headline' && kind !== 'description' && kind !== 'callout' && kind !== 'sitelink') {
      throw new BadRequestException('请指定要重写的字段');
    }
    return ok(
      await this.ads.regenerateField(user.id, id, {
        kind,
        index: Number(body.index),
      }),
      '已重新生成',
    );
  }

  @Post('ad-jobs/:id/keywords/semrush')
  async importSemrushKeywords(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { limit?: number },
  ) {
    this.assertWriter(user);
    return ok(await this.ads.importSemrushKeywords(user.id, id, body.limit ?? 30), '已导入 Semrush 关键词');
  }

  /** 探测站内链接落地页是否真的能打开（服务端 HTTP 请求）。 */
  @Post('ad-jobs/sitelinks/verify')
  async verifySitelinks(
    @CurrentUser() user: AuthUser,
    @Body() body: { urls?: string[] },
  ) {
    this.assertWriter(user);
    return ok(await this.ads.verifySitelinkUrls(body.urls ?? []));
  }

  @Post('ad-jobs/:id/publish')
  async publish(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { customerId?: string; campaignName?: string; mccCustomerId?: string },
  ) {
    this.assertWriter(user);
    return ok(
      await this.ads.publish(user.id, id, body.customerId, body.campaignName, body.mccCustomerId),
      '已写入待提交队列',
    );
  }

  @Get('ad-campaigns')
  async listCampaigns(@CurrentUser() user: AuthUser) {
    return ok(await this.ads.listCampaigns(user.id));
  }

  /**
   * 数据采集页改状态/预算：只打 Google Ads，不改日报表数据。
   * 管理员可带 userId 代操作员工 MCC。
   */
  @Patch('ad-campaigns/live')
  async manageLiveCampaign(
    @CurrentUser() user: AuthUser,
    @Query('userId') userId: string | undefined,
    @Body() body: {
      customerId: string;
      campaignId: string;
      status?: 'ENABLED' | 'PAUSED';
      dailyBudgetUsd?: string;
    },
  ) {
    this.assertWriter(user);
    const ownerUserId = resolveOwnerUserId(user, userId ? Number(userId) : undefined, 'write');
    return ok(
      await this.ads.manageLiveCampaign(ownerUserId, body),
      body.status ? '系列状态已更新' : '日预算已更新',
    );
  }

  @Patch('ad-campaigns/:id/status')
  async updateStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { status: 'ENABLED' | 'PAUSED' },
  ) {
    this.assertWriter(user);
    return ok(await this.ads.updateStatus(user.id, id, body.status));
  }

  @Patch('ad-campaigns/:id/budget')
  async updateBudget(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { dailyBudgetUsd: string },
  ) {
    this.assertWriter(user);
    return ok(await this.ads.updateBudget(user.id, id, body.dailyBudgetUsd));
  }

  /**
   * 只读账号不能写入。
   */
  private assertWriter(user: AuthUser) {
    if (user.role === UserRole.VIEWER) {
      throw new ForbiddenException('只读账号无法修改');
    }
  }
}
