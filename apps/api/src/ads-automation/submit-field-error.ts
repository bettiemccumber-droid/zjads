import { AdDraft } from './ads-automation.util';
import { GoogleAdsParsedError, googleAdsParsedErrors } from './google-ads.client';

/** 预览页上可以标红的一块内容。index 对应该列表中的下标。 */
export type SubmitFieldKind =
  | 'keyword'
  | 'negativeKeyword'
  | 'headline'
  | 'description'
  | 'sitelink'
  | 'callout'
  | 'structuredSnippet'
  | 'businessName'
  | 'promotion'
  | 'image'
  | 'logo'
  | 'campaign'
  | 'budget'
  | 'language'
  | 'geo'
  | 'ad';

export interface SubmitFieldError {
  kind: SubmitFieldKind;
  index: number;
  message: string;
}

const FIELD_ERROR_MARK = '\n@@fieldErrors@@';

const FIELD_KINDS = new Set<SubmitFieldKind>([
  'keyword',
  'negativeKeyword',
  'headline',
  'description',
  'sitelink',
  'callout',
  'structuredSnippet',
  'businessName',
  'promotion',
  'image',
  'logo',
  'campaign',
  'budget',
  'language',
  'geo',
  'ad',
]);

const FIELD_LABEL: Record<SubmitFieldKind, string> = {
  keyword: '关键词',
  negativeKeyword: '否定关键词',
  headline: '标题',
  description: '描述',
  sitelink: '站内链接',
  callout: '宣传信息',
  structuredSnippet: '结构化摘要',
  businessName: '商家名称',
  promotion: '促销',
  image: '广告图片',
  logo: '商标',
  campaign: '广告系列名称',
  budget: '每日预算',
  language: '广告语言',
  geo: '投放地区',
  ad: '广告文案',
};

const SINGLE_FIELDS = new Set<SubmitFieldKind>([
  'businessName',
  'promotion',
  'campaign',
  'budget',
  'language',
  'geo',
  'ad',
]);

const POLICY_LABELS: Record<string, string> = {
  TRADEMARKS: '商标',
  TRADEMARKS_IN_AD_TEXT: '商标',
  HEALTHCARE: '医疗健康',
  HEALTH_IN_PERSONALIZED_ADS: '医疗健康',
  ALCOHOL: '酒类',
  GAMBLING: '博彩',
  ADULT_CONTENT: '成人内容',
  COUNTERFEIT: '仿冒品',
  WEAPONS: '武器',
  POLITICAL: '政治内容',
  UNAPPROVED_SUBSTANCES: '未批准物质',
  MISLEADING_CONTENT: '误导性内容',
  EDITORIAL: '编辑政策',
};

/**
 * 把给人看的说明和可定位的字段错误收成一条，存进任务的 errorMessage。
 */
export function packSubmitError(summary: string, fields: SubmitFieldError[]): string {
  const text = summary.trim();
  if (!fields.length) return text;
  return `${text}${FIELD_ERROR_MARK}${JSON.stringify(fields)}`;
}

/**
 * 从库存的 errorMessage 拆出说明和字段错误。没有标记时整段都是说明。
 */
export function unpackSubmitError(raw: string | null | undefined): {
  summary: string;
  fieldErrors: SubmitFieldError[];
} {
  const text = (raw ?? '').trim();
  if (!text) return { summary: '', fieldErrors: [] };
  const markAt = text.indexOf(FIELD_ERROR_MARK.trim());
  if (markAt < 0) return { summary: text, fieldErrors: [] };
  const summary = text.slice(0, markAt).trim();
  const json = text.slice(markAt + FIELD_ERROR_MARK.trim().length);
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return { summary, fieldErrors: [] };
    const fieldErrors = parsed.filter(isSubmitFieldError);
    return { summary, fieldErrors };
  } catch {
    return { summary, fieldErrors: [] };
  }
}

/**
 * 用本次实际发出的 mutate 操作，把 Google 的失败对到草稿里的某一条。
 * 对不上的失败仍留在说明里，不会标到错误的行上。
 */
export function resolveSubmitFieldErrors(input: {
  draft: AdDraft;
  operations: unknown[];
  parsed: GoogleAdsParsedError[];
  fallback: string;
}): { summary: string; fieldErrors: SubmitFieldError[] } {
  const fields: SubmitFieldError[] = [];
  const leftovers: string[] = [];
  for (const error of input.parsed) {
    const located = locateParsedError(input.draft, input.operations, error);
    if (!located) {
      const cleaned = cleanGoogleMessage(error.message);
      if (cleaned) leftovers.push(cleaned);
      continue;
    }
    fields.push({ ...located, message: fieldMessage(error) });
  }
  const fieldErrors = mergeFieldErrors(fields);
  let summary = summarizeFieldErrors(fieldErrors, input.fallback);
  if (leftovers.length && fieldErrors.length) {
    summary = `${summary}其余：${leftovers[0]}`;
  } else if (!fieldErrors.length && leftovers.length) {
    summary = leftovers.join('；');
  }
  return { summary: summary || input.fallback, fieldErrors };
}

