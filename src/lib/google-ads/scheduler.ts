import type { RowDataPacket } from 'mysql2/promise';
import { queryOne } from '@/lib/db';
import { hasConfiguredServiceAccount } from '@/lib/google-ads/oauth';
import { syncAllConnectedAccounts } from '@/lib/google-ads/sync';
import { redactSensitiveText } from '@/lib/security/validation';
import { processNextJsWebhookOutbox } from '@/lib/webhooks/nextjs-sender';

const SCHEDULER_VERSION = 2;

interface SchedulerRuntimeState {
  version: number;
  started: boolean;
  startedAt: string | null;
  campaignSyncIntervalMinutes: number;
  leadSyncIntervalMinutes: number;
  lastCampaignRunAt: string | null;
  lastLeadRunAt: string | null;
  lastStaleCheckAtMs: number;
  isRunningJob: boolean;
  campaignTimer?: ReturnType<typeof setInterval>;
  leadTimer?: ReturnType<typeof setInterval>;
  webhookOutboxTimer?: ReturnType<typeof setInterval>;
}

declare global {
  // eslint-disable-next-line no-var
  var __googleAdsServerScheduler: SchedulerRuntimeState | undefined;
}

function getSchedulerState(): SchedulerRuntimeState {
  const campaignInterval = Math.max(
    30,
    Number(process.env.GOOGLE_ADS_SYNC_INTERVAL_MINUTES || 60)
  );
  const leadInterval = Math.max(
    30,
    Number(process.env.GOOGLE_ADS_LEAD_SYNC_INTERVAL_MINUTES || 60)
  );

  const existing = globalThis.__googleAdsServerScheduler;
  if (!existing || existing.version !== SCHEDULER_VERSION) {
    if (existing?.campaignTimer) clearInterval(existing.campaignTimer);
    if (existing?.leadTimer) clearInterval(existing.leadTimer);
    if (existing?.webhookOutboxTimer) clearInterval(existing.webhookOutboxTimer);
    const nextState: SchedulerRuntimeState = {
      version: SCHEDULER_VERSION,
      started: false,
      startedAt: null,
      campaignSyncIntervalMinutes: campaignInterval,
      leadSyncIntervalMinutes: leadInterval,
      lastCampaignRunAt: existing?.lastCampaignRunAt ?? null,
      lastLeadRunAt: existing?.lastLeadRunAt ?? null,
      lastStaleCheckAtMs: Date.now(),
      isRunningJob: false,
    };
    globalThis.__googleAdsServerScheduler = nextState;
    return nextState;
  }
  return existing;
}

/**
 * Checks whether any connected OAuth Google Ads account has not synced within
 * the configured lead sync interval (e.g. after server restart or morning wakeup)
 * and triggers a non-blocking background incremental sync immediately.
 */
