import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Button, Card, Divider, Form, Input, Result, Select, Space, Spin, Steps, Tag, Typography, message } from 'antd';
import { CheckCircleFilled, FileTextOutlined, LinkOutlined, UserOutlined, WarningOutlined } from '@ant-design/icons';
import { api, type ApiResult } from '../../api/client';
import { parseCampaignName, platformCodeFromAlias } from '../../utils/campaign-name.util';
import { AD_COUNTRY_OPTIONS } from './ad-geo-language-options';
import PersonaLibraryModal from './PersonaLibraryModal';
import './ArticlePublishPage.css';

interface ChannelAccount {
  id: number;
  displayName: string;
  platformCode: string;
  affiliateAlias?: string;
  siteId?: number | null;
  siteName?: string | null;
  siteDomain?: string | null;
}

interface MerchantOption {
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
}

interface ArticleSection {
  heading: string;
  paragraphs?: string[];
  text?: string;
}

interface ArticlePreview {
  title: string;
  intro?: string[];
  sections: ArticleSection[];
  merchantUrl: string;
  trackUrl: string;
  needsTrackUrl?: boolean;
  affiliateKeywords?: string[];
  affiliateDensity?: number;
  articleUrl?: string;
  siteName?: string;
  siteDomain?: string;
  accepted?: boolean;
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

interface PublishForm {
  channelAccountId?: number;
  merchantUrl?: string;
  name?: string;
  mid?: string;
  countryCode?: string;
  /** 选填：粘贴广告系列名，用于自动关联平台账号 / 国家 / MID */
  campaignName?: string;
}

const STEPS = ['选择商家', '确认国家', '爬取数据', '确认图片', '预览文章', '发布'];

/** 常用国家中文名；其余沿用全球英文列表，可搜索代码/英文名 */
const COUNTRY_ZH: Record<string, string> = {
  US: '美国',
  GB: '英国',
  CA: '加拿大',
  AU: '澳大利亚',
  DE: '德国',
  FR: '法国',
  BE: '比利时',
  NL: '荷兰',
  AT: '奥地利',
  CH: '瑞士',
  IT: '意大利',
  ES: '西班牙',
  PT: '葡萄牙',
  IE: '爱尔兰',
  SE: '瑞典',
  NO: '挪威',
  DK: '丹麦',
  FI: '芬兰',
  PL: '波兰',
  JP: '日本',
  KR: '韩国',
  HK: '香港',
  SG: '新加坡',
  CN: '中国',
  TW: '台湾',
  MX: '墨西哥',
  BR: '巴西',
  NZ: '新西兰',
  IN: '印度',
  MY: '马来西亚',
  TH: '泰国',
  VN: '越南',
};

const COUNTRY_SET: Set<string> = new Set(AD_COUNTRY_OPTIONS.map((item) => item.value));

const COUNTRIES = AD_COUNTRY_OPTIONS.map((item) => ({
  value: item.value,
  label: COUNTRY_ZH[item.value] ? `${item.value} - ${COUNTRY_ZH[item.value]}` : item.label,
}));

/**
 * 按系列名里的联盟序号匹配账号：先精确 alias，再同平台仅一个账号时兜底。
 */
function matchAccountByAlias(accounts: ChannelAccount[], alias: string): ChannelAccount | undefined {
  const key = alias.trim().toLowerCase();
  if (!key) return undefined;
  const exact = accounts.find((item) => (item.affiliateAlias || '').toLowerCase() === key);
  if (exact) return exact;
  const code = platformCodeFromAlias(key);
  if (!code) return undefined;
  const matched = accounts.filter((item) => item.platformCode === code);
  return matched.length === 1 ? matched[0] : undefined;
}

/**
 * 从商家 URL 推断目标国家：路径 locale（如 /fr_BE/）优先，其次 ccTLD。
 * .com/.net/.org 等通用域不强制，返回 null。
 */
function inferCountryFromUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const path = url.pathname.toLowerCase();

    const locale = path.match(/\/([a-z]{2})[_-]([a-z]{2})(?:\/|$)/i);
    if (locale) {
      const country = locale[2].toUpperCase();
      if (COUNTRY_SET.has(country)) return country;
    }

    const parts = host.split('.').filter(Boolean);
    if (parts.length >= 2) {
      const dual = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
      const dualMap: Record<string, string> = {
        'co.uk': 'GB',
        'org.uk': 'GB',
        'com.au': 'AU',
        'com.br': 'BR',
        'co.jp': 'JP',
        'co.kr': 'KR',
        'com.hk': 'HK',
        'com.sg': 'SG',
        'co.nz': 'NZ',
        'com.mx': 'MX',
        'com.tw': 'TW',
      };
      if (dualMap[dual] && COUNTRY_SET.has(dualMap[dual])) return dualMap[dual];
    }

