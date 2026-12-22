import { NextRequest, NextResponse } from 'next/server';
import { getGoogleAdsSpendingReport } from '@/lib/google-ads/reporting';
import { requireAuth } from '@/lib/security/auth';
import {
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const sp = request.nextUrl.searchParams;

    const spending = await getGoogleAdsSpendingReport({
      user,
      dealerId: parseOptionalPositiveInt(sp.get('dealerId'), 'dealerId'),
      accountId: parseOptionalPositiveInt(sp.get('accountId'), 'accountId'),
      preset: sp.get('preset'),
      startDate: sp.get('startDate'),
      endDate: sp.get('endDate'),
    });

    return NextResponse.json({ success: true, spending });
  } catch (error) {
    return handleApiError(error);
  }
}
