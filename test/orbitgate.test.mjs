import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DelegatedBudgetPolicyEngine, computePolicyDigest } from '../src/policy/engine.mjs';
import { X402ProtocolManager } from '../src/x402/protocol.mjs';
import { createOrbitGateApp } from '../src/server/app.mjs';

function makeMockStellar() {
  const paidTxs = new Map();
  let ledgerSeq = 6388000;
  const wallets = {
    network: 'testnet',
    principal: { publicKey: 'GPRINCIPALTESTKEY000000000000000000000000000000000000001', secret: 'S_MOCK_P' },
    agent: { publicKey: 'GAGENTTESTKEY0000000000000000000000000000000000000000002', secret: 'S_MOCK_A' },
    provider: { publicKey: 'GPROVIDERTESTKEY0000000000000000000000000000000000000003', secret: 'S_MOCK_V' },
  };
  const balances = {
    [wallets.principal.publicKey]: 10000,
    [wallets.agent.publicKey]: 10000,
    [wallets.provider.publicKey]: 10000,
  };
  let anchoredDigest = null;
  const claimables = new Map();

  return {
    horizonUrl: 'https://horizon-testnet.stellar.org',
    networkPassphrase: 'Test SDF Network ; September 2015',
    async ensureWallets() {
      return {
        wallets,
        fundingResults: {
          principal: { alreadyFunded: false, hash: crypto.randomBytes(32).toString('hex') },
          agent: { alreadyFunded: false, hash: crypto.randomBytes(32).toString('hex') },
          provider: { alreadyFunded: false, hash: crypto.randomBytes(32).toString('hex') },
        },
      };
    },
    async getAccountSummary(pub) {
      return {
        publicKey: pub,
        xlmBalance: balances[pub],
        sequence: '100',
        subentryCount: 1,
        dataEntries: pub === wallets.principal.publicKey && anchoredDigest ? { orbitgate_policy: anchoredDigest } : {},
        claimableBalances: [...claimables.values()],
        stellarExpertUrl: `https://stellar.expert/explorer/testnet/account/${pub}`,
      };
    },
    async getNetworkTelemetry() {
      return {
        network: 'Stellar Testnet',
        latestLedger: { sequence: ledgerSeq, protocolVersion: 29, baseFeeInStroops: 100 },
        recentLedgers: [{ sequence: ledgerSeq, protocolVersion: 29, baseFeeInStroops: 100 }],
        feeStats: { lastLedger: ledgerSeq, lastLedgerBaseFeeStroops: 100, medianFeeStroops: 100, p95FeeStroops: 100 },
      };
    },
    async anchorPolicyAndCreateEscrow({ policyDigestHex, escrowAmountXlm, ttlSeconds }) {
      ledgerSeq += 1;
      const txHash = crypto.randomBytes(32).toString('hex');
      const balanceId = `00000000${crypto.randomBytes(32).toString('hex')}`;
      anchoredDigest = policyDigestHex;
      balances[wallets.principal.publicKey] -= escrowAmountXlm;
      claimables.set(balanceId, { id: balanceId, amount: String(escrowAmountXlm), asset: 'XLM' });
      return {
        txHash,
        ledger: ledgerSeq,
        balanceId,
        amountXlm: escrowAmountXlm,
        policyDigest: policyDigestHex,
        ttlSeconds,
        status: 'ACTIVE',
        createdAt: new Date().toISOString(),
        stellarExpertUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
        horizonTxUrl: `https://horizon-testnet.stellar.org/transactions/${txHash}`,
      };
    },
    async sendX402Payment({ providerPublicKey, amountXlm, invoiceId }) {
      ledgerSeq += 1;
      const txHash = crypto.randomBytes(32).toString('hex');
      balances[wallets.agent.publicKey] -= amountXlm;
      balances[providerPublicKey] += amountXlm;
      paidTxs.set(txHash, {
        txHash,
        ledger: ledgerSeq,
        feeCharged: 100,
        memo: invoiceId,
        sourceAccount: wallets.agent.publicKey,
        destination: providerPublicKey,
        amountXlm,
      });
      return {
        txHash,
        ledger: ledgerSeq,
        amountXlm,
        invoiceId,
        stellarExpertUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
        horizonTxUrl: `https://horizon-testnet.stellar.org/transactions/${txHash}`,
      };
    },
    async clawbackEscrow({ balanceId }) {
      ledgerSeq += 1;
      const txHash = crypto.randomBytes(32).toString('hex');
      const cb = claimables.get(balanceId);
      if (cb) {
        balances[wallets.principal.publicKey] += Number(cb.amount);
        claimables.delete(balanceId);
      }
      return {
        txHash,
        ledger: ledgerSeq,
        balanceId,
        stellarExpertUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
        horizonTxUrl: `https://horizon-testnet.stellar.org/transactions/${txHash}`,
      };
    },
    async verifyPaymentOnHorizon({ txHash, expectedDestination, expectedAmountXlm, expectedMemo }) {
      const rec = paidTxs.get(txHash);
      if (!rec) return { verified: false, code: 'TX_NOT_FOUND', reason: 'Unknown tx' };
      if (rec.memo !== expectedMemo) return { verified: false, code: 'MEMO_MISMATCH', reason: 'Memo mismatch' };
      if (rec.destination !== expectedDestination || rec.amountXlm < expectedAmountXlm) {
        return { verified: false, code: 'PAYMENT_OP_MISMATCH', reason: 'Amount or destination mismatch' };
      }
      return { verified: true, ...rec };
    },
  };
}

