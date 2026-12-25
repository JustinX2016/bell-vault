import { ml_dsa44 } from "./vendor/pq-bundle.js";
import { CONFIG } from "./config.js";

const EXPERT_BASE = "https://stellar.expert/explorer/testnet";
const CONTEXT_BYTES = new TextEncoder().encode("bell-vault-v2");
const enc = new TextEncoder();

const ACT_WITHDRAW = 1;
const ACT_SET_ROOT = 2;
const ACT_SET_PASSKEY = 7;
const ACT_PASSKEY_CHECKIN = 9;
const ASSET_XLM = 2;

// secp256r1 curve order n and n/2 for low-S ECDSA normalization (required by Soroban host)
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;

const state = {
  ownerKp: null,      // Stellar Keypair (Ed25519 daily key + fee sponsor)
  mldsaPk: null,      // Uint8Array(1312)
  mldsaSk: null,      // Uint8Array(2560)
  vaultId: null,      // C... contract id
  webauthnCredId: null,
  webauthnPk65: null,
  softP256KeyPair: null,
  softP256Pk65: null,
  busy: false,
};

function getSdk() {
  const sdk = globalThis.StellarSdk;
  if (!sdk?.rpc?.Server) throw new Error("Local Stellar SDK bundle missing.");
  return sdk;
}

function concatBytes(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

function u32be(v) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, false);
  return b;
}

function u64be(v) {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v), false);
  return b;
}

