import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireCronOrAdmin } from '@/lib/security/auth';
import {
  handleApiError,
  parsePositiveInt,
} from '@/lib/security/validation';
import {
  listNextJsOutboxItems,
  processNextJsWebhookOutbox,
  retryNextJsOutboxById,
} from '@/lib/webhooks/nextjs-sender';
import { WEBHOOK_TIMEZONE } from '@/lib/webhooks/time';

/**
 * GET /api/webhooks/outbox
 * Inspects outgoing Next.js webhook outbox queue items (Super Admin only).
 */
export async function GET() {
  try {
    await requireAuth({ roles: ['super_admin'] });
    const items = await listNextJsOutboxItems(50);
    return NextResponse.json({
      success: true,
      timezone: WEBHOOK_TIMEZONE,
      items,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/webhooks/outbox
 * Pure Next.js background cron / manual retry trigger for outgoing dental website webhooks.
 * Authorized via `Authorization: Bearer <CRON_SECRET>` (Vercel Cron) or Super Admin session.
 */
export async function POST(request: NextRequest) {
  try {
    await requireCronOrAdmin(request);
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'process_due' | 'retry_one';
      queueId?: number;
      batchSize?: number;
    };

    if (body.action === 'retry_one' && body.queueId) {
      const id = parsePositiveInt(body.queueId, 'queueId');
      const result = await retryNextJsOutboxById(id);
      return NextResponse.json({
        success: result.success,
        result,
      });
    }

    const summary = await processNextJsWebhookOutbox(
      Number(body.batchSize || 25)
    );
    return NextResponse.json({
      success: true,
      timezone: WEBHOOK_TIMEZONE,
      summary,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
