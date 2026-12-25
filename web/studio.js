import { ml_dsa44 } from "./vendor/pq-bundle.js";
import { CONFIG } from "./config.js";

const EXPERT_BASE = "https://stellar.expert/explorer/testnet";
const CONTEXT_BYTES = new TextEncoder().encode("bell-vault-v2");
const SESSION_KEY = "bell_vault_studio_v1";
const enc = new TextEncoder();
const dec = new TextDecoder();

const ACT_WITHDRAW = 1;
const ACT_SET_ROOT = 2;
const ACT_ABORT = 5;
const ACT_SET_GUARDIANS = 6;
const ACT_SET_PASSKEY = 7;
const ACT_APPROVE_PROP = 8;
const ACT_PASSKEY_CHECKIN = 9;
const ACT_SET_AGENT = 11;
const ASSET_XLM = 2;

const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;

const state = {
  ownerKp: null,
  freighterAddr: null,
  mldsaPk: null,
  mldsaSk: null,
  g2Pk: null,
  g2Sk: null,
  g3Pk: null,
  g3Sk: null,
  multisigEnabled: false,
  lastProposalId: null,
  lastProposalPayload: null,
  agentKp: null,
  merchantAddr: null,
  vaultId: null,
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

function u16be(v) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, false);
  return b;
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
  const clean = String(hex || "").trim().replace(/^0x/i, "");
  if (!clean || clean.length % 2 !== 0) throw new Error("Invalid hex length");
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
  return concatBytes([networkId, enc.encode(vaultId), u32be(action), u64be(nonce), payload]);
}

function withdrawPayload(asset, amount, toStrkey) {
  return concatBytes([new Uint8Array([asset]), i128be(amount), enc.encode(toStrkey)]);
}

function guardiansPayload(keys, threshold, timelock) {
  return concatBytes([u32be(threshold), u32be(timelock), u32be(keys.length), ...keys]);
}

async function approvePayload(proposalId, proposalPayload) {
  return concatBytes([u64be(proposalId), await sha256(proposalPayload)]);
}

function agentPolicyPayload(agentStr, limit, windowLedgers, enabled, recipients = []) {
  const ab = enc.encode(agentStr);
  const parts = [u16be(ab.length), ab, i128be(limit), u32be(windowLedgers), new Uint8Array([enabled ? 1 : 0]), u16be(recipients.length)];
  for (const r of recipients) {
    const rb = enc.encode(r);
    parts.push(u16be(rb.length), rb);
  }
  return concatBytes(parts);
}

function scAddress(addr) { return getSdk().Address.fromString(addr).toScVal(); }
function scBytes(bytes) { return getSdk().xdr.ScVal.scvBytes(new Uint8Array(bytes)); }
function scU32(val) { return getSdk().xdr.ScVal.scvU32(val); }
function scU64(val) { return getSdk().xdr.ScVal.scvU64(getSdk().xdr.Uint64.fromString(BigInt(val).toString())); }
function scBool(val) { return getSdk().xdr.ScVal.scvBool(Boolean(val)); }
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

function saveSession() {
  try {
    if (!state.vaultId || !state.ownerKp || !state.mldsaSk) return;
    const snap = {
      vaultId: state.vaultId,
      ownerSecret: state.ownerKp.secret(),
      mldsaPk: bytesToHex(state.mldsaPk),
      mldsaSk: bytesToHex(state.mldsaSk),
      g2Pk: state.g2Pk ? bytesToHex(state.g2Pk) : null,
      g2Sk: state.g2Sk ? bytesToHex(state.g2Sk) : null,
      g3Pk: state.g3Pk ? bytesToHex(state.g3Pk) : null,
      g3Sk: state.g3Sk ? bytesToHex(state.g3Sk) : null,
      multisigEnabled: state.multisigEnabled,
      lastProposalId: state.lastProposalId,
      lastProposalPayload: state.lastProposalPayload ? bytesToHex(state.lastProposalPayload) : null,
      agentSecret: state.agentKp ? state.agentKp.secret() : null,
      merchantAddr: state.merchantAddr,
    };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(snap));
  } catch {}
}

