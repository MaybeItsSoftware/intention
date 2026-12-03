import crypto from 'node:crypto';
import { config, findTopUp, hasGooglePlayKeylessAuth } from './config.js';
import { VerificationError } from './apple.js';
import { fetchWithTimeout } from './http.js';

// Google Play purchase verification for a consumable coaching-credit top-up,
// via the Play Developer API.
//
// The client sends { purchaseToken, productId } straight from Play Billing.
// A purchase token means nothing on its own — it has to be exchanged with
// Google for the purchase's real state, which is what this does. There is no
// "subscription status" for a one-time product: Google's equivalent is the
// one-time-products endpoint (purchaseState/consumptionState), not
// subscriptionsv2.

const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

let cachedAccessToken = null;

export function resetGoogleAccessTokenCache() {
  cachedAccessToken = null;
}

// Every Google call is bounded, and a timeout reads as upstream_unavailable
// (503): the purchase may be perfectly good, so the client keeps the token
// and retries, and Pub/Sub redelivers a webhook that got a non-2xx.
const GOOGLE_TIMEOUT_MS = 15_000;

function googleFetch(url, options, what) {
  return fetchWithTimeout(url, options, {
    timeoutMs: GOOGLE_TIMEOUT_MS,
    onTimeout: () => new VerificationError(`${what} timed out`, 'upstream_unavailable')
  });
}

async function fetchMetadataAccessToken() {
  const { metadataTokenUrl, impersonateServiceAccount, iamCredentialsBaseUrl } = config.google;
  const metaUrl = new URL(metadataTokenUrl);
  if (!impersonateServiceAccount) {
    metaUrl.searchParams.set('scopes', ANDROID_PUBLISHER_SCOPE);
  }
  const metaRes = await googleFetch(metaUrl.toString(), {
    headers: { 'Metadata-Flavor': 'Google' }
  }, 'GCP metadata access token');
  if (!metaRes.ok) {
    throw new VerificationError(`GCP metadata access token ${metaRes.status}`, 'upstream_unavailable');
  }
  const metaData = await metaRes.json();
  if (!metaData?.access_token) {
    throw new VerificationError('GCP metadata server returned no access_token', 'upstream_unavailable');
  }

  if (!impersonateServiceAccount) {
    return {
      value: metaData.access_token,
      expiresAt: Date.now() + Number(metaData.expires_in || 3600) * 1000
    };
  }

  const base = iamCredentialsBaseUrl.replace(/\/+$/, '');
  const url = `${base}/v1/projects/-/serviceAccounts/${encodeURIComponent(impersonateServiceAccount)}:generateAccessToken`;
  const impRes = await googleFetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${metaData.access_token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ scope: [ANDROID_PUBLISHER_SCOPE] })
  }, 'GCP IAM service account impersonation');
  if (!impRes.ok) {
    throw new VerificationError(`GCP IAM generateAccessToken ${impRes.status}`, 'upstream_unavailable');
  }
  const impData = await impRes.json();
  if (!impData?.accessToken) {
    throw new VerificationError('GCP IAM generateAccessToken returned no accessToken', 'upstream_unavailable');
  }
  const parsedExpiry = impData.expireTime ? Date.parse(impData.expireTime) : NaN;
  const expiresAt = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + 3600_000;
  return { value: impData.accessToken, expiresAt };
}

// Service-account OAuth2: prefer keyless GCP Cloud Run metadata/impersonation
// when configured, falling back to static RS256 JWT signing with GOOGLE_PRIVATE_KEY.
// Cached until shortly before it expires.
async function accessToken() {
  const modeKey = hasGooglePlayKeylessAuth()
    ? `meta:${config.google.impersonateServiceAccount || 'default'}`
    : `key:${config.google.clientEmail}`;
  if (cachedAccessToken && cachedAccessToken.modeKey === modeKey && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.value;
  }

  if (hasGooglePlayKeylessAuth()) {
    const token = await fetchMetadataAccessToken();
    cachedAccessToken = { modeKey, ...token };
    return cachedAccessToken.value;
  }

  const { clientEmail, privateKey } = config.google;
  if (!clientEmail || !privateKey) {
    throw new VerificationError('Play Developer API is not configured', 'upstream_unavailable');
  }

  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: clientEmail,
    scope: ANDROID_PUBLISHER_SCOPE,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  };
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const signingInput = `${encode(header)}.${encode(claims)}`;
  let signature;
  try {
    signature = crypto.sign('sha256', Buffer.from(signingInput), privateKey).toString('base64url');
  } catch (e) {
    // A malformed GOOGLE_PRIVATE_KEY — our misconfiguration, not the
    // purchase's fault, so the client keeps the purchase and retries.
    throw new VerificationError(`Play service-account key is unreadable: ${e.message}`, 'upstream_unavailable');
  }
  const assertion = `${signingInput}.${signature}`;

  const res = await googleFetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  }, 'Google token exchange');
  if (!res.ok) {
    throw new VerificationError(`Google token exchange ${res.status}`, 'upstream_unavailable');
  }
  const data = await res.json();
  cachedAccessToken = {
    modeKey,
    value: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000
  };
  return cachedAccessToken.value;
}

