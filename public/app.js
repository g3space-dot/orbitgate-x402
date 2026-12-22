const $ = (id) => document.getElementById(id);

let currentState = null;
let busy = false;

function setBanner(text, tone = '') {
  const el = $('status-banner');
  el.textContent = text;
  el.className = `banner ${tone}`.trim();
}

function setBusy(flag) {
  busy = flag;
  document.querySelectorAll('button').forEach((btn) => {
    btn.disabled = flag;
  });
}

function shortHash(str, left = 10, right = 8) {
  if (!str) return '--';
  if (str.length <= left + right + 3) return str;
  return `${str.slice(0, left)}...${str.slice(-right)}`;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

function renderWallets(state) {
  const w = state.wallets;
  if (!w) {
    $('bal-principal').textContent = '--';
    $('bal-agent').textContent = '--';
    $('bal-provider').textContent = '--';
    return;
  }

  $('bal-principal').textContent = w.principal.xlmBalance != null ? w.principal.xlmBalance.toFixed(2) : '--';
  $('pub-principal').textContent = w.principal.publicKey;
  $('link-principal').href = w.principal.stellarExpertUrl;
  $('principal-digest').textContent = w.principal.dataEntries?.orbitgate_policy || 'not anchored yet';

  $('bal-agent').textContent = w.agent.xlmBalance != null ? w.agent.xlmBalance.toFixed(2) : '--';
  $('pub-agent').textContent = w.agent.publicKey;
  $('link-agent').href = w.agent.stellarExpertUrl;

  $('bal-provider').textContent = w.provider.xlmBalance != null ? w.provider.xlmBalance.toFixed(2) : '--';
  $('pub-provider').textContent = w.provider.publicKey;
  $('link-provider').href = w.provider.stellarExpertUrl;

  $('budget-summary').textContent = `${state.spentXlm.toFixed(2)} / ${state.policy.sessionCapXlm.toFixed(2)} XLM`;
  $('budget-fill').style.width = `${state.utilizationPct}%`;
  $('receipts-count').textContent = String(state.receipts.length);
}

function renderPolicy(state) {
  const p = state.policy;
  $('input-per-call').value = p.maxPerCallXlm.toFixed(2);
  $('input-session-cap').value = p.sessionCapXlm.toFixed(2);
  $('input-escrow-amount').value = p.escrowAmountXlm.toFixed(2);
  $('input-ttl').value = String(p.ttlSeconds);

  const pill = $('policy-status-pill');
  if (p.revoked) {
    pill.textContent = 'HALTED (KILL SWITCH)';
    pill.className = 'pill pill-revoked';
  } else {
    pill.textContent = `ACTIVE · ${p.policyId}`;
    pill.className = 'pill pill-live';
  }

  const escrowsEl = $('escrows-list');
  if (!state.escrows.length) {
    escrowsEl.innerHTML = 'No session escrows anchored yet. Click "Anchor Policy + Lock Escrow" to create one on Testnet.';
    escrowsEl.className = 'list-stack empty-note';
  } else {
    escrowsEl.className = 'list-stack';
    escrowsEl.innerHTML = state.escrows
      .map((e) => {
        const badgeClass = e.status === 'ACTIVE' ? 'pill pill-live' : 'pill pill-revoked';
        const clawLink = e.clawbackTxHash
          ? ` · <a class="ext-link" href="https://stellar.expert/explorer/testnet/tx/${e.clawbackTxHash}" target="_blank" rel="noopener">Clawback Tx &#8599;</a>`
          : '';
        return `
          <div class="escrow-item">
            <div>
              <div><strong class="mono">${Number(e.amountXlm).toFixed(2)} XLM</strong> · Balance <code class="mono">${shortHash(e.balanceId, 8, 6)}</code></div>
              <div class="small-note">
                <a class="ext-link" href="${e.stellarExpertUrl}" target="_blank" rel="noopener">Anchor Tx ${shortHash(e.txHash, 8, 6)} &#8599;</a>${clawLink}
              </div>
            </div>
            <span class="${badgeClass}">${e.status}</span>
          </div>
        `;
      })
      .join('');
  }
}

function renderTools(state) {
  const grid = $('tools-grid');
  const maxPerCall = state.policy.maxPerCallXlm;
  grid.innerHTML = state.tools
    .map((tool) => {
      const overCap = tool.priceXlm > maxPerCall;
      return `
        <div class="tool-card ${overCap ? 'over-cap' : ''}">
          <div>
            <div class="tool-top">
              <span class="tool-title">${tool.name}</span>
              <span class="tool-price">${tool.priceXlm.toFixed(2)} XLM</span>
            </div>
            <p class="tool-desc">${tool.description}</p>
          </div>
          <div class="tool-foot">
            <span class="cat-badge">${tool.category}${overCap ? ' · OVER CAP' : ''}</span>
            <button class="btn ${overCap ? 'btn-danger' : 'btn-secondary'}" data-tool-id="${tool.id}" type="button">
              ${overCap ? 'Test Cap Block' : 'Pay & Run x402'}
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  grid.querySelectorAll('button[data-tool-id]').forEach((btn) => {
    btn.addEventListener('click', () => runAgentTool(btn.dataset.toolId));
  });
}

function renderTransactions(state) {
  const tbody = $('tx-table-body');
  const rows = [];

  for (const r of state.receipts) {
    rows.push({
      source: 'Live Session',
      label: `x402 ${r.toolId} (${r.invoiceId})`,
      amount: `${Number(r.amountXlm).toFixed(2)} XLM`,
      ledger: `#${r.ledger}`,
      txHash: r.txHash,
      expertUrl: r.stellarExpertUrl,
      horizonUrl: r.horizonTxUrl,
    });
  }

  for (const e of state.escrows) {
    rows.push({
      source: 'Live Session',
      label: 'Anchor Policy + Escrow',
      amount: `${Number(e.amountXlm).toFixed(2)} XLM`,
      ledger: `#${e.ledger}`,
      txHash: e.txHash,
      expertUrl: e.stellarExpertUrl,
      horizonUrl: e.horizonTxUrl,
    });
    if (e.clawbackTxHash) {
      rows.push({
        source: 'Live Session',
        label: 'Kill-Switch Clawback',
        amount: `${Number(e.amountXlm).toFixed(2)} XLM`,
        ledger: `#${e.clawbackLedger}`,
        txHash: e.clawbackTxHash,
        expertUrl: `https://stellar.expert/explorer/testnet/tx/${e.clawbackTxHash}`,
        horizonUrl: `${state.horizonUrl}/transactions/${e.clawbackTxHash}`,
      });
    }
  }

  const proof = state.proofArtifact;
  if (proof?.transactions?.length) {
    $('proof-verified-at').textContent = `TESTNET_PROOF.json verified ${proof.verifiedAt.slice(0, 19).replace('T', ' ')} UTC`;
    for (const tx of proof.transactions) {
      rows.push({
        source: `Proof (${tx.id})`,
        label: tx.type,
        amount: `${Number(tx.amountXlm).toFixed(2)} XLM`,
        ledger: `#${tx.ledger}`,
        txHash: tx.txHash,
        expertUrl: tx.stellarExpertUrl,
        horizonUrl: tx.horizonTxUrl,
      });
    }
  } else {
    $('proof-verified-at').textContent = 'Run npm run verify:testnet to generate TESTNET_PROOF.json';
  }

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No verified transactions yet.</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map(
      (row) => `
        <tr>
          <td><span class="pill">${row.source}</span></td>
          <td>${row.label}</td>
          <td class="mono">${row.amount}</td>
          <td class="mono">${row.ledger}</td>
          <td class="mono">${shortHash(row.txHash, 12, 8)}</td>
          <td>
            <a class="ext-link" href="${row.expertUrl}" target="_blank" rel="noopener">Stellar Expert &#8599;</a>
            &nbsp;&middot;&nbsp;
            <a class="ext-link" href="${row.horizonUrl}" target="_blank" rel="noopener">Horizon JSON &#8599;</a>
          </td>
        </tr>
      `
    )
    .join('');
}

