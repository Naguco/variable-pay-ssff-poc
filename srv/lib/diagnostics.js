'use strict';

/**
 * Bounded, credential-redacted diagnostics for remote-call failures. Never log whole
 * Error/Axios objects: they can contain credentials, cookies and tokens.
 */

const MAX_TEXT_LENGTH = 2000;
const MAX_DEPTH = 5;
const MAX_ARRAY_ENTRIES = 10;
const MAX_OBJECT_ENTRIES = 40;
const MAX_ERROR_CHAIN = 8;

const SENSITIVE_KEY = /authorization|cookie|password|passwd|secret|token|api[-_]?key|credential/i;
const SAFE_RESPONSE_HEADERS = new Set([
  'content-type', 'www-authenticate', 'x-correlation-id', 'x-request-id', 'request-id', 'traceparent', 'sap-message'
]);

const URL_USERINFO = /(https?:\/\/)[^\s/]+@/gi;
// Keeps the scheme and challenge parameters (realm, error, authorization_uri) of WWW-Authenticate.
const AUTH_HEADER_VALUE = /\b(Bearer|Basic)\s+(?!realm\s*=|error\s*=|authorization_uri\s*=)[A-Za-z0-9._~+/=-]+/gi;
const SECRET_ASSIGNMENT = new RegExp(
  '((?:access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|api[_-]?key|authorization|cookie|secret|token)'
  + '\\s*[=:]\\s*)(?:"[^"]*"|\'[^\']*\'|[^\\s,;&]+)', 'gi');

const REDACTED = '[REDACTED]';
const AUTHENTICATION_HINT = 'Remote authentication rejected. Check the destination authentication, '
  + 'credentials/API-key header, and remote API permissions.';

function redactText(value, secrets = []) {
  let text = String(value);
  for (const secret of secrets) if (secret) text = text.split(String(secret)).join(REDACTED);
  return text
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(AUTH_HEADER_VALUE, `$1 ${REDACTED}`)
    .replace(SECRET_ASSIGNMENT, `$1${REDACTED}`)
    .slice(0, MAX_TEXT_LENGTH);
}

/** Recursively redacts sensitive keys and secret-looking text, truncating large structures. */
function redactValue(value, secrets = [], depth = 0) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redactText(value, secrets);
  if (depth >= MAX_DEPTH) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY_ENTRIES).map(entry => redactValue(entry, secrets, depth + 1));
  if (typeof value !== 'object') return String(value);
  return Object.fromEntries(Object.entries(value).slice(0, MAX_OBJECT_ENTRIES).map(([key, entry]) => [
    key, SENSITIVE_KEY.test(key) ? REDACTED : redactValue(entry, secrets, depth + 1)
  ]));
}

/** Removes user info and sensitive query parameters; relative URLs stay relative. */
function sanitizeUrl(value, secrets = []) {
  if (!value) return undefined;
  try {
    const absolute = /^https?:\/\//i.test(value);
    const url = new URL(value, 'https://relative.invalid');
    url.username = '';
    url.password = '';
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_KEY.test(key)) url.searchParams.set(key, REDACTED);
    }
    return redactText(absolute ? url.toString() : `${url.pathname}${url.search}`, secrets);
  } catch {
    return redactText(value, secrets);
  }
}

const lowerCaseEntries = headers => Object.entries(headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]);

/** CAP wraps the HTTP error in `error.reason`; other clients use `error.cause`. Handles cycles. */
function errorChain(error) {
  const chain = [];
  const visit = node => {
    if (!node || typeof node !== 'object' || chain.includes(node) || chain.length >= MAX_ERROR_CHAIN) return;
    chain.push(node);
    visit(node.reason);
    visit(node.cause);
  };
  visit(error);
  return chain;
}

/** Safe-to-log summary of a remote failure: statuses, request URL, header names and a redacted body. */
function remoteErrorDetails(error) {
  const chain = errorChain(error);
  const request = chain.find(node => node.request?.url)?.request;
  const response = chain.find(node => node.response?.status)?.response;

  const requestHeaders = lowerCaseEntries(request?.headers);
  const secrets = requestHeaders
    .filter(([key, value]) => SENSITIVE_KEY.test(key) && typeof value === 'string')
    .map(([, value]) => value);
  const authorization = requestHeaders.find(([key]) => key === 'authorization')?.[1];
  const responseHeaders = Object.fromEntries(
    lowerCaseEntries(response?.headers).filter(([key]) => SAFE_RESPONSE_HEADERS.has(key)));

  return {
    errorType: error?.name || 'Error',
    capStatus: error?.statusCode ?? error?.status,
    remoteStatus: response?.status,
    errorMessages: chain.map(node => redactText(node.message || node.code || 'Unknown error', secrets)),
    actualRequestUrl: sanitizeUrl(request?.url, secrets),
    requestHeaderNames: requestHeaders.map(([key]) => key),
    authorizationScheme: typeof authorization === 'string' ? authorization.split(/\s/)[0] : 'not present in error details',
    responseStatusText: redactValue(response?.statusText, secrets),
    responseHeaders: redactValue(responseHeaders, secrets),
    responseBody: responseBodyText(response, secrets),
    hint: response?.status === 401 ? AUTHENTICATION_HINT : undefined
  };
}

function responseBodyText(response, secrets) {
  const body = redactValue(response?.body ?? response?.data, secrets);
  if (body == null) return undefined;
  return (typeof body === 'string' ? body : JSON.stringify(body)).slice(0, MAX_TEXT_LENGTH);
}

module.exports = { redactValue, sanitizeUrl, remoteErrorDetails };
