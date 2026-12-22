import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryOne } from '@/lib/db';
import { isValidIsoDate } from '@/lib/dates';
import {
  syncAllConnectedAccounts,
  syncGoogleAdsAccount,
} from '@/lib/google-ads/sync';
import {
  canAccessDealer,
  requireCronOrAdmin,
} from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parsePositiveInt,
} from '@/lib/security/validation';
import type { SyncType } from '@/types/ads';

export const maxDuration = 60;

const ALLOWED_SYNC_TYPES: SyncType[] = [
  'full',
  'incremental',
  'historical',
  'campaigns',
  'daily_reports',
  'lead_forms',
];

/**
 * GET /api/google-ads/sync
 * Triggered automatically by Vercel Cron (`vercel.json`) using `Authorization: Bearer <CRON_SECRET>`.
 */
export async function GET(request: NextRequest) {
  try {
    const authContext = await requireCronOrAdmin(request);
    const batch = await syncAllConnectedAccounts({
      syncType: 'incremental',
    });

    return NextResponse.json({
      success: true,
      triggeredBy: authContext.actor,
      accountsSynced: batch.results.length,
      accountsFailed: batch.failures.length,
      results: batch.results,
      failures: batch.failures,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/google-ads/sync
 * Executes incremental, historical, or targeted synchronization.
 * Authorized either by authenticated admin (`super_admin` / `dealer_admin`)
 * OR server-side cron bearer token (`Authorization: Bearer <CRON_SECRET>`).
 */
export async function POST(request: NextRequest) {
  try {
    const authContext = await requireCronOrAdmin(request);

    let body: {
      accountId?: number;
      dealerId?: number;
      syncType?: SyncType;
      startDate?: string;
      endDate?: string;
    } = {};

    try {
      body = await request.json();
    } catch {
      // Allow empty JSON body for simple cron POST triggers
    }

    const syncType: SyncType =
      body.syncType && ALLOWED_SYNC_TYPES.includes(body.syncType)
        ? body.syncType
        : 'incremental';

    if (body.startDate && !isValidIsoDate(body.startDate)) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Invalid startDate: expected YYYY-MM-DD.'
      );
    }
    if (body.endDate && !isValidIsoDate(body.endDate)) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Invalid endDate: expected YYYY-MM-DD.'
      );
    }
    if (body.startDate && body.endDate && body.startDate > body.endDate) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'startDate cannot be later than endDate.'
      );
    }

    // Single-account targeted synchronization
    if (body.accountId !== undefined && body.accountId !== null) {
      const accountId = parsePositiveInt(body.accountId, 'accountId');

      if (authContext.actor === 'user' && authContext.user) {
        const acct = await queryOne<RowDataPacket>(
          `SELECT dealer_id FROM google_ads_accounts WHERE id = ? LIMIT 1`,
          [accountId]
        );
        if (!acct) {
          throw new ApiError(
            404,
            'ACCOUNT_NOT_FOUND',
            'Google Ads account was not found.'
          );
        }
        if (!canAccessDealer(authContext.user, Number(acct.dealer_id))) {
          throw new ApiError(
            403,
            'FORBIDDEN_DEALER',
            'You do not have permission to synchronize this dealership account.'
          );
        }
      }

      const result = await syncGoogleAdsAccount({
        accountId,
        syncType,
        startDate: body.startDate,
        endDate: body.endDate,
      });

      return NextResponse.json({
        success: true,
        triggeredBy: authContext.actor,
        result,
      });
    }

    // Multi-account synchronization (scoped to user's dealerships if triggered by dealer_admin)
    let scopedDealerId: number | undefined;
    if (body.dealerId !== undefined) {
      scopedDealerId = parsePositiveInt(body.dealerId, 'dealerId');
      if (
        authContext.actor === 'user' &&
        authContext.user &&
        !canAccessDealer(authContext.user, scopedDealerId)
      ) {
        throw new ApiError(
          403,
          'FORBIDDEN_DEALER',
          'Unauthorized dealership scope for synchronization.'
        );
      }
    } else if (
      authContext.actor === 'user' &&
      authContext.user &&
      authContext.user.role !== 'super_admin'
    ) {
      if (authContext.user.dealerIds.length === 1) {
        scopedDealerId = authContext.user.dealerIds[0];
      } else if (authContext.user.dealerIds.length === 0) {
        throw new ApiError(
          403,
          'FORBIDDEN_DEALER',
          'No dealerships assigned to your user profile.'
        );
      }
    }

    const batch = await syncAllConnectedAccounts({
      syncType,
      dealerId: scopedDealerId,
      startDate: body.startDate,
      endDate: body.endDate,
    });

    return NextResponse.json({
      success: true,
      triggeredBy: authContext.actor,
      accountsSynced: batch.results.length,
      accountsFailed: batch.failures.length,
      results: batch.results,
      failures: batch.failures,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
