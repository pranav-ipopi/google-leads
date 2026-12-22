export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startServerSideGoogleAdsScheduler } = await import(
      '@/lib/google-ads/scheduler'
    );
    startServerSideGoogleAdsScheduler();
  }
}
