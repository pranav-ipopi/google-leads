import type { RowDataPacket } from 'mysql2/promise';
import { queryOne, queryRows } from '@/lib/db';
import { buildDealerAccessFilter } from '@/lib/security/auth';
import { ApiError } from '@/lib/security/validation';
import type { AuthenticatedUser } from '@/types/ads';
import type { DentalClinicOption } from '@/types/webhooks';

/**
 * Whole-word non-dental patterns (automotive dealerships, transport, general prepaid agency pools)
 * that MUST NEVER be registered or linked in the Dental Webhook Integration System.
 * Uses `\b` word boundaries so words like "Weatherford" or "Affordable Dental Care" never false-match "ford".
 */
const NON_DENTAL_REGEX =
  /\b(lamborghini|toyota|hyundai|maruti|maruthi|mahindra|volkswagen|honda|chevrolet|nissan|kia|bmw|mercedes|audi|auto\s+transport|able\s+auto|automotive|motors|car\s+dealer|car\s+dealership|prepaid\s+ads|trucking|logistics|ford\s+motors|ford\s+dealer)\b/i;

const DENTAL_REGEX =
  /\b(dental|dentist|dentistry|dentists|smile|smiles|orthodont\w*|implant\w*|invisalign|endodont\w*|periodont\w*|prosthodont\w*|oral|tooth|teeth|denture\w*|root\s+canal)\b/i;

export function containsNonDentalKeyword(text: string): boolean {
  return NON_DENTAL_REGEX.test(text);
}

export function isDentalClinicRecord(input: {
  dealerName: string;
  brand?: string | null;
  websiteDomain?: string | null;
  campaignNames?: string | null;
}): boolean {
  const primaryText = [
    input.dealerName || '',
    input.brand || '',
    input.websiteDomain || '',
  ].join(' ');

  if (containsNonDentalKeyword(primaryText)) {
    return false;
  }

  // If the clinic's own name/brand/domain explicitly identifies it as a dental practice, accept immediately
  if (DENTAL_REGEX.test(primaryText)) {
    return true;
  }

  const campaignsText = input.campaignNames || '';
  if (containsNonDentalKeyword(campaignsText)) {
    return false;
  }

  return DENTAL_REGEX.test(campaignsText);
}

/**
 * Validates that a website being registered or updated is a dental-based website
 * (blocks automotive/non-dental sites from using the dental webhook integration).
 */
export function assertDentalWebsiteDetails(input: {
  websiteName: string;
  websiteId: string;
  websiteUrl: string;
}): void {
  const combined = `${input.websiteName} ${input.websiteId.replace(/[_-]+/g, ' ')} ${input.websiteUrl}`;
  if (containsNonDentalKeyword(combined)) {
    throw new ApiError(
      422,
      'DENTAL_SITE_ONLY',
      'Webhook integration is restricted to dental-based websites only. Non-dental / automotive websites cannot be registered here.'
    );
  }
}

/**
 * Verifies that an optional linked `dealerId` exists, is active, and is a dental clinic.
 */
export async function verifyEligibleDentalDealerId(
  dealerId: number
): Promise<DentalClinicOption> {
  const row = await queryOne<RowDataPacket>(
    `SELECT
       d.id,
       d.dealer_code,
       d.dealer_name,
       d.brand,
       d.city,
       d.timezone,
       d.website_domain,
       GROUP_CONCAT(c.campaign_name SEPARATOR ' | ') AS campaign_names
     FROM dealers d
     LEFT JOIN google_ads_accounts a ON a.dealer_id = d.id
     LEFT JOIN google_ads_campaigns c ON c.account_id = a.id
     WHERE d.id = ? AND d.is_active = 1
     GROUP BY d.id, d.dealer_code, d.dealer_name, d.brand, d.city, d.timezone, d.website_domain
     LIMIT 1`,
    [dealerId]
  );

  if (!row) {
    throw new ApiError(
      404,
      'CLINIC_NOT_FOUND',
      'Selected dental clinic workspace was not found or is inactive.'
    );
  }

  const isDental = isDentalClinicRecord({
    dealerName: String(row.dealer_name || ''),
    brand: row.brand ? String(row.brand) : null,
    websiteDomain: row.website_domain ? String(row.website_domain) : null,
    campaignNames: row.campaign_names ? String(row.campaign_names) : null,
  });

  if (!isDental) {
    throw new ApiError(
      422,
      'DENTAL_SITE_ONLY',
      `"${String(row.dealer_name)}" is not a dental clinic. Webhooks can only be linked to dental-based sites.`
    );
  }

  return {
    id: Number(row.id),
    dealerCode: String(row.dealer_code),
    dealerName: String(row.dealer_name),
    city: row.city ? String(row.city) : null,
    timezone: String(row.timezone || 'Asia/Kolkata'),
  };
}

/**
 * Lists all active dental clinic workspaces accessible to the user,
 * filtering out non-dental/automotive accounts.
 */
export async function listEligibleDentalClinics(
  user: AuthenticatedUser
): Promise<DentalClinicOption[]> {
  const scope = buildDealerAccessFilter(user, 'd.id');
  const rows = await queryRows<RowDataPacket>(
    `SELECT
       d.id,
       d.dealer_code,
       d.dealer_name,
       d.brand,
       d.city,
       d.timezone,
       d.website_domain,
       GROUP_CONCAT(c.campaign_name SEPARATOR ' | ') AS campaign_names
     FROM dealers d
     LEFT JOIN google_ads_accounts a ON a.dealer_id = d.id
     LEFT JOIN google_ads_campaigns c ON c.account_id = a.id
     WHERE ${scope.sql} AND d.is_active = 1
     GROUP BY d.id, d.dealer_code, d.dealer_name, d.brand, d.city, d.timezone, d.website_domain
     ORDER BY d.dealer_name ASC`,
    scope.params
  );

  return rows
    .filter((r) =>
      isDentalClinicRecord({
        dealerName: String(r.dealer_name || ''),
        brand: r.brand ? String(r.brand) : null,
        websiteDomain: r.website_domain ? String(r.website_domain) : null,
        campaignNames: r.campaign_names ? String(r.campaign_names) : null,
      })
    )
    .map((r) => ({
      id: Number(r.id),
      dealerCode: String(r.dealer_code),
      dealerName: String(r.dealer_name),
      city: r.city ? String(r.city) : null,
      timezone: String(r.timezone || 'Asia/Kolkata'),
    }));
}
