import { NextRequest, NextResponse } from 'next/server';
import { getCombinedPlatformReport } from '@/lib/google-ads/reporting';
import { requireAuth } from '@/lib/security/auth';
import {
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';
import type { AdPlatform } from '@/types/ads';

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const sp = request.nextUrl.searchParams;

    const rawPlatform = (sp.get('platform') || 'all').toLowerCase();
    const platform: AdPlatform =
      rawPlatform === 'google_ads' || rawPlatform === 'meta_ads'
        ? rawPlatform
        : 'all';

    const report = await getCombinedPlatformReport({
      user,
      platform,
      dealerId: parseOptionalPositiveInt(sp.get('dealerId'), 'dealerId'),
      accountId: parseOptionalPositiveInt(sp.get('accountId'), 'accountId'),
      preset: sp.get('preset'),
      startDate: sp.get('startDate'),
      endDate: sp.get('endDate'),
    });

    return NextResponse.json({ success: true, report });
  } catch (error) {
    return handleApiError(error);
  }
}
