# Bell Vault

Stellar Protocol 30 hackathon vault. Deadline 2026-12-29 20:00 UTC. Feature freeze 2026-12-29 09:00 UTC.

The shipped cut is one Soroban vault: Ed25519 check-in, one ML-DSA-44 host verify for high-value actions, a SHA-256 Merkle heir root, and a linear drip of the vault’s own token. Do not describe the root as a zero-knowledge proof. Do not integrate a Treasury bill, Blend, or DeFindex. Do not put an OpenZeppelin relayer key on `npm run judge`. Do not deploy mainnet.

Contract and math changes belong in `contracts/bell_vault` and `crates/bell_math`. The page belongs in `web/`. Wasm is produced with `stellar contract build` on stellar-cli 30.x, target `wasm32v1-none`.
