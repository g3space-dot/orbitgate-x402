# AGENTS.md — OrbitGate x402

Guide for judges, developers, and coding agents inspecting or running **OrbitGate x402** (Stellar Hacks: Full Orbit).

## Project Purpose

OrbitGate x402 is a full-stack Node.js implementation of an **HTTP 402 (`x402`) autonomous AI-agent micropayment and delegated budget escrow rail** running live on **Stellar Testnet**.

Core flow:
1. A human **Principal** sets per-call and session XLM spending caps, anchors the policy's SHA-256 digest on Stellar via `manageData`, and locks a dual-predicate `createClaimableBalance` kill-switch escrow (`Agent` time-bounded window + `Principal` unconditional clawback).
2. An autonomous **Agent** calls a metered HTTP endpoint (`GET /api/tools/:toolId`), receives a real HTTP `402 Payment Required` challenge with a unique invoice ID, verifies the charge against the delegated policy engine, pays on **Stellar Testnet** with `Memo.text(invoiceId)`, and retries with `X-Invoice-Id` + `X-Payment-Proof`.
3. The **Provider** independently queries Horizon Testnet (`/transactions/:hash` and `/transactions/:hash/operations`), enforces replay protection on both invoice ID and transaction hash, and returns HTTP `200 OK` with live ledger telemetry and a verifiable receipt.
4. Over-cap calls (such as `deep-forensics` at `8.00 XLM` vs `2.00 XLM` per-call cap) are rejected with HTTP `403 PER_CALL_CAP_EXCEEDED` before signing; Principal can invoke `claimClaimableBalance` at any moment to reclaim escrowed XLM on-chain and halt further agent spend.

## One-Command Quickstart

```bash
npm install
npm start
```

- Web Console: `http://127.0.0.1:4020`
- Ephemeral Testnet keypairs (`Principal`, `Agent`, `Provider`) are auto-generated and funded via free public **Stellar Testnet Friendbot** (`https://friendbot.stellar.org`) on startup or via `npm run setup:testnet`.
- No paid API keys, no Mainnet keys, and no external database are required.

## Verification Commands

| Command | What it verifies |
| --- | --- |
| `npm test` | Runs unit and HTTP integration tests (`node --test test/*.test.mjs`) covering policy caps, expiry, kill switch, replay protection, and full HTTP 402 lifecycle. |
| `npm run setup:testnet` | Generates (or loads) ephemeral Testnet keypairs in `data/testnet-wallets.json` (gitignored) and funds them via Friendbot. |
| `npm run verify:testnet` | Executes 4 live Stellar Testnet transactions (`manageData + createClaimableBalance`, two x402 `payment` settlements, and `claimClaimableBalance` clawback), tests over-cap + replay + kill-switch blocks, and writes verifiable hashes to `TESTNET_PROOF.json`. |
| `npm start` | Starts the HTTP server and interactive dashboard on `http://127.0.0.1:4020`. |

## Environment Variables (All Optional, Testnet Defaults Built In)

See `.env.example`. Never commit secrets or Mainnet keys.

- `PORT` (default `4020`)
- `HOST` (default `127.0.0.1`)
- `STELLAR_HORIZON_URL` (default `https://horizon-testnet.stellar.org`)
- `STELLAR_FRIENDBOT_URL` (default `https://friendbot.stellar.org`)
- `STELLAR_NETWORK_PASSPHRASE` (default `Test SDF Network ; September 2015`)
- `POLICY_MAX_PER_CALL_XLM` (default `2.00`)
- `POLICY_SESSION_CAP_XLM` (default `5.00`)
- `POLICY_ESCROW_AMOUNT_XLM` (default `2.00`)
- `POLICY_TTL_SECONDS` (default `3600`)

## Repository Layout

- `src/config.mjs` — Zero-dependency `.env` loader and Stellar Testnet URL helpers.
- `src/policy/engine.mjs` — `DelegatedBudgetPolicyEngine` (per-call cap, session cap, allowlist, TTL expiry, kill switch, canonical SHA-256 policy digest).
- `src/x402/protocol.mjs` — `X402ProtocolManager` (HTTP 402 challenge headers, invoice lifecycle, invoice & tx-hash replay guards).
- `src/stellar/client.mjs` — `StellarTestnetClient` (`@stellar/stellar-sdk` Friendbot funding, `manageData`, `createClaimableBalance`, `payment`, `claimClaimableBalance`, and independent Horizon verification).
- `src/server/app.mjs` — HTTP API + protected `/api/tools/:toolId` x402 endpoints + `/api/agent/call` runner + static file server.
- `src/server/index.mjs` — Entry point (`npm start`).
- `public/` — Interactive single-page web console (`index.html`, `styles.css`, `app.js`).
- `scripts/setup_testnet.mjs` — CLI Testnet wallet provisioner.
- `scripts/live_testnet_proof.mjs` — End-to-end live Testnet verification & `TESTNET_PROOF.json` generator.
- `test/orbitgate.test.mjs` — Automated `node --test` suite.
- `TESTNET_PROOF.json` — Machine-verifiable Testnet transaction hashes and Stellar Expert links.

## Honest Scope Boundaries

- **Live on Stellar Testnet today**: Friendbot account provisioning, `manageData` policy digest anchoring, dual-predicate `createClaimableBalance` escrow, HTTP 402 challenge/response with `Memo.text(invoiceId)` settlement, independent Horizon verification, replay protection, and `claimClaimableBalance` emergency clawback.
- **Enforced in the local policy coordinator (not yet a custom Soroban contract)**: Per-call XLM caps, cumulative session caps, and tool allowlists are evaluated by `DelegatedBudgetPolicyEngine` before the Agent signer broadcasts a transaction, while the policy digest is anchored immutably on-chain via `manageData` and unused reserve budget is protected on-chain by the Principal's unconditional `ClaimableBalance` clawback predicate. Migrating the policy guard into a Soroban CAP-46 smart-account custom auth contract is documented in `README.md` as the next production milestone.
