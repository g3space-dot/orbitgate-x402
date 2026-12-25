import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CONFIG, REPO_ROOT, stellarExpertAccountUrl } from '../config.mjs';
import { DelegatedBudgetPolicyEngine } from '../policy/engine.mjs';
import { X402ProtocolManager } from '../x402/protocol.mjs';
import { StellarTestnetClient } from '../stellar/client.mjs';

const PUBLIC_DIR = path.join(REPO_ROOT, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function serveStatic(res, reqPath) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return false;
  }
  const ext = path.extname(resolved);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(resolved).pipe(res);
  return true;
}

export function createOrbitGateApp(deps = {}) {
  const stellar = deps.stellar || new StellarTestnetClient();
  const policyEngine = deps.policyEngine || new DelegatedBudgetPolicyEngine(CONFIG.defaultPolicy);
  const x402 = deps.x402 || new X402ProtocolManager({
    horizonUrl: stellar.horizonUrl,
    networkPassphrase: stellar.networkPassphrase,
  });

  let wallets = deps.wallets || null;
  let walletBalances = null;

  function publicWalletsView() {
    if (!wallets) return null;
    return {
      network: wallets.network || 'testnet',
      principal: {
        publicKey: wallets.principal.publicKey,
        stellarExpertUrl: stellarExpertAccountUrl(wallets.principal.publicKey),
        xlmBalance: walletBalances?.principal?.xlmBalance ?? null,
        dataEntries: walletBalances?.principal?.dataEntries ?? {},
        claimableBalances: walletBalances?.principal?.claimableBalances ?? [],
      },
      agent: {
        publicKey: wallets.agent.publicKey,
        stellarExpertUrl: stellarExpertAccountUrl(wallets.agent.publicKey),
        xlmBalance: walletBalances?.agent?.xlmBalance ?? null,
        claimableBalances: walletBalances?.agent?.claimableBalances ?? [],
      },
      provider: {
        publicKey: wallets.provider.publicKey,
        stellarExpertUrl: stellarExpertAccountUrl(wallets.provider.publicKey),
        xlmBalance: walletBalances?.provider?.xlmBalance ?? null,
      },
    };
  }

  async function refreshBalances() {
    if (!wallets) return null;
    const [principal, agent, provider] = await Promise.all([
      stellar.getAccountSummary(wallets.principal.publicKey),
      stellar.getAccountSummary(wallets.agent.publicKey),
      stellar.getAccountSummary(wallets.provider.publicKey),
    ]);
    walletBalances = { principal, agent, provider, refreshedAt: new Date().toISOString() };
    return walletBalances;
  }

  async function ensureReadyWallets() {
    if (!wallets) {
      const res = await stellar.ensureWallets();
      wallets = res.wallets;
    }
    await refreshBalances();
    return wallets;
  }

  function loadProofArtifact() {
    try {
      if (fs.existsSync(CONFIG.proofPath)) {
        return JSON.parse(fs.readFileSync(CONFIG.proofPath, 'utf8'));
      }
    } catch {
      // ignore malformed artifact
    }
    return null;
  }

  async function buildToolPayload(toolId) {
    if (toolId === 'ledger-pulse') {
      const telemetry = await stellar.getNetworkTelemetry();
      return {
        toolId,
        source: 'live-stellar-testnet-horizon',
        fetchedAt: new Date().toISOString(),
        data: telemetry,
      };
    }

    if (toolId === 'rwa-oracle') {
      const telemetry = await stellar.getNetworkTelemetry();
      const baseFeeXlm = telemetry.feeStats.medianFeeStroops / 1e7;
      return {
        toolId,
        source: 'live-stellar-testnet-horizon',
        fetchedAt: new Date().toISOString(),
        data: {
          latestLedger: telemetry.latestLedger?.sequence,
          medianFeeStroops: telemetry.feeStats.medianFeeStroops,
          medianFeeXlm: baseFeeXlm.toFixed(7),
          settlementRailComparison: [
            { rail: 'Stellar x402 (Live)', minViableCallUsd: 0.001, baseNetworkFee: `${baseFeeXlm.toFixed(7)} XLM (~$0.000001)`, finalitySeconds: 5 },
            { rail: 'Card Processor (2.9% + $0.30)', minViableCallUsd: 1.50, baseNetworkFee: '$0.30 + 2.9%', finalitySeconds: 172800 },
            { rail: 'Ethereum L1 Transfer', minViableCallUsd: 5.00, baseNetworkFee: 'Variable gas ($0.50-$5+)', finalitySeconds: 15 },
          ],
          mixtape2026AssetsTracked: ['USDC', 'EURC', 'PYUSD', 'USDT0', 'USDe', 'SAFO', 'SWEEP'],
        },
      };
    }

    if (toolId === 'account-audit') {
      await ensureReadyWallets();
      const principalSummary = await stellar.getAccountSummary(wallets.principal.publicKey);
      return {
        toolId,
        source: 'live-stellar-testnet-horizon',
        fetchedAt: new Date().toISOString(),
        data: {
          principalPublicKey: principalSummary.publicKey,
          onChainPolicyDigest: principalSummary.dataEntries?.orbitgate_policy || null,
          expectedLocalDigest: policyEngine.policy.onChainPolicyDigest,
          digestMatches: principalSummary.dataEntries?.orbitgate_policy === policyEngine.policy.onChainPolicyDigest,
          activeClaimableBalances: principalSummary.claimableBalances,
        },
      };
    }

    return {
      toolId,
      source: 'live-stellar-testnet-horizon',
      fetchedAt: new Date().toISOString(),
      data: {
        status: 'UNLOCKED',
        note: 'Deep archival sweep completed after on-chain x402 verification.',
      },
    };
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';

    try {
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        if (serveStatic(res, pathname)) return;
        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'orbitgate-x402',
          network: 'Stellar Testnet',
          horizonUrl: stellar.horizonUrl,
          networkPassphrase: stellar.networkPassphrase,
          walletsReady: Boolean(wallets),
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/state') {
        if (wallets && url.searchParams.get('refresh') === '1') {
          await refreshBalances().catch(() => {});
        }
        sendJson(res, 200, {
          network: 'Stellar Testnet',
          horizonUrl: stellar.horizonUrl,
          wallets: publicWalletsView(),
          balancesRefreshedAt: walletBalances?.refreshedAt || null,
          tools: x402.listTools(),
          ...policyEngine.getSnapshot(),
          proofArtifact: loadProofArtifact(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/setup') {
        const body = await readJsonBody(req);
        const result = await stellar.ensureWallets({ forceRegenerate: Boolean(body.forceRegenerate) });
        wallets = result.wallets;
        await refreshBalances();
        policyEngine.recordEvent('TESTNET_WALLETS_READY', {
          principal: wallets.principal.publicKey,
          agent: wallets.agent.publicKey,
          provider: wallets.provider.publicKey,
        });
        sendJson(res, 200, {
          ok: true,
          fundingResults: result.fundingResults,
          wallets: publicWalletsView(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/policy') {
        const body = await readJsonBody(req);
        const snapshot = policyEngine.updatePolicy(body);
        sendJson(res, 200, { ok: true, ...snapshot });
        return;
      }

      if (method === 'POST' && pathname === '/api/policy/reactivate') {
        policyEngine.resetKillSwitch();
        sendJson(res, 200, { ok: true, ...policyEngine.getSnapshot() });
        return;
      }

      if (method === 'POST' && pathname === '/api/escrow/anchor') {
        const body = await readJsonBody(req);
        const amountXlm = Number(body.escrowAmountXlm ?? policyEngine.policy.escrowAmountXlm);
        const ttlSeconds = Number(body.ttlSeconds ?? policyEngine.policy.ttlSeconds);

        if (!Number.isFinite(amountXlm) || amountXlm <= 0 || amountXlm > 1000) {
          sendJson(res, 400, {
            ok: false,
            code: 'INVALID_ESCROW_AMOUNT',
            reason: 'escrowAmountXlm must be a finite number greater than 0 and <= 1000.',
          });
          return;
        }

        if (!Number.isFinite(ttlSeconds) || ttlSeconds < 30 || ttlSeconds > 2592000) {
          sendJson(res, 400, {
            ok: false,
            code: 'INVALID_TTL_SECONDS',
            reason: 'ttlSeconds must be a finite number between 30 and 2592000.',
          });
          return;
        }

        await ensureReadyWallets();

        const escrow = await stellar.anchorPolicyAndCreateEscrow({
          principalSecret: wallets.principal.secret,
          agentPublicKey: wallets.agent.publicKey,
          policyDigestHex: policyEngine.policy.onChainPolicyDigest,
          escrowAmountXlm: amountXlm,
          ttlSeconds: Math.trunc(ttlSeconds),
        });

        policyEngine.registerEscrow(escrow);
        await refreshBalances().catch(() => {});

        sendJson(res, 201, {
          ok: true,
          escrow,
          wallets: publicWalletsView(),
          ...policyEngine.getSnapshot(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/escrow/clawback') {
        const body = await readJsonBody(req);
        const requestedBalanceId = typeof body.balanceId === 'string' ? body.balanceId.trim() : '';

        if (requestedBalanceId && !/^[a-f0-9]{72}$/i.test(requestedBalanceId)) {
          sendJson(res, 400, {
            ok: false,
            code: 'INVALID_BALANCE_ID',
            reason: 'balanceId must be a 72-character hexadecimal Stellar Claimable Balance ID.',
          });
          return;
        }

        const matchedEscrow = requestedBalanceId
          ? policyEngine.escrows.find((e) => e.balanceId === requestedBalanceId)
          : policyEngine.escrows.find((e) => e.status === 'ACTIVE' && e.balanceId);

        const targetBalanceId = requestedBalanceId || matchedEscrow?.balanceId || null;

        if (!targetBalanceId) {
          sendJson(res, 400, {
            ok: false,
            code: 'NO_ACTIVE_ESCROW',
            reason: 'No active on-chain Claimable Balance escrow found to reclaim. Anchor an escrow first or pass an explicit 72-hex balanceId.',
          });
          return;
        }

        await ensureReadyWallets();

        const clawback = await stellar.clawbackEscrow({
          principalSecret: wallets.principal.secret,
          balanceId: targetBalanceId,
        });

        policyEngine.markEscrowClawedBack(targetBalanceId, clawback.txHash, clawback.ledger);
        await refreshBalances().catch(() => {});

        sendJson(res, 200, {
          ok: true,
          clawback,
          postRestartRecovery: Boolean(requestedBalanceId && !matchedEscrow),
          wallets: publicWalletsView(),
          ...policyEngine.getSnapshot(),
        });
        return;
      }

      // True x402 Protected Tool Endpoint: GET /api/tools/:toolId
      const toolMatch = pathname.match(/^\/api\/tools\/([a-z0-9-]+)$/);
      if (method === 'GET' && toolMatch) {
        const toolId = toolMatch[1];
        const tool = x402.getTool(toolId);
        if (!tool) {
          sendJson(res, 404, { error: 'Unknown tool', toolId });
          return;
        }

        await ensureReadyWallets();

        const invoiceId = req.headers['x-invoice-id'];
        const txHash = req.headers['x-payment-proof'];

        if (!invoiceId || !txHash) {
          const challenge = x402.issueChallenge({
            toolId,
            providerPublicKey: wallets.provider.publicKey,
          });
          policyEngine.recordEvent('X402_CHALLENGE_ISSUED', {
            toolId,
            invoiceId: challenge.invoiceId,
            amountXlm: challenge.amountXlm,
          });
          sendJson(
            res,
            402,
            {
              error: 'Payment Required',
              message: `Pay ${challenge.amountXlm} XLM to ${challenge.destination} on Stellar Testnet with memo "${challenge.memo}", then retry with X-Invoice-Id and X-Payment-Proof headers.`,
              challenge,
            },
            x402.build402Headers(challenge)
          );
          return;
        }

        const verification = await x402.verifyAndRedeem({
          invoiceId: String(invoiceId),
          txHash: String(txHash),
          verifyOnHorizon: (params) => stellar.verifyPaymentOnHorizon(params),
        });

        if (!verification.ok) {
          sendJson(res, verification.status, {
            error: verification.code,
            reason: verification.reason,
          });
          return;
        }

        const payload = await buildToolPayload(toolId);
        sendJson(res, 200, {
          ok: true,
          receipt: verification.receipt,
          payload,
        });
        return;
      }

      // Autonomous AI Agent x402 Orchestrator: POST /api/agent/call
      if (method === 'POST' && pathname === '/api/agent/call') {
        const body = await readJsonBody(req);
        const toolId = String(body.toolId || 'ledger-pulse');
        const tool = x402.getTool(toolId);
        if (!tool) {
          sendJson(res, 404, { ok: false, code: 'UNKNOWN_TOOL', reason: `Unknown tool: ${toolId}` });
          return;
        }

        await ensureReadyWallets();
        const steps = [];

        // Step 1: Issue real x402 HTTP 402 Payment Required Challenge
        const challenge = x402.issueChallenge({
          toolId,
          providerPublicKey: wallets.provider.publicKey,
        });
        steps.push({
          step: 1,
          label: 'HTTP 402 Challenge Received',
          status: 'CHALLENGE',
          detail: `GET /api/tools/${toolId} -> 402 Payment Required (${challenge.amountXlm} XLM, invoice ${challenge.invoiceId})`,
        });

        // Step 2: Evaluate Delegated Budget Policy BEFORE signing
        const decision = policyEngine.evaluateSpend({
          toolId,
          amountXlm: Number(challenge.amountXlm),
        });
        steps.push({
          step: 2,
          label: 'Delegated Policy Check',
          status: decision.allowed ? 'APPROVED' : 'BLOCKED',
          detail: `${decision.code}: ${decision.reason}`,
        });

        if (!decision.allowed) {
          policyEngine.recordEvent('POLICY_BLOCKED_SPEND', {
            toolId,
            invoiceId: challenge.invoiceId,
            requestedXlm: Number(challenge.amountXlm),
            code: decision.code,
            reason: decision.reason,
          });
          sendJson(res, 403, {
            ok: false,
            blocked: true,
            code: decision.code,
            reason: decision.reason,
            challenge,
            decision,
            steps,
            ...policyEngine.getSnapshot(),
          });
          return;
        }

        // Step 3: Agent signs & broadcasts real Stellar Testnet payment with invoice memo
        const payment = await stellar.sendX402Payment({
          agentSecret: wallets.agent.secret,
          providerPublicKey: challenge.destination,
          amountXlm: Number(challenge.amountXlm),
          invoiceId: challenge.invoiceId,
        });
        steps.push({
          step: 3,
          label: 'Stellar Testnet Payment Broadcast',
          status: 'SETTLED_ONCHAIN',
          detail: `Tx ${payment.txHash.slice(0, 14)}... confirmed in ledger #${payment.ledger} (${payment.amountXlm} XLM)`,
          txHash: payment.txHash,
          stellarExpertUrl: payment.stellarExpertUrl,
        });

        // Step 4: Provider independently verifies tx on Horizon & redeems invoice
        const verification = await x402.verifyAndRedeem({
          invoiceId: challenge.invoiceId,
          txHash: payment.txHash,
          verifyOnHorizon: (params) => stellar.verifyPaymentOnHorizon(params),
        });

        if (!verification.ok) {
          steps.push({
            step: 4,
            label: 'Horizon Verification Failed',
            status: 'ERROR',
            detail: `${verification.code}: ${verification.reason}`,
          });
          sendJson(res, verification.status, {
            ok: false,
            code: verification.code,
            reason: verification.reason,
            steps,
          });
          return;
        }

        policyEngine.recordSettlement(verification.receipt);
        const payload = await buildToolPayload(toolId);
        await refreshBalances().catch(() => {});

        steps.push({
          step: 4,
          label: 'Horizon Verified & Resource Delivered',
          status: 'VERIFIED_200',
          detail: `Provider confirmed memo=${verification.receipt.memo} on Horizon ledger #${verification.receipt.ledger} -> HTTP 200 OK`,
        });

        sendJson(res, 200, {
          ok: true,
          challenge,
          decision,
          payment,
          receipt: verification.receipt,
          payload,
          steps,
          wallets: publicWalletsView(),
          ...policyEngine.getSnapshot(),
        });
        return;
      }

      sendJson(res, 404, { error: 'Not found', path: pathname });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const server = http.createServer(handleRequest);

  return {
    server,
    stellar,
    policyEngine,
    x402,
    ensureReadyWallets,
    getWallets: () => wallets,
  };
}
