# Bell Vault

A Stellar testnet vault for **Protocol 30**. The owner checks in with an Ed25519 account and spends inside a fixed-window budget (`check_in` does **not** reopen the budget). High-value actions need one **ML-DSA-44** signature bound to the network id and vault address, verified by the Soroban host (`ml_dsa_44_verify`, CAP-87). Heirs are committed as a SHA-256 Merkle root and, after a missed check-in and a veto window, withdraw a linear drip of **both** configured vault token balances.

Demo clocks, stored on the contract: **12** ledgers of check-in, **12** of veto, **24** of drip, **12** of spending budget window. About one minute, one minute, two minutes, and one minute on testnet. The same fields accept longer periods.

## Judge

Local proof, no Docker, no Stellar CLI, no API key:

```bash
npm run judge
```

That runs the JavaScript vectors (`scripts/codec.mjs`), `cargo test -p bell_math` (**8/8**), and `cargo test -p bell_vault` (**19/19**, including 2-of-3 `ML-DSA-44` multisig proposal queue, timelocked `rotate_mldsa`, and gasless `secp256r1` passkey check-in).

Testnet sequence, after [Stellar CLI 30.0.1](https://github.com/stellar/stellar-cli/releases/tag/v30.0.1) is installed and `wasm32v1-none` is added:

```bash
npm install
npm run judge:net
```

The script Friendbots four throwaway accounts (sponsor, issuer, and two heirs), opens trustlines, mints a 7-decimal asset named `BELL`, deposits both `BELL` (`100`) and `XLM` (`20`), verifies `check_in` does not reopen the spending budget, runs `withdraw_pq` and `set_heir_root` with `ML-DSA-44` (`bell-vault-v2`), waits past the veto window, claims the Merkle leaf, and drips both tokens. It does not use an OpenZeppelin relayer key. The Circle testnet USDC SAC is `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`; pass that address to `init` only when the depositor already holds it.

## Live Testnet Deployment (v0.2.0 · 2026-12-25)

- **Contract ID**: [`CCX5RXT6ZOFNZX4I2QWWOQNVZIE7PI6KJYBXFPOXNAJLWO6FV4C4OTM6`](https://stellar.expert/explorer/testnet/contract/CCX5RXT6ZOFNZX4I2QWWOQNVZIE7PI6KJYBXFPOXNAJLWO6FV4C4OTM6)
- **Wasm Hash**: `632359c44a6f7325d307880bc7d2faa80c6073a517c00ed75f493192db27d8e3` (`24,101` bytes optimized, `22` exported functions)
- **Live Console**: https://bell.astroteam.site
- **Final Snapshot**: `81.0 BELL` (`810000000`) + `20.0 XLM` (`200000000`), `claimed_bps = 6000`
- **Full JSON**: [`deployments.json`](./deployments.json)

## P2 Upgrades (v0.2.0)

- **Institutional M-of-N `ML-DSA-44` Multisig (Proposal Queue)**: Upgrade from solo (`1-of-1`) to up to `5` guardians (`set_guardians`). Once `threshold >= 2`, direct single-sig calls revert and actions flow through `propose_pq` → `approve_pq` → `execute_pq` (verifying at most **1 `ML-DSA-44` signature per TX**).
- **Timelocked Governance Rotation**: `rotate_mldsa` and `set_guardians` proposals cannot execute until `ledger >= created + rotation_timelock`.
- **Gasless Passkey Check-In (`secp256r1_verify`)**: `set_passkey` registers a 65-byte uncompressed P-256 key; `check_in_passkey(sig)` restarts the liveness clock with no `require_auth()` (sponsorable) and increments `passkey_nonce`, without reopening the fixed spending budget.

| Step | Transaction Hash (Stellar Expert) |
| --- | --- |
| `create_bell_sac` | [`055568016e7b…555b42a2`](https://stellar.expert/explorer/testnet/tx/055568016e7bae5ad57fd117292f7461180155c29cda51bb4adc0f8d555b42a2) |
| `upload_wasm` | [`61ddb76d05c8…1d1f8f42`](https://stellar.expert/explorer/testnet/tx/61ddb76d05c87881313e523e9fbe621ff550ea03017de29a4e61b5f41d1f8f42) |
| `deploy_vault` | [`c80ca568838f…0d60367d`](https://stellar.expert/explorer/testnet/tx/c80ca568838fab43a5687caf10f7633ba9daef354801d112f2a375700d60367d) |
| `init` | [`87548c124f71…b36758a5`](https://stellar.expert/explorer/testnet/tx/87548c124f719bd182a91715b91fed8bf8fd7ddd2ac77cb40f052f59b36758a5) |
| `deposit_bell` | [`b1d2d77e49fa…2a7fa4382`](https://stellar.expert/explorer/testnet/tx/b1d2d77e49fa328a8c3879ca24f15c3d5a928d69d28bdfaca4976fc2a7fa4382) |
| `deposit_xlm` | [`ba60156c29b4…2ca7ed730`](https://stellar.expert/explorer/testnet/tx/ba60156c29b456bd0555de918031e3b3085ce931d3bd98350de89492ca7ed730) |
| `withdraw_daily` | [`686b53a3f467…35e6222a`](https://stellar.expert/explorer/testnet/tx/686b53a3f4676e5165734c83c9a536dfe51be1e6924f50e1910674fa35e6222a) |
| `check_in` | [`a770535e878d…b7312eb`](https://stellar.expert/explorer/testnet/tx/a770535e878dcace46e9d4af59784ce2669a3ba75c8643a14b8132cf2b7312eb) |
| `withdraw_pq_mldsa44` | [`7374572880fe…63251a3a`](https://stellar.expert/explorer/testnet/tx/7374572880fe2dc698e887c2aaa388382c442933de7dd184ef41bfdf63251a3a) |
| `set_heir_root_mldsa44` | [`1a45a747170a…56bfd675`](https://stellar.expert/explorer/testnet/tx/1a45a747170a9d05a129b2dd7102ec620f307059670aa8d80fbb1bae56bfd675) |
| `claim_heir` | [`3b602bf6aeed…b1af26e5`](https://stellar.expert/explorer/testnet/tx/3b602bf6aeed892770a19efa503a7f3f8884dc114b6c08218a077688b1af26e5) |
| `withdraw_drip_dual` | [`4e2fb601b526…2bbc008ca`](https://stellar.expert/explorer/testnet/tx/4e2fb601b526af7682ddc201c62028529cf66ce0947dea7a430af1d2bbc008ca) |

## Web Console

Open `web/index.html` (serves cleanly via any static server, e.g. `npx serve web`). Uses the **locally bundled** `web/vendor/stellar-sdk.min.js` (no external CDN dependency). Shows:
- Live `status` fields (phase, ledger, check-in countdown, fixed-window budget, both token balances, dual-asset snapshot, nonce/generation, claimed bps, heir root, owner)
- Persistent `heir(address)` lookup
- Browser-side SHA-256 **Merkle Heir Tree Builder & Validator** (warns if shares exceed or fall short of `10,000` bps)
- Clickable Stellar Expert transaction links from `deployments.json`

## Actions

| Call | Who signs | Effect |
| --- | --- | --- |
| `deposit` | Depositor | Pulls primary (`asset = 1`) or secondary XLM (`asset = 2`) into the vault |
| `check_in` | Daily owner | Allowed in Active and Veto. Restarts the liveness clock; **does not reset the budget** |
| `withdraw` | Daily owner | Active only, inside the current fixed-window budget (`budget_ledgers`) |
| `withdraw_pq` | ML-DSA-44 | Active only. Any positive amount. Does not spend the daily budget |
| `set_heir_root` | ML-DSA-44 | Active or Veto. Replaces the 32-byte root |
| `rotate_daily` / `rotate_mldsa` | ML-DSA-44 | Active or Veto |
| `abort` | ML-DSA-44 | Any phase. Bumps generation, restarts the clock, stops unpaid drip |
| `claim` | Heir account | Claimable or Streaming. Reveals one leaf and snapshots **both** vault token balances |
| `withdraw_drip` | Heir account | Pays vested amounts of **both** tokens |
| `extend` / `extend_heir` | Permissionless | Extends instance or persistent heir record TTL |

## ML-DSA-44 Message Format (`bell-vault-v2`)

Signed bytes: `network_id(32) || vault_strkey(56) || action_u32_be || nonce_u64_be || payload`.  
Context (passed separately to `ml_dsa_44_verify`): `bell-vault-v2`.  
Binding `network_id` and `vault_strkey` prevents cross-network and cross-vault signature replay when one ML-DSA key guards multiple vaults. Nonce increments only after host verification succeeds.

Actions: withdraw `1`, set root `2`, rotate daily `3`, rotate ML-DSA `4`, abort `5`.  
Withdraw payload: `asset_u8 || amount_i128_be || recipient strkey`. Root payload: 32 raw bytes. Abort payload: empty.  
Merkle leaf: `bell-heir-v1 || strkey || share_bps_u32_be`. Parent: `bell-node-v1 || left || right`. Bit `i` of `sides` means the running node is the right child.

## Honesty & Limits

- CAP-87 does not change transaction envelopes. The network still requires an Ed25519 source account to pay fees.
- The heir root is a SHA-256 hash commitment, not a zero-knowledge proof. The contract refuses claims pushing `claimed_bps` over `10000`; unclaimed basis points stay in the vault.
- The drip pays the vault’s own snapshotted balances (`BELL` + `XLM` on testnet). Later deposits are not added to that snapshot. This is not interest and not a Treasury bill.
- Passkey (`Secp256r1` WebAuthn) is not on the judge path yet.
- ML-DSA-65 and ML-DSA-87 are not used. Each transaction verifies at most one ML-DSA-44 signature.
- `soroban-sdk 30.0.0` is the Protocol 30 SDK. This contract is **not audited** — Testnet only.
- SEP-55: `.github/workflows/release.yml` builds with `source_repo` and attests the wasm on a tagged push (`v*`). `gh attestation verify` validates provenance; it does not prove the source is safe.

## Layout

```
contracts/bell_vault   Soroban contract, soroban-sdk 30.0.0
crates/bell_math       Fixed budget windows, drip math, Merkle hashes
crates/bell_sign       Dev ML-DSA-44 signer (fips204) used by judge:net
scripts/codec.mjs      JS codec matching bell_math and bell-vault-v2
scripts/judge.mjs      Local judge (no Docker, no CLI, no API key)
scripts/judge-net.mjs  Testnet end-to-end deployment & verification
web/                   Interactive console (locally bundled SDK)
```
