import { ensureServerEnvLoaded } from '@/lib/env';
import { isValidCustomerId, normalizeCustomerId } from '@/lib/format';
import {
  classifyGoogleAdsHttpError,
  GoogleAdsApiError,
} from '@/lib/google-ads/errors';
import {
  evictCachedAccessToken,
  getValidAccessTokenFromEncryptedRefresh,
  getValidAccessTokenFromRawRefresh,
  getValidServiceAccountAccessToken,
  hasConfiguredServiceAccount,
} from '@/lib/google-ads/oauth';
import {
  buildCustomerProfileGaql,
  buildManagerChildCustomersGaql,
} from '@/lib/google-ads/queries';
import {
  acquireGoogleAdsQuotaSlot,
  withGoogleAdsRetry,
} from '@/lib/google-ads/rate-limiter';

const GOOGLE_ADS_API_BASE = 'https://googleads.googleapis.com';

export function getGoogleAdsApiVersion(): string {
  ensureServerEnvLoaded();
  const configured = (process.env.GOOGLE_ADS_API_VERSION || 'v26').trim();
  return /^v\d+(\.\d+)?$/i.test(configured) ? configured : 'v26';
}

/**
 * Builds request headers for Google Ads REST API calls.
 * Note: Per Google's September 9, 2026 Developer Token Sunset policy,
 * developer tokens are NOT required and API access is governed directly by
 * the Google Cloud Project's approved Google Ads API access level.
 */
