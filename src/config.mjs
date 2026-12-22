import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadDotEnv(path.join(REPO_ROOT, '.env'));

export const CONFIG = {
  port: Number.parseInt(process.env.PORT || '4020', 10),
  host: process.env.HOST || '127.0.0.1',
  horizonUrl: (process.env.STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org').replace(/\/+$/, ''),
  friendbotUrl: (process.env.STELLAR_FRIENDBOT_URL || 'https://friendbot.stellar.org').replace(/\/+$/, ''),
  networkPassphrase: process.env.STELLAR_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015',
  expertBaseUrl: 'https://stellar.expert/explorer/testnet',
  dataDir: path.join(REPO_ROOT, 'data'),
  walletsPath: path.join(REPO_ROOT, 'data', 'testnet-wallets.json'),
  proofPath: path.join(REPO_ROOT, 'TESTNET_PROOF.json'),
  defaultPolicy: {
    maxPerCallXlm: Number.parseFloat(process.env.POLICY_MAX_PER_CALL_XLM || '2.00'),
    sessionCapXlm: Number.parseFloat(process.env.POLICY_SESSION_CAP_XLM || '5.00'),
    escrowAmountXlm: Number.parseFloat(process.env.POLICY_ESCROW_AMOUNT_XLM || '2.00'),
    ttlSeconds: Number.parseInt(process.env.POLICY_TTL_SECONDS || '3600', 10),
  },
};

export function stellarExpertTxUrl(txHash) {
  return `${CONFIG.expertBaseUrl}/tx/${txHash}`;
}

export function stellarExpertAccountUrl(publicKey) {
  return `${CONFIG.expertBaseUrl}/account/${publicKey}`;
}

export function horizonTxUrl(txHash) {
  return `${CONFIG.horizonUrl}/transactions/${txHash}`;
}
