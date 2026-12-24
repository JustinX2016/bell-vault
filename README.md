# Bell Vault

A Stellar testnet vault for **Protocol 30**. The owner checks in with an Ed25519 account and spends inside a fixed-window budget (`check_in` does **not** reopen the budget). High-value actions need one **ML-DSA-44** signature bound to the network id and vault address, verified by the Soroban host (`ml_dsa_44_verify`, CAP-87). Heirs are committed as a SHA-256 Merkle root and, after a missed check-in and a veto window, withdraw a linear drip of **both** configured vault token balances.

Demo clocks, stored on the contract: **12** ledgers of check-in, **12** of veto, **24** of drip, **12** of spending budget window. About one minute, one minute, two minutes, and one minute on testnet. The same fields accept longer periods.

## Judge

Local proof, no Docker, no Stellar CLI, no API key:

```bash
npm run judge
```

That runs the JavaScript vectors (`scripts/codec.mjs`), `cargo test -p bell_math` (**8/8**), and `cargo test -p bell_vault` (**16/16**). The contract tests drive a local ledger: deposit, check-in, fixed-window budget non-reset, ML-DSA-44 withdraw, nonce replay, wrong context, cross-vault replay, cross-network replay, veto, Merkle claim, dual-token remainder drip, secondary-only vault, persistent heir TTLs, and abort.

Testnet sequence, after [Stellar CLI 30.0.1](https://github.com/stellar/stellar-cli/releases/tag/v30.0.1) is installed and `wasm32v1-none` is added:

```bash
npm install
npm run judge:net
```

The script Friendbots four throwaway accounts (sponsor, issuer, and two heirs), opens trustlines, mints a 7-decimal asset named `BELL`, deposits both `BELL` (`100`) and `XLM` (`20`), verifies `check_in` does not reopen the spending budget, runs `withdraw_pq` and `set_heir_root` with `ML-DSA-44` (`bell-vault-v2`), waits past the veto window, claims the Merkle leaf, and drips both tokens. It does not use an OpenZeppelin relayer key. The Circle testnet USDC SAC is `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`; pass that address to `init` only when the depositor already holds it.

## Live Testnet Deployment (2026-12-24)

- **Contract ID**: [`CDRJKHQ64XKS2G5SIEKXCRSVINCKCDUBB2ADGCSTHD4LF53J4S3GUZLS`](https://stellar.expert/explorer/testnet/contract/CDRJKHQ64XKS2G5SIEKXCRSVINCKCDUBB2ADGCSTHD4LF53J4S3GUZLS)
- **Wasm Hash**: `b4a704277a9f40a085cfdeb36714023ab86a4ee55f512b4ee8d4575a9e926336` (`16,322` bytes optimized)
- **Final Snapshot**: `81.0 BELL` (`810000000`) + `20.0 XLM` (`200000000`), `claimed_bps = 6000`
- **Full JSON**: [`deployments.json`](./deployments.json)

| Step | Transaction Hash (Stellar Expert) |
| --- | --- |
| `create_bell_sac` | [`867830473513…e6378540`](https://stellar.expert/explorer/testnet/tx/867830473513935f653428c23d8660a40d1580d0afe4d189541b7ca3e6378540) |
| `trust_sponsor_bell` | [`017644ef700d…4f85c2d`](https://stellar.expert/explorer/testnet/tx/017644ef700db496bce5cf61e16cbefa6893598ae799e759868335dce4f85c2d) |
| `trust_heir_bell` | [`982fea202e6e…e2e2f772`](https://stellar.expert/explorer/testnet/tx/982fea202e6e2ec07b28e63c6acb726712fc9565298002e489412271e2e2f772) |
| `mint_bell` | [`2c6305457310…8d49456`](https://stellar.expert/explorer/testnet/tx/2c630545731068a3321a1389ebc1e1a15c4244441260e0c7a0183fb078d49456) |
| `upload_wasm` | [`d7fe5a25149f…6797442`](https://stellar.expert/explorer/testnet/tx/d7fe5a25149fe6bd32dd602beaac83852d75639b2917f43aa2490c8b26797442) |
| `deploy_vault` | [`5f85576524fa…6783a15`](https://stellar.expert/explorer/testnet/tx/5f85576524fac4bdc1ccb8730ba5520cc5d2e0e4a4f563767909ee3ec6783a15) |
| `init` | [`76c3c4bcb0af…d6ec9dc3`](https://stellar.expert/explorer/testnet/tx/76c3c4bcb0af906a2384fdc63d1685583e7f1917b008412be85d8fdfd6ec9dc3) |
| `deposit_bell` | [`7f93d64b7093…0305dad`](https://stellar.expert/explorer/testnet/tx/7f93d64b709384c1c426d5888548853573796d1bb582f00d87960d5ad0305dad) |
| `deposit_xlm` | [`0a6da6aab2d2…8be22cf4`](https://stellar.expert/explorer/testnet/tx/0a6da6aab2d2a67dc40eb76d317b679fa5cb04b5e687fe44ea5c6c8c8be22cf4) |
| `withdraw_daily` | [`e3735b03f635…1e3a0cce`](https://stellar.expert/explorer/testnet/tx/e3735b03f635699a5c82436cc69b523d28b252265eae41fc189cafb61e3a0cce) |
| `check_in` | [`3824fcd457b5…425362b`](https://stellar.expert/explorer/testnet/tx/3824fcd457b5141303517785a604e3d73b0c5d41b1a038e790732419e425362b) |
| `withdraw_pq_mldsa44` | [`0a42e53df82c…956e0c9`](https://stellar.expert/explorer/testnet/tx/0a42e53df82c82bb9f60a6d46ef53742de79613b91ec989138086de8a956e0c9) |
| `set_heir_root_mldsa44` | [`f8c804a0a121…0e09056`](https://stellar.expert/explorer/testnet/tx/f8c804a0a121af055455f3dc36cf4b721f0c3f6f2665e00a54b20cbf50e09056) |
| `claim_heir` | [`209d3f74865b…834967e`](https://stellar.expert/explorer/testnet/tx/209d3f74865b749101cc3fce9003f8178dac3e4401761c2de9aae25bf834967e) |
| `withdraw_drip_dual` | [`1e5a93e4ec58…6acd16d6`](https://stellar.expert/explorer/testnet/tx/1e5a93e4ec58575f5da6d4420399042f8ed9a7397100d9201fe0c5286acd16d6) |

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