function i128be(v) {
  let n = BigInt(v);
  if (n < 0n || n >= 1n << 127n) throw new Error("i128 range");
  const out = new Uint8Array(16);
  for (let i = 15; i >= 0; i -= 1) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  const clean = hex.trim().replace(/^0x/i, "");
  if (clean.length % 2 !== 0) throw new Error("Invalid hex length");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBigInt(bytes) {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}

function bigIntToBytes32(val) {
  let v = val;
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function normalizeLowS(sig64) {
  if (sig64.length !== 64) throw new Error(`Expected 64-byte signature, got ${sig64.length}`);
  const r = sig64.slice(0, 32);
  let s = bytesToBigInt(sig64.slice(32, 64));
  if (s > P256_HALF_N) s = P256_N - s;
  return concatBytes([r, bigIntToBytes32(s)]);
}

/** Convert ASN.1 DER ECDSA signature (from WebAuthn) into compact 64-byte low-S (r || s). */
function derToCompactLowS(der) {
  const b = new Uint8Array(der);
  if (b[0] !== 0x30) throw new Error("Invalid DER signature header");
  let offset = 2;
  if (b[1] & 0x80) offset += b[1] & 0x7f;
  if (b[offset] !== 0x02) throw new Error("Invalid DER r tag");
  const rLen = b[offset + 1];
  const rRaw = b.slice(offset + 2, offset + 2 + rLen);
  offset = offset + 2 + rLen;
  if (b[offset] !== 0x02) throw new Error("Invalid DER s tag");
  const sLen = b[offset + 1];
  const sRaw = b.slice(offset + 2, offset + 2 + sLen);

  const r = bigIntToBytes32(bytesToBigInt(rRaw));
  let s = bytesToBigInt(sRaw);
  if (s > P256_HALF_N) s = P256_N - s;
  return concatBytes([r, bigIntToBytes32(s)]);
}

async function pqMessage(vaultId, action, nonce, payload) {
  const networkId = await sha256(enc.encode(CONFIG.networkPassphrase));
  return concatBytes([
    networkId,
    enc.encode(vaultId),
    u32be(action),
    u64be(nonce),
    payload,
  ]);
}

function withdrawPayload(asset, amount, toStrkey) {
  return concatBytes([new Uint8Array([asset]), i128be(amount), enc.encode(toStrkey)]);
}

function scAddress(addr) {
  return getSdk().Address.fromString(addr).toScVal();
}
function scBytes(bytes) {
  return getSdk().xdr.ScVal.scvBytes(new Uint8Array(bytes));
}
function scU32(val) {
  return getSdk().xdr.ScVal.scvU32(val);
}
function scI128(val) {
  const sdk = getSdk();
  const n = BigInt(val);
  return sdk.xdr.ScVal.scvI128(
    new sdk.xdr.Int128Parts({
      hi: sdk.xdr.Int64.fromString((n >> 64n).toString()),
      lo: sdk.xdr.Uint64.fromString((n & ((1n << 64n) - 1n)).toString()),
    }),
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function submitSoroban(sourceKp, operations, logFn, label) {
  const sdk = getSdk();
  const server = new sdk.rpc.Server(CONFIG.rpc);
  const account = await server.getAccount(sourceKp.publicKey());
  const tx = new sdk.TransactionBuilder(account, {
    fee: "20000000",
    networkPassphrase: CONFIG.networkPassphrase,
  });
  for (const op of operations) tx.addOperation(op);
  const built = tx.setTimeout(180).build();
  const sim = await server.simulateTransaction(built);
  if (sdk.rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error || "Simulation reverted on-chain");
  }
  const prepared = sdk.rpc.assembleTransaction(built, sim).build();
  prepared.sign(sourceKp);
  let sent = await server.sendTransaction(prepared);
  for (let i = 0; i < 4 && sent.status === "TRY_AGAIN_LATER"; i += 1) {
    await sleep(1200);
    sent = await server.sendTransaction(prepared);
  }
  if (sent.status === "ERROR" || sent.status === "DUPLICATE") {
    throw new Error(`Send error: ${sent.status}`);
  }
  for (let i = 0; i < 40; i += 1) {
    await sleep(1500);
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") {
      logFn(`✓ ${label}`, sent.hash);
      return got;
    }
    if (got.status === "FAILED") {
      throw new Error(`Transaction failed on-chain (${sent.hash})`);
    }
  }
  throw new Error(`Confirmation timeout (${sent.hash})`);
}

async function readVaultStatus(vaultId) {
  const sdk = getSdk();
  const server = new sdk.rpc.Server(CONFIG.rpc);
  const account = new sdk.Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const tx = new sdk.TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(new sdk.Contract(vaultId).call("status"))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sdk.rpc.Api.isSimulationError(sim)) throw new Error("Could not read vault status");
  return sdk.scValToNative(sim.result.retval);
}

export function initStudio({ onVaultReady, getComputedRoot, toast }) {
  const el = (id) => document.getElementById(id);
  const logEl = el("studio-log");
  if (!logEl) return;

  function log(text, txHash = null, isErr = false) {
    const li = document.createElement("li");
    li.className = isErr ? "log-err" : txHash ? "log-ok" : "log-info";
    const span = document.createElement("span");
    span.textContent = text;
    li.appendChild(span);
    if (txHash) {
      const a = document.createElement("a");
      a.href = `${EXPERT_BASE}/tx/${encodeURIComponent(txHash)}`;
      a.target = "_blank";
      a.rel = "noreferrer";
      a.textContent = `${txHash.slice(0, 10)}…${txHash.slice(-6)} ↗`;
      li.appendChild(a);
    }
    logEl.prepend(li);
  }

  function updateButtons() {
    const hasVault = Boolean(state.vaultId && state.ownerKp && state.mldsaSk);
    const hasWebAuthn = Boolean(state.webauthnCredId);
    const hasSoftP256 = Boolean(state.softP256KeyPair);
    const dis = (id, off) => { const b = el(id); if (b) b.disabled = state.busy || off; };

    dis("st-launch", false);
    dis("st-daily-wd", !hasVault);
    dis("st-checkin", !hasVault);
    dis("st-pq-wd", !hasVault);
    dis("st-set-root", !hasVault);
    dis("st-reg-webauthn", !hasVault);
    dis("st-ci-webauthn", !hasVault || !hasWebAuthn);
    dis("st-reg-softp256", !hasVault);
    dis("st-ci-softp256", !hasVault || !hasSoftP256);

    if (el("st-vault-id")) el("st-vault-id").textContent = state.vaultId || "Not launched yet";
    if (el("st-owner-id")) el("st-owner-id").textContent = state.ownerKp ? `${state.ownerKp.publicKey().slice(0, 10)}…${state.ownerKp.publicKey().slice(-6)}` : "—";
    if (el("st-pq-pk")) el("st-pq-pk").textContent = state.mldsaPk ? `${bytesToHex(state.mldsaPk).slice(0, 18)}… (1,312 B)` : "—";
    if (el("st-pk-status")) {
      el("st-pk-status").textContent = hasWebAuthn
        ? "WebAuthn Hardware Passkey Active"
        : hasSoftP256
          ? "Software P-256 Passkey Active"
          : "Not Registered";
    }
  }

  async function guard(fn) {
    if (state.busy) return;
    state.busy = true;
    updateButtons();
    try {
      await fn();
      if (state.vaultId && onVaultReady) await onVaultReady(state.vaultId);
    } catch (err) {
      log(`✗ ${err instanceof Error ? err.message : String(err)}`, null, true);
    } finally {
      state.busy = false;
      updateButtons();
    }
  }

  // 1. Launch personal live Testnet Vault using attested on-chain wasmHash
  el("st-launch").addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    if (!CONFIG.wasmHash) throw new Error("Missing wasmHash in web/config.js");

    log("1/4 Generating Ed25519 owner + FIPS 204 ML-DSA-44 cold keypair in browser…");
    const owner = sdk.Keypair.random();
    const { publicKey, secretKey } = ml_dsa44.keygen();
    state.ownerKp = owner;
    state.mldsaPk = publicKey;
    state.mldsaSk = secretKey;
    state.webauthnCredId = null;
    state.webauthnPk65 = null;
    state.softP256KeyPair = null;
    state.softP256Pk65 = null;

    log(`2/4 Funding ${owner.publicKey().slice(0, 10)}… via Friendbot…`);
    const fb = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(owner.publicKey())}`);
    if (!fb.ok) throw new Error(`Friendbot error ${fb.status}`);
    const server = new sdk.rpc.Server(CONFIG.rpc);
    for (let i = 0; i < 15; i += 1) {
      try { await server.getAccount(owner.publicKey()); break; } catch { await sleep(1000); }
    }

    log("3/4 Deploying Bell Vault contract from uploaded v0.3.0 Wasm hash…");
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const wasmHashBytes = hexToBytes(CONFIG.wasmHash);
    const created = await submitSoroban(
      owner,
      [
        sdk.Operation.createCustomContract({
          address: new sdk.Address(owner.publicKey()),
          wasmHash: wasmHashBytes,
          salt,
        }),
      ],
      log,
      "Deploy personal Bell Vault",
    );
    const retval = created.returnValue ?? created.result?.retval;
    const rawId = sdk.scValToNative(retval);
    const vaultId = typeof rawId === "string" ? rawId : sdk.Address.fromScVal(retval).toString();
    state.vaultId = vaultId;

    log("4/4 Calling init() & depositing 20 XLM into your live vault…");
    const vault = new sdk.Contract(vaultId);
    const xlmSac = CONFIG.nativeSac || sdk.Asset.native().contractId(CONFIG.networkPassphrase);
    const usdcSac = CONFIG.circleUsdcSac || "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
    await submitSoroban(
      owner,
      [
        vault.call(
          "init",
          scAddress(owner.publicKey()),
          scBytes(publicKey),
          scAddress(usdcSac),
          scAddress(xlmSac),
          scI128(5_0000000n), // 5 XLM fixed-window budget
          scU32(12),          // budget window: 12 ledgers (~60s)
          scU32(60),          // check-in period: 60 ledgers (~5m)
          scU32(60),          // veto window: 60 ledgers (~5m)
          scU32(120),         // drip window: 120 ledgers (~10m)
        ),
      ],
      log,
      "init(daily=5 XLM, ML-DSA-44 PK)",
    );
    await submitSoroban(
      owner,
      [vault.call("deposit", scAddress(owner.publicKey()), scU32(ASSET_XLM), scI128(20_0000000n))],
      log,
      "deposit(20 XLM)",
    );
    toast?.("Live Testnet Vault ready!");
  }));

  // 2. Daily Withdraw (3 XLM) — tests fixed-window budget!
  el("st-daily-wd").addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    const vault = new sdk.Contract(state.vaultId);
    log("Submitting daily Ed25519 withdraw(3 XLM) inside 5 XLM budget…");
    await submitSoroban(
      state.ownerKp,
      [vault.call("withdraw", scAddress(state.ownerKp.publicKey()), scU32(ASSET_XLM), scI128(3_0000000n))],
      log,
      "withdraw(3 XLM · daily Ed25519)",
    );
  }));

  // 3. Ed25519 Check-In (proves budget does NOT reset!)
  el("st-checkin").addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    const vault = new sdk.Contract(state.vaultId);
    log("Calling check_in() — restarts liveness clock without resetting spent budget…");
    await submitSoroban(state.ownerKp, [vault.call("check_in")], log, "check_in(Ed25519)");
  }));

  // 4. Browser ML-DSA-44 Post-Quantum Withdraw (8 XLM > 5 XLM budget!)
  el("st-pq-wd").addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    const status = await readVaultStatus(state.vaultId);
    const amount = 8_0000000n;
    const payload = withdrawPayload(ASSET_XLM, amount, state.ownerKp.publicKey());
    const msg = await pqMessage(state.vaultId, ACT_WITHDRAW, status.nonce, payload);
    const t0 = performance.now();
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    const ms = Math.round(performance.now() - t0);
    log(`Signed 2,420-byte ML-DSA-44 sig in browser (${ms}ms). Submitting withdraw_pq(8 XLM)…`);
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [
        vault.call(
          "withdraw_pq",
          scAddress(state.ownerKp.publicKey()),
          scU32(ASSET_XLM),
          scI128(amount),
          scBytes(sig),
        ),
      ],
      log,
      "withdraw_pq(8 XLM · ML-DSA-44 host verify!)",
    );
  }));

  // 5. Commit Merkle Heir Root signed by Browser ML-DSA-44
  el("st-set-root").addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    const rootHex = getComputedRoot?.();
    if (!rootHex || rootHex.length !== 64) {
      throw new Error("Compute a valid 32-byte root in the Merkle Builder tab first.");
    }
    const rootBytes = hexToBytes(rootHex);
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_SET_ROOT, status.nonce, rootBytes);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    log("Signed set_heir_root with browser ML-DSA-44. Submitting on-chain…");
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [vault.call("set_heir_root", scBytes(rootBytes), scBytes(sig))],
      log,
      "set_heir_root(ML-DSA-44)",
    );
  }));

  // 6. Register Real Browser WebAuthn Passkey (FaceID / TouchID / Windows Hello)
  el("st-reg-webauthn").addEventListener("click", () => guard(async () => {
    if (!window.PublicKeyCredential || !navigator.credentials?.create) {
      throw new Error("WebAuthn not supported in this browser — use Software P-256 fallback.");
    }
    log("Prompting OS Authenticator (TouchID / FaceID / Windows Hello) for P-256 Passkey…");
    const cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: "Bell Vault", id: location.hostname },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: `owner-${state.vaultId.slice(0, 8)}@bell.astroteam.site`,
          displayName: "Bell Vault Owner",
        },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }], // ES256 (P-256)
        authenticatorSelection: { userVerification: "preferred" },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        timeout: 60000,
      },
    });
    if (!cred?.response?.getPublicKey) {
      throw new Error("Browser did not expose SPKI public key; try Chrome/Edge/Safari or Software P-256.");
    }
    const spki = new Uint8Array(cred.response.getPublicKey());
    const pk65 = spki.slice(spki.length - 65);
    if (pk65.length !== 65 || pk65[0] !== 0x04) {
      throw new Error("Expected 65-byte uncompressed P-256 public key.");
    }

    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_SET_PASSKEY, status.nonce, pk65);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    log("Passkey created! Authorizing set_passkey on-chain via browser ML-DSA-44…");
    const sdk = getSdk();
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [vault.call("set_passkey", scBytes(pk65), scBytes(sig))],
      log,
      "set_passkey(WebAuthn P-256 · authorized by ML-DSA-44)",
    );
    state.webauthnCredId = new Uint8Array(cred.rawId);
    state.webauthnPk65 = pk65;
    state.softP256KeyPair = null;
    toast?.("WebAuthn Passkey registered on-chain!");
  }));

  // 7. Execute Real On-Chain WebAuthn Check-In (check_in_webauthn)
  el("st-ci-webauthn").addEventListener("click", () => guard(async () => {
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_PASSKEY_CHECKIN, status.passkey_nonce, new Uint8Array(0));
    const challenge = await sha256(msg);
    log("Prompting Passkey assertion for on-chain check_in_webauthn…");
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: location.hostname,
        allowCredentials: [{ id: state.webauthnCredId, type: "public-key" }],
        userVerification: "preferred",
        timeout: 60000,
      },
    });
    const authData = new Uint8Array(assertion.response.authenticatorData);
    const clientDataJSON = new Uint8Array(assertion.response.clientDataJSON);
    const sig64 = derToCompactLowS(assertion.response.signature);

    log("Submitting WebAuthn secp256r1 assertion to Stellar Protocol 30…");
    const sdk = getSdk();
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [vault.call("check_in_webauthn", scBytes(authData), scBytes(clientDataJSON), scBytes(sig64))],
      log,
      "check_in_webauthn(Real FaceID/Hello P-256 verified on-chain!)",
    );
  }));

  // 8. Software P-256 Fallback (Web Crypto ECDSA P-256 -> set_passkey -> check_in_passkey)
  el("st-reg-softp256").addEventListener("click", () => guard(async () => {
    log("Generating browser Web Crypto P-256 keypair…");
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pk65 = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    if (pk65.length !== 65 || pk65[0] !== 0x04) throw new Error("Invalid P-256 raw key");

    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_SET_PASSKEY, status.nonce, pk65);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    log("Authorizing set_passkey(Software P-256) via browser ML-DSA-44…");
    const sdk = getSdk();
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [vault.call("set_passkey", scBytes(pk65), scBytes(sig))],
      log,
      "set_passkey(Software P-256 · ML-DSA-44)",
    );
    state.softP256KeyPair = kp;
    state.softP256Pk65 = pk65;
    state.webauthnCredId = null;
    toast?.("Software P-256 key registered!");
  }));

  el("st-ci-softp256").addEventListener("click", () => guard(async () => {
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_PASSKEY_CHECKIN, status.passkey_nonce, new Uint8Array(0));
    // Web Crypto ECDSA hashes `msg` with SHA-256 internally and returns raw 64-byte IEEE P1363 (r || s).
    const rawSig = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, state.softP256KeyPair.privateKey, msg),
    );
    const sig64 = normalizeLowS(rawSig);
    log("Submitting P-256 check_in_passkey(sig64) to Stellar Protocol 30…");
    const sdk = getSdk();
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [vault.call("check_in_passkey", scBytes(sig64))],
      log,
      "check_in_passkey(secp256r1_verify on-chain!)",
    );
  }));

  updateButtons();
}
