# Bell Vault v1.0.0 — Stellar Hacks: Full Orbit Submission Pitch

## Tagline
**Quantum-Safe Smart Account, Gasless Passkey Vault, AI Agent Budget Guard & Private Multi-Asset Inheritance on Stellar Protocol 30.**

## Links
- **Live Interactive App (Mobile + Desktop)**: https://bell.astroteam.site
- **Live Gasless Relayer Health API**: https://bell.astroteam.site/api/health
- **Live 24/7 Watchdog Monitor API**: https://bell.astroteam.site/api/watchdog
- **GitHub Repository (Open Source)**: https://github.com/JustinX2016/bell-vault
- **SEP-55 Signed Build Provenance**: https://github.com/JustinX2016/bell-vault/actions

## Problem
Long-term crypto custody on public blockchains faces four unsolved failure modes:
1. **Quantum Exposure**: Classical Ed25519 keys exposed on-chain are vulnerable to harvest-now, decrypt-later quantum threats over 10–30 year estate horizons.
2. **Hot-Key Drain & UX Friction**: Daily spending keys can bypass naive rolling limits, while requiring seed phrases and XLM gas just to prove liveness causes users to abandon dead-man's-switch vaults.
3. **Uncontrolled AI Agents**: Autonomous x402/MPP agents need programmatic spending budgets with strict merchant allowlists and instant human kill-switches.
4. **Public Wills & Stranded Assets**: On-chain beneficiary lists leak family wealth publicly, and forgotten vaults risk Soroban archival or leave secondary tokens / DeFi yield trapped.

## Solution — What Bell Vault v1.0.0 Ships Today
Built natively on **Stellar Protocol 30 (`soroban-sdk 30.0.0`)** with **35 exported Soroban functions** (`41.3 KB` optimized Wasm):
- **Native CAP-87 Post-Quantum Security**: Verifies NIST FIPS 204 `ML-DSA-44` signatures directly in the Soroban host (`ml_dsa_44_verify`), with local browser signing via `@noble/post-quantum` (zero CDN).
- **CAP-46 Smart Account (`__check_auth`)**: Lets the vault (`C...`) act directly as a quantum-safe or WebAuthn-authenticated Soroban account across external Stellar dApps while strictly blocking self-reentrancy and Veto-phase drains.
- **Institutional 2-of-3 PQ Proposal Queue**: Up to 5 ML-DSA-44 guardians verifying **at most 1 PQ signature per transaction** (`propose_pq → approve_pq → execute_pq`) plus mandatory `rotation_timelock`.
- **True 0 XLM Gasless WebAuthn Passkey Check-In**: Real TouchID / FaceID / Windows Hello (`check_in_webauthn` via host `secp256r1_verify`) backed by our live VPS Fee-Sponsor Relayer (`/api/sponsor/*`) — **no seed phrase, no fees**.
- **AI Agent Spending Policy (x402 / MPP)**: Per-agent fixed-window budget, strict merchant whitelist, and 1-TX owner `revoke_agent` kill-switch.
- **Multi-Asset SEP-41 + Yield Auto-Unwind + Private Merkle Inheritance**: Supports up to 6 SEP-41 tokens (`BELL`/`USDC`, `XLM`, `EURC`, tokenized RWAs), permissionless `yield_recall` during Claimable phase, hidden SHA-256 Merkle heirs with downloadable `.claimkit.json`, and 24/7 Watchdog + Auto-TTL Keeper.

## Alignment with Organizer Tracks & Ideas
- **No seed phrase, no fees**: Live W3C WebAuthn Passkey + VPS Gasless Fee-Sponsor Relayer (`0 XLM` check-in & TTL extend).
- **Agent wallet with real limits**: On-chain `set_agent_policy` + `agent_pay` (fixed budget window + merchant whitelist + `revoke_agent`).
- **Name it and prove it**: Reproducible `wasm32v1-none` build + GitHub SEP-55 signed attestation (`release.yml`).
- **Put tokenized assets to work**: Multi-asset SEP-41 support + `set_yield_adapter` / `yield_deposit` / permissionless `yield_recall` auto-unwind.

## 2.5-Minute Judge Demo Script
1. **0:00–0:25 — Open https://bell.astroteam.site**: Show mobile-responsive Hero, verified metrics (`41,329 B`, `35/35` Rust+fuzz tests, `0 XLM` Gasless Relayer, `SEP-55`), and the 3 architectural blueprints.
2. **0:25–0:55 — Launch Live Personal Vault**: Open `01 · Studio (Live)`, tap **Launch My Testnet Vault** (deploys a fresh Protocol 30 Bell Vault from the attested Wasm hash + generates local FIPS 204 `ML-DSA-44` keys + funds 25 XLM).
3. **0:55–1:25 — Fixed Budget + Native ML-DSA-44 + 0 XLM Gasless Passkey**:
   - Withdraw 3 XLM → Check-In → prove fixed budget didn't reset.
   - Click **ML-DSA-44 Withdraw 8 XLM** (real 2,420-byte browser PQ signature verified by Stellar Protocol 30 host!).
   - Register Passkey → click **Gasless Passkey Check-In (0 XLM)** → open Stellar Expert TX showing our VPS Sponsor paid 100% of fees!
4. **1:25–2:00 — AI Agent x402 Policy & 2-of-3 Institutional Queue**:
   - Enable AI Agent (`2 XLM` cap + merchant whitelist) → Agent pays approved merchant (PASS) → test unapproved merchant (REVERT) → hit Owner Kill-Switch.
   - Upgrade to **2-of-3 ML-DSA-44 Guardians** → G1 Propose → G2 Approve → Execute (`1 PQ sig / TX`).
5. **2:00–2:30 — Watchdog 24/7, Heir Claim Kit & Verified TXs**:
   - Switch to `02 · Watchdog & Relayer` showing live sponsor balance, gasless TX count, and monitored vaults.
   - Show `04 · Merkle & Claim Kit` export + `03 · Heir Portal` proof verification + `05 · Verified TXs` on Stellar Expert.
