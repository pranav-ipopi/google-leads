import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { encryptSecret } from '@/lib/security/encryption';
import { listEligibleDentalClinics } from '@/lib/webhooks/dental';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import { generateWebsiteApiCredentials } from '@/lib/webhooks/security';
import type { AuthenticatedUser } from '@/types/ads';

/**
 * Verified live dental clinic website URLs discovered directly from each clinic's
 * active Google Ads `final_urls` assets.
 */
const VERIFIED_DENTAL_CLINIC_URLS: Array<{
  match: RegExp;
  url: string;
  preferredWebsiteId?: string;
}> = [
  {
    match: /^care\s+dental/i,
    url: 'https://www.caredentaltx.com',
    preferredWebsiteId: 'CARE_DENTAL',
  },
  {
    match: /park\s+row\s+dental/i,
    url: 'https://parkrowdental.com',
    preferredWebsiteId: 'PARK_ROW_DENTAL',
  },
  {
    match: /bright\s+white\s+dental/i,
    url: 'https://www.brightwhitegarland.com',
    preferredWebsiteId: 'BRIGHT_WHITE_DENTAL',
  },
  {
    match: /main\s+street\s+dental/i,
    url: 'https://mainstdental.us',
    preferredWebsiteId: 'MAIN_STREET_DENTAL',
  },
  {
    match: /bryan[\s-]*navasota/i,
    url: 'https://bryandentaltx.com',
    preferredWebsiteId: 'BRYAN_NAVASOTA_DENTAL',
  },
  {
    match: /bliss\s+family\s+dental/i,
    url: 'https://www.blissfamilydentalhayward.com',
    preferredWebsiteId: 'BLISS_FAMILY_DENTAL',
  },
  {
    match: /deluxe\s+dental\s+kilgore/i,
    url: 'https://www.deluxedentaltx.com',
    preferredWebsiteId: 'DELUXE_DENTAL_KILGORE',
  },
  {
    match: /deluxe\s+dental\s+nacogdoches/i,
    url: 'https://www.deluxedentaltx.com',
    preferredWebsiteId: 'DELUXE_DENTAL_NACOGDOCHES',
  },
  {
    match: /sweet\s+smiles/i,
    url: 'https://www.sweetsmilesdentist.com',
    preferredWebsiteId: 'SWEET_SMILES_DENTAL',
  },
  {
    match: /prime\s+dental/i,
    url: 'https://www.theprimedental.com',
    preferredWebsiteId: 'PRIME_DENTAL',
  },
  {
    match: /brownfiled[\s-]*02/i,
    url: 'https://www.brownfielddentaltx.com',
    preferredWebsiteId: 'BROWNFIELD_DENTAL_02',
  },
  {
    match: /compassion\s+dental/i,
    url: 'https://www.compassiondentalcares.com',
    preferredWebsiteId: 'COMPASSION_DENTAL_CARE',
  },
  {
    match: /brownfield\s+dental/i,
    url: 'https://www.brownfielddentaltx.com',
    preferredWebsiteId: 'BROWNFIELD_DENTAL',
  },
  {
    match: /lamesa\s+dental/i,
    url: 'https://lamesadentaltx.com',
    preferredWebsiteId: 'LAMESA_DENTAL',
  },
  {
    match: /seminole\s+dental/i,
    url: 'https://dentalseminole.com',
    preferredWebsiteId: 'SEMINOLE_DENTAL',
  },
  {
    match: /penn\s+smile\s+care/i,
    url: 'https://www.pennsmilecare.com',
    preferredWebsiteId: 'PENN_SMILE_CARE',
  },
];

