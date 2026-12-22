# OrbitGate x402

**Delegated AI-Agent Budget Escrow & HTTP 402 Micropayment Rail on Stellar.**

> Built for **Stellar Hacks: Full Orbit (2026)** — connecting **x402 agent micropayments** with **on-chain policy digest anchoring (`manageData`)** and **dual-predicate kill-switch escrows (`createClaimableBalance` / `claimClaimableBalance`)**.

---

## What It Does & Who It Is For

Autonomous AI agents need to pay for metered APIs, price oracles, and MCP tools on a per-call basis ($0.01–$0.50 per request). Card rails ($0.30 + 2.9% floor) make sub-dollar calls uneconomic, and handing an autonomous agent an uncapped wallet private key creates unbounded financial blast radius if the agent loops or gets prompt-injected.

**OrbitGate x402** gives **AI agent teams, MCP tool server operators, and fintech engineers** a concrete middle ground built on native Stellar primitives:

1. **Human Principal Sets Bounded Delegation Policy**: Configures a per-call XLM cap (default `2.00 XLM`), cumulative session cap (`5.00 XLM`), tool allowlist, and TTL window.
2. **On-Chain Policy Anchor + Kill-Switch Escrow**: In a single atomic Stellar transaction, the Principal writes the canonical SHA-256 policy digest into `manageData("orbitgate_policy")` and locks reserve budget in a dual-claimant `ClaimableBalance`:
   - **Agent claimant**: bounded by `predicateBeforeAbsoluteTime(expiryEpoch)` (synced to Horizon ledger time to survive client clock skew).
   - **Principal claimant**: `predicateUnconditional()`, creating an immediate on-chain **Emergency Kill Switch** (`claimClaimableBalance`) that yanks unused escrow back to the Principal at any second.
3. **Real HTTP `402 Payment Required` Handshake (`x402`)**:
   - Unauthenticated `GET /api/tools/:toolId` returns HTTP `402` with `X-Payment-Protocol`, `X-Payment-Required`, and `WWW-Authenticate` headers containing a unique memo-bound invoice (`og_<12-hex>`).
   - Before signing anything, `DelegatedBudgetPolicyEngine` checks per-call cap, cumulative session cap, allowlist, expiry, and kill-switch state. Over-cap calls (like `deep-forensics` at `8.00 XLM` vs `2.00 XLM` cap) fail fast with HTTP `403 PER_CALL_CAP_EXCEEDED` and spend **0 XLM**.
   - Approved calls sign and submit a native Stellar `payment` transaction with `Memo.text(invoiceId)` (~5s finality, `0.00001 XLM` base fee).
   - The Provider independently fetches `/transactions/:hash` and `/transactions/:hash/operations` from **Stellar Horizon Testnet**, checks `successful === true`, exact recipient, native XLM amount, memo match, and dual replay protection (`invoiceId` + `txHash`), then returns HTTP `200 OK` with live Stellar telemetry and a receipt.

---

## Verified Live Stellar Testnet Transactions

All four transactions below were executed live against `https://horizon-testnet.stellar.org` via `npm run verify:testnet` and recorded verbatim in [`TESTNET_PROOF.json`](./TESTNET_PROOF.json).

