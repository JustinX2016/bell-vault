# Bell Vault v1.0.0 — Technical Architecture & Security Specification

## 1. System Overview

Bell Vault is a **Stellar Protocol 30 (`soroban-sdk 30.0.0`)** post-quantum custody vault, CAP-46 smart account, AI agent treasury controller, and private inheritance protocol.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                       Browser / Mobile App (Zero CDN)                   │
│  • @noble/post-quantum ML-DSA-44 (local 29.7 KB bundle)                 │
│  • W3C WebAuthn (TouchID / FaceID / Windows Hello) + Software P-256     │
│  • PBKDF2-SHA256 + AES-256-GCM Encrypted .bellkey.json Backup           │
│  • SHA-256 Merkle Builder + Heir Claim Kit (.claimkit.json)             │
│  • Freighter Wallet + 1-Click Testnet Sandbox                           │
└───────────────────┬─────────────────────────────┬───────────────────────┘
                    │ Soroban RPC                 │ HTTPS /api/*
                    ▼                             ▼
┌─────────────────────────────────┐  ┌────────────────────────────────────┐
│  Stellar Protocol 30 Network    │  │  VPS Relayer & Watchdog (systemd)  │
│  BellVault Contract (41.3 KB)   │◄─┤  • Gasless Passkey Check-In (0 XLM)│
│  • CAP-87 ml_dsa_44_verify      │  │  • Gasless TTL Sponsorship         │
│  • secp256r1_verify (WebAuthn)  │  │  • 60s Watchdog Phase Poller       │
│  • CAP-46 __check_auth Account  │  │  • Telegram & HTTPS Webhook Alerts │
│  • 2-of-3 Proposal Queue        │  │  • Auto-TTL Keeper (anti-archival) │
│  • AI Agent x402 / MPP Policy   │  └────────────────────────────────────┘
│  • Multi-Asset SEP-41 (6 tokens)│
│  • Yield Adapter Auto-Unwind    │
│  • SHA-256 Merkle + N-Asset Drip│
└─────────────────────────────────┘
```

## 2. Cryptographic & Domain Binding (`bell-vault-v2`)

Every post-quantum and passkey message binds the exact network and contract instance:

```
message = network_id(32) || vault_strkey(56) || action_u32_be(4) || nonce_u64_be(8) || payload
context = "bell-vault-v2"   (passed as FIPS 204 context to ml_dsa_44_verify)
```

| Action ID | Name | Payload Layout |
| --- | --- | --- |
| `1` | `ACT_WITHDRAW` | `asset_u8 \|\| amount_i128_be \|\| recipient_strkey` |
| `2` | `ACT_SET_ROOT` | `merkle_root(32)` |
| `3` | `ACT_ROTATE_DAILY` | `new_owner_strkey` |
| `4` | `ACT_ROTATE_MLDSA` | solo: `pk(1312)`; multisig: `key_index_u32_be \|\| pk(1312)` |
| `5` | `ACT_ABORT` | empty |
| `6` | `ACT_SET_GUARDIANS` | `threshold_u32_be \|\| timelock_u32_be \|\| count_u32_be \|\| pk_0..pk_{n-1}` |
| `7` | `ACT_SET_PASSKEY` | `secp256r1_uncompressed_pk(65)` (all zeros disables) |
| `8` | `ACT_APPROVE_PROP` | `proposal_id_u64_be \|\| sha256(proposal.payload)(32)` |
| `9` | `ACT_PASSKEY_CHECKIN` | empty (uses `passkey_nonce`) |
| `10` | `ACT_ADD_ASSET` | `token_strkey` |
| `11` | `ACT_SET_AGENT` | `u16_len \|\| agent \|\| limit_i128 \|\| window_u32 \|\| enabled_u8 \|\| u16_count \|\| [u16_len \|\| merchant]*` |
| `12` | `ACT_SET_YIELD_ADAPTER` | `adapter_strkey` (empty clears) |
| `13` | `ACT_YIELD_DEPOSIT` | `asset_u8 \|\| amount_i128_be` |
| `14` | `ACT_YIELD_WITHDRAW` | `asset_u8 \|\| amount_i128_be` |

## 3. Security Invariants & Threat Mitigations

1. **Fixed-Window Spending Epoch (`budget_epoch`)**: `check_in()`, `check_in_passkey()`, and `check_in_webauthn()` restart the liveness clock ONLY — they never reset `spent` or `spent_epoch`.
2. **Institutional M-of-N PQ Queue (`1 PQ sig / TX`)**: Soroban host CPU/budget stays strictly bounded by verifying at most **one** 2,420-byte `ML-DSA-44` signature per transaction across `propose_pq` → `approve_pq` → `execute_pq`, with duplicate-guardian bitmask protection and mandatory `rotation_timelock` on key/quorum changes.
3. **CAP-46 Smart Account (`__check_auth`) Safety**:
   - Rejects any authorization outside `PHASE_ACTIVE` (`AuthError::VaultNotActive`).
   - Strictly forbids self-reentrant calls to the vault contract (`AuthError::SelfCallForbidden`) so `__check_auth` can never bypass `bell-vault-v2` nonces, budgets, or quorum rules.
   - Supports `VaultAuthSig::Mldsa`, `VaultAuthSig::PasskeyRaw`, and `VaultAuthSig::PasskeyWebAuthn` (low-S normalized P-256 + `UP` flag + `webauthn.get` + base64url challenge match).
4. **AI Agent x402 / MPP Containment**: Every agent operates inside an isolated persistent `AgentPolicy` with its own `budget_epoch`, optional strict merchant whitelist (`allowed_recipients`), and a 1-TX daily-owner kill-switch (`revoke_agent`).
5. **Durable Multi-Asset Inheritance**: Heirs (`DataKey::Heir`, `DataKey::HeirExtra`), proposals (`DataKey::Proposal`), and agent policies (`DataKey::Agent`) reside in `persistent()` storage with automatic TTL extension (`30 → 120` days), backed by the VPS Auto-TTL Keeper. First claim snapshots ALL registered SEP-41 balances (`asset 1..=6`), and `yield_recall` allows permissionless unwinding during `PHASE_CLAIMABLE` before snapshot.
6. **Zero-Trust Gasless Relayer**: The VPS Fee-Sponsor Relayer simulates every `check_in_webauthn`, `check_in_passkey`, and `extend` call against Soroban RPC *before* signing with the sponsor account, enforces per-IP rate limits, serializes sponsor sequence numbers, and blocks SSRF on custom Watchdog webhooks.

## 4. Verification & Testing Matrix

- **`bell_math` (11 unit & fuzz tests)**: 12,000+ deterministic randomized property checks verifying zero-dust remainder conservation in `drip_pay`, strict epoch monotonicity in `budget_epoch`, and total phase ordering.
- **`bell_vault` (24 integration tests)**: Full Soroban Protocol 30 host verification of ML-DSA-44, 2-of-3 queue, timelocks, P-256 raw & W3C WebAuthn, multi-asset 3-token drip, AI Agent whitelist & kill-switch, cross-contract `MockYieldPool` auto-unwind, and CAP-46 `try_invoke_contract_check_auth`.
- **SEP-55 Build Provenance**: GitHub Actions `.github/workflows/release.yml` builds deterministically for `wasm32v1-none` and attests the exact Wasm SHA-256 hash on tagged releases.
- **Pre-Mainnet Checklist**: External third-party security audit + Protocol 30 Mainnet activation + hardware HSM for production fee sponsor.