function restoreSessionSnapshot(snap) {
  const sdk = getSdk();
  state.vaultId = snap.vaultId;
  state.ownerKp = sdk.Keypair.fromSecret(snap.ownerSecret);
  state.mldsaPk = hexToBytes(snap.mldsaPk);
  state.mldsaSk = hexToBytes(snap.mldsaSk);
  state.g2Pk = snap.g2Pk ? hexToBytes(snap.g2Pk) : null;
  state.g2Sk = snap.g2Sk ? hexToBytes(snap.g2Sk) : null;
  state.g3Pk = snap.g3Pk ? hexToBytes(snap.g3Pk) : null;
  state.g3Sk = snap.g3Sk ? hexToBytes(snap.g3Sk) : null;
  state.multisigEnabled = Boolean(snap.multisigEnabled);
  state.lastProposalId = snap.lastProposalId ?? null;
  state.lastProposalPayload = snap.lastProposalPayload ? hexToBytes(snap.lastProposalPayload) : null;
  state.agentKp = snap.agentSecret ? sdk.Keypair.fromSecret(snap.agentSecret) : null;
  state.merchantAddr = snap.merchantAddr || null;
}

async function encryptBackup(obj, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const aesKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, enc.encode(JSON.stringify(obj))));
  return {
    format: "bell-vault-encrypted-key-v1",
    kdf: "PBKDF2-SHA256-100000",
    cipher: "AES-256-GCM",
    vaultId: obj.vaultId,
    createdAt: new Date().toISOString(),
    salt: bytesToHex(salt),
    iv: bytesToHex(iv),
    ciphertext: bytesToHex(cipher),
  };
}

async function decryptBackup(bundle, passphrase) {
  if (bundle?.format !== "bell-vault-encrypted-key-v1") throw new Error("Unsupported .bellkey.json format");
  const salt = hexToBytes(bundle.salt);
  const iv = hexToBytes(bundle.iv);
  const cipher = hexToBytes(bundle.ciphertext);
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const aesKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, cipher);
  return JSON.parse(dec.decode(plain));
}

