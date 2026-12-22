#!/usr/bin/env node
/**
 * Live Stellar Testnet End-to-End Proof Runner (`npm run verify:testnet`)
 *
 * Executes REAL transactions on Stellar Testnet Horizon:
 *   1. Funds ephemeral Principal, Agent, and Provider accounts via Friendbot
 *   2. TX #1: Principal anchors SHA-256 policy digest (`manageData`) + locks 2.00 XLM kill-switch Claimable Balance escrow
 *   3. TX #2: Agent performs HTTP 402 -> Stellar Testnet payment (0.25 XLM) -> Horizon verification -> HTTP 200 (`ledger-pulse`)
 *   4. TX #3: Agent performs HTTP 402 -> Stellar Testnet payment (0.50 XLM) -> Horizon verification -> HTTP 200 (`rwa-oracle`)
 *   5. Guardrail test: Agent attempts 8.00 XLM `deep-forensics` -> blocked by Policy Engine (`403 PER_CALL_CAP_EXCEEDED`, 0 XLM spent)
 *   6. Replay test: Re-submitting TX #2 hash to another invoice -> blocked (`409 REPLAY_TX_HASH`)
 *   7. TX #4: Principal executes on-chain emergency Kill-Switch clawback (`claimClaimableBalance`) reclaiming the 2.00 XLM escrow
 *
 * Writes verifiable proof hashes & Stellar Expert URLs to TESTNET_PROOF.json (zero private keys written!).
 */
import fs from 'node:fs';
import { CONFIG, stellarExpertAccountUrl, stellarExpertTxUrl, horizonTxUrl } from '../src/config.mjs';
import { createOrbitGateApp } from '../src/server/app.mjs';

async function httpJson(baseUrl, reqPath, options = {}) {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: json };
}