    const tld = parts[parts.length - 1] || '';
    const tldMap: Record<string, string> = {
      uk: 'GB',
      gb: 'GB',
      us: 'US',
      de: 'DE',
      fr: 'FR',
      be: 'BE',
      nl: 'NL',
      it: 'IT',
      es: 'ES',
      at: 'AT',
      ch: 'CH',
      se: 'SE',
      no: 'NO',
      dk: 'DK',
      fi: 'FI',
      pl: 'PL',
      ie: 'IE',
      pt: 'PT',
      au: 'AU',
      ca: 'CA',
      jp: 'JP',
      kr: 'KR',
      cn: 'CN',
      hk: 'HK',
      sg: 'SG',
      nz: 'NZ',
      mx: 'MX',
      br: 'BR',
      in: 'IN',
      tw: 'TW',
      my: 'MY',
      th: 'TH',
      vn: 'VN',
    };
    if (tldMap[tld] && COUNTRY_SET.has(tldMap[tld])) return tldMap[tld];
    return null;
  } catch {
    return null;
  }
}

interface CrawledImage {
  url: string;
  alt: string;
}

/**
 * 把本地图片压成 jpeg，方便放进文章正文。
 */
function readUploadedImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const objectUrl = URL.createObjectURL(file);
    image.onload = () => {
      const longest = Math.max(image.width, image.height);
      const scale = longest > 1280 ? 1280 / longest : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('无法读取图片'));
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(objectUrl);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('无法读取图片'));
    };
    image.src = objectUrl;
  });
}

/**
 * 国家代码对应的文章语言。与广告投放常用语对齐。
 */
function languageOf(countryCode: string): { code: string; label: string } {
  const country = countryCode.toUpperCase();
  const map: Record<string, { code: string; label: string }> = {
    PL: { code: 'pl', label: 'Polski' },
    DE: { code: 'de', label: 'Deutsch' },
    AT: { code: 'de', label: 'Deutsch' },
    FR: { code: 'fr', label: 'Français' },
    ES: { code: 'es', label: 'Español (España)' },
    MX: { code: 'es', label: 'Español (México)' },
    IT: { code: 'it', label: 'Italiano' },
    PT: { code: 'pt', label: 'Português' },
    BR: { code: 'pt', label: 'Português (Brasil)' },
    NL: { code: 'nl', label: 'Nederlands' },
    SE: { code: 'sv', label: 'Svenska' },
    JP: { code: 'ja', label: '日本語' },
    KR: { code: 'ko', label: '한국어' },
    CN: { code: 'zh', label: '中文' },
    HK: { code: 'zh-TW', label: '繁體中文' },
    TW: { code: 'zh-TW', label: '繁體中文' },
    VN: { code: 'vi', label: 'Tiếng Việt' },
    TH: { code: 'th', label: 'ไทย' },
    TR: { code: 'tr', label: 'Türkçe' },
    RU: { code: 'ru', label: 'Русский' },
    UA: { code: 'uk', label: 'Українська' },
  };
  return map[country] || { code: 'en', label: 'English' };
}

/**
 * 预览里把关键词标记显示成可点的跟踪链接文案。
 */
function previewRichText(text: string, trackUrl: string) {
  const parts = text.split(/(\[\[affiliate:[^\]]+\]\])/gi);
  return parts.map((part, index) => {
    const match = part.match(/^\[\[affiliate:([^\]]+)\]\]$/i);
    if (!match) return <span key={`${index}-${part.slice(0, 12)}`}>{part}</span>;
    const label = match[1].trim();
    return (
      <a key={`${index}-${label}`} href={trackUrl} target="_blank" rel="noopener noreferrer">
        {label}
      </a>
    );
  });
}

/**
 * 取出接口错误里的提示。
 */
function errorText(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error && 'response' in error) {
    const messageText = (error as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
    if (Array.isArray(messageText)) return messageText.join('；');
    if (messageText) return messageText;
  }
  return fallback;
}

/**
 * 快速发布文章。配图从商家页面抓取，正文按投放国家生成，三个网址分开保存。
 */
