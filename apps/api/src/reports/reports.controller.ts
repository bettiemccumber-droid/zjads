import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { UserRole } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';
import { ok } from '../common/api-response';
import { CurrentUser } from '../auth/current-user.decorator';
import {
  buildDecisionMarkdown,
  buildOperationHeadline,
  enrichCampaignInsightWithAi,
} from '../common/campaign-insight-ai';
import {
  analyzeCampaignInsight,
  type CampaignInsightDayInput,
  type InsightProfile,
} from '../common/campaign-insight.util';
import { AuthUser } from '../common/ownership.util';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ReportsService } from './reports.service';
import { SettlementActualCommissionService } from './settlement-actual-commission.service';
import { SettlementAdSpendService } from './settlement-ad-spend.service';
import { SettlementMonthlyReportService } from './settlement-monthly-report.service';
import { SettlementPayoutInfoService } from './settlement-payout-info.service';
import { SettlementReceivableCommissionService } from './settlement-receivable-commission.service';
import { SettlementLinkbuxPaymentsSyncService } from './settlement-linkbux-payments-sync.service';
import { SettlementLinkhaitaoPaymentsSyncService } from './settlement-linkhaitao-payments-sync.service';
import { SettlementPartnermaticPaymentsSyncService } from './settlement-partnermatic-payments-sync.service';
import { SettlementUltrainfluencePaymentsSyncService } from './settlement-ultrainfluence-payments-sync.service';
import { SettlementFamestaPaymentsSyncService } from './settlement-famesta-payments-sync.service';
import { SettlementCollabglowPaymentsSyncService } from './settlement-collabglow-payments-sync.service';
import { SettlementBrandsparkhubPaymentsSyncService } from './settlement-brandsparkhub-payments-sync.service';
import { SettlementAllPaymentsSyncService } from './settlement-all-payments-sync.service';
import { SettlementGoogleAdsSpendSyncService } from './settlement-google-ads-spend-sync.service';
import { SettlementAccountSyncService } from './settlement-account-sync.service';
import { SettlementRewardooPaymentsSyncService } from './settlement-rewardoo-payments-sync.service';
import { CommissionPayoutService } from './commission-payout.service';

class DateRangeQuery {
  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;

  @IsOptional()
  userId?: string;
}

class PlatformDailyQuery extends DateRangeQuery {
  @IsString()
  platformCode!: string;
}

class CampaignSummaryQuery extends DateRangeQuery {
  /** all | active | paused */
  @IsOptional()
  @IsIn(['all', 'active', 'paused'])
  statusMode?: string;

  /** @deprecated 请用 statusMode */
  @IsOptional()
  @IsIn(['true', 'false', '1', '0'])
  enabledOnly?: string;

  /** @deprecated 请用 statusMode */
  @IsOptional()
  @IsIn(['true', 'false', '1', '0'])
  hideIdlePaused?: string;
}

class SettlementMonthlyQuery {
  @IsOptional()
  @IsIn(['1', 'true', '0', 'false'])
  syncPayments?: string;

  @IsOptional()
  month?: string;

  @IsOptional()
  userId?: string;

  /** 为 1/true 时强制刷新 USD/CNY 实时汇率 */
  @IsOptional()
  @IsIn(['true', 'false', '1', '0'])
  refreshFx?: string;
}

class SettlementYearlyQuery {
  @IsOptional()
  year?: string;

  @IsOptional()
  userId?: string;

  @IsOptional()
  @IsIn(['true', 'false', '1', '0'])
  refreshFx?: string;
}

class SaveCommissionPayoutLoginDto {
  @IsNumber()
  channelAccountId!: number;

  @IsString()
  username!: string;

  /** 留空表示不改已保存的密码 */
  @IsOptional()
  @IsString()
  password?: string;

  @IsOptional()
  @IsString()
  userId?: string;
}

class SyncCommissionPayoutDto {
  /** LinkHaitao 这一次的验证码。其他平台忽略。 */
  @IsOptional()
  @IsString()
  captchaCode?: string;
}

/** 单系列多维分析：只读计算，不写库、不改报表汇总 */
class CampaignInsightDayDto {
  @IsString()
  date!: string;

  @IsNumber()
  impressions!: number;

  @IsNumber()
  clicks!: number;

  @IsNumber()
  cost!: number;

  @IsNumber()
  orderCount!: number;

  @IsNumber()
  commission!: number;

  @IsOptional()
  @IsNumber()
  dailyBudget?: number;

