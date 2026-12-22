import crypto from 'node:crypto';
import { CONFIG, horizonTxUrl, stellarExpertTxUrl } from '../config.mjs';

export const X402_TOOLS = {
  'ledger-pulse': {
    id: 'ledger-pulse',
    name: 'Stellar Ledger Pulse',
    endpoint: '/api/tools/ledger-pulse',
    priceXlm: 0.25,
    description: 'Live Horizon Testnet ledger close cadence, base fee, and protocol version.',
    category: 'Telemetry',
  },
  'rwa-oracle': {
    id: 'rwa-oracle',
    name: 'RWA & Stablecoin Orderbook Snapshot',
    endpoint: '/api/tools/rwa-oracle',
    priceXlm: 0.50,
    description: 'Real-time Stellar Testnet fee stats & settlement cost benchmark vs card/L1 rails.',
    category: 'Market Data',
  },
  'account-audit': {
    id: 'account-audit',
    name: 'Delegated Policy & Escrow Inspector',
    endpoint: '/api/tools/account-audit',
    priceXlm: 0.75,
    description: 'Reads Principal manageData policy digest and live claimable balances from Horizon.',
    category: 'Compliance',
  },
  'deep-forensics': {
    id: 'deep-forensics',
    name: 'Deep Archival Forensics Sweep',
    endpoint: '/api/tools/deep-forensics',
    priceXlm: 8.00,
    description: 'High-cost sweep intentionally priced above the 2.00 XLM per-call cap to test policy blocking.',
    category: 'Cap Guard Test',
  },
};

export class X402ProtocolManager {
  constructor({ horizonUrl = CONFIG.horizonUrl, networkPassphrase = CONFIG.networkPassphrase } = {}) {
    this.horizonUrl = horizonUrl;
    this.networkPassphrase = networkPassphrase;
    this.invoices = new Map();
    this.redeemedTxHashes = new Set();
  }

  getTool(toolId) {
    return X402_TOOLS[toolId] || null;
  }

  listTools() {
    return Object.values(X402_TOOLS);
  }

  issueChallenge({ toolId, providerPublicKey, ttlMs = 300_000 }) {
    const tool = this.getTool(toolId);
    if (!tool) {
      throw new Error(`Unknown x402 tool: ${toolId}`);
    }
    const invoiceId = `og_${crypto.randomBytes(6).toString('hex')}`;
    const issuedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    const challenge = {
      protocol: 'x402-stellar-v1',
      invoiceId,
      toolId: tool.id,
      toolName: tool.name,
      amountXlm: Number(tool.priceXlm).toFixed(7),
      asset: 'XLM',
      destination: providerPublicKey,
      memoType: 'text',
      memo: invoiceId,
      networkPassphrase: this.networkPassphrase,
      horizonUrl: this.horizonUrl,
      issuedAt,
      expiresAt,
      status: 'PAYMENT_REQUIRED',
    };

    this.invoices.set(invoiceId, challenge);
    return challenge;
  }

  build402Headers(challenge) {
    return {
      'X-Payment-Protocol': challenge.protocol,
      'X-Payment-Required': JSON.stringify({
        invoiceId: challenge.invoiceId,
        amountXlm: challenge.amountXlm,
        asset: challenge.asset,
        destination: challenge.destination,
        memo: challenge.memo,
        expiresAt: challenge.expiresAt,
      }),
      'WWW-Authenticate': `X402-Stellar invoice="${challenge.invoiceId}", amount="${challenge.amountXlm}", asset="XLM", destination="${challenge.destination}"`,
    };
  }

  async verifyAndRedeem({ invoiceId, txHash, verifyOnHorizon }) {
    if (!invoiceId || !txHash) {
      return { ok: false, status: 400, code: 'MISSING_PROOF', reason: 'X-Invoice-Id and X-Payment-Proof headers are required.' };
    }

    const invoice = this.invoices.get(invoiceId);
    if (!invoice) {
      return { ok: false, status: 404, code: 'UNKNOWN_INVOICE', reason: `Invoice ${invoiceId} does not exist.` };
    }

    if (invoice.status === 'SETTLED') {
      return { ok: false, status: 409, code: 'INVOICE_ALREADY_SETTLED', reason: `Invoice ${invoiceId} was already redeemed (replay blocked).` };
    }

    if (Date.now() > Date.parse(invoice.expiresAt)) {
      invoice.status = 'EXPIRED';
      return { ok: false, status: 410, code: 'INVOICE_EXPIRED', reason: `Invoice ${invoiceId} expired at ${invoice.expiresAt}.` };
    }

    const normalizedHash = String(txHash).trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(normalizedHash)) {
      return { ok: false, status: 400, code: 'INVALID_TX_HASH', reason: 'Stellar transaction hash must be a 64-character hex string.' };
    }

    if (this.redeemedTxHashes.has(normalizedHash)) {
      return { ok: false, status: 409, code: 'REPLAY_TX_HASH', reason: `Transaction ${normalizedHash} has already been redeemed for another invoice.` };
    }

    const verification = await verifyOnHorizon({
      txHash: normalizedHash,
      expectedDestination: invoice.destination,
      expectedAmountXlm: Number(invoice.amountXlm),
      expectedMemo: invoice.memo,
    });

    if (!verification.verified) {
      return {
        ok: false,
        status: 402,
        code: verification.code || 'ONCHAIN_VERIFICATION_FAILED',
        reason: verification.reason || 'On-chain Stellar payment could not be verified on Horizon.',
      };
    }

    invoice.status = 'SETTLED';
    invoice.settledAt = new Date().toISOString();
    invoice.txHash = normalizedHash;
    this.redeemedTxHashes.add(normalizedHash);

    const receipt = {
      receiptId: `rcpt_${crypto.randomBytes(4).toString('hex')}`,
      invoiceId: invoice.invoiceId,
      toolId: invoice.toolId,
      toolName: invoice.toolName,
      amountXlm: Number(verification.amountXlm),
      payer: verification.sourceAccount,
      payee: verification.destination,
      memo: verification.memo,
      txHash: normalizedHash,
      ledger: verification.ledger,
      feeChargedStroops: verification.feeCharged,
      verifiedAt: invoice.settledAt,
      stellarExpertUrl: stellarExpertTxUrl(normalizedHash),
      horizonTxUrl: horizonTxUrl(normalizedHash),
    };

    return { ok: true, status: 200, receipt };
  }
}
