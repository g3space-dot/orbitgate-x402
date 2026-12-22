#!/usr/bin/env node
import { StellarTestnetClient } from '../src/stellar/client.mjs';

async function main() {
  const forceRegenerate = process.argv.includes('--fresh');
  const client = new StellarTestnetClient();
  console.log(`[setup:testnet] Horizon: ${client.horizonUrl}`);
  console.log(`[setup:testnet] Provisioning ephemeral Testnet keypairs (forceRegenerate=${forceRegenerate})...`);

  const { wallets, fundingResults } = await client.ensureWallets({ forceRegenerate });
  for (const role of ['principal', 'agent', 'provider']) {
    const summary = await client.getAccountSummary(wallets[role].publicKey);
    const funded = fundingResults[role];
    console.log(
      `  - ${role.padEnd(9)} ${summary.publicKey} | ${summary.xlmBalance.toFixed(2)} XLM | ${
        funded.alreadyFunded ? 'already funded' : `Friendbot tx ${funded.hash}`
      }`
    );
  }
  console.log(`[setup:testnet] Saved locally to ${client.walletsPath} (gitignored, Testnet only).`);
}

main().catch((err) => {
  console.error('[setup:testnet] Failed:', err);
  process.exit(1);
});