async function main() {
  const app = createOrbitGateApp();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    console.log(`[verify:testnet] Local verification server at ${baseUrl}`);
    console.log(`[verify:testnet] Step 1/7: Provisioning & Friendbot-funding Testnet accounts...`);
    const setupRes = await httpJson(baseUrl, '/api/setup', { method: 'POST', body: '{}' });
    if (setupRes.status !== 200) throw new Error(`Setup failed: ${JSON.stringify(setupRes.body)}`);

    const wallets = setupRes.body.wallets;
    console.log(`  Principal: ${wallets.principal.publicKey} (${wallets.principal.xlmBalance} XLM)`);
    console.log(`  Agent    : ${wallets.agent.publicKey} (${wallets.agent.xlmBalance} XLM)`);
    console.log(`  Provider : ${wallets.provider.publicKey} (${wallets.provider.xlmBalance} XLM)`);

    console.log(`[verify:testnet] Step 2/7: TX #1 — Anchoring policy SHA-256 + 2.00 XLM kill-switch escrow...`);
    const escrowRes = await httpJson(baseUrl, '/api/escrow/anchor', {
      method: 'POST',
      body: JSON.stringify({ escrowAmountXlm: 2.0, ttlSeconds: 3600 }),
    });
    if (escrowRes.status !== 201) throw new Error(`Escrow anchor failed: ${JSON.stringify(escrowRes.body)}`);
    const tx1 = escrowRes.body.escrow;
    console.log(`  TX #1 Hash      : ${tx1.txHash}`);
    console.log(`  Claimable Bal ID: ${tx1.balanceId}`);
    console.log(`  Stellar Expert  : ${tx1.stellarExpertUrl}`);

    console.log(`[verify:testnet] Step 3/7: TX #2 — Live HTTP 402 -> Stellar Testnet payment (0.25 XLM, ledger-pulse)...`);
    // Also directly verify raw HTTP 402 response on GET /api/tools/ledger-pulse
    const raw402 = await httpJson(baseUrl, '/api/tools/ledger-pulse', { method: 'GET' });
    if (raw402.status !== 402 || !raw402.headers['x-payment-required']) {
      throw new Error(`Expected HTTP 402 with X-Payment-Required header, got ${raw402.status}`);
    }
    const call1 = await httpJson(baseUrl, '/api/agent/call', {
      method: 'POST',
      body: JSON.stringify({ toolId: 'ledger-pulse' }),
    });
    if (call1.status !== 200) throw new Error(`x402 call #1 failed: ${JSON.stringify(call1.body)}`);
    const tx2 = call1.body.receipt;
    console.log(`  TX #2 Hash      : ${tx2.txHash} (ledger #${tx2.ledger}, memo=${tx2.memo})`);
    console.log(`  Stellar Expert  : ${tx2.stellarExpertUrl}`);

    console.log(`[verify:testnet] Step 4/7: TX #3 — Live HTTP 402 -> Stellar Testnet payment (0.50 XLM, rwa-oracle)...`);
    const call2 = await httpJson(baseUrl, '/api/agent/call', {
      method: 'POST',
      body: JSON.stringify({ toolId: 'rwa-oracle' }),
    });
    if (call2.status !== 200) throw new Error(`x402 call #2 failed: ${JSON.stringify(call2.body)}`);
    const tx3 = call2.body.receipt;
    console.log(`  TX #3 Hash      : ${tx3.txHash} (ledger #${tx3.ledger}, memo=${tx3.memo})`);
    console.log(`  Stellar Expert  : ${tx3.stellarExpertUrl}`);

    console.log(`[verify:testnet] Step 5/7: Guardrail test — Over-cap tool (8.00 XLM deep-forensics vs 2.00 XLM cap)...`);
    const blockedCall = await httpJson(baseUrl, '/api/agent/call', {
      method: 'POST',
      body: JSON.stringify({ toolId: 'deep-forensics' }),
    });
    if (blockedCall.status !== 403 || blockedCall.body.code !== 'PER_CALL_CAP_EXCEEDED') {
      throw new Error(`Expected 403 PER_CALL_CAP_EXCEEDED, got ${blockedCall.status}: ${JSON.stringify(blockedCall.body)}`);
    }
    console.log(`  Blocked as expected: HTTP 403 (${blockedCall.body.code}) — 0 XLM spent.`);

    console.log(`[verify:testnet] Step 6/7: Replay-attack test — Reusing TX #2 hash on a fresh 402 invoice...`);
    const fresh402 = await httpJson(baseUrl, '/api/tools/ledger-pulse', { method: 'GET' });
    const replayAttempt = await httpJson(baseUrl, '/api/tools/ledger-pulse', {
      method: 'GET',
      headers: {
        'X-Invoice-Id': fresh402.body.challenge.invoiceId,
        'X-Payment-Proof': tx2.txHash,
      },
    });
    if (replayAttempt.status !== 409 || replayAttempt.body.error !== 'REPLAY_TX_HASH') {
      throw new Error(`Expected 409 REPLAY_TX_HASH, got ${replayAttempt.status}: ${JSON.stringify(replayAttempt.body)}`);
    }
    console.log(`  Replay blocked as expected: HTTP 409 (${replayAttempt.body.error}).`);

    console.log(`[verify:testnet] Step 7/7: TX #4 — Principal emergency Kill-Switch clawback (claimClaimableBalance)...`);
    const clawbackRes = await httpJson(baseUrl, '/api/escrow/clawback', {
      method: 'POST',
      body: JSON.stringify({ balanceId: tx1.balanceId }),
    });
    if (clawbackRes.status !== 200) throw new Error(`Clawback failed: ${JSON.stringify(clawbackRes.body)}`);
    const tx4 = clawbackRes.body.clawback;
    console.log(`  TX #4 Hash      : ${tx4.txHash} (ledger #${tx4.ledger})`);
    console.log(`  Stellar Expert  : ${tx4.stellarExpertUrl}`);

    // Verify kill switch now blocks even cheap 0.25 XLM tool calls
    const postKillCall = await httpJson(baseUrl, '/api/agent/call', {
      method: 'POST',
      body: JSON.stringify({ toolId: 'ledger-pulse' }),
    });
    if (postKillCall.status !== 403 || postKillCall.body.code !== 'REVOKED_KILL_SWITCH') {
      throw new Error(`Expected 403 REVOKED_KILL_SWITCH after clawback, got ${postKillCall.status}`);
    }
    console.log(`  Post-kill-switch guard confirmed: HTTP 403 (${postKillCall.body.code}).`);

    const finalState = await httpJson(baseUrl, '/api/state?refresh=1', { method: 'GET' });

    const proof = {
      project: 'OrbitGate x402',
      verifiedAt: new Date().toISOString(),
      network: 'Stellar Testnet',
      networkPassphrase: CONFIG.networkPassphrase,
      horizonUrl: CONFIG.horizonUrl,
      accounts: {
        principal: {
          publicKey: wallets.principal.publicKey,
          stellarExpertUrl: stellarExpertAccountUrl(wallets.principal.publicKey),
          finalXlmBalance: finalState.body.wallets.principal.xlmBalance,
        },
        agent: {
          publicKey: wallets.agent.publicKey,
          stellarExpertUrl: stellarExpertAccountUrl(wallets.agent.publicKey),
          finalXlmBalance: finalState.body.wallets.agent.xlmBalance,
        },
        provider: {
          publicKey: wallets.provider.publicKey,
          stellarExpertUrl: stellarExpertAccountUrl(wallets.provider.publicKey),
          finalXlmBalance: finalState.body.wallets.provider.xlmBalance,
        },
      },
      transactions: [
        {
          id: 'TX-1',
          type: 'manageData + createClaimableBalance',
          summary: 'Principal anchors SHA-256 policy digest on-chain and locks 2.00 XLM dual-predicate kill-switch escrow',
          txHash: tx1.txHash,
          ledger: tx1.ledger,
          claimableBalanceId: tx1.balanceId,
          policyDigestSha256: tx1.policyDigest,
          amountXlm: tx1.amountXlm,
          stellarExpertUrl: stellarExpertTxUrl(tx1.txHash),
          horizonTxUrl: horizonTxUrl(tx1.txHash),
        },
        {
          id: 'TX-2',
          type: 'x402 payment (ledger-pulse)',
          summary: 'Agent pays 0.25 XLM for HTTP 402 challenge with invoice memo binding; Provider verifies on Horizon',
          txHash: tx2.txHash,
          ledger: tx2.ledger,
          invoiceId: tx2.invoiceId,
          memo: tx2.memo,
          amountXlm: tx2.amountXlm,
          stellarExpertUrl: stellarExpertTxUrl(tx2.txHash),
          horizonTxUrl: horizonTxUrl(tx2.txHash),
        },
        {
          id: 'TX-3',
          type: 'x402 payment (rwa-oracle)',
          summary: 'Agent pays 0.50 XLM for second metered tool call; cumulative session spend tracked (0.75 / 5.00 XLM)',
          txHash: tx3.txHash,
          ledger: tx3.ledger,
          invoiceId: tx3.invoiceId,
          memo: tx3.memo,
          amountXlm: tx3.amountXlm,
          stellarExpertUrl: stellarExpertTxUrl(tx3.txHash),
          horizonTxUrl: horizonTxUrl(tx3.txHash),
        },
        {
          id: 'TX-4',
          type: 'claimClaimableBalance (kill-switch clawback)',
          summary: 'Principal reclaims 2.00 XLM escrowed budget on-chain and activates kill switch halting further agent spend',
          txHash: tx4.txHash,
          ledger: tx4.ledger,
          claimableBalanceId: tx4.balanceId,
          amountXlm: tx1.amountXlm,
          stellarExpertUrl: stellarExpertTxUrl(tx4.txHash),
          horizonTxUrl: horizonTxUrl(tx4.txHash),
        },
      ],
      guardrailsVerified: {
        rawHttp402ChallengeHeader: Boolean(raw402.headers['x-payment-required']),
        perCallCapBlockedDeepForensics: {
          httpStatus: blockedCall.status,
          code: blockedCall.body.code,
          requestedXlm: 8.0,
          capXlm: 2.0,
        },
        replayAttackBlocked: {
          httpStatus: replayAttempt.status,
          code: replayAttempt.body.error,
        },
        postClawbackKillSwitchBlocked: {
          httpStatus: postKillCall.status,
          code: postKillCall.body.code,
        },
      },
    };

    fs.writeFileSync(CONFIG.proofPath, JSON.stringify(proof, null, 2), 'utf8');
    console.log(`\n[verify:testnet] SUCCESS! Wrote 4 live verified Stellar Testnet transactions to ${CONFIG.proofPath}`);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
}

main().catch((err) => {
  console.error('[verify:testnet] FAILED:', err);
  process.exit(1);
});