  @IsOptional()
  @IsNumber()
  searchBudgetLostIs?: number;

  @IsOptional()
  @IsNumber()
  searchRankLostIs?: number;

  @IsOptional()
  @IsNumber()
  avgCpc?: number;

  @IsOptional()
  @IsNumber()
  maxCpc?: number;
}

class CampaignInsightDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CampaignInsightDayDto)
  days!: CampaignInsightDayDto[];

  @IsOptional()
  @IsIn(['balanced', 'aggressive', 'conservative'])
  profile?: InsightProfile;

  @IsOptional()
  @IsNumber()
  fallbackBudget?: number;

  @IsOptional()
  @IsNumber()
  targetRoas?: number;

  /** 默认 true：用 GemAI 润色短决策；无密钥时自动回退规则模板 */
  @IsOptional()
  @IsBoolean()
  useAi?: boolean;
}

class CommissionPayoutQuery {
  @IsOptional()
  @IsString()
  platform?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}$/)
  month?: string;

  @IsOptional()
  userId?: string;
}

function parseRefreshFx(raw?: string): boolean {
  return raw === 'true' || raw === '1';
}

class SaveSettlementActualCommissionDto {
  @Matches(/^\d{4}-\d{2}$/)
  month!: string;

  @IsOptional()
  @IsString()
  userId?: string;

  /** true=重新打联盟 Payment API；默认 false=直接取「佣金打款」缓存 */
  @IsOptional()
  live?: boolean;

  /** @deprecated 使用 halfValues */
  @IsOptional()
  @IsObject()
  values?: Record<string, number>;

  @IsOptional()
  @IsObject()
  halfValues?: Record<string, { usdH1: number; usdH2: number }>;
}

class SettlementAdSpendLineDto {
  @IsNumber()
  adSourceId!: number;

  @IsNumber()
  adjustmentUsd!: number;

  @IsNumber()
  spendUsd!: number;
}

class SaveSettlementAdSpendDto {
  @Matches(/^\d{4}-\d{2}$/)
  month!: string;

  @IsOptional()
  @IsString()
  userId?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SettlementAdSpendLineDto)
  lines!: SettlementAdSpendLineDto[];

  @IsNumber()
  rebateAdSpendUsd!: number;
}

class SettlementPayoutLineDto {
  @IsNumber()
  channelAccountId!: number;

  @IsString()
  payeeName!: string;

  @IsString()
  bankAccount!: string;
}

class SaveSettlementPayoutInfoDto {
  @IsOptional()
  @IsString()
  userId?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SettlementPayoutLineDto)
  lines!: SettlementPayoutLineDto[];
}