function resolveDentalClinicWebsiteMeta(
  dealerId: number,
  dealerName: string,
  storedDomain: string | null
): { websiteUrl: string; baseWebsiteId: string } {
  for (const item of VERIFIED_DENTAL_CLINIC_URLS) {
    if (item.match.test(dealerName)) {
      return {
        websiteUrl: item.url,
        baseWebsiteId:
          item.preferredWebsiteId ||
          dealerName
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 48),
      };
    }
  }

  if (storedDomain && storedDomain.trim()) {
    const clean = storedDomain.trim().replace(/\/+$/, '');
    const websiteUrl = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    const baseWebsiteId = dealerName
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48);
    return { websiteUrl, baseWebsiteId: baseWebsiteId || `DENTAL_CLINIC_${dealerId}` };
  }

  const slug = dealerName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 32);
  const baseWebsiteId = dealerName
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);

  return {
    websiteUrl: `https://${slug || `dentalclinic${dealerId}`}.com`,
    baseWebsiteId: baseWebsiteId || `DENTAL_CLINIC_${dealerId}`,
  };
}

/**
 * Automatically connects every active Dental Clinic workspace in `dealers`
 * to the Central Dental Webhook Integration System (`websites` table),
 * skipping all non-dental / automotive accounts.
 */
export async function ensureAllDentalClinicsConnected(
  user: AuthenticatedUser
): Promise<{
  connectedTotal: number;
  newlyCreated: number;
}> {
  await ensureWebhookSystemSchema();
  const eligibleClinics = await listEligibleDentalClinics(user);

  const existingWebsites = await queryRows<RowDataPacket>(
    `SELECT id, dealer_id, website_id FROM websites WHERE site_category = 'dental'`
  );

  const linkedDealerIds = new Set<number>(
    existingWebsites
      .filter((w) => w.dealer_id !== null && w.dealer_id !== undefined)
      .map((w) => Number(w.dealer_id))
  );
  const takenWebsiteIds = new Set<string>(
    existingWebsites.map((w) => String(w.website_id).toUpperCase())
  );

  let newlyCreated = 0;

  for (const clinic of eligibleClinics) {
    if (linkedDealerIds.has(clinic.id)) {
      continue;
    }

    const dealerRow = await queryOne<RowDataPacket>(
      `SELECT website_domain FROM dealers WHERE id = ? LIMIT 1`,
      [clinic.id]
    );
    const storedDomain = dealerRow?.website_domain
      ? String(dealerRow.website_domain)
      : null;

    const { websiteUrl, baseWebsiteId } = resolveDentalClinicWebsiteMeta(
      clinic.id,
      clinic.dealerName,
      storedDomain
    );

    let candidateId = baseWebsiteId;
    if (takenWebsiteIds.has(candidateId)) {
      candidateId = `${baseWebsiteId}_${clinic.id}`.slice(0, 60);
    }
    takenWebsiteIds.add(candidateId);

    const { rawApiKey, apiKeyHash, apiKeyPrefix } =
      generateWebsiteApiCredentials();
    let encryptedKey: string | null = null;
    try {
      encryptedKey = encryptSecret(rawApiKey);
    } catch {
      encryptedKey = null;
    }

    const defaultEvents = [
      'new_lead',
      'appointment_request',
      'consultation_lead',
      'callback_request',
    ];

    await executeStatement(
      `INSERT INTO websites
        (dealer_id, website_name, website_id, website_url, site_category, framework, database_type,
         api_key_hash, api_key_prefix, api_key_encrypted, supported_events, status)
       VALUES (?, ?, ?, ?, 'dental', 'Next.js', 'MySQL', ?, ?, ?, ?, 'active')`,
      [
        clinic.id,
        clinic.dealerName,
        candidateId,
        websiteUrl,
        apiKeyHash,
        apiKeyPrefix,
        encryptedKey,
        JSON.stringify(defaultEvents),
      ]
    );

    if (!storedDomain) {
      await executeStatement(
        `UPDATE dealers SET website_domain = ?, brand = COALESCE(brand, 'Dental') WHERE id = ?`,
        [websiteUrl, clinic.id]
      );
    }

    linkedDealerIds.add(clinic.id);
    newlyCreated++;
  }

  return {
    connectedTotal: linkedDealerIds.size,
    newlyCreated,
  };
}
