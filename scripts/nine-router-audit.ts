import {
  buildFeedAudit,
  getNineRouterBaseUrl,
  getNineRouterHealth,
  type FeedAuditResult,
  type NineRouterInstrument,
} from '../src/lib/nineRouter';

function printAudit(audit: FeedAuditResult): void {
  console.log(`\n=== ${audit.instrument} feed audit ===`);
  console.log(`baseUrl: ${audit.baseUrl}`);
  console.log(
    `coverage: weighted=${audit.coverage.liveWeightedCoveragePct}% live=${audit.coverage.live} stale=${audit.coverage.stale} unavailable=${audit.coverage.unavailable} error=${audit.coverage.error}`
  );
  for (const feed of audit.feeds) {
    console.log(
      `- ${feed.feedId.padEnd(20)} ${feed.availabilityStatus.padEnd(11)} quality=${feed.dataQuality.padEnd(7)} provenance=${feed.provenance.padEnd(8)} ${feed.detail}`
    );
  }
  if (audit.warnings.length > 0) {
    console.log('warnings:');
    for (const warning of audit.warnings) console.log(`  ! ${warning}`);
  }
}

async function main(): Promise<void> {
  const health = await getNineRouterHealth();
  console.log('=== 9Router health ===');
  console.log(`baseUrl: ${getNineRouterBaseUrl()}`);
  console.log(`ok: ${health.ok} latencyMs: ${health.latencyMs}`);
  if (health.error) console.log(`error: ${health.error}`);
  if (health.payload) {
    console.log(
      `gateway: ${String(health.payload.gateway || 'n/a')} mode: ${String(
        health.payload.mode || 'n/a'
      )} routerPort: ${String(health.payload.routerPort || health.payload.port || 'n/a')}`
    );
  }
  if (!health.ok) {
    console.log('\n9Router tidak terjangkau. Tidak ada data yang dianggap live.');
    process.exitCode = 1;
    return;
  }

  const instruments: NineRouterInstrument[] = ['XAUUSD', 'BTCUSDT'];
  for (const instrument of instruments) {
    const audit = await buildFeedAudit(instrument);
    printAudit(audit);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