/**
 * 从请求异常里取出已解析的 Google 错误。普通 Error 返回空数组。
 */
export function parsedErrorsFrom(error: unknown): GoogleAdsParsedError[] {
  if (!error || typeof error !== 'object' || !('responseData' in error)) return [];
  return googleAdsParsedErrors((error as { responseData?: unknown }).responseData);
}

/**
 * 从请求异常里取出当时发出的 mutateOperations。
 */
export function operationsFrom(error: unknown): unknown[] {
  if (!error || typeof error !== 'object' || !('requestBody' in error)) return [];
  const body = asRecord((error as { requestBody?: unknown }).requestBody);
  return Array.isArray(body.mutateOperations) ? body.mutateOperations : [];
}

/** 预览页摘要：点名第几条，不暴露 mutate_operations 下标。 */
export function summarizeFieldErrors(fields: SubmitFieldError[], fallback: string): string {
  if (!fields.length) return fallback;
  if (fields.length === 1) return `${fieldPlace(fields[0])}未通过 Google 审核，原因已标在对应内容上。`;
  const names = fields.slice(0, 4).map(fieldPlace).join('、');
  const extra = fields.length > 4 ? `等 ${fields.length} 处` : `${fields.length} 处`;
  return `有 ${extra}未通过 Google 审核（${names}），原因已标在对应内容上。`;
}

/** 给人看的位置，例如「关键词第 1 条」。 */
export function fieldPlace(field: Pick<SubmitFieldError, 'kind' | 'index'>): string {
  const label = FIELD_LABEL[field.kind] ?? '内容';
  if (SINGLE_FIELDS.has(field.kind)) return label;
  return `${label}第 ${field.index + 1} 条`;
}

function locateParsedError(
  draft: AdDraft,
  operations: unknown[],
  error: GoogleAdsParsedError,
): Pick<SubmitFieldError, 'kind' | 'index'> | null {
  if (error.operationIndex == null) return null;
  const operation = asRecord(operations[error.operationIndex]);
  if (!Object.keys(operation).length) return null;
  const located = locateOperation(draft, operation, error.path);
  if (!located) return null;
  if (!withinDraft(draft, located.kind, located.index)) return null;
  return located;
}

function locateOperation(
  draft: AdDraft,
  operation: Record<string, unknown>,
  path: GoogleAdsParsedError['path'],
): Pick<SubmitFieldError, 'kind' | 'index'> | null {
  if (operation.adGroupCriterionOperation) {
    const text = keywordText(operationCreate(operation, 'adGroupCriterionOperation'));
    return text ? matchText('keyword', (draft.keywords ?? []).map((item) => item.text), text) : null;
  }
  if (operation.campaignCriterionOperation) {
    const create = operationCreate(operation, 'campaignCriterionOperation');
    if (create.negative === true && create.keyword) {
      const text = keywordText(create);
      return text ? matchText('negativeKeyword', (draft.negativeKeywords ?? []).map((item) => item.text), text) : null;
    }
    if (create.language) return { kind: 'language', index: 0 };
    if (create.location) return { kind: 'geo', index: 0 };
    return null;
  }
  if (operation.adGroupAdOperation) {
    const headlineIndex = pathIndex(path, 'headlines');
    if (headlineIndex != null) return { kind: 'headline', index: headlineIndex };
    const descriptionIndex = pathIndex(path, 'descriptions');
    if (descriptionIndex != null) return { kind: 'description', index: descriptionIndex };
    return { kind: 'ad', index: 0 };
  }
  if (operation.assetOperation || operation.campaignAssetOperation) {
    const name = operation.assetOperation ? 'assetOperation' : 'campaignAssetOperation';
    return locateAsset(operationCreate(operation, name));
  }
  if (operation.campaignOperation) return { kind: 'campaign', index: 0 };
  if (operation.campaignBudgetOperation) return { kind: 'budget', index: 0 };
  return null;
}

function locateAsset(create: Record<string, unknown>): Pick<SubmitFieldError, 'kind' | 'index'> | null {
  const id = tempAssetId(create);
  if (id == null) return null;
  if (id <= -200 && id > -220) return { kind: 'logo', index: -id - 200 };
  if (id <= -100 && id > -120) return { kind: 'image', index: -id - 100 };
  if (id === -90) return { kind: 'businessName', index: 0 };
  if (id === -80) return { kind: 'promotion', index: 0 };
  if (id <= -60 && id > -80) return { kind: 'structuredSnippet', index: -id - 60 };
  if (id <= -40 && id > -60) return { kind: 'callout', index: -id - 40 };
  if (id <= -10 && id > -40) return { kind: 'sitelink', index: -id - 10 };
  return null;
}