function renderAuditLog(state) {
  const el = $('audit-log');
  if (!state.auditLog.length) {
    el.innerHTML = '<div class="empty-note">No events recorded yet in this session.</div>';
    return;
  }
  el.innerHTML = state.auditLog
    .map((evt) => {
      const { id, ts, type, ...rest } = evt;
      return `
        <div class="audit-row">
          <span class="audit-ts">${ts.slice(11, 19)}Z</span>
          <span class="audit-type">${type}</span>
          <span class="audit-detail">${JSON.stringify(rest)}</span>
        </div>
      `;
    })
    .join('');
}

function renderAll(state) {
  currentState = state;
  renderWallets(state);
  renderPolicy(state);
  renderTools(state);
  renderTransactions(state);
  renderAuditLog(state);
}

async function loadState(refresh = false) {
  const res = await api(`/api/state${refresh ? '?refresh=1' : ''}`);
  if (res.ok) {
    renderAll(res.data);
  }
}

function renderTrace(steps, payloadObj) {
  const list = $('trace-steps');
  list.innerHTML = steps
    .map((s) => {
      const link = s.stellarExpertUrl
        ? ` <a class="ext-link" href="${s.stellarExpertUrl}" target="_blank" rel="noopener">Inspect Tx &#8599;</a>`
        : '';
      return `<li><span class="step-tag step-${s.status}">${s.status}</span><strong>${s.label}</strong> &mdash; ${s.detail}${link}</li>`;
    })
    .join('');
  $('trace-payload').textContent = JSON.stringify(payloadObj, null, 2);
}

