import { CONFIG } from '../config.mjs';
import { createOrbitGateApp } from './app.mjs';

const app = createOrbitGateApp();

app.server.listen(CONFIG.port, CONFIG.host, async () => {
  console.log(`\n[OrbitGate x402] Server listening on http://${CONFIG.host}:${CONFIG.port}`);
  console.log(`[OrbitGate x402] Horizon: ${CONFIG.horizonUrl}`);
  try {
    const wallets = await app.ensureReadyWallets();
    console.log(`[OrbitGate x402] Ephemeral Testnet wallets ready:`);
    console.log(`  Principal : ${wallets.principal.publicKey}`);
    console.log(`  Agent     : ${wallets.agent.publicKey}`);
    console.log(`  Provider  : ${wallets.provider.publicKey}`);
  } catch (err) {
    console.warn(`[OrbitGate x402] Initial Testnet wallet check deferred: ${err.message}`);
    console.warn(`[OrbitGate x402] Click "Initialize Testnet Wallets" in the console or run npm run setup:testnet.`);
  }
});

process.on('SIGINT', () => {
  app.server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  app.server.close(() => process.exit(0));
});
