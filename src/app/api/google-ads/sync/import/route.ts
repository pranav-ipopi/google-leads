import { NextRequest, NextResponse } from 'next/server';
import {
  type ImportedAccountPayload,
  importGoogleAdsSnapshotAccounts,
} from '@/lib/google-ads/snapshot-importer';
import { requireCronOrAdmin } from '@/lib/security/auth';
import { handleApiError } from '@/lib/security/validation';

export const maxDuration = 60;

/**
 * POST /api/google-ads/sync/import
 * Accepts automated daily/hourly Google Ads payloads from either:
 * 1) A scheduled Google Ads Cloud Script (`Authorization: Bearer <CRON_SECRET>`) — zero user email/OAuth needed
 * 2) An authenticated Super Admin / Dealership Admin session
 */
export async function POST(request: NextRequest) {
  try {
    await requireCronOrAdmin(request);
    const body = (await request.json()) as {
      accounts?: ImportedAccountPayload[];
    };

    const accounts = Array.isArray(body.accounts) ? body.accounts : [];
    const summary = await importGoogleAdsSnapshotAccounts(accounts);

    return NextResponse.json({
      success: true,
      ...summary,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
