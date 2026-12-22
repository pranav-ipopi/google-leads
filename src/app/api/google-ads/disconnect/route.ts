import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne } from '@/lib/db';
import {
  evictCachedAccessToken,
  revokeGoogleRefreshTokenBestEffort,
} from '@/lib/google-ads/oauth';
import { canAccessDealer, requireAuth } from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parsePositiveInt,
} from '@/lib/security/validation';

/**
 * POST /api/google-ads/disconnect
 * Disconnects a Google Ads account, revokes OAuth token (optional/best-effort),
 * clears encrypted refresh token from MySQL, and preserves historical reports & leads.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth({ roles: ['super_admin', 'dealer_admin'] });
    const body = (await request.json()) as {
      accountId?: number;
      revokeRemoteToken?: boolean;
    };

    const accountId = parsePositiveInt(body.accountId, 'accountId');
    const account = await queryOne<RowDataPacket>(
      `SELECT id, dealer_id, account_name, refresh_token_encrypted
       FROM google_ads_accounts
       WHERE id = ?
       LIMIT 1`,
      [accountId]
    );

    if (!account) {
      throw new ApiError(
        404,
        'ACCOUNT_NOT_FOUND',
        'Google Ads account was not found.'
      );
    }

    if (!canAccessDealer(user, Number(account.dealer_id))) {
      throw new ApiError(
        403,
        'FORBIDDEN_DEALER',
        'You do not have permission to disconnect this dealership account.'
      );
    }

    if (body.revokeRemoteToken !== false && account.refresh_token_encrypted) {
      // Only revoke remotely if no other active sub-account shares the identical encrypted payload
      await revokeGoogleRefreshTokenBestEffort(
        String(account.refresh_token_encrypted)
      );
    }

    await executeStatement(
      `UPDATE google_ads_accounts
       SET refresh_token_encrypted = NULL,
           connection_status = 'disconnected',
           last_error_message = NULL
       WHERE id = ?`,
      [accountId]
    );

    evictCachedAccessToken(accountId);

    return NextResponse.json({
      success: true,
      accountId,
      connectionStatus: 'disconnected',
      message: `Disconnected Google Ads account "${account.account_name}". Historical reports and leads remain preserved.`,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
