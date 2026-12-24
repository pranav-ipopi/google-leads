import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import {
  ensureFcmTokensSchema,
  isFcmPushConfigured,
  maskFcmToken,
} from '@/lib/notifications/fcm-schema';
import {
  buildDealerAccessFilter,
  requireAuth,
} from '@/lib/security/auth';
import { sha256Hex } from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';

const ALLOWED_PLATFORMS = new Set(['android', 'ios', 'web']);

function normalizePlatform(raw: unknown): 'android' | 'ios' | 'web' {
  const value = String(raw || 'web').trim().toLowerCase();
  if (!ALLOWED_PLATFORMS.has(value)) {
    throw new ApiError(
      400,
      'INVALID_PLATFORM',
      "Platform must be one of: 'android', 'ios', or 'web'."
    );
  }
  return value as 'android' | 'ios' | 'web';
}

function validateFcmTokenString(raw: unknown): string {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (token.length < 10 || token.length > 4096) {
    throw new ApiError(
      400,
      'INVALID_FCM_TOKEN',
      'Provide a valid fcmToken string (10 to 4096 characters).'
    );
  }
  return token;
}

/**
 * GET /api/notifications/fcm-token
 * Lists registered FCM device tokens for the signed-in user / client scope.
 * Raw tokens are always masked in API responses.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureFcmTokensSchema();

    const sp = request.nextUrl.searchParams;
    const dealerId = parseOptionalPositiveInt(sp.get('dealerId'), 'dealerId');
    const isSuper = user.role === 'super_admin';

    let whereSql = 'user_id = ? AND is_active = 1';
    const params: unknown[] = [user.id];

    if (isSuper) {
      if (dealerId !== undefined) {
        whereSql = 'dealer_id = ? AND is_active = 1';
        params.length = 0;
        params.push(dealerId);
      } else {
        whereSql = 'is_active = 1';
        params.length = 0;
      }
    } else if (dealerId !== undefined) {
      const scope = buildDealerAccessFilter(user, 'dealer_id', dealerId);
      whereSql = `user_id = ? AND is_active = 1 AND (${scope.sql})`;
      params.push(...scope.params);
    }

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         id,
         user_id,
         dealer_id,
         fcm_token,
         platform,
         device_id,
         device_name,
         is_active,
         last_seen_at,
         created_at
       FROM fcm_tokens
       WHERE ${whereSql}
       ORDER BY last_seen_at DESC, id DESC
       LIMIT 100`,
      params
    );

    return NextResponse.json({
      success: true,
      fcmPushConfigured: isFcmPushConfigured(),
      count: rows.length,
      tokens: rows.map((r) => ({
        id: Number(r.id),
        userId: Number(r.user_id),
        dealerId: r.dealer_id ? Number(r.dealer_id) : null,
        tokenMasked: maskFcmToken(String(r.fcm_token || '')),
        platform: String(r.platform || 'web'),
        deviceId: r.device_id ? String(r.device_id) : null,
        deviceName: r.device_name ? String(r.device_name) : null,
        isActive: Boolean(r.is_active),
        lastSeenAt: String(r.last_seen_at),
        createdAt: String(r.created_at),
      })),
      note: isFcmPushConfigured()
        ? 'FCM push delivery is configured.'
        : 'Placeholder FCM token API: tokens are stored and ready, but Firebase Admin credentials are not configured yet for push delivery.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/notifications/fcm-token
 * Registers or refreshes an FCM device token for the signed-in user/application.
 * Push delivery is intentionally left as a placeholder until Firebase credentials are added.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureFcmTokensSchema();

    const body = (await request.json().catch(() => ({}))) as {
      fcmToken?: string;
      token?: string;
      platform?: string;
      deviceId?: string;
      deviceName?: string;
      dealerId?: number | null;
    };

    const fcmToken = validateFcmTokenString(body.fcmToken ?? body.token);
    const platform = normalizePlatform(body.platform);
    const deviceId = body.deviceId
      ? String(body.deviceId).trim().slice(0, 191)
      : null;
    const deviceName = body.deviceName
      ? String(body.deviceName).trim().slice(0, 191)
      : null;

    let resolvedDealerId: number | null = null;
    if (body.dealerId !== undefined && body.dealerId !== null) {
      const requestedDealerId = Number(body.dealerId);
      if (!Number.isInteger(requestedDealerId) || requestedDealerId <= 0) {
        throw new ApiError(
          400,
          'INVALID_DEALER_ID',
          'dealerId must be a positive integer.'
        );
      }
      if (
        user.role !== 'super_admin' &&
        !user.dealerIds.includes(requestedDealerId)
      ) {
        throw new ApiError(
          403,
          'FORBIDDEN_DEALER',
          'You do not have access to register tokens for this client.'
        );
      }
      resolvedDealerId = requestedDealerId;
    } else if (user.role !== 'super_admin' && user.dealerIds.length > 0) {
      resolvedDealerId = Number(user.dealerIds[0]);
    }

    const tokenHash = sha256Hex(fcmToken);

    await executeStatement(
      `INSERT INTO fcm_tokens
         (user_id, dealer_id, token_hash, fcm_token, platform, device_id, device_name, is_active, last_seen_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE
         user_id = VALUES(user_id),
         dealer_id = COALESCE(VALUES(dealer_id), dealer_id),
         fcm_token = VALUES(fcm_token),
         platform = VALUES(platform),
         device_id = COALESCE(VALUES(device_id), device_id),
         device_name = COALESCE(VALUES(device_name), device_name),
         is_active = 1,
         last_seen_at = UTC_TIMESTAMP()`,
      [
        user.id,
        resolvedDealerId,
        tokenHash,
        fcmToken,
        platform,
        deviceId,
        deviceName,
      ]
    );

    const saved = await queryOne<RowDataPacket>(
      `SELECT id, user_id, dealer_id, fcm_token, platform, device_id, device_name, is_active, last_seen_at
       FROM fcm_tokens
       WHERE token_hash = ?
       LIMIT 1`,
      [tokenHash]
    );

    return NextResponse.json({
      success: true,
      fcmPushConfigured: isFcmPushConfigured(),
      token: saved
        ? {
            id: Number(saved.id),
            userId: Number(saved.user_id),
            dealerId: saved.dealer_id ? Number(saved.dealer_id) : null,
            tokenMasked: maskFcmToken(String(saved.fcm_token || '')),
            platform: String(saved.platform || platform),
            deviceId: saved.device_id ? String(saved.device_id) : null,
            deviceName: saved.device_name ? String(saved.device_name) : null,
            isActive: Boolean(saved.is_active),
            lastSeenAt: String(saved.last_seen_at),
          }
        : null,
      message: isFcmPushConfigured()
        ? 'FCM token registered successfully.'
        : 'FCM token saved. Firebase push sending is not configured yet (empty placeholder ready for Firebase Admin credentials).',
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * DELETE /api/notifications/fcm-token
 * Deactivates an FCM device token on logout or token rotation.
 * Accepts either query params (`?id=` / `?fcmToken=`) or JSON body (`{ id?, fcmToken? }`).
 */
