import assert from 'assert';
import { AdDraft } from './ads-automation.util';
import { acknowledgePolicySave, googleAdsParsedErrors } from './google-ads.client';
import { packSubmitError, resolveSubmitFieldErrors, unpackSubmitError } from './submit-field-error';

const policyBody = {
  error: {
    message: 'Request contains an invalid argument.',
    details: [
      {
        errors: [
          {
            errorCode: { policyViolationError: 'POLICY_ERROR' },
            message: '违反了策略。请参阅PolicyViolationDetails以获取更多详细信息。',
            trigger: { stringValue: '4.8 stars by buyers' },
            location: {
              fieldPathElements: [
                { fieldName: 'mutate_operations', index: 17 },
                { fieldName: 'ad_group_criterion_operation' },
                { fieldName: 'create' },
                { fieldName: 'keyword' },
                { fieldName: 'text' },
              ],
            },
            details: {
              policyViolationDetails: {
                externalPolicyDescription: 'Misleading content',
                key: { policyName: 'EDITORIAL', violatingText: '4.8 stars by buyers' },
              },
            },
          },
        ],
      },
    ],
  },
};

const parsed = googleAdsParsedErrors(policyBody);
assert.strictEqual(parsed.length, 1);
assert.strictEqual(parsed[0].operationIndex, 17);
assert.strictEqual(parsed[0].violatingText, '4.8 stars by buyers');
assert.strictEqual(parsed[0].policyName, 'EDITORIAL');

const operations: unknown[] = Array.from({ length: 17 }, () => ({ campaignCriterionOperation: { create: {} } }));
operations.push({
  adGroupCriterionOperation: {
    create: { keyword: { text: '4.8 stars by buyers', matchType: 'PHRASE' } },
  },
});

const draft = {
  keywords: [
    { text: '4.8 stars by buyers', matchType: 'PHRASE' },
    { text: 'shop running shoes', matchType: 'PHRASE' },
  ],
  negativeKeywords: [{ text: 'jobs', matchType: 'BROAD' }],
  headlines: ['Run today'],
  descriptions: ['Shop the latest pairs'],
  sitelinks: [],
  callouts: [],
  structuredSnippets: [],
} as unknown as AdDraft;

const located = resolveSubmitFieldErrors({
  draft,
  operations,
  parsed,
  fallback: '提交失败',
});
assert.strictEqual(located.fieldErrors.length, 1);
assert.strictEqual(located.fieldErrors[0].kind, 'keyword');
assert.strictEqual(located.fieldErrors[0].index, 0);
assert.match(located.fieldErrors[0].message, /编辑政策/);
assert.match(located.fieldErrors[0].message, /4\.8 stars by buyers/);
assert.match(located.summary, /关键词第 1 条/);
assert.doesNotMatch(located.summary, /mutate_operations/);

const packed = packSubmitError(located.summary, located.fieldErrors);
const unpacked = unpackSubmitError(packed);
assert.strictEqual(unpacked.summary, located.summary);
assert.strictEqual(unpacked.fieldErrors[0].kind, 'keyword');
assert.strictEqual(unpackSubmitError('普通失败说明').fieldErrors.length, 0);

const headlineError = googleAdsParsedErrors({
  error: {
    details: [
      {
        errors: [
          {
            errorCode: { stringLengthError: 'TOO_LONG' },
            message: 'The headline is too long.',
            location: {
              fieldPathElements: [
                { fieldName: 'mutate_operations', index: 0 },
                { fieldName: 'ad_group_ad_operation' },
                { fieldName: 'create' },
                { fieldName: 'ad' },
                { fieldName: 'responsive_search_ad' },
                { fieldName: 'headlines', index: 0 },
                { fieldName: 'text' },
              ],
            },
          },
        ],
      },
    ],
  },
});
const headlineHit = resolveSubmitFieldErrors({
  draft,
  operations: [{
    adGroupAdOperation: {
      create: { ad: { responsiveSearchAd: { headlines: [{ text: 'Run today' }] } } },
    },
  }],
  parsed: headlineError,
  fallback: '失败',
});
assert.strictEqual(headlineHit.fieldErrors[0].kind, 'headline');
assert.strictEqual(headlineHit.fieldErrors[0].index, 0);

