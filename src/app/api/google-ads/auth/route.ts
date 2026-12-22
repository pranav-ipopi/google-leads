import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryOne } from '@/lib/db';
import {
  isValidCustomerId,
  normalizeCustomerId,
} from '@/lib/format';
import { buildGoogleAdsAuthorizationFlow } from '@/lib/google-ads/oauth';
import {
  getCurrentUser,
  OAUTH_CSRF_COOKIE_NAME,
  requireAuth,
} from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';

/**
 * GET /api/google-ads/auth
 * Initiates Google OAuth 2.0 authorization with CSRF state + PKCE S256.
 * Supports ?dealerId=1&reconnectAccountId=2&managerCustomerId=1234567890&customerId=0987654321&mode=json
 * Also supports zero-param 1-click invocation (/api/google-ads/auth) for Super Admin.
 */
export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const mode = searchParams.get('mode');

    const currentUser = await getCurrentUser();
    if (!currentUser && mode !== 'json') {
      const appBase = (
        process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin
      ).replace(/\/+$/, '');
      return NextResponse.redirect(`${appBase}/login`);
    }

    let dealerId = parseOptionalPositiveInt(
      searchParams.get('dealerId'),
      'dealerId'
    );
    if (!dealerId) {
      const firstDealer = await queryOne<RowDataPacket>(
        `SELECT id FROM dealers WHERE is_active = 1 ORDER BY id ASC LIMIT 1`
      );
      dealerId = firstDealer ? Number(firstDealer.id) : 1;
    }

    const reconnectAccountId = parseOptionalPositiveInt(
      searchParams.get('reconnectAccountId'),
      'reconnectAccountId'
    );

    const user = await requireAuth({
      roles: ['super_admin', 'dealer_admin'],
      dealerId,
    });

    const rawMcc =
      searchParams.get('managerCustomerId') ||
      process.env.GOOGLE_ADS_MANAGER_CUSTOMER_ID ||
      '';
    let managerCustomerId: string | null = null;
    if (rawMcc && rawMcc.trim()) {
      const clean = normalizeCustomerId(rawMcc);
      if (!isValidCustomerId(clean)) {
        throw new ApiError(
          400,
          'INVALID_CUSTOMER_ID',
          'Manager Customer ID must be a 10-digit numeric ID.'
        );
      }
      managerCustomerId = clean;
    }

    const rawTargetId = searchParams.get('customerId');
    let targetCustomerId: string | null = null;
    if (rawTargetId && rawTargetId.trim()) {
      const clean = normalizeCustomerId(rawTargetId);
      if (!isValidCustomerId(clean)) {
        throw new ApiError(
          400,
          'INVALID_CUSTOMER_ID',
          'Google Ads Customer ID must be a 10-digit numeric ID.'
        );
      }
      targetCustomerId = clean;
    }

    const { authorizationUrl, rawState } =
      await buildGoogleAdsAuthorizationFlow({
        userId: user.id,
        dealerId,
        reconnectAccountId,
        managerCustomerId,
        targetCustomerId,
      });
    const response =
      mode === 'json'
        ? NextResponse.json({ success: true, authorizationUrl })
        : NextResponse.redirect(authorizationUrl);

    response.cookies.set(OAUTH_CSRF_COOKIE_NAME, rawState, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 15 * 60,
    });

    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