export function triggerStaleAccountsSyncInBackground(): void {
  // Skip unawaited background timers during `next build` or inside Vercel serverless Lambdas
  // (Vercel freezes CPU after HTTP response; Vercel Cron + awaited `/api/google-ads/sync` handle syncs cleanly).
  if (
    process.env.NEXT_PHASE === 'phase-production-build' ||
    Boolean(process.env.VERCEL)
  ) {
    return;
  }

  const state = getSchedulerState();
  const now = Date.now();
  // Throttle stale checks to at most once every 30 minutes to stay well inside Explorer daily quota
  if (state.isRunningJob || now - state.lastStaleCheckAtMs < 30 * 60_000) {
    return;
  }
  state.lastStaleCheckAtMs = now;

  void (async () => {
    try {
      // Back off cleanly for 30 minutes if any account recently hit Google Ads API 429 quota
      const recentQuotaHit = await queryOne<RowDataPacket>(
        `SELECT id
         FROM google_ads_sync_logs
         WHERE sync_status = 'rate_limited'
           AND started_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 MINUTE)
         LIMIT 1`
      );
      if (recentQuotaHit) return;

      const tokenFilterSql = hasConfiguredServiceAccount()
        ? ''
        : 'AND refresh_token_encrypted IS NOT NULL';
      const staleRow = await queryOne<RowDataPacket>(
        `SELECT id
         FROM google_ads_accounts
         WHERE connection_status IN ('connected', 'error')
           AND is_manager_account = 0
           ${tokenFilterSql}
           AND (
             last_synced_at IS NULL
             OR last_synced_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
           )
         LIMIT 1`,
        [state.campaignSyncIntervalMinutes]
      );

      if (!staleRow || state.isRunningJob) return;

      state.isRunningJob = true;
      state.lastCampaignRunAt = new Date().toISOString();
      state.lastLeadRunAt = state.lastCampaignRunAt;
      await syncAllConnectedAccounts({
        syncType: 'incremental',
        requireOAuthToken: true,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? redactSensitiveText(err.message) : 'Auto-sync error';
      console.error('[GoogleAdsScheduler] Background stale-account sync failed:', msg);
    } finally {
      state.isRunningJob = false;
    }
  })();
}

/**
 * Starts the server-side Node.js background synchronization scheduler:
 * - Every 30 minutes: incremental campaigns + daily spending + performance + leads
 * - Every 15 minutes: near-real-time Google Lead Forms & Call Leads (`call_view`)
 * - Immediate background catch-up whenever any OAuth-connected account is stale
 */
export function startServerSideGoogleAdsScheduler(): void {
  if (
    process.env.ENABLE_INTERNAL_SCHEDULER === 'false' ||
    process.env.NEXT_PHASE === 'phase-production-build' ||
    Boolean(process.env.VERCEL)
  ) {
    return;
  }

  const state = getSchedulerState();
  if (!state.started) {
    state.started = true;
    state.startedAt = new Date().toISOString();

    const runCampaignAndSpendSync = async () => {
      if (state.isRunningJob) return;
      state.isRunningJob = true;
      try {
        const recentQuotaHit = await queryOne<RowDataPacket>(
          `SELECT id
           FROM google_ads_sync_logs
           WHERE sync_status = 'rate_limited'
             AND started_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 MINUTE)
           LIMIT 1`
        );
        if (recentQuotaHit) return;

        state.lastCampaignRunAt = new Date().toISOString();
        state.lastLeadRunAt = state.lastCampaignRunAt;
        await syncAllConnectedAccounts({
          syncType: 'incremental',
          requireOAuthToken: true,
        });
      } catch (err) {
        const msg =
          err instanceof Error
            ? redactSensitiveText(err.message)
            : 'Sync error';
        console.error(
          '[GoogleAdsScheduler] Scheduled incremental sync failed:',
          msg
        );
      } finally {
        state.isRunningJob = false;
      }
    };

    state.campaignTimer = setInterval(
      () => {
        void runCampaignAndSpendSync();
      },
      state.campaignSyncIntervalMinutes * 60 * 1000
    );

    if (typeof state.campaignTimer.unref === 'function') {
      state.campaignTimer.unref();
    }

    // Native Next.js background retry worker for outgoing dental website webhooks (every 2 minutes)
    if (process.env.WEBHOOK_API_KEY && process.env.WEBHOOK_URL) {
      state.webhookOutboxTimer = setInterval(() => {
        void processNextJsWebhookOutbox(25).catch(() => {});
      }, 2 * 60_000);
      if (typeof state.webhookOutboxTimer.unref === 'function') {
        state.webhookOutboxTimer.unref();
      }
    }
  }

  triggerStaleAccountsSyncInBackground();
}

export function getServerSchedulerStatus() {
  const state = getSchedulerState();
  const isVercel = Boolean(process.env.VERCEL);
  return {
    enabled: isVercel ? true : process.env.ENABLE_INTERNAL_SCHEDULER !== 'false',
    mode: isVercel ? 'vercel_cron' : 'node_interval',
    started: isVercel ? true : state.started,
    startedAt: state.startedAt,
    campaignSyncIntervalMinutes: state.campaignSyncIntervalMinutes,
    leadSyncIntervalMinutes: state.leadSyncIntervalMinutes,
    lastCampaignRunAt: state.lastCampaignRunAt,
    lastLeadRunAt: state.lastLeadRunAt,
    isRunningJob: state.isRunningJob,
  };
}