test('DelegatedBudgetPolicyEngine enforces per-call cap, session cap, allowlist, expiry, and kill switch', () => {
  const engine = new DelegatedBudgetPolicyEngine({
    maxPerCallXlm: 2.0,
    sessionCapXlm: 3.0,
    allowedTools: ['ledger-pulse', 'rwa-oracle'],
    ttlSeconds: 600,
  });

  assert.equal(engine.evaluateSpend({ toolId: 'ledger-pulse', amountXlm: 1.5 }).allowed, true);
  assert.equal(engine.evaluateSpend({ toolId: 'ledger-pulse', amountXlm: 2.5 }).code, 'PER_CALL_CAP_EXCEEDED');
  assert.equal(engine.evaluateSpend({ toolId: 'deep-forensics', amountXlm: 0.5 }).code, 'TOOL_NOT_ALLOWLISTED');

  engine.recordSettlement({ toolId: 'ledger-pulse', invoiceId: 'og_1', amountXlm: 2.0, txHash: 'a'.repeat(64), ledger: 1 });
  assert.equal(engine.evaluateSpend({ toolId: 'rwa-oracle', amountXlm: 1.5 }).code, 'SESSION_CAP_EXCEEDED');
  assert.equal(engine.evaluateSpend({ toolId: 'rwa-oracle', amountXlm: 1.0 }).allowed, true);

  // Expiry check
  const futureMs = Date.now() + 900_000;
  assert.equal(engine.evaluateSpend({ toolId: 'rwa-oracle', amountXlm: 0.5, now: futureMs }).code, 'POLICY_EXPIRED');

  // Kill switch check
  engine.markEscrowClawedBack('bal_1', 'b'.repeat(64), 2);
  assert.equal(engine.evaluateSpend({ toolId: 'ledger-pulse', amountXlm: 0.25 }).code, 'REVOKED_KILL_SWITCH');

  // Canonical digest is deterministic 64-hex SHA-256
  assert.match(computePolicyDigest(engine.policy), /^[a-f0-9]{64}$/);
});

test('X402ProtocolManager blocks invoice replay, txHash replay, and invalid hashes', async () => {
  const x402 = new X402ProtocolManager();
  const c1 = x402.issueChallenge({ toolId: 'ledger-pulse', providerPublicKey: 'GPROV1' });
  const c2 = x402.issueChallenge({ toolId: 'ledger-pulse', providerPublicKey: 'GPROV1' });

  const goodHash = 'c'.repeat(64);
  const verifier = async ({ expectedMemo, expectedDestination, expectedAmountXlm }) => ({
    verified: true,
    txHash: goodHash,
    ledger: 123,
    feeCharged: 100,
    memo: expectedMemo,
    sourceAccount: 'GAGENT1',
    destination: expectedDestination,
    amountXlm: expectedAmountXlm,
  });

  const badFormat = await x402.verifyAndRedeem({ invoiceId: c1.invoiceId, txHash: 'not-a-hash', verifyOnHorizon: verifier });
  assert.equal(badFormat.ok, false);
  assert.equal(badFormat.code, 'INVALID_TX_HASH');

  const ok = await x402.verifyAndRedeem({ invoiceId: c1.invoiceId, txHash: goodHash, verifyOnHorizon: verifier });
  assert.equal(ok.ok, true);
  assert.equal(ok.receipt.invoiceId, c1.invoiceId);

  const sameInvoiceReplay = await x402.verifyAndRedeem({ invoiceId: c1.invoiceId, txHash: 'd'.repeat(64), verifyOnHorizon: verifier });
  assert.equal(sameInvoiceReplay.ok, false);
  assert.equal(sameInvoiceReplay.code, 'INVOICE_ALREADY_SETTLED');

  const sameTxReplay = await x402.verifyAndRedeem({ invoiceId: c2.invoiceId, txHash: goodHash, verifyOnHorizon: verifier });
  assert.equal(sameTxReplay.ok, false);
  assert.equal(sameTxReplay.code, 'REPLAY_TX_HASH');
});