const findingBody = {
  error: {
    details: [
      {
        errors: [
          {
            errorCode: { policyFindingError: 'POLICY_FINDING' },
            message: 'The resource has been disapproved since the policy summary includes policy topics of type PROHIBITED.',
            location: {
              fieldPathElements: [
                { fieldName: 'mutate_operations', index: 1 },
                { fieldName: 'ad_group_ad_operation' },
              ],
            },
            details: {
              policyFindingDetails: {
                policyTopicEntries: [{ type: 'PROHIBITED', topic: 'TRADEMARKS' }],
              },
            },
          },
        ],
      },
    ],
  },
};
const finding = googleAdsParsedErrors(findingBody);
assert.deepStrictEqual(finding[0].policyTopics, ['TRADEMARKS']);
const acked = acknowledgePolicySave({
  mutateOperations: [
    { campaignBudgetOperation: { create: { name: 'budget' } } },
    { campaignCriterionOperation: { create: { language: { languageConstant: 'languageConstants/1000' } } } },
    { adGroupAdOperation: { create: { status: 'ENABLED' } } },
    { assetOperation: { create: { name: 'sitelink' } } },
    { adGroupCriterionOperation: { create: { keyword: { text: 'grant cash', matchType: 'PHRASE' } } } },
  ],
}, findingBody);
assert.ok(acked);
assert.deepStrictEqual(acked?.topics, ['TRADEMARKS']);
const ackedOps = acked?.body.mutateOperations as Array<Record<string, any>>;
assert.deepStrictEqual(
  ackedOps[2].adGroupAdOperation.policyValidationParameter?.ignorablePolicyTopics,
  ['TRADEMARKS'],
);
assert.strictEqual(ackedOps[0].campaignBudgetOperation != null, true);
assert.strictEqual(ackedOps[1].campaignCriterionOperation.policyValidationParameter, undefined);
assert.strictEqual(ackedOps[3].assetOperation.policyValidationParameter, undefined);
assert.strictEqual(ackedOps[4].adGroupCriterionOperation.policyValidationParameter, undefined);
assert.strictEqual(ackedOps[4].adGroupCriterionOperation.exemptPolicyViolationKeys, undefined);
assert.strictEqual(acknowledgePolicySave({ mutateOperations: [] }, findingBody), null);

const exemptibleKeywordBody = {
  error: {
    details: [
      {
        errors: [
          {
            errorCode: { policyViolationError: 'POLICY_ERROR' },
            message: 'Policy error',
            location: {
              fieldPathElements: [
                { fieldName: 'mutate_operations', index: 1 },
                { fieldName: 'ad_group_criterion_operation' },
              ],
            },
            details: {
              policyViolationDetails: {
                isExemptible: true,
                key: { policyName: 'HEALTHCARE', violatingText: 'cash advance' },
              },
            },
          },
        ],
      },
    ],
  },
};
const keywordAcked = acknowledgePolicySave({
  mutateOperations: [
    { campaignCriterionOperation: { create: {} } },
    { adGroupCriterionOperation: { create: { keyword: { text: 'cash advance', matchType: 'PHRASE' } } } },
    { assetOperation: { create: { name: 'callout' } } },
  ],
}, exemptibleKeywordBody);
assert.ok(keywordAcked);
const keywordOps = keywordAcked?.body.mutateOperations as Array<Record<string, any>>;
assert.deepStrictEqual(keywordOps[1].adGroupCriterionOperation.exemptPolicyViolationKeys, [
  { policyName: 'HEALTHCARE', violatingText: 'cash advance' },
]);
assert.strictEqual(keywordOps[1].adGroupCriterionOperation.policyValidationParameter, undefined);
assert.strictEqual(keywordOps[0].campaignCriterionOperation.exemptPolicyViolationKeys, undefined);
assert.strictEqual(keywordOps[2].assetOperation.policyValidationParameter, undefined);

console.log('submit-field-error.test.ts: ok');
