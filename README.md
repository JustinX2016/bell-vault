# Bell Vault (`v1.0.0`)

**Quantum-Safe Custody, CAP-46 Smart Account, Gasless WebAuthn Passkey Vault, AI Agent x402 Budget Controller & Private Multi-Asset Inheritance on Stellar Protocol 30.**

- **Live Interactive App (Mobile + Desktop)**: https://bell.astroteam.site
- **Live Gasless Relayer API**: https://bell.astroteam.site/api/health
- **Live 24/7 Watchdog & Auto-TTL Monitor**: https://bell.astroteam.site/api/watchdog
- **Technical Architecture & Security Spec**: [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)
- **DoraHacks Submission Pitch & Demo Script**: [`docs/SUBMISSION_PITCH.md`](./docs/SUBMISSION_PITCH.md)

---

## Live Testnet Deployment (`v1.0.0` · 2026-12-25)

- **Contract ID**: [`CDCOI6JDMRV3X2DP7EDRGVAHLL5QYLFSJYKTHU2CGUERDVWIVF7P4X75`](https://stellar.expert/explorer/testnet/contract/CDCOI6JDMRV3X2DP7EDRGVAHLL5QYLFSJYKTHU2CGUERDVWIVF7P4X75)
- **Wasm Hash (SHA-256)**: `3a3d7ba86369c22bc9192199b2a30169ae8fb36aca63be5f8611be0dfa3cce10` (`41,329 bytes` optimized, **35 exported functions**, including `__check_auth`)
- **Final Inheritance Snapshot**: `81.0 BELL` (`810000000`) + `17.0 XLM` (`170000000`), `claimed_bps = 6000`
- **Full Deployment JSON**: [`deployments.json`](./deployments.json)

---

## Core Capabilities (`v1.0.0`)

1. **Native Protocol 30 `ML-DSA-44` (`CAP-87`)**: Host-verified NIST FIPS 204 post-quantum signatures bound via `bell-vault-v2` (`network_id || vault_strkey || action || nonce || payload`), with zero-CDN client-side browser signing via `@noble/post-quantum` (`web/vendor/pq-bundle.js`).
2. **CAP-46 Soroban Smart Account (`__check_auth`)**: Implements `CustomAccountInterface` with `VaultAuthSig::{Mldsa, PasskeyRaw, PasskeyWebAuthn}` so the vault (`C...`) can directly authorize external DeFi dApps while Active — strictly blocking self-reentrancy (`SelfCallForbidden`) and Veto/Claimable drains (`VaultNotActive`).
3. **Institutional M-of-N `ML-DSA-44` Proposal Queue (`1 PQ sig / TX`)**: Up to 5 guardians via `set_guardians`, `propose_pq` → `approve_pq` → `execute_pq`, duplicate-guardian bitmask protection, and mandatory `rotation_timelock`.
4. **True 0 XLM Gasless WebAuthn Passkey (`secp256r1_verify` + VPS Relayer)**: Hardware TouchID / FaceID / Windows Hello (`check_in_webauthn`) and raw P-256 (`check_in_passkey`), sponsored at **0 XLM user fee** via [`services/relayer/server.mjs`](./services/relayer/server.mjs) (simulates on-chain before sponsoring).
5. **AI Agent Spending Policy (`x402` / `MPP`)**: `set_agent_policy`, `agent_pay`, and 1-TX daily-owner kill-switch (`revoke_agent`) enforcing fixed-window budgets (`budget_epoch`) and strict merchant allowlists.
6. **Multi-Asset SEP-41 (up to 6 tokens) + DeFi/RWA Yield Hook**: Add extra SEP-41 assets (`add_asset`) snapshotted & dripped alongside `BELL`/`USDC` and `XLM`; route idle funds via `set_yield_adapter` / `yield_deposit` with permissionless `yield_recall` auto-unwind during `Claimable`.
7. **24/7 Dead-Man's-Switch Watchdog & Auto-TTL Keeper**: Polls registered vaults every 60s, dispatches Telegram / HTTPS webhook alerts before Veto, and sponsors `extend()` automatically to prevent Soroban archival.
8. **Browser Interactive Studio & Encrypted Backups**: 1-click Testnet Vault deploy, Freighter wallet connect, AES-256-GCM `.bellkey.json` encrypted key backup/restore, SHA-256 Merkle Builder, and `.claimkit.json` Heir Claim Portal.

---

## Judge Verification

### 1. Local Proof (no Docker, no CLI, no API key)
```bash
npm run judge
```
Runs JS codec vectors (`scripts/codec.mjs`), `bell_math` (**11/11**, including **12,000+ randomized property fuzz assertions**), and `bell_vault` (**24/24**, covering fixed-window budgets, ML-DSA-44 domain binding, 2-of-3 multisig queue + timelock, raw P-256 & W3C WebAuthn, multi-asset 3-token drip, AI Agent x402 whitelist + kill-switch, cross-contract `MockYieldPool` unwind, and CAP-46 `__check_auth`) — **35/35 tests passing**.

### 2. Live Protocol 30 Testnet End-to-End (`25` verified TXs)
```bash
npm install
npm run judge:net
```

| # | Step | Transaction Hash (Stellar Expert) |
| --- | --- | --- |
| 1 | `create_bell_sac` | [`8d38d1cae63c…2f106a6f`](https://stellar.expert/explorer/testnet/tx/8d38d1cae63c0e2fded49988c5a0c32d19a6cf6cbcf8d9f73b218fea2f106a6f) |
| 2 | `upload_wasm` | [`04948a878088…e6875e1c`](https://stellar.expert/explorer/testnet/tx/04948a878088507cf05b34e32ac26e79959cfb76f0610a2fddf8c8d1e6875e1c) |
| 3 | `deploy_vault` | [`c7c988b8209d…070283d79`](https://stellar.expert/explorer/testnet/tx/c7c988b8209d69ef9c1f1259b1eee85fdfee03d5781d00d31457184070283d79) |
| 4 | `init` | [`0880faeb0692…a741aa92`](https://stellar.expert/explorer/testnet/tx/0880faeb069249d753e6449839a778dfb3ef2a55061debf631b13a95a741aa92) |
| 5 | `deposit_bell` / `deposit_xlm` | [`70d8d164f041…0554174a`](https://stellar.expert/explorer/testnet/tx/70d8d164f04134c1f64eb5c8ee95d47fdf47b1f4151128a80efd2d100554174a) · [`8977eb714277…586e0d8`](https://stellar.expert/explorer/testnet/tx/8977eb7142775a4536b69fdbbb7072a3eafb5565d8c2ff85b794d0957586e0d8) |
| 6 | `withdraw_daily` & `check_in` | [`9360360dea72…ab17d71`](https://stellar.expert/explorer/testnet/tx/9360360dea72a1904fe1555dd1e1c1059a6a8214694517d65af3697bcab17d71) · [`6e6ac035a89d…db9cb1ad`](https://stellar.expert/explorer/testnet/tx/6e6ac035a89dda9d1a7537649888020ec478810eefee6f70c42b9883db9cb1ad) |
| 7 | `set_passkey_mldsa44` & `check_in_passkey_p256` | [`ca9e960be33b…48acec0`](https://stellar.expert/explorer/testnet/tx/ca9e960be33bb6a6d6f3226d369bab693f14285f811b6a9ae8b460af448acec0) · [`2f4a2ec166fd…a548b4a`](https://stellar.expert/explorer/testnet/tx/2f4a2ec166fdc81c73167ac123f5cd789fe50889b054d1f06bc8a6846a548b4a) |
| 8 | `set_agent_policy_mldsa44` & `agent_pay_x402` | [`32e7e3b7aabe…3d624274`](https://stellar.expert/explorer/testnet/tx/32e7e3b7aabea238906ee8d3ad0dc4c6b1f67ba82b11ec6ab5c67f193d624274) · [`8b93e039b61f…d6acb7e`](https://stellar.expert/explorer/testnet/tx/8b93e039b61f13c0567f95aac77e7606454a9bb6aaa7d55aef1feb9bad6acb7e) |
| 9 | `revoke_agent_killswitch` | [`94d1d41faf4c…99d54b5`](https://stellar.expert/explorer/testnet/tx/94d1d41faf4c07754d92c4bbbdbebb268ef1fbc95fcf7733dfad8c9dd99d54b5) |
| 10 | `withdraw_pq_mldsa44` & `set_heir_root_mldsa44` | [`41f96a52e6c3…2cb6d4cf`](https://stellar.expert/explorer/testnet/tx/41f96a52e6c3e2b3ebf9e345ffd9d5a6321ff7bc33d4cf538b6595812cb6d4cf) · [`8531b3f0a659…884c29ac`](https://stellar.expert/explorer/testnet/tx/8531b3f0a6594a5b617945f7b704a951a8f78de075804274879c284b884c29ac) |
| 11 | `set_guardians_2of3` → `propose_pq_g1` | [`c04f81422f4f…21fbf43e`](https://stellar.expert/explorer/testnet/tx/c04f81422f4fcdc85f7162d495814cc00a55ebc661eed3ce39d35c5521fbf43e) · [`50e489b98c96…a3f0d85fa`](https://stellar.expert/explorer/testnet/tx/50e489b98c96ab6020fe93de261ffd70f75b5861ee3e8d07e9754d5a3f0d85fa) |
| 12 | `approve_pq_g2` → `execute_pq_2of3` | [`1124089a4bce…b9afe443`](https://stellar.expert/explorer/testnet/tx/1124089a4bce4fc71cd937da2867d59b714196e52a46f170ea439f3eb9afe443) · [`4793add75d1a…87a1eb4b`](https://stellar.expert/explorer/testnet/tx/4793add75d1af80c0403a1a7b84fb0545f154023f5c098f30ab2894b87a1eb4b) |
| 13 | `claim_heir` & `withdraw_drip_dual` | [`b496b4097b0c…318bb6c5e`](https://stellar.expert/explorer/testnet/tx/b496b4097b0c4271da35096413689894758b778c278382b7601804b318bb6c5e) · [`e30f712380e8…dadee5c3`](https://stellar.expert/explorer/testnet/tx/e30f712380e85e7e479ae7c5a28439f4b9b96fa04665654b54be7088dadee5c3) |

---

## Contract Actions (35 Exported Functions)

| Category | Functions | Authorization |
| --- | --- | --- |
| **Core & Daily** | `init`, `deposit`, `withdraw`, `check_in`, `status`, `assets` | Daily Owner (Ed25519) · Fixed-window budget |
| **Gasless Passkey** | `set_passkey`, `check_in_passkey`, `check_in_webauthn` | `secp256r1_verify` (P-256 / W3C WebAuthn · 0 XLM via Relayer) |
| **Solo Post-Quantum** | `withdraw_pq`, `set_heir_root`, `rotate_daily`, `rotate_mldsa`, `abort` | `ml_dsa_44_verify` (CAP-87 · `bell-vault-v2`) |
| **Institutional M-of-N** | `set_guardians`, `propose_pq`, `approve_pq`, `execute_pq`, `get_proposal` | 1 `ML-DSA-44` sig/TX + `rotation_timelock` |
| **Multi-Asset & Yield** | `add_asset`, `set_yield_adapter`, `yield_deposit`, `yield_recall`, `get_yield_adapter` | `ML-DSA-44` (permissionless `yield_recall` in `Claimable`) |
| **AI Agent (`x402`/`MPP`)** | `set_agent_policy`, `agent_pay`, `revoke_agent`, `get_agent_policy` | Agent fixed window + whitelist · Owner kill-switch |
| **Inheritance & TTL** | `claim`, `withdraw_drip`, `heir`, `heir_extra`, `extend`, `extend_heir` | SHA-256 Merkle proof · Persistent storage (`30→120d`) |
| **CAP-46 Smart Account** | `__check_auth` | `VaultAuthSig::{Mldsa, PasskeyRaw, PasskeyWebAuthn}` (Active only) |

---

## Honesty & Limits

- **Testnet Only & Unaudited**: Built on `soroban-sdk 30.0.0` (Protocol 30 Testnet) with 35 unit/property-fuzz tests; requires an independent security audit and Protocol 30 Mainnet activation prior to mainnet funds.
- **Gasless Relayer Scope**: The live VPS Fee-Sponsor Relayer sponsors verified Testnet Passkey check-ins and TTL extensions with rate limiting and pre-simulation; production mainnet relayers should use an HSM and stake/fee controls.
- **SHA-256 Merkle Privacy**: Unclaimed heirs remain completely absent from ledger state until claim; claiming reveals that heir's address and basis points.
- **SEP-55 Provenance**: `.github/workflows/release.yml` produces deterministic `wasm32v1-none` artifacts with signed GitHub Attestations verifying exact source-to-wasm origin (not a substitute for a security audit).

## Layout

```text
contracts/bell_vault   Soroban v1.0.0 contract (soroban-sdk 30.0.0, 35 functions, CAP-46)
crates/bell_math       Fixed budget windows, drip remainder math, Merkle hashes + 12K fuzz tests
crates/bell_sign       Dev ML-DSA-44 signer (fips204) used by judge:net
services/relayer       Gasless Passkey Fee-Sponsor Relayer + 24/7 Watchdog & Auto-TTL systemd service
scripts/               codec.mjs, judge.mjs, judge-net.mjs
web/                   Mobile-first Zero-CDN Interactive Studio, Watchdog Panel & Heir Claim Portal
docs/                  ARCHITECTURE.md & SUBMISSION_PITCH.md
```