export default function ArticlePublishPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromAd = searchParams.get('fromAd') === '1';
  const bootstrapped = useRef(false);
  const [form] = Form.useForm<PublishForm>();
  const [step, setStep] = useState(0);
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [merchants, setMerchants] = useState<MerchantOption[]>([]);
  const [picked, setPicked] = useState<MerchantOption | null>(null);
  const [draft, setDraft] = useState<PublishForm>({ countryCode: 'US' });
  const [query, setQuery] = useState('');
  const [images, setImages] = useState<CrawledImage[]>([]);
  const [selectedImageUrls, setSelectedImageUrls] = useState<string[]>([]);
  const [imageError, setImageError] = useState('');
  const [crawling, setCrawling] = useState(false);
  const [imageAttempt, setImageAttempt] = useState(0);
  const [retryUrl, setRetryUrl] = useState('');
  const [pasteImageUrl, setPasteImageUrl] = useState('');
  const uploadRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ArticlePreview | null>(null);
  /** 预览页可改的跟踪链接；发布时带回后端。 */
  const [trackUrlEdit, setTrackUrlEdit] = useState('');
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileNote, setProfileNote] = useState('');
  const [personaOpen, setPersonaOpen] = useState(false);
  const countryCode = Form.useWatch('countryCode', form) || 'US';
  const channelAccountId = Form.useWatch('channelAccountId', form);
  const language = languageOf(countryCode);
  const account = accounts.find((item) => item.id === (draft.channelAccountId ?? channelAccountId)) ?? null;

  useEffect(() => {
    if (bootstrapped.current) return;
    const merchantUrl = (searchParams.get('merchantUrl') || '').trim();
    const accountIdRaw = searchParams.get('channelAccountId');
    const accountId = accountIdRaw ? Number(accountIdRaw) : undefined;
    if (!merchantUrl && !accountId) return;
    bootstrapped.current = true;
    const next: PublishForm = {
      channelAccountId: Number.isFinite(accountId) ? accountId : undefined,
      merchantUrl: merchantUrl || undefined,
      name: (searchParams.get('name') || '').trim() || undefined,
      mid: (searchParams.get('mid') || '').trim() || undefined,
      countryCode: (searchParams.get('countryCode') || 'US').trim().toUpperCase() || 'US',
    };
    setDraft(next);
    form.setFieldsValue(next);
    // 从广告提交跳来：有账号和网址就直接进爬图，人工选图并补联盟链
    if (next.merchantUrl && next.channelAccountId) {
      setStep(2);
    } else if (next.merchantUrl || next.channelAccountId) {
      setStep(0);
    }
  }, [searchParams, form]);

  /**
   * 表单卸掉后字段会被清掉，所以离开每一步时把值记在 draft 里。
   */
  /**
   * 用员工填的产品页重新抓一次。
   */
  const retryWithUrl = () => {
    const next = retryUrl.trim();
    if (!/^https?:\/\//i.test(next)) {
      message.warning('请填写以 http 或 https 开头的产品页网址');
      return;
    }
    setDraft((current) => ({ ...current, merchantUrl: next }));
    setImageAttempt((current) => current + 1);
  };

  /**
   * 读取电脑上的图片，放进配图列表。
   */
  const addUploadedImages = async (list: FileList | null) => {
    const files = [...(list ?? [])].filter((file) => /^image\/(jpeg|png|webp)$/.test(file.type));
    if (!files.length) {
      message.warning('请选择 jpg、png 或 webp 图片');
      return;
    }
    try {
      const urls = (await Promise.all(files.map(readUploadedImage))).filter((url) => url.length <= 1_500_000);
      if (!urls.length) {
        message.warning('图片太大，请换一张小一些的');
        return;
      }
      setImages((current) => [...current, ...urls.map((url) => ({ url, alt: '上传的图片' }))].slice(0, 20));
      setSelectedImageUrls((current) => [...current, ...urls].filter((url, index, all) => all.indexOf(url) === index).slice(0, 20));
    } catch {
      message.error('这张图片读不出来');
    }
  };

  /**
   * 粘贴图片直链加入候选并勾选（与广告选图一致；不依赖爬取是否成功）。
   */
  const addImageByUrl = () => {
    const url = pasteImageUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      message.warning('请粘贴以 http 或 https 开头的图片地址');
      return;
    }
    if (/\.(svg)(\?|$)/i.test(url) || url.toLowerCase().includes('image/svg')) {
      message.warning('暂不支持 SVG，请用 jpg / png / webp 地址');
      return;
    }
    setImages((current) => {
      if (current.some((item) => item.url === url)) return current;
      return [...current, { url, alt: 'URL 图片' }].slice(0, 20);
    });
    setSelectedImageUrls((current) => (
      current.includes(url) ? current : [...current, url].slice(0, 20)
    ));
    setPasteImageUrl('');
    message.success('已添加图片 URL');
  };

  const currentPayload = (trackUrl?: string) => ({
    channelAccountId: draft.channelAccountId,
    siteId: account?.siteId ?? undefined,
    catalogMerchantId: picked?.catalogMerchantId ?? undefined,
    name: draft.name?.trim(),
    mid: draft.mid?.trim(),
    merchantUrl: draft.merchantUrl?.trim(),
    countryCode: draft.countryCode,
    languageCode: languageOf(draft.countryCode || 'US').code,
    imageUrls: selectedImageUrls,
    ...(trackUrl?.trim() ? { trackUrl: trackUrl.trim() } : {}),
  });

  useEffect(() => {
    if (step === 0 || step === 1) form.setFieldsValue(draft);
  }, [step, draft, form]);

  useEffect(() => {
    void api.get<ApiResult<Array<{ platformCode: string; accounts: ChannelAccount[] }>>>('/channel-accounts/by-platform')
      .then((res) => {
        if (!res.data.success) return;
        setAccounts(
          res.data.data.flatMap((group) =>
            group.accounts.map((item) => ({ ...item, platformCode: group.platformCode })),
          ),
        );
      })
      .catch(() => message.error('加载联盟账号失败'));
  }, []);

  /**
   * 用广告系列名自动填平台账号、国家、MID、商家名。
   * 格式：编号-联盟序号-商家-国家-日期-商家ID，如 000-bsh5-xxx-US-0312-12345。
   */
  const applyFromCampaignName = (raw: string, opts?: { silent?: boolean }) => {
    if (picked) return;
    const value = raw.trim();
    if (!value || !value.includes('-')) return;
    const parsed = parseCampaignName(value);
    if (!parsed.affiliateAlias && !parsed.countryCode && !parsed.merchantId) return;

    const patch: Partial<PublishForm> = { campaignName: value };
    const tips: string[] = [];

    if (parsed.countryCode && COUNTRY_SET.has(parsed.countryCode)) {
      patch.countryCode = parsed.countryCode;
      tips.push(`国家 ${parsed.countryCode}`);
    }
    if (parsed.merchantId) {
      patch.mid = parsed.merchantId;
      tips.push(`MID ${parsed.merchantId}`);
    }
    if (parsed.merchantName && !form.getFieldValue('name')) {
      patch.name = parsed.merchantName;
    }
    if (parsed.affiliateAlias) {
      const matched = matchAccountByAlias(accounts, parsed.affiliateAlias);
      if (matched) {
        patch.channelAccountId = matched.id;
        tips.push(`账号 ${matched.displayName}`);
      } else if (!opts?.silent) {
        message.warning(`系列名里的联盟序号 ${parsed.affiliateAlias} 没对上账号，请手选平台账号`);
      }
    }

    form.setFieldsValue(patch);
    if (!opts?.silent && tips.length) {
      message.success(`已按系列名匹配：${tips.join('、')}`);
    }
  };

  /** 只有一个联盟账号时自动选中；账号晚到时再按系列名补一次 */
  useEffect(() => {
    if (picked) return;
    if (!accounts.length) return;
    const campaignName = (form.getFieldValue('campaignName') as string | undefined)?.trim();
    if (campaignName) {
      if (!form.getFieldValue('channelAccountId')) {
        applyFromCampaignName(campaignName, { silent: true });
      }
      return;
    }
    if (accounts.length !== 1) return;
    if (form.getFieldValue('channelAccountId')) return;
    form.setFieldsValue({ channelAccountId: accounts[0].id });
  }, [accounts, picked, form]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void api.get<ApiResult<MerchantOption[]>>('/article-publish/merchants', { params: { q: query } })
        .then((res) => {
          if (res.data.success) setMerchants(res.data.data);
        })
        .catch(() => message.error('加载商家失败'));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (step !== 2) return;
    const merchantUrl = draft.merchantUrl?.trim();
    if (!merchantUrl) {
      setImageError('没有商家网址，无法抓取图片');
      setCrawling(false);
      return;
    }
    let cancelled = false;
    setCrawling(true);
    setImageError('');
    setImages([]);
    void api.get<ApiResult<{ pageUrl: string; images: CrawledImage[] }>>('/article-publish/images', { params: { merchantUrl } })
      .then((res) => {
        if (cancelled) return;
        if (!res.data.success) {
          setImageError(res.data.message || '抓取商家图片失败');
          return;
        }
        const found = res.data.data.images ?? [];
        setImages(found);
        // 不默认全选；等图片 onLoad 成功后再勾选，避免裂图进正文
        setSelectedImageUrls([]);
        if (!found.length) {
          setImageError('这个商家页面上没有找到可用图片，请上传或换 URL 重试');
          return;
        }
        setStep(3);
      })
      .catch((error: unknown) => {
        if (!cancelled) setImageError(errorText(error, '抓取商家图片失败'));
      })
      .finally(() => {
        if (!cancelled) setCrawling(false);
      });
    return () => {
      cancelled = true;
    };
  }, [step, draft.merchantUrl, imageAttempt]);

  return (
    <div style={{ maxWidth: 980, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>
        <Space>
          <FileTextOutlined />
          <Typography.Title level={4} style={{ margin: 0 }}>快速发布文章</Typography.Title>
        </Space>
        <Button icon={<UserOutlined />} onClick={() => setPersonaOpen(true)}>AI 人设库</Button>
      </div>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
        配图插在各小节之间。正文按投放国家生成第一人称中长文，并在相关关键词上挂跟踪链接。文章地址、商家网址、跟踪链接分开保存。生成时会使用当前激活的人设提示词。
      </Typography.Paragraph>
      {fromAd ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="广告已提交，请继续发布露出文"
          description="请确认配图；预览页优先填写联盟跟踪链接（没有时可手填或暂用官网）。正文关键词会指向该链接。"
        />
      ) : null}
      <PersonaLibraryModal open={personaOpen} onClose={() => setPersonaOpen(false)} />
      <Steps current={step} size="small" items={STEPS.map((title) => ({ title }))} style={{ marginBottom: 20 }} />
      <Card>
        {step === 0 && (
          <Form
            form={form}
            layout="vertical"
            initialValues={{ countryCode: 'US' }}
            onFinish={(values) => {
              const next = {
                channelAccountId: picked?.channelAccountId || values.channelAccountId,
                merchantUrl: picked?.merchantUrl || values.merchantUrl,
                name: picked?.name || values.name,
                mid: picked?.mid || values.mid,
                countryCode: values.countryCode || picked?.countryCode || 'US',
              };
              if (profileLoading) {
                message.info('正在从联盟平台获取商家网址');
                return;
              }
              if (!next.channelAccountId) {
                message.warning('请选择联盟账号');
                return;
              }
              if (!next.name?.trim() && next.merchantUrl) {
                try {
                  next.name = new URL(next.merchantUrl).hostname.replace(/^www\./, '');
                } catch {
                  next.name = '';
                }
              }
              if (!next.name?.trim()) {
                message.warning('请填写商家名称');
                return;
              }
              if (!next.merchantUrl || !/^https?:\/\//i.test(next.merchantUrl)) {
                message.warning(picked ? '平台没有返回商家网址，请清空商家后按 URL 创建' : '请填写商家网址');
                return;
              }
              setDraft(next);
              setStep(1);
            }}
          >
            <Form.Item label="选择推广商家" required>
              <Select
                showSearch
                allowClear
                filterOption={false}
                value={picked?.key}
                placeholder="从在投广告里选，输入名称或 MID"
                options={merchants.map((item) => ({ value: item.key, label: item.label }))}
                onSearch={setQuery}
                onChange={(key) => {
                  const row = merchants.find((item) => item.key === key) ?? null;
                  setPicked(row);
                  setProfileNote('');
                  if (!row) {
                    form.setFieldsValue({ merchantUrl: undefined, name: undefined, mid: undefined });
                    return;
                  }
                  form.setFieldsValue({
                    ...(row.channelAccountId ? { channelAccountId: row.channelAccountId } : {}),
                    name: row.name,
                    mid: row.mid,
                    countryCode: row.countryCode || 'US',
                    merchantUrl: undefined,
                  });
                  if (!row.channelAccountId || !row.mid) return;
                  setProfileLoading(true);
                  setProfileNote('');
                  void api.get<ApiResult<{ siteUrl: string; merchantName: string | null; error: string | null }>>('/article-publish/merchant-profile', {
                    params: { channelAccountId: row.channelAccountId, mid: row.mid },
                  })
                    .then((res) => {
                      if (!res.data.success) return;
                      const siteUrl = res.data.data.siteUrl;
                      const name = res.data.data.merchantName || row.name;
                      setPicked((current) => current?.key === row.key ? { ...current, merchantUrl: siteUrl, name } : current);
                      form.setFieldsValue({ merchantUrl: siteUrl || undefined, name });
                      setProfileNote(siteUrl ? '' : '联盟平台没有返回这个商家的网址');
                    })
                    .catch(() => {
                      setProfileNote('联盟平台没有返回这个商家的网址');
                      message.error('获取商家网址失败');
                    })
                    .finally(() => setProfileLoading(false));
                }}
              />
            </Form.Item>
            {picked && (
              <Card size="small" style={{ marginBottom: 16, background: '#fafafa' }}>
                <Typography.Text strong>{picked.name}</Typography.Text>
                <div style={{ marginTop: 6 }}>
                  <Tag>{picked.platformCode}</Tag>
                  <Typography.Text type="secondary">MID: {picked.mid || '未填写'}</Typography.Text>
                </div>
                <div style={{ marginTop: 6 }}>
                  {profileLoading ? '正在从联盟平台获取网址...' : (picked.merchantUrl || profileNote || '联盟平台没有返回这个商家的网址')}
                </div>
              </Card>
            )}
            <Divider plain>或</Divider>
            <Typography.Text strong>按 URL 创建</Typography.Text>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
              平台查不到这个商家时，再在这里手填。已经选了上面的商家，这一块就不能改。
            </Typography.Paragraph>
            <div style={picked ? { opacity: 0.55, pointerEvents: 'none' } : undefined}>
            <Form.Item
              name="campaignName"
              label="广告系列名（选填）"
              extra={!picked ? '粘贴系列名可自动匹配平台账号、国家、MID；格式如 000-bsh5-品牌-US-0312-12345' : undefined}
            >
              <Input
                placeholder="000-bsh5-Brand-US-0312-12345"
                disabled={Boolean(picked)}
                allowClear
                onBlur={(event) => applyFromCampaignName(event.target.value)}
                onPressEnter={(event) => {
                  event.preventDefault();
                  applyFromCampaignName((event.target as HTMLInputElement).value);
                }}
              />
            </Form.Item>
            <Form.Item
              name="merchantUrl"
              label="商家 URL"
              rules={picked ? [] : [{ required: true, message: '请填写商家网址' }, { pattern: /^https?:\/\//i, message: '需要以 http 或 https 开头' }]}
              extra={!picked ? '填写后会按域名/路径尽量自动匹配目标国家；有系列名时以系列名为准' : undefined}
            >
              <Input
                placeholder="https://shop.example.com/"
                disabled={Boolean(picked)}
                onChange={(event) => {
                  if (picked) return;
                  // 已用系列名填过国家时，不再被通用 .com 推断覆盖
                  if (form.getFieldValue('campaignName')?.trim()) return;
                  const nextUrl = event.target.value;
                  const inferred = inferCountryFromUrl(nextUrl);
                  if (!inferred) return;
                  form.setFieldsValue({ countryCode: inferred });
                }}
                onBlur={(event) => {
                  if (picked) return;
                  const nextUrl = event.target.value.trim();
                  if (!/^https?:\/\//i.test(nextUrl)) return;
                  try {
                    const host = new URL(nextUrl).hostname.replace(/^www\./i, '');
                    const nameHint = form.getFieldValue('name');
                    if (!nameHint) {
                      form.setFieldsValue({ name: host });
                    }
                  } catch {
                    /* ignore */
                  }
                }}
              />
            </Form.Item>
            <Form.Item name="channelAccountId" label="平台账号" rules={picked ? [] : [{ required: true, message: '请选择联盟账号' }]}>
              <Select
                disabled={Boolean(picked)}
                showSearch
                optionFilterProp="label"
                placeholder="选择用于跟踪链接的联盟账号"
                options={accounts.map((item) => ({
                  value: item.id,
                  label: item.affiliateAlias
                    ? `${item.displayName} / ${item.platformCode} (${item.affiliateAlias})`
                    : `${item.displayName} / ${item.platformCode}`,
                }))}
              />
            </Form.Item>
            <Form.Item name="countryCode" label="目标国家" rules={[{ required: true, message: '请选择国家' }]}>
              <Select
                showSearch
                optionFilterProp="label"
                options={COUNTRIES}
                disabled={Boolean(picked)}
                placeholder="可搜索国家代码或名称"
              />
            </Form.Item>
            <Form.Item label="发布站点">
              <Select
                disabled
                value={account?.siteId ?? undefined}
                placeholder={account ? '这个账号还没有绑定内容站' : '先选择平台账号'}
                options={account?.siteId ? [{ value: account.siteId, label: `${account.siteName} (${account.siteDomain})` }] : []}
              />
            </Form.Item>
            <Form.Item name="name" label="商家名称（选填）">
              <Input placeholder="留空则用网址域名" disabled={Boolean(picked)} />
            </Form.Item>
            <Form.Item name="mid" label="商家 MID（选填）">
              <Input placeholder="平台有就填，没有留空" disabled={Boolean(picked)} />
            </Form.Item>
            </div>
            <Button type="primary" htmlType="submit" loading={profileLoading}>下一步</Button>
          </Form>
        )}

        {step === 1 && (
          <Form
            form={form}
            layout="vertical"
            onFinish={(values) => {
              setDraft((current) => ({ ...current, countryCode: values.countryCode }));
              setRetryUrl(draft.merchantUrl || '');
              setStep(2);
            }}
          >
            <Form.Item name="countryCode" label="目标国家" rules={[{ required: true, message: '请选择国家' }]}>
              <Select showSearch optionFilterProp="label" options={COUNTRIES} />
            </Form.Item>
            <Form.Item label="文章语言">
              <Input value={language.label} disabled />
            </Form.Item>
            <Space>
              <Button onClick={() => setStep(0)}>上一步</Button>
              <Button type="primary" htmlType="submit">开始爬取</Button>
            </Space>
          </Form>
        )}

        {step === 2 && (
          <div style={{ textAlign: 'center', padding: 48 }}>
            {crawling ? (
              <>
                <Spin />
                <div style={{ marginTop: 12 }}>正在打开商家页面并抓取图片...</div>
              </>
            ) : (
              <>
                <WarningOutlined style={{ fontSize: 48, color: '#faad14' }} />
                <Typography.Title level={4} style={{ marginTop: 16, marginBottom: 8 }}>爬取未获取到图片</Typography.Title>
                <Typography.Paragraph type="secondary" style={{ marginBottom: imageError ? 8 : 24 }}>
                  商家站可能有企业级反爬保护，您可以手动输入产品页 URL 重试，或跳过爬取直接上传图片
                </Typography.Paragraph>
                {imageError ? (
                  <Typography.Paragraph type="secondary" style={{ marginBottom: 24 }}>{imageError}</Typography.Paragraph>
                ) : null}
                <Space.Compact style={{ width: '100%', maxWidth: 640 }}>
                  <Input
                    prefix={<LinkOutlined />}
                    placeholder="输入商家产品页 URL，如 https://www..."
                    value={retryUrl}
                    onChange={(event) => setRetryUrl(event.target.value)}
                    onPressEnter={retryWithUrl}
                  />
                  <Button type="primary" onClick={retryWithUrl}>用此 URL 重试爬取</Button>
                </Space.Compact>
                <div style={{ marginTop: 20 }}>
                  <Space>
                    <Button onClick={() => setStep(1)}>上一步</Button>
                    <Button type="primary" onClick={() => setStep(3)}>跳过爬取，直接上传图片</Button>
                  </Space>
                </div>
              </>
            )}
          </div>
        )}

        {step === 3 && (
          <Spin spinning={generating} tip="正在按投放国家生成文章，请稍候...">
            <Typography.Text strong>选择文章配图（已选 {selectedImageUrls.length} 条）</Typography.Text>
            <Typography.Paragraph type="secondary">
              默认不勾选，请点选要用的图；裂图会自动剔除。爬不到时也可本地上传，或像广告选图一样粘贴图片 URL。
            </Typography.Paragraph>
            <input
              ref={uploadRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              hidden
              onChange={(event) => {
                void addUploadedImages(event.target.files);
                event.target.value = '';
              }}
            />
            <Button style={{ marginBottom: 12 }} onClick={() => uploadRef.current?.click()}>上传图片</Button>
            <div className="article-image-grid">
              {images.map((image) => {
                const selected = selectedImageUrls.includes(image.url);
                return (
                  <button
                    key={image.url}
                    type="button"
                    title={image.alt || image.url}
                    className={`article-image-tile${selected ? ' is-selected' : ''}`}
                    onClick={() => setSelectedImageUrls((current) => (
                      current.includes(image.url) ? current.filter((item) => item !== image.url) : [...current, image.url]
                    ))}
                  >
                    <img
                      src={image.url}
                      alt={image.alt || '商家配图'}
                      referrerPolicy="no-referrer"
                      onError={() => {
                        setImages((current) => current.filter((item) => item.url !== image.url));
                        setSelectedImageUrls((current) => current.filter((url) => url !== image.url));
                        message.warning('这张图打不开，已从列表去掉');
                      }}
                    />
                    {selected ? (
                      <span className="article-image-check" aria-hidden>
                        <CheckCircleFilled />
                      </span>
                    ) : (
                      <span className="article-image-hint">点击选择</span>
                    )}
                  </button>
                );
              })}
            </div>
            <Space.Compact style={{ width: '100%', maxWidth: 640, marginTop: 12 }}>
              <Input
                placeholder="或粘贴图片 URL（https://...）"
                value={pasteImageUrl}
                onChange={(event) => setPasteImageUrl(event.target.value)}
                onPressEnter={addImageByUrl}
              />
              <Button type="primary" onClick={addImageByUrl}>+ 添加 URL</Button>
            </Space.Compact>
            {!images.length ? (
              <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>
                当前没有可用配图，请上传、粘贴图片 URL，或返回上一步换产品页重试。
              </Typography.Paragraph>
            ) : null}
            <Space style={{ marginTop: 16 }}>
              <Button onClick={() => setStep(1)}>上一步</Button>
              <Button
                type="primary"
                disabled={selectedImageUrls.length === 0}
                onClick={() => {
                  setGenerating(true);
                  void api.post<ApiResult<ArticlePreview>>('/article-publish/preview', currentPayload())
                    .then((res) => {
                      if (!res.data.success) {
                        message.error(res.data.message || '生成失败');
                        return;
                      }
                      setPreview(res.data.data);
                      setTrackUrlEdit(res.data.data.trackUrl || '');
                      setStep(4);
                    })
                    .catch((error: unknown) => message.error(errorText(error, '生成失败')))
                    .finally(() => setGenerating(false));
                }}
              >
                生成文章
              </Button>
            </Space>
          </Spin>
        )}

        {step === 4 && preview && (
          <div>
            <Typography.Title level={3}>{preview.title}</Typography.Title>
            {(preview.intro ?? []).map((text) => (
              <Typography.Paragraph key={text.slice(0, 24)}>
                {previewRichText(text, trackUrlEdit || preview.trackUrl)}
              </Typography.Paragraph>
            ))}
            {preview.sections.map((section, index) => {
              const image = selectedImageUrls.filter((url) => /^https?:\/\//i.test(url) || url.startsWith('data:image/'))[index];
              const paragraphs = section.paragraphs?.length
                ? section.paragraphs
                : section.text
                  ? [section.text]
                  : [];
              return (
                <div key={`${section.heading}-${index}`} style={{ marginBottom: 20 }}>
                  {image ? (
                    <img
                      src={image}
                      alt=""
                      referrerPolicy="no-referrer"
                      style={{ width: '100%', maxHeight: 280, objectFit: 'cover', borderRadius: 8, background: '#f5f5f5', marginBottom: 12 }}
                    />
                  ) : null}
                  <Typography.Title level={5}>{section.heading}</Typography.Title>
                  {paragraphs.map((text) => (
                    <Typography.Paragraph key={text.slice(0, 24)}>
                      {previewRichText(text, trackUrlEdit || preview.trackUrl)}
                    </Typography.Paragraph>
                  ))}
                </div>
              );
            })}
            <Typography.Paragraph type="secondary">
              蓝色关键词会指向跟踪链接。配图插在各小节之间。卡片封面必须用商家页 https 图；只上传本地图时正文最多 1 张，且列表封面会空。
            </Typography.Paragraph>
            <div style={{ background: '#f6ffed', border: '1px solid #b7eb8f', borderRadius: 8, padding: 12, marginBottom: 8 }}>
              <div style={{ marginBottom: 6 }}>跟踪链接（可手填；无联盟链时可用官网）</div>
              <Input
                value={trackUrlEdit}
                status={samePageUrl(trackUrlEdit.trim() || preview.trackUrl, preview.merchantUrl) ? 'warning' : undefined}
                placeholder="联盟跟踪链接，或商家官网 https://..."
                onChange={(event) => setTrackUrlEdit(event.target.value)}
                addonAfter={
                  /^https?:\/\//i.test(trackUrlEdit.trim()) ? (
                    <a href={trackUrlEdit.trim()} target="_blank" rel="noreferrer">打开</a>
                  ) : undefined
                }
              />
              {samePageUrl(trackUrlEdit.trim() || preview.trackUrl, preview.merchantUrl) ? (
                <div style={{ marginTop: 6, color: '#d48806' }}>
                  当前与商家网址相同（拒登/下架等可用官网兜底）。有联盟链时建议改成跟踪链接；正文关键词会指向这里。
                </div>
              ) : (
                <div style={{ marginTop: 6, color: 'rgba(0,0,0,0.45)' }}>
                  发布后正文关键词会指向此链接。
                </div>
              )}
              {(preview.affiliateKeywords?.length || preview.affiliateDensity != null) && (
                <div style={{ marginTop: 8, color: 'rgba(0,0,0,0.65)' }}>
                  已挂关键词 {preview.affiliateKeywords?.length ?? 0} 个
                  {preview.affiliateDensity != null ? `，约占正文 ${preview.affiliateDensity}%` : ''}
                  {preview.affiliateKeywords?.length ? `：${preview.affiliateKeywords.slice(0, 8).join('、')}` : ''}
                </div>
              )}
            </div>
            <Typography.Text type="secondary">商家网址 {preview.merchantUrl}</Typography.Text>
            <div style={{ marginTop: 16 }}>
              <Space>
                <Button onClick={() => setStep(3)}>上一步</Button>
                <Button
                  type="primary"
                  loading={publishing}
                  onClick={() => {
                    if (!account?.siteId) {
                      message.warning('请先在我的平台账号里绑定内容站');
                      return;
                    }
                    const nextTrack = trackUrlEdit.trim() || preview.trackUrl;
                    if (!/^https?:\/\//i.test(nextTrack)) {
                      message.warning('跟踪链接需要以 http 或 https 开头');
                      return;
                    }
                    setPublishing(true);
                    void api.post<ApiResult<ArticlePreview>>('/article-publish/publish', currentPayload(nextTrack))
                      .then((res) => {
                        if (!res.data.success) {
                          message.error(res.data.message || '保存失败');
                          return;
                        }
                        setPreview(res.data.data);
                        setTrackUrlEdit(res.data.data.trackUrl || nextTrack);
                        message.success(res.data.data.accepted ? '内容站已回写文章地址' : '文章已保存，等待内容站回写');
                        setStep(5);
                      })
                      .catch((error: unknown) => message.error(errorText(error, '保存失败')))
                      .finally(() => setPublishing(false));
                  }}
                >
                  发布文章
                </Button>
              </Space>
            </div>
          </div>
        )}

        {step === 5 && preview && (
          <Result
            status="success"
            title="文章已保存"
            subTitle={preview.articleUrl ? `文章地址：${preview.articleUrl}` : `内容站还没有回写文章地址。${preview.siteDomain ? `绑定站点 ${preview.siteDomain}。` : ''}`}
            extra={[
              <Button key="view" type="primary" onClick={() => setStep(4)}>查看文章</Button>,
              <Button key="list" onClick={() => navigate('/ads/articles')}>文章列表</Button>,
              <Button
                key="again"
                onClick={() => {
                  setStep(0);
                  setPicked(null);
                  setPreview(null);
                  setTrackUrlEdit('');
                  setImages([]);
                  setSelectedImageUrls([]);
                  setImageError('');
                  setRetryUrl('');
                  setDraft({ countryCode: 'US' });
                  form.resetFields();
                  form.setFieldsValue({ countryCode: 'US' });
                }}
              >
                继续发布
              </Button>,
            ]}
          />
        )}
      </Card>
    </div>
  );
}