@Controller('reports')
@UseGuards(AuthGuard('jwt'))
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly settlementMonthlyReport: SettlementMonthlyReportService,
    private readonly settlementActualCommission: SettlementActualCommissionService,
    private readonly settlementAdSpend: SettlementAdSpendService,
    private readonly settlementPayoutInfo: SettlementPayoutInfoService,
    private readonly settlementReceivableCommission: SettlementReceivableCommissionService,
    private readonly settlementRewardooPaymentsSync: SettlementRewardooPaymentsSyncService,
    private readonly settlementLinkbuxPaymentsSync: SettlementLinkbuxPaymentsSyncService,
    private readonly settlementLinkhaitaoPaymentsSync: SettlementLinkhaitaoPaymentsSyncService,
    private readonly settlementPartnermaticPaymentsSync: SettlementPartnermaticPaymentsSyncService,
    private readonly settlementUltrainfluencePaymentsSync: SettlementUltrainfluencePaymentsSyncService,
    private readonly settlementFamestaPaymentsSync: SettlementFamestaPaymentsSyncService,
    private readonly settlementCollabglowPaymentsSync: SettlementCollabglowPaymentsSyncService,
    private readonly settlementBrandsparkhubPaymentsSync: SettlementBrandsparkhubPaymentsSyncService,
    private readonly settlementAllPaymentsSync: SettlementAllPaymentsSyncService,
    private readonly settlementGoogleAdsSpendSync: SettlementGoogleAdsSpendSyncService,
    private readonly settlementAccountSync: SettlementAccountSyncService,
    private readonly commissionPayout: CommissionPayoutService,
  ) {}

  /**
   * 佣金打款情况（读全量缓存，快）。month 可选，按 Paid Date 筛选。
   * 当前：linkbux / rewardoo / linkhaitao / partnermatic / ultrainfluence /
   * famesta / collabglow / brandsparkhub。
   */
  @Get('commission-payout')
  async commissionPayoutOverview(
    @CurrentUser() user: AuthUser,
    @Query() q: CommissionPayoutQuery,
  ) {
    const month = q.month?.trim() || undefined;
    const platform = q.platform?.trim() || 'linkbux';
    const queryUserId = q.userId ? parseInt(q.userId, 10) : undefined;
    return ok(await this.commissionPayout.overview(user, platform, month, queryUserId));
  }

  /**
   * 同步联盟全量打款写入本地缓存（慢）。完成后下次 GET 直接读库。
   */
  @Post('commission-payout/sync')
  async commissionPayoutSync(
    @CurrentUser() user: AuthUser,
    @Query() q: CommissionPayoutQuery,
    @Body() body?: SyncCommissionPayoutDto,
  ) {
    const month = q.month?.trim() || undefined;
    const platform = q.platform?.trim() || 'linkbux';
    const queryUserId = q.userId ? parseInt(q.userId, 10) : undefined;
    return ok(
      await this.commissionPayout.sync(user, platform, month, queryUserId, body?.captchaCode),
    );
  }

  /**
   * LinkHaitao 登录用的这一次验证码图片。不保存会话。
   */
  @Get('commission-payout/linkhaitao-captcha')
  async linkhaitaoCaptcha() {
    return ok(await this.commissionPayout.linkhaitaoCaptchaImage());
  }

  /**
   * 全平台依次同步打款缓存（更慢）。query.platform 用于返回当前选中平台概览。
   */
  /**
   * 保存该渠道账号的联盟后台登录，只给佣金打款使用。
   */
  @Put('commission-payout/login')
  async saveCommissionPayoutLogin(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveCommissionPayoutLoginDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    return ok(
      await this.commissionPayout.savePayoutLogin(
        user,
        body.channelAccountId,
        body.username,
        body.password,
        queryUserId,
      ),
    );
  }

  /**
   * 删除一套已保存的联盟后台登录。
   */
  @Delete('commission-payout/login/:id')
  async deleteCommissionPayoutLogin(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('userId') userId?: string,
  ) {
    const queryUserId = userId ? parseInt(userId, 10) : undefined;
    return ok(await this.commissionPayout.deletePayoutLogin(user, parseInt(id, 10), queryUserId));
  }

  @Post('commission-payout/sync-all')
  async commissionPayoutSyncAll(
    @CurrentUser() user: AuthUser,
    @Query() q: CommissionPayoutQuery,
  ) {
    const month = q.month?.trim() || undefined;
    const platform = q.platform?.trim() || 'linkbux';
    const queryUserId = q.userId ? parseInt(q.userId, 10) : undefined;
    return ok(await this.commissionPayout.syncAll(user, platform, month, queryUserId));
  }

  @Get('merchant-summary')
  async merchantSummary(@CurrentUser() user: AuthUser, @Query() q: DateRangeQuery) {
    return ok(
      await this.reports.merchantSummary(user, {
        startDate: q.startDate,
        endDate: q.endDate,
        userId: q.userId ? parseInt(q.userId, 10) : undefined,
      }),
    );
  }

  @Get('campaign-summary')
  async campaignSummary(@CurrentUser() user: AuthUser, @Query() q: CampaignSummaryQuery) {
    return ok(
      await this.reports.campaignSummary(user, this.parseCampaignQuery(q)),
    );
  }

  @Get('campaign-daily')
  async campaignDaily(@CurrentUser() user: AuthUser, @Query() q: CampaignSummaryQuery) {
    return ok(await this.reports.campaignDaily(user, this.parseCampaignQuery(q)));
  }

  /**
   * 单系列多维分析（暂停/加预算/减预算/优化）。
   * 规则引擎算结论；可选 GemAI 写成短决策文案。不写业务库、不改汇总字段。
   */
  @Post('campaign-insight')
  async campaignInsight(@Body() body: CampaignInsightDto) {
    const days = (body.days ?? []) as CampaignInsightDayInput[];
    const thresholds =
      body.targetRoas != null && Number.isFinite(body.targetRoas)
        ? { targetRoas: body.targetRoas, increaseRoas: body.targetRoas }
        : undefined;
    const base = analyzeCampaignInsight(days, {
      profile: body.profile ?? 'balanced',
      fallbackBudget: body.fallbackBudget,
      thresholds,
    });
    if (body.useAi === false) {
      return ok({
        ...base,
        operationHeadline: buildOperationHeadline(base),
        decisionMarkdown: buildDecisionMarkdown(base),
        aiUsed: false,
        analyzedAt: new Date().toISOString(),
      });
    }
    return ok(await enrichCampaignInsightWithAi(base));
  }

  @Get('platform-daily')
  async platformDaily(@CurrentUser() user: AuthUser, @Query() q: PlatformDailyQuery) {
    return ok(
      await this.reports.platformDaily(user, {
        platformCode: q.platformCode,
        startDate: q.startDate,
        endDate: q.endDate,
        userId: q.userId ? parseInt(q.userId, 10) : undefined,
      }),
    );
  }

  @Get('ad-spend-coverage')
  async adSpendCoverage(@CurrentUser() user: AuthUser, @Query() q: DateRangeQuery) {
    return ok(
      await this.reports.adSpendCoverage(user, {
        startDate: q.startDate,
        endDate: q.endDate,
        userId: q.userId ? parseInt(q.userId, 10) : undefined,
      }),
    );
  }

  private parseCampaignQuery(q: CampaignSummaryQuery): {
    startDate: string;
    endDate: string;
    userId?: number;
    statusMode?: 'all' | 'active' | 'paused';
    enabledOnly: boolean;
    hideIdlePaused: boolean;
  } {
    const statusMode: 'all' | 'active' | 'paused' | undefined =
      q.statusMode === 'all' || q.statusMode === 'active' || q.statusMode === 'paused'
        ? q.statusMode
        : undefined;
    const enabledOnly = q.enabledOnly === 'true' || q.enabledOnly === '1';
    const hideIdlePaused =
      q.hideIdlePaused === undefined || q.hideIdlePaused === 'true' || q.hideIdlePaused === '1';
    return {
      startDate: q.startDate,
      endDate: q.endDate,
      userId: q.userId ? parseInt(q.userId, 10) : undefined,
      statusMode,
      enabledOnly,
      hideIdlePaused,
    };
  }

  /** 月度结算报表（MVP：广告费 MCC + 联盟序号佣金矩阵） */
  @Get('settlement-monthly')
  async settlementMonthly(@CurrentUser() user: AuthUser, @Query() q: SettlementMonthlyQuery) {
    const month =
      q.month?.trim() ||
      new Date().toISOString().slice(0, 7);
    const queryUserId = q.userId ? parseInt(q.userId, 10) : undefined;
    /** 打款同步请用 POST settlement-monthly/sync-all-payments，避免 GET 网关超时 */
    return ok(
      await this.settlementMonthlyReport.build(
        user,
        month,
        queryUserId,
        parseRefreshFx(q.refreshFx),
      ),
    );
  }

  /** 写入结算应收/实收：默认取「佣金打款」缓存；body.live=true 才再打联盟 */
  @Post('settlement-monthly/sync-all-payments')
  async syncSettlementAllPayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const live = body.live === true;
    const result = await this.settlementAllPaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
      { live },
    );
    return ok(
      result,
      live ? '已从联盟 Payment API 刷新应收/实收' : '已从佣金打款缓存填入应收/实收',
    );
  }

  /** 从 Google Ads API 同步本月广告费；无权限 MCC 沿用 Sheet，不整批失败 */
  @Post('settlement-monthly/sync-google-ads-spend')
  async syncSettlementGoogleAdsSpend(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementGoogleAdsSpendSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    const msg =
      result.noPermissionCount > 0 || result.failedCount > 0
        ? `广告费同步完成：API ${result.syncedCount}，无权限沿用 Sheet ${result.noPermissionCount}，失败 ${result.failedCount}`
        : 'Google 广告费已同步';
    return ok(result, msg);
  }

  /** 一键核算：单员工拉 Google 广告费 + 应收/实收；全公司跳过广告费 API，只填应收/实收 */
  @Post('settlement-monthly/sync-account')
  async syncSettlementAccount(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementAccountSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(
      result,
      result.skippedGoogleAdsApi
        ? '全员核算完成（未拉 Google 广告费，沿用库内；已填应收/实收）'
        : '结算核算同步完成',
    );
  }

  /** 从 LinkBux Payment Details API 同步 LB 列应收/实收 */
  @Post('settlement-monthly/sync-linkbux-payments')
  async syncSettlementLinkbuxPayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementLinkbuxPaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(result);
  }

  /** 从 CollabGlow Payment Detail API 同步 CG 列应收/实收 */
  @Post('settlement-monthly/sync-collabglow-payments')
  async syncSettlementCollabglowPayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementCollabglowPaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(result);
  }

  /** 从 Famesta Payment Detail API 同步 FS 列应收/实收 */
  @Post('settlement-monthly/sync-famesta-payments')
  async syncSettlementFamestaPayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementFamestaPaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(result);
  }

  /** 从 Brandsparkhub Payment API 同步 Brandsparkhub 列应收/实收 */
  @Post('settlement-monthly/sync-brandsparkhub-payments')
  async syncSettlementBrandsparkhubPayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementBrandsparkhubPaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(result);
  }

  /** 从 UltraInfluence Payment Detail API 同步 UI 列应收/实收 */
  @Post('settlement-monthly/sync-ultrainfluence-payments')
  async syncSettlementUltrainfluencePayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementUltrainfluencePaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(result);
  }

  /** 从 Partnermatic Payment Detail API 同步 PM 列应收/实收 */
  @Post('settlement-monthly/sync-partnermatic-payments')
  async syncSettlementPartnermaticPayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementPartnermaticPaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(result);
  }

  /** 从 LinkHaitao Payment Detail API (V2) 同步 LH 列应收/实收 */
  @Post('settlement-monthly/sync-linkhaitao-payments')
  async syncSettlementLinkhaitaoPayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementLinkhaitaoPaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(result);
  }

  /** 从 Rewardoo Payments API 同步 RW 列应收/实收 */
  @Post('settlement-monthly/sync-rewardoo-payments')
  async syncSettlementRewardooPayments(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const result = await this.settlementRewardooPaymentsSync.syncForMonth(
      user,
      body.month,
      queryUserId,
    );
    return ok(result);
  }

  /** 保存月度应收佣金（各平台后台口径，按渠道账号列） */
  @Put('settlement-monthly/receivable-commission')
  async saveSettlementReceivableCommission(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    if (!body.halfValues || Object.keys(body.halfValues).length === 0) {
      return ok({ halfValues: {} });
    }
    const halfValues = await this.settlementReceivableCommission.saveHalves(
      user,
      body.month,
      body.halfValues,
      queryUserId,
    );
    return ok({ halfValues });
  }

  /** 保存月度实收佣金（按报表 scope + 联盟序号列） */
  @Put('settlement-monthly/actual-commission')
  async saveSettlementActualCommission(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementActualCommissionDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    if (body.halfValues && Object.keys(body.halfValues).length > 0) {
      const halfValues = await this.settlementActualCommission.saveHalves(
        user,
        body.month,
        body.halfValues,
        queryUserId,
      );
      return ok({ halfValues });
    }
    const values = await this.settlementActualCommission.save(
      user,
      body.month,
      body.values ?? {},
      queryUserId,
    );
    return ok({ values });
  }

  /** 保存月度广告费（补充 / 可改 / 应返） */
  @Put('settlement-monthly/ad-spend')
  async saveSettlementAdSpend(@CurrentUser() user: AuthUser, @Body() body: SaveSettlementAdSpendDto) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    const saved = await this.settlementAdSpend.save(
      user,
      body.month,
      body.lines,
      body.rebateAdSpendUsd,
      queryUserId,
    );
    return ok(saved);
  }

  /** 保存结算收款人 / 卡号（写入各渠道账号） */
  @Put('settlement-monthly/payout-info')
  async saveSettlementPayoutInfo(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveSettlementPayoutInfoDto,
  ) {
    const queryUserId = body.userId ? parseInt(body.userId, 10) : undefined;
    await this.settlementPayoutInfo.saveLines(user, body.lines, queryUserId);
    return ok({ saved: true });
  }

  /** 年度结算报表（12 个月趋势 + 整年 MCC / 佣金矩阵） */
  @Get('settlement-yearly')
  async settlementYearly(@CurrentUser() user: AuthUser, @Query() q: SettlementYearlyQuery) {
    const year =
      q.year?.trim() ||
      String(new Date().getUTCFullYear());
    return ok(
      await this.settlementMonthlyReport.buildYearly(
        user,
        year,
        q.userId ? parseInt(q.userId, 10) : undefined,
        parseRefreshFx(q.refreshFx),
      ),
    );
  }

  @Get('company-dashboard')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  async companyDashboard(@Query() q: DateRangeQuery) {
    return ok(
      await this.reports.companyDashboard({
        startDate: q.startDate,
        endDate: q.endDate,
      }),
    );
  }
}
