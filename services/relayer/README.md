# Bell Relayer & 24/7 Watchdog (`v3.0.0`) — Self-Hosting & Production Hardening Guide

Bell Wallet and Bell Vault never require trusting our hosted Relayer with private keys: any user or organization can self-host this stateless fee-sponsor & Watchdog daemon in minutes.

## Features
- **Gasless Fee Sponsorship**: Sponsors Passkey check-ins, daily Passkey spends, 2FA WebAuthn Fast Exit, and Soroban TTL extensions (`MAX_SPONSOR_PER_WALLET_DAY=20` per-wallet quota + per-IP sliding window).
- **24/7 Watchdog**: Monitors Veto transitions, Fast-Exit Cooldown requests, Frozen & `CRITICAL_DURESS_ALARM` states; dispatches Telegram Bot & SSRF-protected HTTPS Webhooks (`redirect: "error"`).
- **Live Services**: `GET /api/oracle/prices`, `GET /api/dex/quote`, `GET /api/x402/market-intel` (HTTP 402 + anti-replay), `GET /api/history` (Horizon TX/operation indexer), and `GET /api/federation` (SSRF-safe SEP-2 resolver).

## Environment Variables (Production / Mainnet)

```bash
PORT=8788
BIND_HOST=127.0.0.1
RPC_URL=https://soroban-testnet.stellar.org
HORIZON_URL=https://horizon-testnet.stellar.org
MAX_SPONSOR_PER_WALLET_DAY=20
# Enable real Telegram Watchdog notifications:
TELEGRAM_BOT_TOKEN=<your-bot-token>
TELEGRAM_CHAT_ID=<your-chat-or-group-id>
```

## Production Mainnet Recommendations
1. **Sponsor Signer KMS/HSM**: Replace local `sponsor-key.json` with an AWS KMS / GCP Cloud KMS / HashiCorp Vault signer holding only a capped hot balance.
2. **Multi-Node HA**: Run >=2 instances behind Cloudflare / Nginx load balancer sharing a Redis or Postgres quota & x402 replay store.
3. **Self-Hosted Watchdog**: Run your own copy pointing `TELEGRAM_BOT_TOKEN` to a private family/security group chat so Duress and Fast-Exit alarms never rely on any third party.
