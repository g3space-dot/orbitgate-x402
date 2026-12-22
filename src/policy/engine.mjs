import crypto from 'node:crypto';

export const DEFAULT_ALLOWED_TOOLS = [
  'ledger-pulse',
  'rwa-oracle',
  'account-audit',
  'deep-forensics',
];

export function computePolicyDigest(policy) {
  const canonical = JSON.stringify({
    policyId: policy.policyId,
    maxPerCallXlm: Number(policy.maxPerCallXlm).toFixed(7),
    sessionCapXlm: Number(policy.sessionCapXlm).toFixed(7),
    allowedTools: [...policy.allowedTools].sort(),
    expiresAt: policy.expiresAt,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export class DelegatedBudgetPolicyEngine {
  constructor(initialConfig = {}) {
    const ttlSeconds = Number(initialConfig.ttlSeconds ?? 3600);
    const now = Date.now();
    this.policy = {
      policyId: `pol_${crypto.randomBytes(4).toString('hex')}`,
      maxPerCallXlm: Number(initialConfig.maxPerCallXlm ?? 2.0),
      sessionCapXlm: Number(initialConfig.sessionCapXlm ?? 5.0),
      escrowAmountXlm: Number(initialConfig.escrowAmountXlm ?? 2.0),
      ttlSeconds,
      allowedTools: Array.isArray(initialConfig.allowedTools)
        ? [...initialConfig.allowedTools]
        : [...DEFAULT_ALLOWED_TOOLS],
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlSeconds * 1000).toISOString(),
      revoked: false,
      revokedAt: null,
      onChainPolicyTxHash: null,
      onChainPolicyDigest: null,
    };
    this.policy.onChainPolicyDigest = computePolicyDigest(this.policy);
    this.spentXlm = 0;
    this.escrows = [];
    this.receipts = [];
    this.auditLog = [];
  }

  recordEvent(type, detail) {
    const entry = {
      id: `evt_${crypto.randomBytes(4).toString('hex')}`,
      ts: new Date().toISOString(),
      type,
      ...detail,
    };
    this.auditLog.unshift(entry);
    if (this.auditLog.length > 100) {
      this.auditLog.length = 100;
    }
    return entry;
  }

  updatePolicy({ maxPerCallXlm, sessionCapXlm, escrowAmountXlm, ttlSeconds, allowedTools }) {
    if (maxPerCallXlm !== undefined) {
      const n = Number(maxPerCallXlm);
      if (!Number.isFinite(n) || n <= 0 || n > 1000) {
        throw new Error('maxPerCallXlm must be a positive number <= 1000');
      }
      this.policy.maxPerCallXlm = Number(n.toFixed(7));
    }
    if (sessionCapXlm !== undefined) {
      const n = Number(sessionCapXlm);
      if (!Number.isFinite(n) || n <= 0 || n > 10000) {
        throw new Error('sessionCapXlm must be a positive number <= 10000');
      }
      this.policy.sessionCapXlm = Number(n.toFixed(7));
    }
    if (escrowAmountXlm !== undefined) {
      const n = Number(escrowAmountXlm);
      if (!Number.isFinite(n) || n <= 0 || n > 1000) {
        throw new Error('escrowAmountXlm must be a positive number <= 1000');
      }
      this.policy.escrowAmountXlm = Number(n.toFixed(7));
    }
    if (ttlSeconds !== undefined) {
      const t = Number.parseInt(ttlSeconds, 10);
      if (!Number.isFinite(t) || t < 30 || t > 86400 * 30) {
        throw new Error('ttlSeconds must be between 30 and 2592000');
      }
      this.policy.ttlSeconds = t;
      this.policy.expiresAt = new Date(Date.now() + t * 1000).toISOString();
    }
    if (Array.isArray(allowedTools) && allowedTools.length > 0) {
      this.policy.allowedTools = [...new Set(allowedTools.map(String))];
    }
    this.policy.revoked = false;
    this.policy.revokedAt = null;
    this.policy.policyId = `pol_${crypto.randomBytes(4).toString('hex')}`;
    this.policy.onChainPolicyDigest = computePolicyDigest(this.policy);
    this.recordEvent('POLICY_UPDATED', {
      policyId: this.policy.policyId,
      maxPerCallXlm: this.policy.maxPerCallXlm,
      sessionCapXlm: this.policy.sessionCapXlm,
      digest: this.policy.onChainPolicyDigest,
    });
    return this.getSnapshot();
  }

  evaluateSpend({ toolId, amountXlm, now = Date.now() }) {
    const amount = Number(amountXlm);
    const remainingSessionXlm = Number(Math.max(0, this.policy.sessionCapXlm - this.spentXlm).toFixed(7));

    if (!Number.isFinite(amount) || amount <= 0) {
      return {
        allowed: false,
        code: 'INVALID_AMOUNT',
        reason: 'Requested charge must be a positive XLM amount.',
        remainingSessionXlm,
      };
    }

    if (this.policy.revoked) {
      return {
        allowed: false,
        code: 'REVOKED_KILL_SWITCH',
        reason: 'Principal emergency kill switch is active. Agent spending is halted.',
        remainingSessionXlm,
      };
    }

    if (now > Date.parse(this.policy.expiresAt)) {
      return {
        allowed: false,
        code: 'POLICY_EXPIRED',
        reason: `Delegated policy expired at ${this.policy.expiresAt}.`,
        remainingSessionXlm,
      };
    }

    if (!this.policy.allowedTools.includes(toolId)) {
      return {
        allowed: false,
        code: 'TOOL_NOT_ALLOWLISTED',
        reason: `Tool "${toolId}" is not in the principal allowlist.`,
        remainingSessionXlm,
      };
    }

    if (amount > this.policy.maxPerCallXlm) {
      return {
        allowed: false,
        code: 'PER_CALL_CAP_EXCEEDED',
        reason: `Charge ${amount.toFixed(2)} XLM exceeds per-call cap of ${this.policy.maxPerCallXlm.toFixed(2)} XLM.`,
        remainingSessionXlm,
      };
    }

    if (Number((this.spentXlm + amount).toFixed(7)) > this.policy.sessionCapXlm) {
      return {
        allowed: false,
        code: 'SESSION_CAP_EXCEEDED',
        reason: `Charge ${amount.toFixed(2)} XLM would exceed session budget cap (${this.spentXlm.toFixed(2)} / ${this.policy.sessionCapXlm.toFixed(2)} XLM used).`,
        remainingSessionXlm,
      };
    }

    return {
      allowed: true,
      code: 'APPROVED',
      reason: 'Within delegated per-call and session caps.',
      remainingSessionXlm: Number((this.policy.sessionCapXlm - this.spentXlm - amount).toFixed(7)),
    };
  }

  recordSettlement(receipt) {
    this.spentXlm = Number((this.spentXlm + Number(receipt.amountXlm)).toFixed(7));
    this.receipts.unshift(receipt);
    this.recordEvent('X402_SETTLED', {
      toolId: receipt.toolId,
      invoiceId: receipt.invoiceId,
      amountXlm: receipt.amountXlm,
      txHash: receipt.txHash,
      ledger: receipt.ledger,
    });
  }

  registerEscrow(escrow) {
    this.policy.onChainPolicyTxHash = escrow.txHash;
    this.escrows.unshift(escrow);
    this.recordEvent('ESCROW_ANCHORED', {
      balanceId: escrow.balanceId,
      amountXlm: escrow.amountXlm,
      txHash: escrow.txHash,
      policyDigest: escrow.policyDigest,
    });
  }

  markEscrowClawedBack(balanceId, clawbackTxHash, ledger) {
    const target = this.escrows.find((e) => e.balanceId === balanceId);
    if (target) {
      target.status = 'CLAWED_BACK';
      target.clawbackTxHash = clawbackTxHash;
      target.clawbackLedger = ledger;
      target.clawedBackAt = new Date().toISOString();
    }
    this.policy.revoked = true;
    this.policy.revokedAt = new Date().toISOString();
    this.recordEvent('ESCROW_CLAWBACK_KILL_SWITCH', {
      balanceId,
      txHash: clawbackTxHash,
      ledger,
    });
  }

  resetKillSwitch() {
    this.policy.revoked = false;
    this.policy.revokedAt = null;
    this.recordEvent('POLICY_REACTIVATED', { policyId: this.policy.policyId });
  }

  getSnapshot() {
    const remainingSessionXlm = Number(Math.max(0, this.policy.sessionCapXlm - this.spentXlm).toFixed(7));
    const utilizationPct = this.policy.sessionCapXlm > 0
      ? Math.min(100, Number(((this.spentXlm / this.policy.sessionCapXlm) * 100).toFixed(1)))
      : 0;
    return {
      policy: { ...this.policy },
      spentXlm: this.spentXlm,
      remainingSessionXlm,
      utilizationPct,
      escrows: this.escrows.map((e) => ({ ...e })),
      receipts: this.receipts.map((r) => ({ ...r })),
      auditLog: this.auditLog.slice(0, 40),
    };
  }
}
