# Bell Vault

A Stellar testnet vault for **Protocol 30**. The owner checks in with an Ed25519 account and spends inside a fixed-window budget (`check_in` does **not** reopen the budget). High-value actions need one **ML-DSA-44** signature bound to the network id and vault address, verified by the Soroban host (`ml_dsa_44_verify`, CAP-87). Heirs are committed as a SHA-256 Merkle root and, after a missed check-in and a veto window, withdraw a linear drip of **both** configured vault token balances.

Demo clocks, stored on the contract: **12** ledgers of check-in, **12** of veto, **24** of drip, **12** of spending budget window. About one minute, one minute, two minutes, and one minute on testnet. The same fields accept longer periods.

## Judge

Local proof, no Docker, no Stellar CLI, no API key:

```bash
npm run judge
```

That runs the JavaScript vectors (`scripts/codec.mjs`), `cargo test -p bell_math` (**8/8**), and `cargo test -p bell_vault` (**20/20**, including 2-of-3 `ML-DSA-44` multisig proposal queue, timelocked `rotate_mldsa`, raw P-256 `check_in_passkey`, and full W3C WebAuthn `check_in_webauthn`).

Testnet sequence, after [Stellar CLI 30.0.1](https://github.com/stellar/stellar-cli/releases/tag/v30.0.1) is installed and `wasm32v1-none` is added:

```bash
npm install
npm run judge:net
```

The script Friendbots four throwaway accounts (sponsor, issuer, and two heirs), opens trustlines, mints a 7-decimal asset named `BELL`, deposits both `BELL` (`100`) and `XLM` (`20`), verifies `check_in` does not reopen the spending budget, runs `withdraw_pq` and `set_heir_root` with `ML-DSA-44` (`bell-vault-v2`), waits past the veto window, claims the Merkle leaf, and drips both tokens. It does not use an OpenZeppelin relayer key. The Circle testnet USDC SAC is `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`; pass that address to `init` only when the depositor already holds it.

## Live Testnet Deployment (v0.3.0 · 2026-12-25)

- **Contract ID**: [`CC3PU6AV32I3OAB4IAVZHUK6QR2ZOISQ5CP3ZB4OS5PLSBJZKE3GQHAH`](https://stellar.expert/explorer/testnet/contract/CC3PU6AV32I3OAB4IAVZHUK6QR2ZOISQ5CP3ZB4OS5PLSBJZKE3GQHAH)
- **Wasm Hash**: `d00d05380dc1e379abd42e4cf3ddca7379042f2c009a824773a80d9c7b297b7f` (`25,648` bytes optimized, `23` exported functions)
- **Interactive Web App**: https://bell.astroteam.site *(1-click Testnet Vault deploy, browser `@noble/post-quantum` ML-DSA-44 signing, real W3C WebAuthn FaceID/TouchID/Windows Hello Passkey check-in + Software P-256 fallback, zero external CDN)*
- **Final Snapshot**: `81.0 BELL` (`810000000`) + `20.0 XLM` (`200000000`), `claimed_bps = 6000`
- **Full JSON**: [`deployments.json`](./deployments.json)

## P2 & Browser Interactive Upgrades (v0.3.0)

- **Real Browser ML-DSA-44 Signing (`@noble/post-quantum`)**: Locally bundled `web/vendor/pq-bundle.js` (`29.7 KB`) generates FIPS 204 `ML-DSA-44` keypairs and 2,420-byte signatures verified natively by Stellar Protocol 30 (`ml_dsa_44_verify`) directly from the browser.
- **Full W3C WebAuthn Passkey (`check_in_webauthn`) + Raw P-256 (`check_in_passkey`)**: On-chain verification of `authenticatorData || SHA-256(clientDataJSON)` with base64url challenge binding via host `secp256r1_verify`.
- **Institutional M-of-N `ML-DSA-44` Multisig (Proposal Queue)**: Upgrade from solo (`1-of-1`) to up to `5` guardians (`set_guardians`). Once `threshold >= 2`, direct single-sig calls revert and actions flow through `propose_pq` → `approve_pq` → `execute_pq` (verifying at most **1 `ML-DSA-44` signature per TX**).
- **Timelocked Governance Rotation**: `rotate_mldsa` and `set_guardians` proposals cannot execute until `ledger >= created + rotation_timelock`.

| Step | Transaction Hash (Stellar Expert) |
| --- | --- |
| `create_bell_sac` | [`998d69016c71…74ea209`](https://stellar.expert/explorer/testnet/tx/998d69016c71becce867b415f48fbd5a3ef4ec1ddecdb19ba7d81db2474ea209) |
| `upload_wasm` | [`095dbaafd565…63622c0b`](https://stellar.expert/explorer/testnet/tx/095dbaafd5657518de48d033ab78529e52f6aeacc7b0c91deeae932963622c0b) |
| `deploy_vault` | [`6581223d2d7d…1dab2c4c`](https://stellar.expert/explorer/testnet/tx/6581223d2d7dd9fe2a5025a562a15f46cfeee45f15cdba38e480cf541dab2c4c) |
| `init` | [`7da043db1767…e67d0973b`](https://stellar.expert/explorer/testnet/tx/7da043db1767ff3566fd488f4b94157d67900e5b3d8ac7c0dc295f9e67d0973b) |
| `deposit_bell` | [`eb5eeab7c843…3fea793ce`](https://stellar.expert/explorer/testnet/tx/eb5eeab7c843038f6c5f7ff09c428b04a966bae30c3c2c2f9d1b0a63fea793ce) |
| `deposit_xlm` | [`a121a8e68e2d…68b445cdc`](https://stellar.expert/explorer/testnet/tx/a121a8e68e2d50384854ec82ba63c4f580d5f1a3598c2fbf5ee679d68b445cdc) |
| `withdraw_daily` | [`e8cffe07dda9…31e57f41`](https://stellar.expert/explorer/testnet/tx/e8cffe07dda9ac508f50200bdd1f7e297c46d579f49579c89b9ab4fb31e57f41) |
| `check_in` | [`58c139f91adc…69dcf11ad`](https://stellar.expert/explorer/testnet/tx/58c139f91adce7ef006d5c5b47794d76489b20363900498c0b6b54e69dcf11ad) |
| `withdraw_pq_mldsa44` | [`6fed50814afe…2d91bf42`](https://stellar.expert/explorer/testnet/tx/6fed50814afe3f8ff3dbbfd23abe1134a34922a93f9a3501e87dd48b2d91bf42) |
| `set_heir_root_mldsa44` | [`7566563f0ae2…c138e3c030`](https://stellar.expert/explorer/testnet/tx/7566563f0ae21f8c82815e388c04eb04a21d94333ff5ef891c61e4c138e3c030) |
| `claim_heir` | [`44ae0c6e22be…54de3f28`](https://stellar.expert/explorer/testnet/tx/44ae0c6e22beac5362bf77e57647583698a9a27e47c51b7eabc3a9ad54de3f28) |
| `withdraw_drip_dual` | [`d78d82c6744a…7810f2499`](https://stellar.expert/explorer/testnet/tx/d78d82c6744ae8027779ce21c5ed7352aef90ea874044130d6780e47810f2499) |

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
