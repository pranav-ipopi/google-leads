import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryRows } from '@/lib/db';
import { sanitizeTimezone } from '@/lib/dates';
import { discoverAndProvisionMccAccounts } from '@/lib/google-ads/discovery';
import {
  buildDealerAccessFilter,
  requireAuth,
} from '@/lib/security/auth';
import {
  generateRandomToken,
  sha256Hex,
} from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  sanitizeText,
} from '@/lib/security/validation';
import type { DealerRecord } from '@/types/ads';

export async function GET() {
  try {
    const user = await requireAuth();
    if (user.role === 'super_admin') {
      await discoverAndProvisionMccAccounts().catch(() => null);
    }
    const scope = buildDealerAccessFilter(user, 'd.id');

    const rows = await queryRows<RowDataPacket>(
      `SELECT d.*
       FROM dealers d
       WHERE ${scope.sql} AND d.is_active = 1
       ORDER BY d.dealer_name ASC`,
      scope.params
    );

    const dealers: DealerRecord[] = rows.map((r) => ({
      id: Number(r.id),
      dealerCode: String(r.dealer_code),
      dealerName: String(r.dealer_name),
      brand: r.brand ? String(r.brand) : null,
      city: r.city ? String(r.city) : null,
      timezone: String(r.timezone || 'UTC'),
      currencyCode: String(r.currency_code || 'USD'),
      websiteDomain: r.website_domain ? String(r.website_domain) : null,
      hasWebhookKey: Boolean(r.webhook_api_key_hash),
      isActive: Boolean(r.is_active),
      createdAt: String(r.created_at),
    }));

    return NextResponse.json({ success: true, dealers });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireAuth({ roles: ['super_admin'] });
    const body = (await request.json()) as {
      dealerCode?: string;
      dealerName?: string;
      brand?: string;
      city?: string;
      timezone?: string;
      currencyCode?: string;
      websiteDomain?: string;
      rotateWebhookKey?: boolean;
      dealerId?: number;
    };

    // Optional key rotation for an existing dealership
    if (body.rotateWebhookKey && body.dealerId) {
      const rawWebsiteApiKey = `dlr_${generateRandomToken(24)}`;
      const keyHash = sha256Hex(rawWebsiteApiKey);
      await executeStatement(
        `UPDATE dealers SET webhook_api_key_hash = ? WHERE id = ?`,
        [keyHash, Number(body.dealerId)]
      );
      return NextResponse.json({
        success: true,
        websiteApiKey: rawWebsiteApiKey,
        message:
          'Save this Dealership Website API Key securely now. It will not be shown again.',
      });
    }

    const dealerName = sanitizeText(body.dealerName, 191);
    const rawCode = sanitizeText(body.dealerCode, 64);
    const dealerCode = rawCode
      ? rawCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '-')
      : '';

    if (!dealerName || !dealerCode) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'dealerName and dealerCode are required.'
      );
    }

    const currencyCode = (body.currencyCode || 'USD')
      .trim()
      .toUpperCase()
      .slice(0, 3);
    if (!/^[A-Z]{3}$/.test(currencyCode)) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'currencyCode must be a valid 3-letter ISO 4217 code (e.g., USD, EUR, GBP, INR).'
      );
    }

    const tz = sanitizeTimezone(body.timezone || 'UTC');
    const rawWebsiteApiKey = `dlr_${generateRandomToken(24)}`;
    const keyHash = sha256Hex(rawWebsiteApiKey);

    const insertRes = await executeStatement(
      `INSERT INTO dealers
        (dealer_code, dealer_name, brand, city, timezone, currency_code, website_domain, webhook_api_key_hash, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        dealerCode,
        dealerName,
        sanitizeText(body.brand, 100),
        sanitizeText(body.city, 100),
        tz,
        currencyCode,
        sanitizeText(body.websiteDomain, 255),
        keyHash,
      ]
    );

    return NextResponse.json(
      {
        success: true,
        dealerId: Number(insertRes.insertId),
        websiteApiKey: rawWebsiteApiKey,
        message:
          'Dealership created. Copy the Website Lead Intake API Key now; only its SHA-256 hash is stored.',
      },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