async function runAgentTool(toolId) {
  if (busy) return;
  setBusy(true);
  setBanner(`Agent calling /api/tools/${toolId} via x402 handshake on Stellar Testnet...`, 'warn');
  try {
    const res = await api('/api/agent/call', {
      method: 'POST',
      body: JSON.stringify({ toolId }),
    });
    if (res.data.steps) {
      renderTrace(res.data.steps, res.ok ? { receipt: res.data.receipt, payload: res.data.payload } : { blocked: true, code: res.data.code, reason: res.data.reason, challenge: res.data.challenge });
    }
    if (res.ok) {
      setBanner(`Settled ${res.data.receipt.amountXlm.toFixed(2)} XLM on Testnet ledger #${res.data.receipt.ledger} (tx ${shortHash(res.data.receipt.txHash)}). Resource delivered.`, 'ok');
    } else if (res.status === 403) {
      setBanner(`Policy Guardrail Blocked Spend (${res.data.code}): ${res.data.reason} — 0 XLM spent.`, 'err');
    } else {
      setBanner(`Call failed (${res.status}): ${res.data.reason || res.data.message || 'Unknown error'}`, 'err');
    }
    await loadState(false);
  } finally {
    setBusy(false);
  }
}

$('btn-refresh').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  setBanner('Refreshing live balances from Stellar Horizon Testnet...', '');
  try {
    await loadState(true);
    setBanner('Balances refreshed from Stellar Horizon Testnet.', 'ok');
  } finally {
    setBusy(false);
  }
});

$('btn-setup').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  setBanner('Provisioning & funding Principal / Agent / Provider accounts via Stellar Friendbot...', 'warn');
  try {
    const res = await api('/api/setup', { method: 'POST', body: '{}' });
    if (res.ok) {
      setBanner('Ephemeral Stellar Testnet accounts are funded and ready.', 'ok');
      await loadState(false);
    } else {
      setBanner(`Setup error: ${res.data.message || 'Failed'}`, 'err');
    }
  } finally {
    setBusy(false);
  }
});

$('btn-save-policy').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  try {
    const res = await api('/api/policy', {
      method: 'POST',
      body: JSON.stringify({
        maxPerCallXlm: Number($('input-per-call').value),
        sessionCapXlm: Number($('input-session-cap').value),
        escrowAmountXlm: Number($('input-escrow-amount').value),
        ttlSeconds: Number($('input-ttl').value),
      }),
    });
    if (res.ok) {
      setBanner(`Policy updated (${res.data.policy.policyId}). Click "Anchor Policy + Lock Escrow" to write the new digest on-chain.`, 'ok');
      await loadState(false);
    } else {
      setBanner(`Policy update failed: ${res.data.message || 'Invalid values'}`, 'err');
    }
  } finally {
    setBusy(false);
  }
});

$('btn-anchor-escrow').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  setBanner('Submitting manageData(policy_sha256) + createClaimableBalance escrow on Stellar Testnet...', 'warn');
  try {
    const res = await api('/api/escrow/anchor', {
      method: 'POST',
      body: JSON.stringify({
        escrowAmountXlm: Number($('input-escrow-amount').value),
        ttlSeconds: Number($('input-ttl').value),
      }),
    });
    if (res.ok) {
      setBanner(`Anchored policy digest & locked ${res.data.escrow.amountXlm.toFixed(2)} XLM escrow in ledger #${res.data.escrow.ledger}.`, 'ok');
      await loadState(false);
    } else {
      setBanner(`Escrow anchor failed: ${res.data.message || res.data.reason}`, 'err');
    }
  } finally {
    setBusy(false);
  }
});

$('btn-clawback').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  setBanner('Executing Principal Kill Switch (claimClaimableBalance) on Stellar Testnet...', 'warn');
  try {
    const res = await api('/api/escrow/clawback', { method: 'POST', body: '{}' });
    if (res.ok) {
      setBanner(`Emergency Kill Switch executed on ledger #${res.data.clawback.ledger}. Escrow reclaimed & agent halted.`, 'err');
      await loadState(false);
    } else {
      setBanner(`Clawback note: ${res.data.reason || res.data.message}`, 'warn');
    }
  } finally {
    setBusy(false);
  }
});

$('btn-reactivate').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  try {
    const res = await api('/api/policy/reactivate', { method: 'POST', body: '{}' });
    if (res.ok) {
      setBanner('Principal lifted kill switch. Agent spending reactivated within caps.', 'ok');
      await loadState(false);
    }
  } finally {
    setBusy(false);
  }
});

loadState(false);