test('Full HTTP server lifecycle: 402 challenge -> escrow -> paid tool -> over-cap block -> clawback kill switch', async () => {
  const app = createOrbitGateApp({ stellar: makeMockStellar() });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;

  try {
    const setup = await fetch(`${baseUrl}/api/setup`, { method: 'POST', body: '{}' });
    assert.equal(setup.status, 200);

    // Raw HTTP 402 check
    const raw402 = await fetch(`${baseUrl}/api/tools/ledger-pulse`);
    assert.equal(raw402.status, 402);
    assert.ok(raw402.headers.get('x-payment-required'));

    // Anchor policy + lock escrow
    const anchor = await fetch(`${baseUrl}/api/escrow/anchor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ escrowAmountXlm: 2.0, ttlSeconds: 3600 }),
    });
    assert.equal(anchor.status, 201);
    const anchorJson = await anchor.json();
    assert.ok(anchorJson.escrow.balanceId);

    // Approved x402 agent call
    const okCall = await fetch(`${baseUrl}/api/agent/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'account-audit' }),
    });
    assert.equal(okCall.status, 200);
    const okJson = await okCall.json();
    assert.equal(okJson.payload.data.digestMatches, true);

    // Over-cap tool blocked (8.00 XLM > 2.00 XLM)
    const blocked = await fetch(`${baseUrl}/api/agent/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'deep-forensics' }),
    });
    assert.equal(blocked.status, 403);
    const blockedJson = await blocked.json();
    assert.equal(blockedJson.code, 'PER_CALL_CAP_EXCEEDED');

    // Clawback kill switch
    const clawback = await fetch(`${baseUrl}/api/escrow/clawback`, { method: 'POST', body: '{}' });
    assert.equal(clawback.status, 200);

    // Post-kill-switch agent call blocked
    const afterKill = await fetch(`${baseUrl}/api/agent/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'ledger-pulse' }),
    });
    assert.equal(afterKill.status, 403);
    const afterKillJson = await afterKill.json();
    assert.equal(afterKillJson.code, 'REVOKED_KILL_SWITCH');
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test('POST /api/escrow/anchor rejects out-of-bounds amountXlm and ttlSeconds with HTTP 400', async () => {
  const app = createOrbitGateApp({ stellar: makeMockStellar() });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;

  try {
    const invalidPayloads = [
      { escrowAmountXlm: 0, ttlSeconds: 3600 },
      { escrowAmountXlm: -5, ttlSeconds: 3600 },
      { escrowAmountXlm: 1000.01, ttlSeconds: 3600 },
      { escrowAmountXlm: 'not-a-number', ttlSeconds: 3600 },
      { escrowAmountXlm: 2.0, ttlSeconds: 29 },
      { escrowAmountXlm: 2.0, ttlSeconds: 2592001 },
      { escrowAmountXlm: 2.0, ttlSeconds: 'invalid' },
    ];

    for (const payload of invalidPayloads) {
      const res = await fetch(`${baseUrl}/api/escrow/anchor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 400, `Expected HTTP 400 for ${JSON.stringify(payload)}`);
      const json = await res.json();
      assert.equal(json.ok, false);
      assert.ok(json.code === 'INVALID_ESCROW_AMOUNT' || json.code === 'INVALID_TTL_SECONDS');
    }
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test('POST /api/escrow/clawback supports explicit 72-hex balanceId after server restart', async () => {
  const sharedStellar = makeMockStellar();

  // First server instance anchors escrow on-chain
  const app1 = createOrbitGateApp({ stellar: sharedStellar });
  await new Promise((resolve) => app1.server.listen(0, '127.0.0.1', resolve));
  const baseUrl1 = `http://127.0.0.1:${app1.server.address().port}`;
  let createdBalanceId;
  try {
    const anchor = await fetch(`${baseUrl1}/api/escrow/anchor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ escrowAmountXlm: 2.0, ttlSeconds: 3600 }),
    });
    assert.equal(anchor.status, 201);
    const anchorJson = await anchor.json();
    createdBalanceId = anchorJson.escrow.balanceId;
    assert.match(createdBalanceId, /^[a-f0-9]{72}$/i);
  } finally {
    await new Promise((resolve) => app1.server.close(resolve));
  }

  // Simulated server restart: brand new app with empty in-memory policyEngine.escrows
  const app2 = createOrbitGateApp({ stellar: sharedStellar });
  await new Promise((resolve) => app2.server.listen(0, '127.0.0.1', resolve));
  const baseUrl2 = `http://127.0.0.1:${app2.server.address().port}`;
  try {
    // Malformed balanceId rejected with HTTP 400
    const badId = await fetch(`${baseUrl2}/api/escrow/clawback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ balanceId: 'too-short' }),
    });
    assert.equal(badId.status, 400);
    const badIdJson = await badId.json();
    assert.equal(badIdJson.code, 'INVALID_BALANCE_ID');

    // Explicit valid 72-hex balanceId succeeds despite empty in-memory escrows
    const recover = await fetch(`${baseUrl2}/api/escrow/clawback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ balanceId: createdBalanceId }),
    });
    assert.equal(recover.status, 200);
    const recoverJson = await recover.json();
    assert.equal(recoverJson.ok, true);
    assert.equal(recoverJson.postRestartRecovery, true);
    assert.equal(recoverJson.clawback.balanceId, createdBalanceId);
    assert.equal(recoverJson.policy.revoked, true);

    // Subsequent agent spend is halted by kill switch
    const afterRecover = await fetch(`${baseUrl2}/api/agent/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolId: 'ledger-pulse' }),
    });
    assert.equal(afterRecover.status, 403);
    const afterRecoverJson = await afterRecover.json();
    assert.equal(afterRecoverJson.code, 'REVOKED_KILL_SWITCH');
  } finally {
    await new Promise((resolve) => app2.server.close(resolve));
  }
});