function buildGoogleAdsHeaders(options: {
  accessToken: string;
  managerCustomerId?: string | null;
}): Record<string, string> {
  ensureServerEnvLoaded();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.accessToken}`,
    'Content-Type': 'application/json',
  };

  if (options.managerCustomerId) {
    const cleanMcc = normalizeCustomerId(options.managerCustomerId);
    if (!isValidCustomerId(cleanMcc)) {
      throw new GoogleAdsApiError({
        statusCode: 400,
        category: 'INVALID_CUSTOMER_ID',
        message: `Invalid Manager Customer ID "${options.managerCustomerId}". Expected a 10-digit numeric MCC ID.`,
      });
    }
    headers['login-customer-id'] = cleanMcc;
  }

  // Optional legacy compatibility only if explicitly supplied; ignored by Google Ads API after Sept 9, 2026
  const legacyDevToken = (process.env.GOOGLE_ADS_DEVELOPER_TOKEN || '').trim();
  if (legacyDevToken) {
    headers['developer-token'] = legacyDevToken;
  }

  return headers;
}

export async function listAccessibleCustomerIds(
  accessToken: string
): Promise<string[]> {
  const version = getGoogleAdsApiVersion();
  await acquireGoogleAdsQuotaSlot('listAccessibleCustomers');

  return withGoogleAdsRetry(async () => {
    const response = await fetch(
      `${GOOGLE_ADS_API_BASE}/${version}/customers:listAccessibleCustomers`,
      {
        method: 'GET',
        headers: buildGoogleAdsHeaders({ accessToken }),
        cache: 'no-store',
      }
    );

    const bodyText = await response.text();
    if (!response.ok) {
      throw classifyGoogleAdsHttpError(
        response.status,
        bodyText,
        response.headers.get('retry-after')
      );
    }

    const parsed = JSON.parse(bodyText) as { resourceNames?: string[] };
    const resourceNames = Array.isArray(parsed.resourceNames)
      ? parsed.resourceNames
      : [];

    return resourceNames
      .map((rn) => rn.replace(/^customers\//i, '').trim())
      .filter((id) => /^\d{10}$/.test(id));
  });
}

export interface SearchStreamCallOptions {
  customerId: string;
  managerCustomerId?: string | null;
  query: string;
  accessToken?: string;
  refreshTokenEncrypted?: string | null;
  accountId?: number;
}

/**
 * Executes a GAQL query via Google Ads REST API `googleAds:searchStream`,
 * automatically handling expired access tokens with a single forced refresh retry.
 */
export async function executeGaqlSearchStream<TRow = Record<string, unknown>>(
  options: SearchStreamCallOptions
): Promise<TRow[]> {
  const cleanCustomerId = normalizeCustomerId(options.customerId);
  if (!isValidCustomerId(cleanCustomerId)) {
    throw new GoogleAdsApiError({
      statusCode: 400,
      category: 'INVALID_CUSTOMER_ID',
      message: `Invalid Google Ads Customer ID "${options.customerId}". Customer IDs must be 10 digits.`,
    });
  }

  const version = getGoogleAdsApiVersion();
  await acquireGoogleAdsQuotaSlot(cleanCustomerId);

  const runRequest = async (forceTokenRefresh: boolean): Promise<TRow[]> => {
    let token = options.accessToken;
    if (!token) {
      if (options.refreshTokenEncrypted) {
        token = await getValidAccessTokenFromEncryptedRefresh({
          refreshTokenEncrypted: options.refreshTokenEncrypted,
          accountId: options.accountId,
          forceRefresh: forceTokenRefresh,
        });
      } else if (hasConfiguredServiceAccount()) {
        token = await getValidServiceAccountAccessToken(forceTokenRefresh);
      } else {
        throw new GoogleAdsApiError({
          statusCode: 401,
          category: 'EXPIRED_REFRESH_TOKEN',
          message:
            'No refresh token or service account key is configured for this Google Ads account.',
        });
      }
    }

    const response = await fetch(
      `${GOOGLE_ADS_API_BASE}/${version}/customers/${cleanCustomerId}/googleAds:searchStream`,
      {
        method: 'POST',
        headers: buildGoogleAdsHeaders({
          accessToken: token,
          managerCustomerId: options.managerCustomerId,
        }),
        body: JSON.stringify({ query: options.query }),
        cache: 'no-store',
      }
    );

    const bodyText = await response.text();
    if (!response.ok) {
      throw classifyGoogleAdsHttpError(
        response.status,
        bodyText,
        response.headers.get('retry-after')
      );
    }

    if (!bodyText.trim()) return [];
    const chunks = JSON.parse(bodyText) as Array<{ results?: TRow[] }>;
    if (!Array.isArray(chunks)) return [];

    const rows: TRow[] = [];
    for (const chunk of chunks) {
      if (Array.isArray(chunk.results)) {
        rows.push(...chunk.results);
      }
    }
    return rows;
  };

  return withGoogleAdsRetry(async () => {
    try {
      return await runRequest(false);
    } catch (error) {
      // If cached access token expired mid-flight and we have an encrypted refresh token, force refresh once
      if (
        error instanceof GoogleAdsApiError &&
        error.category === 'EXPIRED_REFRESH_TOKEN' &&
        (options.refreshTokenEncrypted || hasConfiguredServiceAccount()) &&
        !options.accessToken
      ) {
        if (options.accountId) {
          evictCachedAccessToken(options.accountId);
        }
        return await runRequest(true);
      }
      throw error;
    }
  });
}

const GOOGLE_ADS_MONTH_ENUMS = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
] as const;

export interface GoogleAdsInvoiceItem {
  id?: string;
  type?: string;
  billingSetup?: string;
  paymentsAccountId?: string;
  paymentsProfileId?: string;
  issueDate?: string;
  dueDate?: string;
  currencyCode?: string;
  subtotalAmountMicros?: string | number;
  taxAmountMicros?: string | number;
  totalAmountMicros?: string | number;
  adjustmentsTotalAmountMicros?: string | number;
  pdfUrl?: string;
}

/**
 * Calls Google Ads Billing `InvoiceService.ListInvoices` REST endpoint
 * for accounts configured on Monthly Invoicing.
 */
export async function fetchCustomerMonthlyInvoices(options: {
  customerId: string;
  managerCustomerId?: string | null;
  billingSetupResourceName: string;
  issueYear: number;
  issueMonthOneBased: number;
  refreshTokenEncrypted?: string | null;
  accountId?: number;
}): Promise<GoogleAdsInvoiceItem[]> {
  const cleanCustomerId = normalizeCustomerId(options.customerId);
  if (!isValidCustomerId(cleanCustomerId)) return [];

  const monthEnum =
    GOOGLE_ADS_MONTH_ENUMS[
      Math.min(11, Math.max(0, options.issueMonthOneBased - 1))
    ];
  const version = getGoogleAdsApiVersion();
  await acquireGoogleAdsQuotaSlot(cleanCustomerId);

  let token: string;
  if (options.refreshTokenEncrypted) {
    token = await getValidAccessTokenFromEncryptedRefresh({
      refreshTokenEncrypted: options.refreshTokenEncrypted,
      accountId: options.accountId,
    });
  } else if (hasConfiguredServiceAccount()) {
    token = await getValidServiceAccountAccessToken();
  } else {
    return [];
  }

  const sp = new URLSearchParams({
    billingSetup: options.billingSetupResourceName,
    issueYear: String(options.issueYear),
    issueMonth: monthEnum,
  });

  const response = await fetch(
    `${GOOGLE_ADS_API_BASE}/${version}/customers/${cleanCustomerId}/invoices?${sp.toString()}`,
    {
      method: 'GET',
      headers: buildGoogleAdsHeaders({
        accessToken: token,
        managerCustomerId: options.managerCustomerId,
      }),
      cache: 'no-store',
    }
  );

  const bodyText = await response.text();
  if (!response.ok) {
    throw classifyGoogleAdsHttpError(
      response.status,
      bodyText,
      response.headers.get('retry-after')
    );
  }

  if (!bodyText.trim()) return [];
  const parsed = JSON.parse(bodyText) as { invoices?: GoogleAdsInvoiceItem[] };
  return Array.isArray(parsed.invoices) ? parsed.invoices : [];
}

export interface DiscoveredGoogleAdsCustomer {
  customerId: string;
  accountName: string;
  currencyCode: string;
  timezone: string;
  isManager: boolean;
  managerCustomerId: string | null;
  status: string;
}

interface CustomerProfileRow {
  customer?: {
    id?: string | number;
    descriptiveName?: string;
    currencyCode?: string;
    timeZone?: string;
    manager?: boolean;
    status?: string;
  };
}

interface CustomerClientRow {
  customerClient?: {
    id?: string | number;
    descriptiveName?: string;
    currencyCode?: string;
    timeZone?: string;
    level?: string | number;
    manager?: boolean;
    status?: string;
  };
}

/**
 * Queries a specific Google Ads Customer ID to verify real API connectivity and
 * fetch its authoritative account name, currency code, timezone, and MCC flag.
 */
export async function fetchCustomerProfile(options: {
  customerId: string;
  managerCustomerId?: string | null;
  accessToken?: string;
  refreshTokenEncrypted?: string | null;
  rawRefreshToken?: string | null;
}): Promise<DiscoveredGoogleAdsCustomer> {
  const cleanCustomerId = normalizeCustomerId(options.customerId);
  const cleanManagerId = options.managerCustomerId
    ? normalizeCustomerId(options.managerCustomerId)
    : null;

  let accessToken = options.accessToken;
  if (!accessToken && options.rawRefreshToken) {
    accessToken = await getValidAccessTokenFromRawRefresh({
      refreshToken: options.rawRefreshToken,
    });
  }

  const rows = await executeGaqlSearchStream<CustomerProfileRow>({
    customerId: cleanCustomerId,
    managerCustomerId: cleanManagerId,
    query: buildCustomerProfileGaql(),
    accessToken,
    refreshTokenEncrypted: options.refreshTokenEncrypted,
  });

  const customer = rows[0]?.customer;
  if (!customer) {
    throw new GoogleAdsApiError({
      statusCode: 404,
      category: 'INVALID_CUSTOMER_ID',
      message: `Unable to retrieve customer metadata for Google Ads Customer ID ${cleanCustomerId}.`,
    });
  }

  return {
    customerId: normalizeCustomerId(String(customer.id || cleanCustomerId)),
    accountName:
      customer.descriptiveName?.trim() || `Google Ads ${cleanCustomerId}`,
    currencyCode: (customer.currencyCode || 'USD').trim().toUpperCase(),
    timezone: (customer.timeZone || 'UTC').trim(),
    isManager: Boolean(customer.manager),
    managerCustomerId: cleanManagerId,
    status: customer.status || 'ENABLED',
  };
}

/**
 * Discovers all accessible Google Ads accounts for an OAuth user or Service Account,
 * including expanding Manager Accounts (MCC) via `customer_client` to surface dealership sub-accounts.
 */
export async function discoverAllGoogleAdsAccounts(options: {
  accessToken?: string;
  rawRefreshToken?: string;
  refreshTokenEncrypted?: string;
  useServiceAccount?: boolean;
  preferredManagerCustomerId?: string | null;
  additionalManagerCustomerIds?: string[];
}): Promise<DiscoveredGoogleAdsCustomer[]> {
  let accessToken = options.accessToken;
  if (!accessToken) {
    if (options.rawRefreshToken) {
      accessToken = await getValidAccessTokenFromRawRefresh({
        refreshToken: options.rawRefreshToken,
      });
    } else if (options.refreshTokenEncrypted) {
      accessToken = await getValidAccessTokenFromEncryptedRefresh({
        refreshTokenEncrypted: options.refreshTokenEncrypted,
      });
    } else if (options.useServiceAccount || hasConfiguredServiceAccount()) {
      accessToken = await getValidServiceAccountAccessToken();
    } else {
      throw new Error(
        'Access token, refresh token, or service account required for discovery.'
      );
    }
  }

  let rootIds: string[] = [];
  try {
    rootIds = await listAccessibleCustomerIds(accessToken);
  } catch (err) {
    // If listAccessibleCustomers fails cleanly only on a specific restriction, still try explicit MCC IDs below if provided
    if (
      !options.preferredManagerCustomerId &&
      (!options.additionalManagerCustomerIds ||
        options.additionalManagerCustomerIds.length === 0)
    ) {
      throw err;
    }
  }

  const preferredMcc = options.preferredManagerCustomerId
    ? normalizeCustomerId(options.preferredManagerCustomerId)
    : normalizeCustomerId(process.env.GOOGLE_ADS_MANAGER_CUSTOMER_ID || '');

  const candidateRootSet = new Set<string>(rootIds);
  if (isValidCustomerId(preferredMcc)) {
    candidateRootSet.add(preferredMcc);
  }
  for (const extraMcc of options.additionalManagerCustomerIds || []) {
    const cleanExtra = normalizeCustomerId(extraMcc);
    if (isValidCustomerId(cleanExtra)) {
      candidateRootSet.add(cleanExtra);
    }
  }

  const discovered = new Map<string, DiscoveredGoogleAdsCustomer>();

  const expandManagerChildren = async (mccId: string, loginMccId: string) => {
    const childRows = await executeGaqlSearchStream<CustomerClientRow>({
      customerId: mccId,
      managerCustomerId: loginMccId,
      accessToken,
      query: buildManagerChildCustomersGaql(),
    });

    for (const row of childRows) {
      const cc = row.customerClient;
      if (!cc?.id) continue;
      const childId = normalizeCustomerId(String(cc.id));
      if (!isValidCustomerId(childId) || childId === mccId) continue;

      const childStatus = (cc.status || 'ENABLED').toUpperCase();
      if (childStatus === 'CANCELED' || childStatus === 'CLOSED') continue;

      const existing = discovered.get(childId);
      if (!existing || (!existing.managerCustomerId && loginMccId)) {
        discovered.set(childId, {
          customerId: childId,
          accountName:
            cc.descriptiveName?.trim() ||
            existing?.accountName ||
            `Google Ads ${childId}`,
          currencyCode: (
            cc.currencyCode ||
            existing?.currencyCode ||
            'USD'
          )
            .trim()
            .toUpperCase(),
          timezone: (
            cc.timeZone ||
            existing?.timezone ||
            'America/Chicago'
          ).trim(),
          isManager: Boolean(cc.manager),
          managerCustomerId: loginMccId,
          status: childStatus,
        });
      }
    }
  };

  for (const rootId of candidateRootSet) {
    try {
      // Try direct root access first (without forcing preferredMcc header on unrelated standalone accounts);
      // fall back to preferredMcc as login-customer-id if direct lookup lacks permission.
      let profile: DiscoveredGoogleAdsCustomer;
      try {
        profile = await fetchCustomerProfile({
          customerId: rootId,
          managerCustomerId: null,
          accessToken,
        });
      } catch (directErr) {
        if (
          isValidCustomerId(preferredMcc) &&
          preferredMcc !== rootId &&
          directErr instanceof GoogleAdsApiError &&
          (directErr.category === 'UNAUTHORIZED_ADS_ACCOUNT' ||
            directErr.category === 'MISSING_PERMISSIONS')
        ) {
          profile = await fetchCustomerProfile({
            customerId: rootId,
            managerCustomerId: preferredMcc,
            accessToken,
          });
        } else {
          throw directErr;
        }
      }

      const rootStatus = (profile.status || 'ENABLED').toUpperCase();
      if (rootStatus === 'CANCELED' || rootStatus === 'CLOSED') {
        continue;
      }

      if (!discovered.has(profile.customerId)) {
        discovered.set(profile.customerId, profile);
      }

      // If this account is an MCC Manager Account, expand all client sub-accounts
      if (profile.isManager) {
        const loginMcc = profile.managerCustomerId || rootId;
        await expandManagerChildren(rootId, loginMcc);
      }
    } catch {
      // Even if customer profile fetch failed on rootId, if rootId is an explicit MCC, try expanding customer_client directly
      if (rootId === preferredMcc) {
        try {
          await expandManagerChildren(rootId, rootId);
        } catch {
          // Skip inaccessible account without failing healthy ones
        }
      }
    }
  }

  return Array.from(discovered.values()).sort((a, b) => {
    if (a.isManager !== b.isManager) return a.isManager ? 1 : -1;
    return a.accountName.localeCompare(b.accountName);
  });
}