async function submitSoroban(sourceKp, operations, logFn, label) {
  const sdk = getSdk();
  const server = new sdk.rpc.Server(CONFIG.rpc);
  const account = await server.getAccount(sourceKp.publicKey());
  const tx = new sdk.TransactionBuilder(account, {
    fee: "25000000",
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

async function postRelayer(endpoint, payload) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Relayer error (${res.status})`);
  }
  return data;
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

async function fundTestnet(pubkey) {
  const sdk = getSdk();
  const fb = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(pubkey)}`);
  if (!fb.ok) throw new Error(`Friendbot error ${fb.status}`);
  const server = new sdk.rpc.Server(CONFIG.rpc);
  for (let i = 0; i < 15; i += 1) {
    try { await server.getAccount(pubkey); return; } catch { await sleep(1000); }
  }
  throw new Error("Friendbot account confirmation timeout");
}

export function initStudio({ onVaultReady, getComputedRoot, toast, refreshWatchdog }) {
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
    const solo = hasVault && !state.multisigEnabled;
    const ms = hasVault && state.multisigEnabled;
    const hasProp = ms && state.lastProposalId !== null;
    const hasAgent = hasVault && Boolean(state.agentKp && state.merchantAddr);
    const hasWebAuthn = Boolean(state.webauthnCredId);
    const hasSoftP256 = Boolean(state.softP256KeyPair);
    const dis = (id, off) => { const b = el(id); if (b) b.disabled = state.busy || off; };

    dis("st-launch", false);
    dis("st-freighter", false);
    dis("st-export-key", !hasVault);
    dis("st-import-btn", false);
    dis("st-daily-wd", !hasVault);
    dis("st-checkin", !hasVault);
    dis("st-gasless-extend", !hasVault);
    dis("st-pq-wd", !solo);
    dis("st-set-root", !solo);
    dis("st-abort", !solo);
    dis("st-reg-webauthn", !solo);
    dis("st-ci-webauthn", !hasVault || !hasWebAuthn);
    dis("st-reg-softp256", !solo);
    dis("st-ci-softp256", !hasVault || !hasSoftP256);
    dis("st-upgrade-2of3", !solo);
    dis("st-propose-g1", !ms);
    dis("st-approve-g2", !hasProp);
    dis("st-exec-prop", !hasProp);
    dis("st-agent-setup", !solo);
    dis("st-agent-pay", !hasAgent);
    dis("st-agent-bad", !hasAgent);
    dis("st-agent-revoke", !hasAgent);
    dis("st-watch-this", !hasVault);

    if (el("st-vault-id")) el("st-vault-id").textContent = state.vaultId || "Not launched yet";
    if (el("st-owner-id")) {
      el("st-owner-id").textContent = state.freighterAddr
        ? `Freighter ${state.freighterAddr.slice(0, 8)}…`
        : state.ownerKp
          ? `${state.ownerKp.publicKey().slice(0, 10)}…${state.ownerKp.publicKey().slice(-6)}`
          : "—";
    }
    if (el("st-pq-pk")) {
      el("st-pq-pk").textContent = state.mldsaPk
        ? `${bytesToHex(state.mldsaPk).slice(0, 14)}… (${state.multisigEnabled ? "2-of-3" : "1-of-1"})`
        : "—";
    }
    if (el("st-pk-status")) {
      el("st-pk-status").textContent = hasWebAuthn
        ? "WebAuthn Hardware Passkey (Gasless)"
        : hasSoftP256
          ? "Software P-256 Passkey (Gasless)"
          : "Not Registered";
    }
  }

  async function guard(fn) {
    if (state.busy) return;
    state.busy = true;
    updateButtons();
    try {
      await fn();
      saveSession();
      if (state.vaultId && onVaultReady) await onVaultReady(state.vaultId);
    } catch (err) {
      log(`✗ ${err instanceof Error ? err.message : String(err)}`, null, true);
    } finally {
      state.busy = false;
      updateButtons();
    }
  }

  // Restore saved browser session automatically
  try {
    const saved = sessionStorage.getItem(SESSION_KEY);
    if (saved) {
      restoreSessionSnapshot(JSON.parse(saved));
      log(`Restored your live session vault ${state.vaultId.slice(0, 10)}… from sessionStorage.`);
    }
  } catch {}

  // Connect Freighter Wallet
  el("st-freighter")?.addEventListener("click", () => guard(async () => {
    const api = window.freighterApi;
    if (!api) {
      toast?.("Freighter extension not detected");
      log("Freighter browser extension not found. Install freighter.app or use 1-Click Testnet Sandbox.", null, true);
      return;
    }
    const access = await (api.requestAccess ? api.requestAccess() : api.getPublicKey?.());
    const addr = typeof access === "string" ? access : access?.address || (await api.getAddress?.())?.address;
    if (!addr || !addr.startsWith("G")) throw new Error("Freighter returned no Stellar address.");
    state.freighterAddr = addr;
    log(`✓ Connected Freighter Wallet: ${addr}`);
    toast?.("Freighter connected!");
  }));

  // Export Encrypted .bellkey.json
  el("st-export-key")?.addEventListener("click", () => guard(async () => {
    const pass = window.prompt("Set a passphrase to encrypt your ML-DSA-44 cold keys (AES-256-GCM):");
    if (!pass || pass.length < 4) throw new Error("Passphrase must be at least 4 characters.");
    const snap = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    if (!snap) throw new Error("No active session vault to export.");
    const bundle = await encryptBackup(snap, pass);
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `bell-vault-${state.vaultId.slice(0, 8)}.bellkey.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    log("✓ Downloaded AES-256-GCM encrypted backup (.bellkey.json).");
    toast?.("Encrypted key backup saved!");
  }));

  // Import Encrypted .bellkey.json
  const importInput = el("st-import-file");
  el("st-import-btn")?.addEventListener("click", () => importInput?.click());
  importInput?.addEventListener("change", () => guard(async () => {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (!file) return;
    const bundle = JSON.parse(await file.text());
    const pass = window.prompt(`Enter passphrase to decrypt ${file.name}:`);
    if (!pass) return;
    const snap = await decryptBackup(bundle, pass);
    restoreSessionSnapshot(snap);
    log(`✓ Restored encrypted vault ${state.vaultId} + ML-DSA-44 keys!`);
    toast?.("Encrypted backup restored!");
  }));

  // 1. Launch personal live Testnet Vault (v1.0.0)
  el("st-launch").addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    if (!CONFIG.wasmHash) throw new Error("Missing wasmHash in web/config.js");

    log("1/4 Generating Ed25519 daily owner + FIPS 204 ML-DSA-44 cold keypair in browser…");
    const owner = sdk.Keypair.random();
    const { publicKey, secretKey } = ml_dsa44.keygen();
    Object.assign(state, {
      ownerKp: owner,
      mldsaPk: publicKey,
      mldsaSk: secretKey,
      g2Pk: null,
      g2Sk: null,
      g3Pk: null,
      g3Sk: null,
      multisigEnabled: false,
      lastProposalId: null,
      lastProposalPayload: null,
      agentKp: null,
      merchantAddr: null,
      webauthnCredId: null,
      webauthnPk65: null,
      softP256KeyPair: null,
      softP256Pk65: null,
    });

    log(`2/4 Funding ${owner.publicKey().slice(0, 10)}… via Friendbot…`);
    await fundTestnet(owner.publicKey());

    log("3/4 Deploying personal Bell Vault v1.0.0 from attested Wasm hash…");
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const created = await submitSoroban(
      owner,
      [sdk.Operation.createCustomContract({ address: new sdk.Address(owner.publicKey()), wasmHash: hexToBytes(CONFIG.wasmHash), salt })],
      log,
      "Deploy personal Bell Vault v1.0.0",
    );
    const retval = created.returnValue ?? created.result?.retval;
    const rawId = sdk.scValToNative(retval);
    state.vaultId = typeof rawId === "string" ? rawId : sdk.Address.fromScVal(retval).toString();

    log("4/4 Calling init() & depositing 25 XLM into your live vault…");
    const vault = new sdk.Contract(state.vaultId);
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
          scI128(5_0000000n),
          scU32(12),
          scU32(60),
          scU32(60),
          scU32(120),
        ),
      ],
      log,
      "init(daily=5 XLM, ML-DSA-44 + CAP-46)",
    );
    await submitSoroban(
      owner,
      [vault.call("deposit", scAddress(owner.publicKey()), scU32(ASSET_XLM), scI128(25_0000000n))],
      log,
      "deposit(25 XLM)",
    );
    toast?.("Live Bell Vault v1.0.0 ready!");
  }));

  // Group A: Daily & Gasless TTL
  el("st-daily-wd").addEventListener("click", () => guard(async () => {
    const vault = new (getSdk().Contract)(state.vaultId);
    log("Submitting daily Ed25519 withdraw(3 XLM) inside 5 XLM fixed window…");
    await submitSoroban(state.ownerKp, [vault.call("withdraw", scAddress(state.ownerKp.publicKey()), scU32(ASSET_XLM), scI128(3_0000000n))], log, "withdraw(3 XLM · daily Ed25519)");
  }));

  el("st-checkin").addEventListener("click", () => guard(async () => {
    const vault = new (getSdk().Contract)(state.vaultId);
    log("Calling check_in() — restarts liveness clock without resetting spent budget…");
    await submitSoroban(state.ownerKp, [vault.call("check_in")], log, "check_in(Ed25519)");
  }));

  el("st-gasless-extend")?.addEventListener("click", () => guard(async () => {
    log("Calling VPS Gasless Relayer /api/sponsor/extend (0 XLM user fee)…");
    const res = await postRelayer("/api/sponsor/extend", { vaultId: state.vaultId });
    log(`✓ Gasless extend() sponsored by ${res.sponsor.slice(0, 8)}… (0 XLM fee!)`, res.hash);
    toast?.("TTL extended gaslessly!");
  }));

  // Group B: Solo ML-DSA-44 & Abort
  el("st-pq-wd").addEventListener("click", () => guard(async () => {
    const status = await readVaultStatus(state.vaultId);
    const amount = 8_0000000n;
    const payload = withdrawPayload(ASSET_XLM, amount, state.ownerKp.publicKey());
    const msg = await pqMessage(state.vaultId, ACT_WITHDRAW, status.nonce, payload);
    const t0 = performance.now();
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    log(`Signed 2,420-byte ML-DSA-44 sig in browser (${Math.round(performance.now() - t0)}ms)…`);
    const vault = new (getSdk().Contract)(state.vaultId);
    await submitSoroban(state.ownerKp, [vault.call("withdraw_pq", scAddress(state.ownerKp.publicKey()), scU32(ASSET_XLM), scI128(amount), scBytes(sig))], log, "withdraw_pq(8 XLM · ML-DSA-44 CAP-87)");
  }));

  el("st-set-root").addEventListener("click", () => guard(async () => {
    const rootHex = getComputedRoot?.();
    if (!rootHex || rootHex.length !== 64) throw new Error("Compute a 32-byte root in Merkle Builder first.");
    const rootBytes = hexToBytes(rootHex);
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_SET_ROOT, status.nonce, rootBytes);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    const vault = new (getSdk().Contract)(state.vaultId);
    await submitSoroban(state.ownerKp, [vault.call("set_heir_root", scBytes(rootBytes), scBytes(sig))], log, "set_heir_root(ML-DSA-44)");
  }));

  el("st-abort")?.addEventListener("click", () => guard(async () => {
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_ABORT, status.nonce, new Uint8Array(0));
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    const vault = new (getSdk().Contract)(state.vaultId);
    await submitSoroban(state.ownerKp, [vault.call("abort", scBytes(sig))], log, "abort(ML-DSA-44 · generation bumped & unpaid drip frozen)");
    toast?.("Emergency abort executed!");
  }));

  // Group C: True Gasless Passkey (WebAuthn + Software P-256 -> VPS Relayer!)
  el("st-reg-webauthn").addEventListener("click", () => guard(async () => {
    if (!window.PublicKeyCredential || !navigator.credentials?.create) {
      throw new Error("WebAuthn not supported in this browser — use Software P-256 fallback.");
    }
    log("Prompting TouchID / FaceID / Windows Hello for P-256 Passkey…");
    const cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: "Bell Vault", id: location.hostname },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `owner-${state.vaultId.slice(0, 8)}@bell.astroteam.site`, displayName: "Bell Vault Owner" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { userVerification: "preferred" },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        timeout: 60000,
      },
    });
    if (!cred?.response?.getPublicKey) throw new Error("Browser did not expose SPKI key; use Software P-256.");
    const spki = new Uint8Array(cred.response.getPublicKey());
    const pk65 = spki.slice(spki.length - 65);
    if (pk65.length !== 65 || pk65[0] !== 0x04) throw new Error("Invalid 65-byte uncompressed P-256 key.");

    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_SET_PASSKEY, status.nonce, pk65);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    const vault = new (getSdk().Contract)(state.vaultId);
    await submitSoroban(state.ownerKp, [vault.call("set_passkey", scBytes(pk65), scBytes(sig))], log, "set_passkey(WebAuthn P-256 · ML-DSA-44)");
    state.webauthnCredId = new Uint8Array(cred.rawId);
    state.webauthnPk65 = pk65;
    state.softP256KeyPair = null;
    toast?.("WebAuthn Passkey registered!");
  }));

  el("st-ci-webauthn").addEventListener("click", () => guard(async () => {
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_PASSKEY_CHECKIN, status.passkey_nonce, new Uint8Array(0));
    const challenge = await sha256(msg);
    log("Prompting WebAuthn Passkey for TRUE GASLESS check_in_webauthn…");
    const assertion = await navigator.credentials.get({
      publicKey: { challenge, rpId: location.hostname, allowCredentials: [{ id: state.webauthnCredId, type: "public-key" }], userVerification: "preferred", timeout: 60000 },
    });
    const authData = new Uint8Array(assertion.response.authenticatorData);
    const clientDataJSON = new Uint8Array(assertion.response.clientDataJSON);
    const sig64 = derToCompactLowS(assertion.response.signature);

    log("Sending signed WebAuthn proof to VPS Gasless Relayer (0 XLM fee)…");
    const res = await postRelayer("/api/sponsor/check-in-webauthn", {
      vaultId: state.vaultId,
      authDataHex: bytesToHex(authData),
      clientDataJsonHex: bytesToHex(clientDataJSON),
      sigHex: bytesToHex(sig64),
    });
    log(`✓ GASLESS check_in_webauthn (0 XLM user fee · sponsor ${res.sponsor.slice(0, 8)}…)`, res.hash);
    toast?.("Gasless WebAuthn Check-In verified!");
  }));

  el("st-reg-softp256").addEventListener("click", () => guard(async () => {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pk65 = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_SET_PASSKEY, status.nonce, pk65);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    const vault = new (getSdk().Contract)(state.vaultId);
    await submitSoroban(state.ownerKp, [vault.call("set_passkey", scBytes(pk65), scBytes(sig))], log, "set_passkey(Software P-256 · ML-DSA-44)");
    state.softP256KeyPair = kp;
    state.softP256Pk65 = pk65;
    state.webauthnCredId = null;
    toast?.("Software P-256 registered!");
  }));

  el("st-ci-softp256").addEventListener("click", () => guard(async () => {
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_PASSKEY_CHECKIN, status.passkey_nonce, new Uint8Array(0));
    const rawSig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, state.softP256KeyPair.privateKey, msg));
    const sig64 = normalizeLowS(rawSig);
    log("Sending Software P-256 proof to VPS Gasless Relayer (0 XLM fee)…");
    const res = await postRelayer("/api/sponsor/check-in-passkey", { vaultId: state.vaultId, sigHex: bytesToHex(sig64) });
    log(`✓ GASLESS check_in_passkey (0 XLM user fee · sponsor ${res.sponsor.slice(0, 8)}…)`, res.hash);
    toast?.("Gasless P-256 Check-In verified!");
  }));

  // Group D: Institutional 2-of-3 ML-DSA-44 Proposal Queue
  el("st-upgrade-2of3")?.addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    log("Generating Guardian #2 & #3 FIPS 204 ML-DSA-44 keypairs in browser…");
    const g2 = ml_dsa44.keygen();
    const g3 = ml_dsa44.keygen();
    const keys = [state.mldsaPk, g2.publicKey, g3.publicKey];
    const status = await readVaultStatus(state.vaultId);
    const payload = guardiansPayload(keys, 2, 2);
    const msg = await pqMessage(state.vaultId, ACT_SET_GUARDIANS, status.nonce, payload);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [vault.call("set_guardians", sdk.xdr.ScVal.scvVec(keys.map(scBytes)), scU32(2), scU32(2), scBytes(sig))],
      log,
      "set_guardians(2-of-3 ML-DSA-44, timelock=2)",
    );
    state.g2Pk = g2.publicKey;
    state.g2Sk = g2.secretKey;
    state.g3Pk = g3.publicKey;
    state.g3Sk = g3.secretKey;
    state.multisigEnabled = true;
    toast?.("Upgraded to 2-of-3 ML-DSA-44 Multisig!");
  }));

  el("st-propose-g1")?.addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    const payload = withdrawPayload(ASSET_XLM, 4_0000000n, state.ownerKp.publicKey());
    const status = await readVaultStatus(state.vaultId);
    const msg = await pqMessage(state.vaultId, ACT_WITHDRAW, status.nonce, payload);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    const vault = new sdk.Contract(state.vaultId);
    const res = await submitSoroban(
      state.ownerKp,
      [vault.call("propose_pq", scU32(0), scU32(ACT_WITHDRAW), scBytes(payload), scBytes(sig))],
      log,
      "propose_pq(Guardian #1 · 4 XLM · 1 PQ sig)",
    );
    const retval = res.returnValue ?? res.result?.retval;
    state.lastProposalId = Number(sdk.scValToNative(retval));
    state.lastProposalPayload = payload;
    log(`Proposal #${state.lastProposalId} created (1/2 approvals). Ready for Guardian #2.`);
  }));

  el("st-approve-g2")?.addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    const status = await readVaultStatus(state.vaultId);
    const payload = await approvePayload(state.lastProposalId, state.lastProposalPayload);
    const msg = await pqMessage(state.vaultId, ACT_APPROVE_PROP, status.nonce, payload);
    const sig = ml_dsa44.sign(msg, state.g2Sk, { context: CONTEXT_BYTES });
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [vault.call("approve_pq", scU64(state.lastProposalId), scU32(1), scBytes(sig))],
      log,
      `approve_pq(Proposal #${state.lastProposalId} · Guardian #2 · 2/2 Quorum!)`,
    );
  }));

  el("st-exec-prop")?.addEventListener("click", () => guard(async () => {
    const vault = new (getSdk().Contract)(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [vault.call("execute_pq", scU64(state.lastProposalId))],
      log,
      `execute_pq(Proposal #${state.lastProposalId} · 4 XLM released!)`,
    );
    state.lastProposalId = null;
    state.lastProposalPayload = null;
    toast?.("2-of-3 Proposal executed!");
  }));

  // Group E: AI Agent Spending Policy (x402 / MPP)
  el("st-agent-setup")?.addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    const agent = sdk.Keypair.random();
    const merchant = state.ownerKp.publicKey();
    log(`Funding ephemeral AI Agent ${agent.publicKey().slice(0, 8)}… via Friendbot…`);
    await fundTestnet(agent.publicKey());

    const limit = 2_0000000n;
    const status = await readVaultStatus(state.vaultId);
    const payload = agentPolicyPayload(agent.publicKey(), limit, 12, true, [merchant]);
    const msg = await pqMessage(state.vaultId, ACT_SET_AGENT, status.nonce, payload);
    const sig = ml_dsa44.sign(msg, state.mldsaSk, { context: CONTEXT_BYTES });
    const vault = new sdk.Contract(state.vaultId);
    await submitSoroban(
      state.ownerKp,
      [
        vault.call(
          "set_agent_policy",
          scAddress(agent.publicKey()),
          scI128(limit),
          scU32(12),
          sdk.xdr.ScVal.scvVec([scAddress(merchant)]),
          scBool(true),
          scBytes(sig),
        ),
      ],
      log,
      "set_agent_policy(2 XLM/window · merchant whitelist · ML-DSA-44)",
    );
    state.agentKp = agent;
    state.merchantAddr = merchant;
    toast?.("AI Agent x402 policy active!");
  }));

  el("st-agent-pay")?.addEventListener("click", () => guard(async () => {
    const vault = new (getSdk().Contract)(state.vaultId);
    await submitSoroban(
      state.agentKp,
      [vault.call("agent_pay", scAddress(state.agentKp.publicKey()), scAddress(state.merchantAddr), scU32(ASSET_XLM), scI128(1_5000000n))],
      log,
      "agent_pay(1.5 XLM to whitelisted merchant)",
    );
  }));

  el("st-agent-bad")?.addEventListener("click", () => guard(async () => {
    const sdk = getSdk();
    const badMerchant = sdk.Keypair.random().publicKey();
    const server = new sdk.rpc.Server(CONFIG.rpc);
    const account = await server.getAccount(state.agentKp.publicKey());
    const vault = new sdk.Contract(state.vaultId);
    const built = new sdk.TransactionBuilder(account, { fee: "100000", networkPassphrase: CONFIG.networkPassphrase })
      .addOperation(vault.call("agent_pay", scAddress(state.agentKp.publicKey()), scAddress(badMerchant), scU32(ASSET_XLM), scI128(5000000n)))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(built);
    if (sdk.rpc.Api.isSimulationError(sim)) {
      log(`✓ Blocked! On-chain policy rejected unapproved merchant ${badMerchant.slice(0, 8)}…`);
      toast?.("Unapproved merchant blocked on-chain!");
    } else {
      throw new Error("Unexpectedly allowed unapproved merchant");
    }
  }));

  el("st-agent-revoke")?.addEventListener("click", () => guard(async () => {
    const vault = new (getSdk().Contract)(state.vaultId);
    await submitSoroban(state.ownerKp, [vault.call("revoke_agent", scAddress(state.agentKp.publicKey()))], log, "revoke_agent(Instant Owner Kill-Switch!)");
    state.agentKp = null;
    toast?.("AI Agent revoked immediately!");
  }));

  // Register current studio vault into 24/7 Watchdog
  el("st-watch-this")?.addEventListener("click", () => guard(async () => {
    const res = await postRelayer("/api/watchdog/register", {
      vaultId: state.vaultId,
      label: `Studio Vault ${state.vaultId.slice(0, 6)}`,
      autoExtend: true,
    });
    log(`✓ Registered ${state.vaultId.slice(0, 10)}… in 24/7 Watchdog (${res.phase} · Auto-TTL ON)`);
    refreshWatchdog?.();
    toast?.("Added to 24/7 Watchdog!");
  }));

  updateButtons();
  return { getState: () => state };
}
