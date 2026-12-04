/**
 * 判断 Google Ads 报错是否为「无权限 / 未授权 / 账号不可用」类，应回退 Sheet 而非整批失败。
 */
export function isGoogleAdsPermissionError(message: string): boolean {
  const text = (message || '').trim();
  if (!text) return false;
  return (
    /PERMISSION_DENIED/i.test(text) ||
    /AUTHORIZATION_ERROR/i.test(text) ||
    /USER_PERMISSION_DENIED/i.test(text) ||
    /CUSTOMER_NOT_ENABLED/i.test(text) ||
    /NOT_ADS_USER/i.test(text) ||
    /CUSTOMER_NOT_FOUND/i.test(text) ||
    /GOOGLE_ADS_SERVICE[_\s]?NOT[_\s]?ENABLED/i.test(text) ||
    /没有权限|无权限|未授权|无权访问|access\s*denied/i.test(text) ||
    /缺少刷新令牌|还不能调用 Google Ads|找不到这条 MCC/i.test(text)
  );
}

/**
 * 面向结算页的简短说明
 */
export function googleAdsPermissionFallbackHint(message?: string): string {
  if (message && isGoogleAdsPermissionError(message)) {
    return '该 MCC/子账号无 Google Ads API 权限，已沿用 Sheet/库内广告费';
  }
  return message?.trim() || '同步失败';
}
