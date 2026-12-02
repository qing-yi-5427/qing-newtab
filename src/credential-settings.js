/** A saved token belongs to the HTTP origin for which it was entered. */
export function apiOrigin(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.origin : '';
  } catch { return ''; }
}

export function mergeCredentialSettings(current, patch, expectedOrigin) {
  const next = { ...current, ...patch };
  const origin = apiOrigin(next.llmBaseUrl);
  const oldOrigin = current.llmApiKeyOrigin ?? apiOrigin(current.llmBaseUrl);
  if (Object.hasOwn(patch, 'llmApiKey') && expectedOrigin !== undefined && expectedOrigin !== origin) {
    throw new Error('接口地址已变更，请重新打开设置并填写对应密钥。');
  }
  const newKey = Object.hasOwn(patch, 'llmApiKey') && (expectedOrigin === origin || patch.llmApiKey !== current.llmApiKey);
  next.llmApiKey = origin && (newKey || oldOrigin === origin) ? (next.llmApiKey || '') : '';
  next.llmApiKeyOrigin = next.llmApiKey ? origin : '';
  return next;
}
