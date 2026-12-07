import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

function roundRate(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

export interface UsdCnyRateQuote {
  rate: number;
  /** 展示用说明（中文） */
  rateNote: string;
  /** 是否来自外部实时接口（false 表示公司结算汇率或兜底） */
  isLive: boolean;
  source: string;
  /** ISO 8601 */
  fetchedAt: string;
}

interface CacheEntry {
  quote: UsdCnyRateQuote;
  expiresAt: number;
}

/**
 * 结算报表 USD→CNY 汇率。
 * 若配置了 SETTLEMENT_USD_CNY_RATE，优先用公司结算汇率（结汇常用固定价）；
 * 未配置时再拉公开中间价；外部接口失败时用 6.7 兜底。
 */
@Injectable()
export class SettlementUsdCnyRateService {
  private readonly logger = new Logger(SettlementUsdCnyRateService.name);
  private cache: CacheEntry | null = null;

  /**
   * 获取当前 USD/CNY 汇率（带进程内短缓存，避免报表每次请求都打外部 API）
   * @param forceRefresh 为 true 时跳过缓存并重新拉取
   */
  async getQuote(forceRefresh = false): Promise<UsdCnyRateQuote> {
    const ttlMs = this.resolveCacheTtlMs();
    const now = Date.now();
    if (!forceRefresh && this.cache && this.cache.expiresAt > now) {
      return this.cache.quote;
    }

    const fetchedAt = new Date();
    const configured = this.resolveConfiguredSettlementRate();
    const quote = configured
      ? this.buildConfiguredQuote(configured, fetchedAt)
      : ((await this.fetchLiveRate(fetchedAt)) ?? this.buildFallbackQuote(fetchedAt));

    this.cache = {
      quote,
      expiresAt: now + ttlMs,
    };
    return quote;
  }

  private resolveCacheTtlMs(): number {
    const raw = process.env.SETTLEMENT_FX_CACHE_SECONDS;
    const sec = raw ? Number(raw) : 300;
    if (!Number.isFinite(sec) || sec < 30) {
      return 300_000;
    }
    return Math.min(sec, 86_400) * 1000;
  }

  /**
   * 公司结算汇率：环境变量有合法正数时生效（优先于实时中间价）
   */
  private resolveConfiguredSettlementRate(): number | null {
    const raw = process.env.SETTLEMENT_USD_CNY_RATE;
    if (raw == null || String(raw).trim() === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n;
  }

  private resolveFallbackRate(): number {
    return 6.7;
  }

  private formatFetchedAtShanghai(d: Date): string {
    return d.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  private buildRateNote(
    rate: number,
    kind: 'configured' | 'live' | 'fallback',
    source: string,
    fetchedAt: Date,
  ): string {
    const at = this.formatFetchedAtShanghai(fetchedAt);
    if (kind === 'configured') {
      return `1 USD = ${rate} CNY（公司结算汇率 · SETTLEMENT_USD_CNY_RATE · ${at}）`;
    }
    if (kind === 'live') {
      return `1 USD = ${rate} CNY（公开中间价 · ${source} · 更新 ${at} 北京时间；结汇请在 .env 设 SETTLEMENT_USD_CNY_RATE）`;
    }
    return `1 USD = ${rate} CNY（实时接口不可用，已用默认兜底 ${rate} · ${at}）`;
  }

  private buildConfiguredQuote(rateRaw: number, fetchedAt: Date): UsdCnyRateQuote {
    const rate = roundRate(rateRaw);
    return {
      rate,
      isLive: false,
      source: 'SETTLEMENT_USD_CNY_RATE',
      fetchedAt: fetchedAt.toISOString(),
      rateNote: this.buildRateNote(rate, 'configured', 'SETTLEMENT_USD_CNY_RATE', fetchedAt),
    };
  }

  private buildFallbackQuote(fetchedAt: Date): UsdCnyRateQuote {
    const rate = roundRate(this.resolveFallbackRate());
    return {
      rate,
      isLive: false,
      source: 'fallback',
      fetchedAt: fetchedAt.toISOString(),
      rateNote: this.buildRateNote(rate, 'fallback', 'fallback', fetchedAt),
    };
  }

  /**
   * 依次尝试 Frankfurter（ECB）、open.er-api.com
   */
  private async fetchLiveRate(fetchedAt: Date): Promise<UsdCnyRateQuote | null> {
    const frankfurter = await this.tryFrankfurter(fetchedAt);
    if (frankfurter) return frankfurter;
    const erApi = await this.tryOpenErApi(fetchedAt);
    if (erApi) return erApi;
    this.logger.warn('USD/CNY 实时汇率均不可用，使用默认兜底');
    return null;
  }

  private async tryFrankfurter(fetchedAt: Date): Promise<UsdCnyRateQuote | null> {
    try {
      const { data } = await axios.get<{ rates?: { CNY?: number } }>(
        'https://api.frankfurter.app/latest',
        {
          params: { from: 'USD', to: 'CNY' },
          timeout: 8_000,
        },
      );
      const cny = Number(data?.rates?.CNY);
      if (!Number.isFinite(cny) || cny <= 0) return null;
      const rate = roundRate(cny);
      return {
        rate,
        isLive: true,
        source: 'Frankfurter',
        fetchedAt: fetchedAt.toISOString(),
        rateNote: this.buildRateNote(rate, 'live', 'Frankfurter', fetchedAt),
      };
    } catch (err) {
      this.logger.debug(`Frankfurter 汇率失败: ${String(err)}`);
      return null;
    }
  }

  private async tryOpenErApi(fetchedAt: Date): Promise<UsdCnyRateQuote | null> {
    try {
      const { data } = await axios.get<{ result?: string; rates?: { CNY?: number } }>(
        'https://open.er-api.com/v6/latest/USD',
        { timeout: 8_000 },
      );
      if (data?.result !== 'success') return null;
      const cny = Number(data?.rates?.CNY);
      if (!Number.isFinite(cny) || cny <= 0) return null;
      const rate = roundRate(cny);
      return {
        rate,
        isLive: true,
        source: 'open.er-api.com',
        fetchedAt: fetchedAt.toISOString(),
        rateNote: this.buildRateNote(rate, 'live', 'open.er-api.com', fetchedAt),
      };
    } catch (err) {
      this.logger.debug(`open.er-api.com 汇率失败: ${String(err)}`);
      return null;
    }
  }
}