function withinDraft(draft: AdDraft, kind: SubmitFieldKind, index: number): boolean {
  if (index < 0) return false;
  if (kind === 'keyword') return index < (draft.keywords ?? []).length;
  if (kind === 'negativeKeyword') return index < (draft.negativeKeywords ?? []).length;
  if (kind === 'headline') return index < (draft.headlines ?? []).length;
  if (kind === 'description') return index < (draft.descriptions ?? []).length;
  if (kind === 'sitelink') return index < (draft.sitelinks ?? []).length;
  if (kind === 'callout') return index < (draft.callouts ?? []).length;
  if (kind === 'structuredSnippet') return index < (draft.structuredSnippets ?? []).length;
  if (kind === 'image') return index < (draft.imageUrls ?? []).length;
  if (kind === 'logo') return index < (draft.logoUrls ?? []).length;
  return SINGLE_FIELDS.has(kind);
}

function matchText(
  kind: SubmitFieldKind,
  texts: string[],
  text: string,
): Pick<SubmitFieldError, 'kind' | 'index'> | null {
  const wanted = text.trim();
  const index = texts.findIndex((item) => item.trim() === wanted);
  if (index < 0) return null;
  return { kind, index };
}

function keywordText(create: Record<string, unknown>): string {
  const keyword = asRecord(create.keyword);
  return typeof keyword.text === 'string' ? keyword.text : '';
}

function operationCreate(operation: Record<string, unknown>, name: string): Record<string, unknown> {
  return asRecord(asRecord(operation[name]).create);
}

function tempAssetId(create: Record<string, unknown>): number | null {
  const raw = typeof create.resourceName === 'string'
    ? create.resourceName
    : typeof create.asset === 'string'
      ? create.asset
      : '';
  const matched = raw.match(/\/assets\/(-?\d+)$/);
  if (!matched) return null;
  const id = Number(matched[1]);
  return Number.isFinite(id) ? id : null;
}

function pathIndex(path: GoogleAdsParsedError['path'], name: string): number | null {
  const hit = [...path].reverse().find((part) => part.name === name || part.name === toCamel(name));
  return hit && typeof hit.index === 'number' ? hit.index : null;
}

function toCamel(value: string): string {
  return value.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

function fieldMessage(error: GoogleAdsParsedError): string {
  if (isPolicyError(error)) {
    const hint = policyHint(error);
    const subject = error.violatingText.trim();
    const quoted = subject ? `（「${subject.slice(0, 80)}」）` : '';
    return hint
      ? `违反了广告策略：${hint}${quoted}。请改写或删除后再发布。`
      : `违反了广告策略${quoted}。请改写或删除后再发布。`;
  }
  const text = cleanGoogleMessage(error.message);
  if (!text) return 'Google Ads 拒绝了这项内容，请修改后再发布。';
  return /请修改|请改写|请删除/.test(text) ? text : `${text}请修改后再发布。`;
}

function isPolicyError(error: GoogleAdsParsedError): boolean {
  return /POLICY_ERROR|policyViolation|policy_violation|违反了策略|PolicyViolation/i.test(
    `${error.errorCode} ${error.message}`,
  );
}

function policyHint(error: GoogleAdsParsedError): string {
  const mapped = POLICY_LABELS[error.policyName.trim()];
  if (mapped) return mapped;
  const description = error.policyDescription.trim();
  if (description && description.length <= 40 && !/policy was violated|PolicyViolation|违反了策略/i.test(description)) {
    return description;
  }
  return '';
}

function cleanGoogleMessage(message: string): string {
  return message
    .replace(/请参阅\s*PolicyViolationDetails.*/i, '')
    .replace(/See PolicyViolationDetails.*/i, '')
    .replace(/@\S+/g, '')
    .replace(/\([^)]*(?:POLICY_ERROR|policyViolationError)[^)]*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function mergeFieldErrors(fields: SubmitFieldError[]): SubmitFieldError[] {
  const merged = new Map<string, SubmitFieldError>();
  for (const field of fields) {
    const key = `${field.kind}:${field.index}`;
    const previous = merged.get(key);
    if (!previous) {
      merged.set(key, field);
      continue;
    }
    if (!previous.message.includes(field.message)) {
      merged.set(key, { ...previous, message: `${previous.message}；${field.message}` });
    }
  }
  return [...merged.values()];
}

function isSubmitFieldError(value: unknown): value is SubmitFieldError {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<SubmitFieldError>;
  return FIELD_KINDS.has(row.kind as SubmitFieldKind)
    && typeof row.index === 'number'
    && Number.isInteger(row.index)
    && row.index >= 0
    && typeof row.message === 'string'
    && row.message.trim().length > 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
