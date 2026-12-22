import fs from 'node:fs';
import path from 'node:path';
import * as StellarSdk from '@stellar/stellar-sdk';
import { CONFIG, horizonTxUrl, stellarExpertAccountUrl, stellarExpertTxUrl } from '../config.mjs';

const {
  Asset,
  Claimant,
  Horizon,
  Keypair,
  Memo,
  Operation,
  TransactionBuilder,
} = StellarSdk;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class StellarTestnetClient {
  constructor(options = {}) {
    this.horizonUrl = options.horizonUrl || CONFIG.horizonUrl;
    this.friendbotUrl = options.friendbotUrl || CONFIG.friendbotUrl;
    this.networkPassphrase = options.networkPassphrase || CONFIG.networkPassphrase;
    this.walletsPath = options.walletsPath || CONFIG.walletsPath;
    this.server = new Horizon.Server(this.horizonUrl);
  }

  async fetchJson(url) {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Horizon HTTP ${res.status} on ${url}: ${body.slice(0, 240)}`);
    }
    return res.json();
  }

  async accountExists(publicKey) {
    try {
      await this.server.loadAccount(publicKey);
      return true;
    } catch (err) {
      if (err?.response?.status === 404 || err?.status === 404) return false;
      throw err;
    }
  }

  async fundWithFriendbot(publicKey) {
    const url = `${this.friendbotUrl}/?addr=${encodeURIComponent(publicKey)}`;
    const res = await fetch(url);
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      // Friendbot returns 400 if already funded
      if (res.status === 400 && /createAccountAlreadyExist/i.test(txt)) {
        return { alreadyFunded: true, hash: null };
      }
      throw new Error(`Friendbot funding failed (${res.status}): ${txt.slice(0, 200)}`);
    }
    const json = await res.json();
    return { alreadyFunded: false, hash: json.hash || null, ledger: json.ledger || null };
  }

  async ensureWallets({ forceRegenerate = false } = {}) {
    fs.mkdirSync(path.dirname(this.walletsPath), { recursive: true });

    let wallets = null;
    if (!forceRegenerate && process.env.PRINCIPAL_SECRET && process.env.AGENT_SECRET && process.env.PROVIDER_SECRET) {
      const principal = Keypair.fromSecret(process.env.PRINCIPAL_SECRET);
      const agent = Keypair.fromSecret(process.env.AGENT_SECRET);
      const provider = Keypair.fromSecret(process.env.PROVIDER_SECRET);
      wallets = {
        network: 'testnet',
        createdAt: new Date().toISOString(),
        principal: { publicKey: principal.publicKey(), secret: principal.secret() },
        agent: { publicKey: agent.publicKey(), secret: agent.secret() },
        provider: { publicKey: provider.publicKey(), secret: provider.secret() },
      };
    } else if (!forceRegenerate && fs.existsSync(this.walletsPath)) {
      wallets = JSON.parse(fs.readFileSync(this.walletsPath, 'utf8'));
    } else {
      const principal = Keypair.random();
      const agent = Keypair.random();
      const provider = Keypair.random();
      wallets = {
        network: 'testnet',
        createdAt: new Date().toISOString(),
        principal: { publicKey: principal.publicKey(), secret: principal.secret() },
        agent: { publicKey: agent.publicKey(), secret: agent.secret() },
        provider: { publicKey: provider.publicKey(), secret: provider.secret() },
      };
      fs.writeFileSync(this.walletsPath, JSON.stringify(wallets, null, 2), 'utf8');
    }

    const fundingResults = {};
    for (const role of ['principal', 'agent', 'provider']) {
      const pub = wallets[role].publicKey;
      const exists = await this.accountExists(pub);
      if (!exists) {
        fundingResults[role] = await this.fundWithFriendbot(pub);
      } else {
        fundingResults[role] = { alreadyFunded: true, hash: null };
      }
    }

    return { wallets, fundingResults };
  }

  async getAccountSummary(publicKey) {
    const account = await this.server.loadAccount(publicKey);
    const native = account.balances.find((b) => b.asset_type === 'native');
    const dataEntries = {};
    for (const [key, b64] of Object.entries(account.data_attr || {})) {
      dataEntries[key] = Buffer.from(b64, 'base64').toString('utf8');
    }
    const cbRes = await this.fetchJson(
      `${this.horizonUrl}/claimable_balances?claimant=${encodeURIComponent(publicKey)}&limit=10`
    );
    const claimableBalances = (cbRes?._embedded?.records || []).map((rec) => ({
      id: rec.id,
      amount: rec.amount,
      asset: rec.asset === 'native' ? 'XLM' : rec.asset,
      sponsor: rec.sponsor,
      claimantsCount: (rec.claimants || []).length,
      lastModifiedTime: rec.last_modified_time,
    }));

    return {
      publicKey,
      xlmBalance: native ? Number.parseFloat(native.balance) : 0,
      sequence: account.sequence,
      subentryCount: account.subentry_count,
      dataEntries,
      claimableBalances,
      stellarExpertUrl: stellarExpertAccountUrl(publicKey),
    };
  }

  async getNetworkTelemetry() {
    const [ledgersRes, feeRes] = await Promise.all([
      this.fetchJson(`${this.horizonUrl}/ledgers?order=desc&limit=3`),
      this.fetchJson(`${this.horizonUrl}/fee_stats`),
    ]);
    const ledgers = (ledgersRes?._embedded?.records || []).map((l) => ({
      sequence: l.sequence,
      closedAt: l.closed_at,
      successfulTxCount: l.successful_transaction_count,
      operationCount: l.operation_count,
      baseFeeInStroops: l.base_fee_in_stroops,
      protocolVersion: l.protocol_version,
    }));
    return {
      network: 'Stellar Testnet',
      networkPassphrase: this.networkPassphrase,
      horizonUrl: this.horizonUrl,
      latestLedger: ledgers[0] || null,
      recentLedgers: ledgers,
      feeStats: {
        lastLedger: Number(feeRes.last_ledger),
        lastLedgerBaseFeeStroops: Number(feeRes.last_ledger_base_fee),
        medianFeeStroops: Number(feeRes.fee_charged?.p50 || 100),
        p95FeeStroops: Number(feeRes.fee_charged?.p95 || 100),
      },
    };
  }

  async fetchHorizonTimebounds(timeoutSeconds = 180) {
    try {
      const ledgersRes = await this.fetchJson(`${this.horizonUrl}/ledgers?order=desc&limit=1`);
      const closedAt = ledgersRes?._embedded?.records?.[0]?.closed_at;
      const ledgerEpoch = closedAt ? Math.floor(Date.parse(closedAt) / 1000) : Math.floor(Date.now() / 1000);
      const baseEpoch = Math.max(Math.floor(Date.now() / 1000), ledgerEpoch);
      return {
        minTime: '0',
        maxTime: String(baseEpoch + timeoutSeconds),
        baseEpoch,
      };
    } catch {
      const baseEpoch = Math.floor(Date.now() / 1000);
      return {
        minTime: '0',
        maxTime: String(baseEpoch + Math.max(timeoutSeconds, 600)),
        baseEpoch,
      };
    }
  }

  async submitWithDetails(tx) {
    try {
      return await this.server.submitTransaction(tx);
    } catch (err) {
      const extras = err?.response?.data?.extras;
      if (extras?.result_codes) {
        throw new Error(`Horizon submit rejected: ${JSON.stringify(extras.result_codes)}`);
      }
      throw err;
    }
  }

  async anchorPolicyAndCreateEscrow({
    principalSecret,
    agentPublicKey,
    policyDigestHex,
    escrowAmountXlm,
    ttlSeconds,
  }) {
    const principalKeypair = Keypair.fromSecret(principalSecret);
    const [account, baseFee, tb] = await Promise.all([
      this.server.loadAccount(principalKeypair.publicKey()),
      this.server.fetchBaseFee(),
      this.fetchHorizonTimebounds(180),
    ]);
    const amountStr = Number(escrowAmountXlm).toFixed(7);

    // Dual-claimant kill-switch escrow:
    // 1. Agent may claim within the authorized TTL window (beforeAbsoluteTime, synced to Horizon ledger clock).
    // 2. Principal retains an unconditional emergency clawback predicate to pull back unused XLM anytime.
    const expiryEpochSec = String(tb.baseEpoch + Number(ttlSeconds));
    const agentPredicate = Claimant.predicateBeforeAbsoluteTime(expiryEpochSec);
    const principalPredicate = Claimant.predicateUnconditional();

    const tx = new TransactionBuilder(account, {
      fee: String(Math.max(baseFee * 2, 200)),
      networkPassphrase: this.networkPassphrase,
      timebounds: { minTime: tb.minTime, maxTime: tb.maxTime },
    })
      .addOperation(
        Operation.manageData({
          name: 'orbitgate_policy',
          value: policyDigestHex.slice(0, 64),
        })
      )
      .addOperation(
        Operation.createClaimableBalance({
          asset: Asset.native(),
          amount: amountStr,
          claimants: [
            new Claimant(agentPublicKey, agentPredicate),
            new Claimant(principalKeypair.publicKey(), principalPredicate),
          ],
        })
      )
      .addMemo(Memo.text(`og_pol_${policyDigestHex.slice(0, 12)}`))
      .build();

    tx.sign(principalKeypair);
    const result = await this.submitWithDetails(tx);

    // Fetch effects to extract the exact on-chain Claimable Balance ID
    let balanceId = null;
    for (let attempt = 0; attempt < 5 && !balanceId; attempt += 1) {
      if (attempt > 0) await sleep(600);
      try {
        const effects = await this.fetchJson(`${this.horizonUrl}/transactions/${result.hash}/effects?limit=20`);
        const created = (effects?._embedded?.records || []).find(
          (e) => e.type === 'claimable_balance_created'
        );
        if (created?.balance_id) {
          balanceId = created.balance_id;
        }
      } catch {
        // retry shortly if Horizon index lags by a few hundred ms
      }
    }

    return {
      txHash: result.hash,
      ledger: result.ledger,
      balanceId,
      amountXlm: Number(amountStr),
      policyDigest: policyDigestHex,
      ttlSeconds,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      stellarExpertUrl: stellarExpertTxUrl(result.hash),
      horizonTxUrl: horizonTxUrl(result.hash),
    };
  }

  async sendX402Payment({ agentSecret, providerPublicKey, amountXlm, invoiceId }) {
    const agentKeypair = Keypair.fromSecret(agentSecret);
    const [account, baseFee, tb] = await Promise.all([
      this.server.loadAccount(agentKeypair.publicKey()),
      this.server.fetchBaseFee(),
      this.fetchHorizonTimebounds(180),
    ]);
    const amountStr = Number(amountXlm).toFixed(7);

    const tx = new TransactionBuilder(account, {
      fee: String(Math.max(baseFee, 100)),
      networkPassphrase: this.networkPassphrase,
      timebounds: { minTime: tb.minTime, maxTime: tb.maxTime },
    })
      .addOperation(
        Operation.payment({
          destination: providerPublicKey,
          asset: Asset.native(),
          amount: amountStr,
        })
      )
      .addMemo(Memo.text(invoiceId))
      .build();

    tx.sign(agentKeypair);
    const result = await this.submitWithDetails(tx);

    return {
      txHash: result.hash,
      ledger: result.ledger,
      amountXlm: Number(amountStr),
      invoiceId,
      stellarExpertUrl: stellarExpertTxUrl(result.hash),
      horizonTxUrl: horizonTxUrl(result.hash),
    };
  }

  async clawbackEscrow({ principalSecret, balanceId }) {
    const principalKeypair = Keypair.fromSecret(principalSecret);
    const [account, baseFee, tb] = await Promise.all([
      this.server.loadAccount(principalKeypair.publicKey()),
      this.server.fetchBaseFee(),
      this.fetchHorizonTimebounds(180),
    ]);

    const tx = new TransactionBuilder(account, {
      fee: String(Math.max(baseFee, 100)),
      networkPassphrase: this.networkPassphrase,
      timebounds: { minTime: tb.minTime, maxTime: tb.maxTime },
    })
      .addOperation(
        Operation.claimClaimableBalance({
          balanceId,
        })
      )
      .addMemo(Memo.text('og_kill_clawback'))
      .build();

    tx.sign(principalKeypair);
    const result = await this.submitWithDetails(tx);

    return {
      txHash: result.hash,
      ledger: result.ledger,
      balanceId,
      stellarExpertUrl: stellarExpertTxUrl(result.hash),
      horizonTxUrl: horizonTxUrl(result.hash),
    };
  }

  async verifyPaymentOnHorizon({ txHash, expectedDestination, expectedAmountXlm, expectedMemo }) {
    let txRecord = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        txRecord = await this.fetchJson(`${this.horizonUrl}/transactions/${txHash}`);
        break;
      } catch (err) {
        if (attempt === 4) {
          return { verified: false, code: 'TX_NOT_FOUND', reason: `Transaction not found on Horizon: ${err.message}` };
        }
        await sleep(600);
      }
    }

    if (!txRecord.successful) {
      return { verified: false, code: 'TX_FAILED', reason: 'Stellar transaction did not succeed on ledger.' };
    }

    if (txRecord.memo_type !== 'text' || txRecord.memo !== expectedMemo) {
      return {
        verified: false,
        code: 'MEMO_MISMATCH',
        reason: `Expected invoice memo "${expectedMemo}", found "${txRecord.memo || ''}".`,
      };
    }

    const opsRes = await this.fetchJson(`${this.horizonUrl}/transactions/${txHash}/operations?limit=10`);
    const ops = opsRes?._embedded?.records || [];
    const matchingPayment = ops.find(
      (op) =>
        op.type === 'payment' &&
        op.asset_type === 'native' &&
        op.to === expectedDestination &&
        Number.parseFloat(op.amount) >= Number(expectedAmountXlm) - 1e-7
    );

    if (!matchingPayment) {
      return {
        verified: false,
        code: 'PAYMENT_OP_MISMATCH',
        reason: `No native XLM payment >= ${expectedAmountXlm} XLM to ${expectedDestination} found in transaction.`,
      };
    }

    return {
      verified: true,
      txHash: txRecord.hash,
      ledger: txRecord.ledger,
      feeCharged: Number(txRecord.fee_charged),
      memo: txRecord.memo,
      sourceAccount: matchingPayment.from,
      destination: matchingPayment.to,
      amountXlm: Number.parseFloat(matchingPayment.amount),
      createdAt: txRecord.created_at,
    };
  }
}