export async function DELETE(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureFcmTokensSchema();

    const sp = request.nextUrl.searchParams;
    const body = (await request.json().catch(() => ({}))) as {
      id?: number;
      fcmToken?: string;
      token?: string;
    };

    const rawId = sp.get('id') ?? (body.id !== undefined ? String(body.id) : null);
    const rawToken = sp.get('fcmToken') ?? body.fcmToken ?? body.token ?? null;
    const isSuper = user.role === 'super_admin';

    if (rawId) {
      const tokenId = Number(rawId);
      if (!Number.isInteger(tokenId) || tokenId <= 0) {
        throw new ApiError(400, 'INVALID_TOKEN_ID', 'Provide a valid token id.');
      }

      const res = await executeStatement(
        isSuper
          ? `UPDATE fcm_tokens SET is_active = 0 WHERE id = ?`
          : `UPDATE fcm_tokens SET is_active = 0 WHERE id = ? AND user_id = ?`,
        isSuper ? [tokenId] : [tokenId, user.id]
      );

      return NextResponse.json({
        success: true,
        deactivatedCount: Number(res.affectedRows || 0),
        message: 'FCM token deactivated.',
      });
    }

    if (rawToken && rawToken.trim().length > 0) {
      const tokenHash = sha256Hex(rawToken.trim());
      const res = await executeStatement(
        isSuper
          ? `UPDATE fcm_tokens SET is_active = 0 WHERE token_hash = ?`
          : `UPDATE fcm_tokens SET is_active = 0 WHERE token_hash = ? AND user_id = ?`,
        isSuper ? [tokenHash] : [tokenHash, user.id]
      );

      return NextResponse.json({
        success: true,
        deactivatedCount: Number(res.affectedRows || 0),
        message: 'FCM token deactivated.',
      });
    }

    throw new ApiError(
      400,
      'MISSING_TOKEN_IDENTIFIER',
      'Provide either id or fcmToken to deactivate.'
    );
  } catch (error) {
    return handleApiError(error);
  }
}