function productsUrl(productId, purchaseToken) {
  return `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/`
    + `${encodeURIComponent(config.google.packageName)}/purchases/products/`
    + `${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}`;
}

// purchaseState: 0 purchased, 1 canceled, 2 pending. Only a completed
// purchase is creditable — a consumable has no renewal/grace concept.
const CREDITABLE_PURCHASE_STATE = 0;

// purchaseType is only present for non-standard purchases: 0 test (licence
// tester), 1 promo code, 2 rewarded.
const PURCHASE_TYPE_PROMO = 1;

// A promo code is minted in Play Console in a fixed, exhaustible quantity and
// is redeemable exactly once, so it is every bit as controlled a grant as a
// sale — which is why, unlike a licence-tester or rewarded purchase, it is
// creditable on production. Handing a tester real credit against the real
// ledger is the entire point of it.
export function isPromoPlayPurchase(data) {
  return Number(data?.purchaseType) === PURCHASE_TYPE_PROMO;
}

// The creditability rules over the Play Developer API's purchase record.
// Exported so the rules are testable without the network exchange around them.
export function assertCreditablePlayPurchase(data) {
  if (Number(data.purchaseState) !== CREDITABLE_PURCHASE_STATE) {
    throw new VerificationError('that purchase was cancelled or is still pending');
  }
  // Test and rewarded purchases moved no real money and are neither scarce
  // nor auditable after the fact, so they stay behind the dev/staging opt-in.
  if (data.purchaseType !== undefined
      && !isPromoPlayPurchase(data)
      && !config.google.allowTestPurchases) {
    throw new VerificationError('test and rewarded purchases are not creditable');
  }
  // A code is redeemed in the Play Store app, never through this app's own
  // launchBillingFlow, so there is no obfuscatedAccountId on it to key a
  // balance by. The client asserts its own at verify time for those (see
  // verifyEndpoint in app.js); every other purchase must still carry one,
  // or a tampered client could re-point a real sale at another subject.
  if (!data.obfuscatedExternalAccountId && !isPromoPlayPurchase(data)) {
    throw new VerificationError('purchase has no linked account token');
  }
}

/**
 * @returns {{ productId, creditId, purchaseToken, obfuscatedExternalAccountId, isPromo }}
 */
export async function verifyGooglePurchase(receipt) {
  const purchaseToken = receipt && receipt.purchaseToken;
  const productId = (receipt && receipt.productId) || '';
  if (!purchaseToken) throw new VerificationError('purchase token missing');
  if (!productId || !findTopUp('google', productId)) {
    throw new VerificationError('purchase is for an unknown product', 'server_misconfigured');
  }

  if (config.allowUnverifiedReceipts) {
    return {
      productId,
      creditId: purchaseToken.slice(0, 64),
      purchaseToken,
      obfuscatedExternalAccountId: `dev:${purchaseToken.slice(0, 32)}`,
      isPromo: false
    };
  }

  const token = await accessToken();
  const res = await googleFetch(productsUrl(productId, purchaseToken),
    { headers: { authorization: `Bearer ${token}` } }, 'Play Developer API');
  if (res.status === 404 || res.status === 410) {
    throw new VerificationError('Google has no record of that purchase');
  }
  if (!res.ok) {
    throw new VerificationError(`Play Developer API ${res.status}`, 'upstream_unavailable');
  }
  const data = await res.json();

  assertCreditablePlayPurchase(data);

  return {
    productId,
    creditId: String(data.orderId || purchaseToken),
    purchaseToken,
    obfuscatedExternalAccountId: data.obfuscatedExternalAccountId || '',
    isPromo: isPromoPlayPurchase(data)
  };
}

// Marks a one-time product as consumed so it becomes purchasable again for
// this user — Google's own authoritative "this token is spent" record.
// Belt-and-braces alongside the server's own idempotency key, not the
// primary guard against double-crediting (see store.js).
export async function consumePurchase(productId, purchaseToken) {
  const token = await accessToken();
  const res = await googleFetch(`${productsUrl(productId, purchaseToken)}:consume`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` }
  }, 'Play Developer API consume');
  if (!res.ok) {
    throw new VerificationError(`Play Developer API consume ${res.status}`, 'upstream_unavailable');
  }
}