- **Network**: `Test SDF Network ; September 2015`
- **Principal**: [`GCJHXBK26CSGFZ7ZFSXGJOBRR4AKZ6A2BCEUAAYRN3UPG6NVEJ5WIYJU`](https://stellar.expert/explorer/testnet/account/GCJHXBK26CSGFZ7ZFSXGJOBRR4AKZ6A2BCEUAAYRN3UPG6NVEJ5WIYJU)
- **Agent**: [`GBKW57PI4VPWLB4RSKIRPMABOJEPIZOA7L2PUCMB5U7QFDWSDCP4MSJH`](https://stellar.expert/explorer/testnet/account/GBKW57PI4VPWLB4RSKIRPMABOJEPIZOA7L2PUCMB5U7QFDWSDCP4MSJH)
- **Provider**: [`GDRISKZIOJ5POU5ZSQEEFDGXACAF76BDCIAXIQ3EZSZWWOAHXHE45NRQ`](https://stellar.expert/explorer/testnet/account/GDRISKZIOJ5POU5ZSQEEFDGXACAF76BDCIAXIQ3EZSZWWOAHXHE45NRQ)

| ID | Operation | Amount | Ledger | Transaction Hash | Verify |
| --- | --- | :---: | :---: | --- | --- |
| **TX-1** | `manageData` (policy SHA-256) + `createClaimableBalance` escrow | `2.00 XLM` | `#6388061` | `8c4dcd1d93dd3e96ba2bfe506e14cd3e6167c55720262b3b11af2be790a1b5b0` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/8c4dcd1d93dd3e96ba2bfe506e14cd3e6167c55720262b3b11af2be790a1b5b0) · [Horizon](https://horizon-testnet.stellar.org/transactions/8c4dcd1d93dd3e96ba2bfe506e14cd3e6167c55720262b3b11af2be790a1b5b0) |
| **TX-2** | x402 `payment` (`ledger-pulse`, memo `og_aa5e030a3407`) | `0.25 XLM` | `#6388062` | `e19c03d8de8e5eef174c972be4cfa8962fe781cab5cf2a0f9138446a17235fa1` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/e19c03d8de8e5eef174c972be4cfa8962fe781cab5cf2a0f9138446a17235fa1) · [Horizon](https://horizon-testnet.stellar.org/transactions/e19c03d8de8e5eef174c972be4cfa8962fe781cab5cf2a0f9138446a17235fa1) |
| **TX-3** | x402 `payment` (`rwa-oracle`, memo `og_bd7e3e337510`) | `0.50 XLM` | `#6388063` | `cf6dd14100235f2ae4154f2339507106bfdce4bc25cb5b0efec218b91e06e5a6` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/cf6dd14100235f2ae4154f2339507106bfdce4bc25cb5b0efec218b91e06e5a6) · [Horizon](https://horizon-testnet.stellar.org/transactions/cf6dd14100235f2ae4154f2339507106bfdce4bc25cb5b0efec218b91e06e5a6) |
| **TX-4** | `claimClaimableBalance` (Principal emergency kill-switch clawback) | `2.00 XLM` | `#6388065` | `3bf84e024f72f8b3914c16eec7ea57a84fbfe3178470397051c3441c384299ed` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/3bf84e024f72f8b3914c16eec7ea57a84fbfe3178470397051c3441c384299ed) · [Horizon](https://horizon-testnet.stellar.org/transactions/3bf84e024f72f8b3914c16eec7ea57a84fbfe3178470397051c3441c384299ed) |

- **Claimable Balance ID (TX-1 -> clawed back in TX-4)**: `000000006591c8eeb2328ea33bed8f6500b1824f02c0b70e1a72f8a5b4a2ecd8dbab3ba5`
- **Guardrails confirmed in the same live run**:
  - Raw `GET /api/tools/ledger-pulse` returns HTTP `402` with `X-Payment-Required` header.
  - `deep-forensics` (`8.00 XLM` vs `2.00 XLM` per-call cap) blocked with HTTP `403 PER_CALL_CAP_EXCEEDED` (0 XLM spent).
  - Re-submitting TX-2 hash on a fresh invoice blocked with HTTP `409 REPLAY_TX_HASH`.
  - Post-clawback call blocked with HTTP `403 REVOKED_KILL_SWITCH`.

---

## How to Run

### Prerequisites
- Node.js `>= 20` (tested on Node `26.13.1`)
- Internet access to public Stellar Testnet (`horizon-testnet.stellar.org` and `friendbot.stellar.org`)
- **Zero paid API keys or Mainnet secrets required.**

### 1-Command Demo Start

```bash
npm install
npm start
```

Open `http://127.0.0.1:4020`. On startup, OrbitGate automatically provisions three ephemeral Testnet accounts (`Principal`, `Agent`, `Provider`), funds them via Friendbot, saves them locally to `data/testnet-wallets.json` (gitignored), and loads live Horizon balances.

### Run Automated Tests & Re-Verify on Live Testnet

```bash
# Run unit + HTTP integration test suite (no external network required)
npm test

# Re-execute all 4 live Stellar Testnet transactions + guardrail checks and regenerate TESTNET_PROOF.json
npm run verify:testnet

# Optional: force-regenerate fresh Friendbot-funded Testnet accounts
node scripts/setup_testnet.mjs --fresh
```

### Environment Variables

All environment variables are optional; Testnet defaults are built in. Copy `.env.example` to `.env` if you want to customize ports or policy caps:

```env
PORT=4020
HOST=127.0.0.1
STELLAR_HORIZON_URL=https://horizon-testnet.stellar.org
STELLAR_FRIENDBOT_URL=https://friendbot.stellar.org
STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
POLICY_MAX_PER_CALL_XLM=2.00
POLICY_SESSION_CAP_XLM=5.00
POLICY_ESCROW_AMOUNT_XLM=2.00
POLICY_TTL_SECONDS=3600
```

---

## Architecture

```
Human Principal                                 Autonomous AI Agent                         x402 Tool Provider
      |                                                  |                                          |
      |--(1) manageData(policy_sha256) ----------------->|                                          |
      |      + createClaimableBalance (TTL + Clawback)   |                                          |
      |      [Stellar Testnet L1]                        |                                          |
      |                                                  |--(2) GET /api/tools/ledger-pulse ------->|
      |                                                  |<-(3) HTTP 402 + X-Payment-Required ------|
      |                                                  |      (invoiceId, amountXlm, memo)        |
      |                                                  |                                          |
      |                                        [Policy Engine Check]                                |
      |                                    per-call / session / allowlist                           |
      |                                    / TTL / kill-switch guard                                |
      |                                                  |                                          |
      |                                                  |--(4) Stellar Testnet payment ----------->|
      |                                                  |      (Memo.text = invoiceId)             |
      |                                                  |--(5) Retry + X-Payment-Proof: txHash --->|
      |                                                  |                              [Horizon Verify]
      |                                                  |                              tx, ops, memo,
      |                                                  |                              replay guard
      |                                                  |<-(6) HTTP 200 + live data + receipt -----|
      |                                                  |                                          |
      |--(7) Emergency Kill Switch: claimClaimableBalance (pulls back unused escrow on-chain) ----->|
```

---

## Why Stellar Beats Legacy Rails for AI Agent Micropayments

| Rail | Minimum Economical Call | Base Fee | Finality | Built-In Clawback Escrow |
| --- | :---: | :---: | :---: | :---: |
| **Stellar x402 (OrbitGate)** | **$0.001** | `0.00001 XLM` (~$0.000001) | ~5 seconds | Native `ClaimableBalance` predicates |
| Card Processor (Stripe-style) | ~$1.50 | `$0.30 + 2.9%` | 1–2 business days | Chargebacks only (manual, costly) |
| Ethereum L1 Transfer | ~$5.00 | Variable gas ($0.50–$5+) | ~15s+ | Requires custom audited contract |

---

## Honest Scope Disclosure

We follow Stellar Hacks' rule: *"If something is unfinished or mocked, say so."*

- **What runs live on Stellar Testnet right now (100% real)**:
  - Ephemeral account creation and funding via public Friendbot (`https://friendbot.stellar.org`).
  - Atomic policy SHA-256 anchoring (`Operation.manageData`) and dual-predicate reserve escrow (`Operation.createClaimableBalance`).
  - Horizon-clock-synced transaction timebounds (`fetchHorizonTimebounds`) to prevent `tx_too_late` failures on skewed clocks.
  - Real HTTP `402 Payment Required` challenge/response (`GET /api/tools/:toolId`) with `Memo.text(invoiceId)` binding.
  - Real Stellar Testnet `Operation.payment` submission and independent Horizon `/transactions/:hash` + `/operations` verification.
  - Invoice + transaction hash replay protection (`409 REPLAY_TX_HASH` / `INVOICE_ALREADY_SETTLED`).
  - Real Principal on-chain escrow clawback via `Operation.claimClaimableBalance`.
- **What is enforced off-chain today (and planned for Soroban next)**:
  - Per-call XLM caps, cumulative session spend tracking, and endpoint allowlists are enforced in the local `DelegatedBudgetPolicyEngine` coordinator before the Agent keypair signs a transaction, while the policy digest is committed on-chain via `manageData` and the reserve balance is protected on-chain by the Principal's `ClaimableBalance` clawback predicate.
  - Settlement currently uses native Testnet `XLM`; adding Stellar USDC/PYUSD trustline settlement and moving per-call cap enforcement into a Soroban CAP-46 smart-account custom auth contract are the next production milestones.
  - Unit tests (`npm test`) use an in-memory Stellar mock so CI runs offline in milliseconds; `npm run verify:testnet` tests the exact same server code against live Stellar Testnet Horizon.

---

## License

MIT — see [`LICENSE`](./LICENSE).
