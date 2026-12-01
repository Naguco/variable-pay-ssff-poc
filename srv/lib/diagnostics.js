'use strict';

const SENSITIVE = /authorization|cookie|password|passwd|secret|token|api[-_]?key|credential/i;
const RESPONSE_HEADERS = new Set(['content-type', 'www-authenticate', 'x-correlation-id', 'x-request-id', 'request-id', 'traceparent', 'sap-message']);
const LIMIT = 2000;

function redactText(value, secrets = []) {
  let text = String(value);
  for (const secret of secrets) if (secret) text = text.split(String(secret)).join('[REDACTED]');
  return text
    .replace(/(https?:\/\/)[^\s/]+@/gi, '$1[REDACTED]@')
    .replace(/\b(Bearer|Basic)\s+(?!realm\s*=|error\s*=|authorization_uri\s*=)[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/((?:access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|api[_-]?key|authorization|cookie|secret|token)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1[REDACTED]')
    .slice(0, LIMIT);
}

function redactValue(value, secrets = [], depth = 0) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redactText(value, secrets);
  if (depth >= 5) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, 10).map(entry => redactValue(entry, secrets, depth + 1));
  if (typeof value !== 'object') return String(value);
  return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, entry]) => [
    key, SENSITIVE.test(key) ? '[REDACTED]' : redactValue(entry, secrets, depth + 1)
  ]));
}

function sanitizeUrl(value, secrets = []) {
  if (!value) return undefined;
  try {
    const absolute = /^https?:\/\//i.test(value);
    const url = new URL(value, 'https://relative.invalid');
    url.username = ''; url.password = '';
    for (const key of [...url.searchParams.keys()]) if (SENSITIVE.test(key)) url.searchParams.set(key, '[REDACTED]');
    return redactText(absolute ? url.toString() : `${url.pathname}${url.search}`, secrets);
  } catch { return redactText(value, secrets); }
}

function headerEntries(headers) {
  return Object.entries(headers || {}).map(([key, value]) => [key.toLowerCase(), value]);
}

/** CAP wraps the HTTP error in error.reason; other clients use error.cause.
 * Never serialize whole Error/Axios objects: they can contain credentials.
 */
function remoteErrorDetails(error) {
  const nodes = [];
  const seen = new Set();
  const visit = node => {
    if (!node || typeof node !== 'object' || seen.has(node) || nodes.length >= 8) return;
    seen.add(node); nodes.push(node); visit(node.reason); visit(node.cause);
  };
  visit(error);
  const request = nodes.find(node => node.request?.url)?.request;
  const response = nodes.find(node => node.response?.status)?.response;
  const headers = headerEntries(request?.headers);
  const secrets = headers.filter(([key]) => SENSITIVE.test(key)).flatMap(([, value]) => typeof value === 'string' ? [value] : []);
  const authorization = headers.find(([key]) => key === 'authorization')?.[1];
  const challenges = Object.fromEntries(headerEntries(response?.headers).filter(([key]) => RESPONSE_HEADERS.has(key)));
  const responseBody = redactValue(response?.body ?? response?.data, secrets);
  const bodyText = responseBody == null ? undefined : (typeof responseBody === 'string' ? responseBody : JSON.stringify(responseBody)).slice(0, LIMIT);
  return {
    errorType: error?.name || 'Error', capStatus: error?.statusCode ?? error?.status,
    remoteStatus: response?.status,
    errorMessages: nodes.map(node => redactText(node.message || node.code || 'Unknown error', secrets)),
    actualRequestUrl: sanitizeUrl(request?.url, secrets),
    requestHeaderNames: headers.map(([key]) => key),
    authorizationScheme: typeof authorization === 'string' ? authorization.split(/\s/)[0] : 'not present in error details',
    responseStatusText: redactValue(response?.statusText, secrets),
    responseHeaders: redactValue(challenges, secrets), responseBody: bodyText,
    hint: response?.status === 401 ? 'Remote authentication rejected. Check the destination authentication, credentials/API-key header, and remote API permissions.' : undefined
  };
}

module.exports = { redactValue, sanitizeUrl, remoteErrorDetails };
