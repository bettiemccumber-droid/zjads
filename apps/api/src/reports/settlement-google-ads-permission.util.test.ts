import assert from 'assert';
import {
  googleAdsPermissionFallbackHint,
  isGoogleAdsPermissionError,
} from './settlement-google-ads-permission.util';

assert.strictEqual(isGoogleAdsPermissionError('PERMISSION_DENIED: The caller does not have permission'), true);
assert.strictEqual(isGoogleAdsPermissionError('CUSTOMER_NOT_ENABLED'), true);
assert.strictEqual(isGoogleAdsPermissionError('AUTHORIZATION_ERROR: USER_PERMISSION_DENIED'), true);
assert.strictEqual(isGoogleAdsPermissionError('该 MCC 还不能调用 Google Ads'), true);
assert.strictEqual(isGoogleAdsPermissionError('Request contains an invalid argument.'), false);
assert.strictEqual(isGoogleAdsPermissionError('quota exceeded'), false);

assert.strictEqual(
  googleAdsPermissionFallbackHint('PERMISSION_DENIED'),
  '该 MCC/子账号无 Google Ads API 权限，已沿用 Sheet/库内广告费',
);
assert.strictEqual(googleAdsPermissionFallbackHint('timeout'), 'timeout');

console.log('settlement-google-ads-permission.util.test.ts: ok');
