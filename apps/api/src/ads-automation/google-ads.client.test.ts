import assert from 'assert';
import {
  buildGoogleAdsCredentials,
  googleAdsErrorMessage,
  parseChildAccounts,
  readCreatedResources,
  type GoogleAdsAppConfig,
} from './google-ads.client';

const baseApp: GoogleAdsAppConfig = {
  developerToken: 'env-dev',
  clientId: 'env-client',
  clientSecret: 'env-secret',
  refreshToken: 'env-refresh',
  loginCustomerId: '1111111111',
  apiVersion: 'v26',
};

const envCreds = buildGoogleAdsCredentials(baseApp, {
  mccCustomerId: '2222222222',
  loginCustomerId: '2222222222',
  refreshToken: '',
});
assert.ok(envCreds);
assert.strictEqual(envCreds!.clientId, 'env-client');
assert.strictEqual(envCreds!.refreshToken, 'env-refresh');
assert.strictEqual(envCreds!.loginCustomerId, '2222222222');

const customCreds = buildGoogleAdsCredentials(baseApp, {
  mccCustomerId: '3333333333',
  loginCustomerId: '3333333333',
  refreshToken: 'marshall-refresh',
  oauthClientId: 'marshall-client',
  oauthClientSecret: 'marshall-secret',
  developerToken: 'marshall-dev',
});
assert.ok(customCreds);
assert.strictEqual(customCreds!.clientId, 'marshall-client');
assert.strictEqual(customCreds!.clientSecret, 'marshall-secret');
assert.strictEqual(customCreds!.developerToken, 'marshall-dev');
assert.strictEqual(customCreds!.refreshToken, 'marshall-refresh');

assert.strictEqual(
  buildGoogleAdsCredentials(baseApp, {
    mccCustomerId: '3333333333',
    loginCustomerId: '3333333333',
    refreshToken: '',
    oauthClientId: 'marshall-client',
    oauthClientSecret: 'marshall-secret',
    developerToken: 'marshall-dev',
  }),
  null,
  '自定义项目缺少 refresh token 时应失败',
);

assert.deepStrictEqual(
  readCreatedResources({
    mutateOperationResponses: [
      { campaignBudgetResult: { resourceName: 'customers/1305125178/campaignBudgets/11' } },
      { campaignResult: { resourceName: 'customers/1305125178/campaigns/22' } },
      { campaignResult: { resourceName: 'customers/1305125178/campaigns/-2' } },
    ],
  }),
  {
    budget: 'customers/1305125178/campaignBudgets/11',
    campaign: 'customers/1305125178/campaigns/22',
  },
);

assert.strictEqual(
  googleAdsErrorMessage(
    { error: { message: 'Request contains an invalid argument.', details: [{ errors: [{ message: 'The campaign name is already used.' }] }] } },
    '失败',
  ),
  'The campaign name is already used.',
);

const children = parseChildAccounts([
  { customerClient: { clientCustomer: 'customers/111', status: 'ENABLED', manager: true, currencyCode: 'USD', timeZone: 'America/Los_Angeles' } },
  { customerClient: { clientCustomer: 'customers/2223334444', descriptiveName: '  B07  ', status: 'SUSPENDED', manager: false, currencyCode: 'USD', timeZone: 'Asia/Shanghai' } },
]);
assert.strictEqual(children.length, 1);
assert.strictEqual(children[0].customerId, '2223334444');
assert.strictEqual(children[0].descriptiveName, 'B07');
assert.strictEqual(children[0].googleStatus, 'SUSPENDED');

console.log('google-ads.client.test.ts: ok');
