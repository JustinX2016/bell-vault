import http from "node:http";
import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

const PORT = Number(process.env.PORT || 8788);
const BIND_HOST = process.env.BIND_HOST || "127.0.0.1";
const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
const HORIZON_URL = process.env.HORIZON_URL || "https://horizon-testnet.stellar.org";
const NETWORK_PASSPHRASE = process.env.NETWORK_PASSPHRASE || Networks.TESTNET;
const DATA_DIR = process.env.DATA_DIR || path.resolve("./data");
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 60_000);
const AUTO_EXTEND_INTERVAL_MS = Number(process.env.AUTO_EXTEND_INTERVAL_MS || 12 * 3600_000);
const MAX_SPONSOR_PER_WALLET_DAY = Number(process.env.MAX_SPONSOR_PER_WALLET_DAY || 20);
const FEE = "1000000";

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "";
const DEFAULT_VAULT_ID = process.env.DEFAULT_VAULT_ID || "";
const WEB_CONFIG_PATH = process.env.WEB_CONFIG_PATH || "/var/www/bell.astroteam.site/config.js";

const PHASE_NAMES = ["Active", "Veto", "Claimable", "Streaming"];
const CONTRACT_RE = /^C[A-Z2-7]{55}$/;
const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const HEX_RE = /^[0-9a-fA-F]+$/;
const NATIVE_XLM_SAC_ID = Asset.native().contractId(NETWORK_PASSPHRASE);
const REQUIRED_X402_STROOPS = 10_000_000n; // 1.00 XLM

const server = new rpc.Server(RPC_URL);
const startedAt = Date.now();

mkdirSync(DATA_DIR, { recursive: true });
const KEY_FILE = path.join(DATA_DIR, "sponsor-key.json");
const QUOTA_FILE = path.join(DATA_DIR, "quota.json");
const WATCHED_FILE = path.join(DATA_DIR, "watched.json");
const ALERTS_FILE = path.join(DATA_DIR, "alerts.json");
const WEBHOOK_RETRY_FILE = path.join(DATA_DIR, "webhook-retry.json");
const STATS_FILE = path.join(DATA_DIR, "stats.json");
const X402_FILE = path.join(DATA_DIR, "x402-used.json");

let sponsorKp = null;
let latestLedger = 0;
let sponsorBalanceXlm = "0";
let stats = { sponsoredCount: 0, autoExtendedCount: 0, x402PaidCalls: 0 };
let watched = [];
let alerts = [];
let webhookRetryQueue = [];
let x402UsedTxs = [];
// v4.0.1: hashes currently being verified (closes the check-then-await TOCTOU window).
const x402InFlight = new Set();
let oracleCache = { ts: 0, data: null };

// Ephemeral RAM-only Mobile Passkey Bridge sessions (3-min TTL, public WebAuthn challenges/assertions only — zero private keys)
const PASSKEY_BRIDGE_TTL_MS = 180_000;
const passkeyBridgeSessions = new Map();
function prunePasskeySessions() {
  const now = Date.now();
  for (const [k, v] of passkeyBridgeSessions.entries()) {
    if (now > v.expiresAt) passkeyBridgeSessions.delete(k);
  }
}

// Simple per-IP sliding window rate limiter
const rateBuckets = new Map();
function allowRate(ip, bucket, maxHits, windowMs) {
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const list = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxHits) {
    rateBuckets.set(key, list);
    return false;
  }
  list.push(now);
  rateBuckets.set(key, list);
  return true;
}

// Per-wallet 24h gas quota guard (prevents a single malicious contract from draining sponsor balance)
const walletQuotaMap = new Map();
let quotaPersistTimer = null;

function quotaDay() {
  return new Date().toISOString().slice(0, 10);
}

// v4.0.1: pruning NEVER wipes live counters (the old `size > 5000 -> clear()` reset every
// wallet's quota and let a flood of junk walletIds drain the sponsor account).
function pruneQuotaMap() {
  const today = quotaDay();
  for (const key of Array.from(walletQuotaMap.keys())) {
    const day = key.slice(key.lastIndexOf(":") + 1);
    if (day !== today) walletQuotaMap.delete(key);
  }
  if (walletQuotaMap.size > 20_000) {
    let excess = walletQuotaMap.size - 20_000;
    for (const key of Array.from(walletQuotaMap.keys())) {
      if (excess <= 0) break;
      walletQuotaMap.delete(key);
      excess -= 1;
    }
  }
}

function scheduleQuotaPersist() {
  if (quotaPersistTimer) return;
  quotaPersistTimer = setTimeout(() => {
    quotaPersistTimer = null;
    try {
      saveJson(QUOTA_FILE, Object.fromEntries(walletQuotaMap));
    } catch {
      /* quota is a safety net, never fail the request on write */
    }
  }, 2000);
  if (typeof quotaPersistTimer.unref === "function") quotaPersistTimer.unref();
}

function allowWalletGasQuota(walletId) {
  pruneQuotaMap();
  const dayKey = `${walletId}:${quotaDay()}`;
  const count = walletQuotaMap.get(dayKey) || 0;
  if (count >= MAX_SPONSOR_PER_WALLET_DAY) return false;
  walletQuotaMap.set(dayKey, count + 1);
  scheduleQuotaPersist();
  return true;
}

// Mutex queue so sponsor transactions never collide on sequence number
let txChain = Promise.resolve();
function withSponsorLock(fn) {
  const next = txChain.then(fn, fn);
  txChain = next.catch(() => {});
  return next;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function loadJson(file, fallback) {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  return fallback;
}

function saveJson(file, value, mode) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, mode ? { mode } : undefined);
}

function detectDefaultVaultId() {
  if (CONTRACT_RE.test(DEFAULT_VAULT_ID)) return DEFAULT_VAULT_ID;
  try {
    if (existsSync(WEB_CONFIG_PATH)) {
      const text = readFileSync(WEB_CONFIG_PATH, "utf8");
      const m = text.match(/"contractId"\s*:\s*"(C[A-Z2-7]{55})"/);
      if (m) return m[1];
    }
  } catch {}
  return "";
}

async function initSponsor() {
  if (process.env.SPONSOR_SECRET) {
    sponsorKp = Keypair.fromSecret(process.env.SPONSOR_SECRET);
  } else if (existsSync(KEY_FILE)) {
    const saved = loadJson(KEY_FILE, null);
    if (saved?.secret) sponsorKp = Keypair.fromSecret(saved.secret);
  }
  if (!sponsorKp) {
    sponsorKp = Keypair.random();
    saveJson(
      KEY_FILE,
      { publicKey: sponsorKp.publicKey(), secret: sponsorKp.secret(), createdAt: new Date().toISOString() },
      0o600,
    );
    console.log(`[relayer] created sponsor account ${sponsorKp.publicKey()}`);
  }
  await ensureSponsorFunded();
}

async function refreshSponsorBalance() {
  try {
    const res = await fetch(`${HORIZON_URL}/accounts/${encodeURIComponent(sponsorKp.publicKey())}`);
    if (res.ok) {
      const data = await res.json();
      const native = (data.balances || []).find((b) => b.asset_type === "native");
      sponsorBalanceXlm = native ? Number(native.balance).toFixed(2) : "0.00";
      return Number(sponsorBalanceXlm);
    }
  } catch {}
  return 0;
}

async function ensureSponsorFunded() {
  const bal = await refreshSponsorBalance();
  if (bal >= 50) return;
  console.log(`[relayer] funding sponsor ${sponsorKp.publicKey()} via Friendbot (balance=${bal})`);
  try {
    const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(sponsorKp.publicKey())}`);
    if (res.ok) {
      await sleep(2500);
      await refreshSponsorBalance();
      console.log(`[relayer] sponsor funded: ${sponsorBalanceXlm} XLM`);
    }
  } catch (err) {
    console.error("[relayer] friendbot failed:", err.message);
  }
}

function scBytes(hexStr, maxBytes) {
  if (typeof hexStr !== "string" || hexStr.length % 2 !== 0 || !HEX_RE.test(hexStr)) {
    throw new Error("Invalid hex payload");
  }
  const buf = Buffer.from(hexStr, "hex");
  if (buf.length > maxBytes) throw new Error(`Payload exceeds ${maxBytes} bytes`);
  return xdr.ScVal.scvBytes(buf);
}

async function readVaultStatus(vaultId) {
  const dummy = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const tx = new TransactionBuilder(dummy, {
    fee: "100000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(vaultId).call("status"))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error || "Contract does not implement Bell Vault status()");
  }
  const raw = scValToNative(sim.result.retval);
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v;
  }
  return out;
}

async function submitSponsored(vaultId, fnName, args) {
  return withSponsorLock(async () => {
    await ensureSponsorFunded();
    const account = await server.getAccount(sponsorKp.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(new Contract(vaultId).call(fnName, ...args))
      .setTimeout(120)
      .build();

    // Always simulate before spending sponsor gas
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const msg = typeof sim.error === "string" ? sim.error : JSON.stringify(sim.error);
      const err = new Error(`On-chain simulation reverted: ${msg}`);
      err.statusCode = 400;
      throw err;
    }

    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(sponsorKp);

    let sent = await server.sendTransaction(prepared);
    for (let i = 0; i < 4 && sent.status === "TRY_AGAIN_LATER"; i += 1) {
      await sleep(1200);
      sent = await server.sendTransaction(prepared);
    }
    if (sent.status === "ERROR" || sent.status === "DUPLICATE") {
      throw new Error(`RPC send error: ${sent.status}`);
    }

    for (let i = 0; i < 35; i += 1) {
      await sleep(1500);
      const got = await server.getTransaction(sent.hash);
      if (got.status === "SUCCESS") {
        stats.sponsoredCount += 1;
        saveJson(STATS_FILE, stats);
        refreshSponsorBalance().catch(() => {});
        return { hash: sent.hash, ledger: got.ledger || latestLedger, sponsor: sponsorKp.publicKey() };
      }
      if (got.status === "FAILED") {
        throw new Error(`Transaction failed on-chain (${sent.hash})`);
      }
    }
    throw new Error(`Confirmation timeout (${sent.hash})`);
  });
}

function isPrivateHost(raw) {
  const host = String(raw || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".local") || host === "0.0.0.0") return true;
  // decimal / octal IPv4 literals (e.g. 2130706433 or 0177.0.0.1)
  if (/^[0-9]+$/.test(host)) return true;
  if (/^0[0-7]*\./.test(host)) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 127 || a === 0 || a === 10) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (host.includes(":")) {
    if (host.startsWith("::1") || host === "::" || host === "::ffff:127.0.0.1") return true;
    if (/^f[cd]/.test(host)) return true; // fc00::/7 unique-local
    if (/^fe/.test(host)) return true;  // fe80::/10 link-local
    if (/^ff/.test(host)) return true;  // multicast
    if (host.startsWith("::ffff:")) return isPrivateHost(host.slice(7));
  }
  return false;
}

function isSafeWebhookUrl(raw) {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    return !isPrivateHost(u.hostname);
  } catch {
    return false;
  }
}

/** v4.0.1: resolve DNS and validate EVERY answer (string-only hostname deny-lists are bypassable). */
async function assertSafeUrl(raw) {
  if (!isSafeWebhookUrl(raw)) return false;
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (u.hostname.startsWith("[") || /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(host)) {
      return true; // literal already validated above
    }
    const answers = await dnsLookup(host, { all: true, verbatim: true });
    const list = Array.isArray(answers) ? answers : [answers];
    if (!list.length) return false;
    for (const a of list) {
      if (isPrivateHost(String((a && a.address) || a || ""))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function emitAlert(entry, severity, message) {
  const alert = {
    ts: new Date().toISOString(),
    vaultId: entry.vaultId,
    label: entry.label || "Bell Vault",
    severity,
    phase: PHASE_NAMES[Number(entry.lastPhase)] || "Unknown",
    message,
  };
  alerts.unshift(alert);
  if (alerts.length > 50) alerts = alerts.slice(0, 50);
  saveJson(ALERTS_FILE, alerts);

  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: `[Bell Vault Watchdog · ${severity}]\n${entry.label || entry.vaultId}\n${message}`,
      }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  }

  if (entry.webhookUrl && isSafeWebhookUrl(entry.webhookUrl)) {
    let safe = false;
    try {
      safe = await assertSafeUrl(entry.webhookUrl);
    } catch {
      safe = false;
    }
    if (safe) {
      try {
        const wr = await fetch(entry.webhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "BellVault-Watchdog/2.0" },
          body: JSON.stringify(alert),
          redirect: "error", // Security fix: block 302 SSRF redirect bypasses to private IPs
          signal: AbortSignal.timeout(5000),
        });
        if (!wr.ok) throw new Error(`HTTP ${wr.status}`);
      } catch {
        enqueueWebhookRetry(entry.webhookUrl, alert);
      }
    }
  }
}

function enqueueWebhookRetry(url, alert) {
  webhookRetryQueue.push({ url, alert, attempts: 1, nextAttemptAt: Date.now() + 60_000 });
  if (webhookRetryQueue.length > 50) webhookRetryQueue = webhookRetryQueue.slice(-50);
  try {
    saveJson(WEBHOOK_RETRY_FILE, webhookRetryQueue);
  } catch {}
}

async function flushWebhookRetries() {
  if (!webhookRetryQueue.length) return;
  const now = Date.now();
  const remaining = [];
  for (const item of webhookRetryQueue) {
    if (!item || !item.url || now < Number(item.nextAttemptAt || 0)) {
      remaining.push(item);
      continue;
    }
    let safe = false;
    try {
      safe = isSafeWebhookUrl(item.url) && (await assertSafeUrl(item.url));
    } catch {
      safe = false;
    }
    if (!safe) continue; // drop unsafe destinations on retry
    try {
      const wr = await fetch(item.url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "BellVault-Watchdog/2.0" },
        body: JSON.stringify(item.alert),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (wr.ok) continue;
    } catch {}
    const attempts = Number(item.attempts || 1) + 1;
    if (attempts <= 3) {
      const backoffMs = attempts === 2 ? 5 * 60_000 : 15 * 60_000;
      remaining.push({ ...item, attempts, nextAttemptAt: Date.now() + backoffMs });
    }
  }
  webhookRetryQueue = remaining;
  try {
    saveJson(WEBHOOK_RETRY_FILE, webhookRetryQueue);
  } catch {}
}

function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser CLI/server clients
  try {
    const u = new URL(origin);
    if (u.protocol === "https:" && u.hostname === "bell.astroteam.site") return true;
    if ((u.hostname === "localhost" || u.hostname === "127.0.0.1") && (u.protocol === "http:" || u.protocol === "https:")) return true;
    if (u.protocol === "capacitor:" && u.hostname === "localhost") return true;
    if (u.protocol === "chrome-extension:" || u.protocol === "moz-extension:") return true;
    return false;
  } catch {
    return false;
  }
}

async function pollVaultEntry(entry) {
  try {
    const st = await readVaultStatus(entry.vaultId);
    const phase = Number(st.phase);
    const ledger = Number(st.ledger);
    const lastCheckin = Number(st.last_checkin);
    const period = Number(st.period);
    const veto = Number(st.veto_ledgers);
    latestLedger = Math.max(latestLedger, ledger);

    const activeEnd = lastCheckin + period;
    const vetoEnd = activeEnd + veto;
    const ledgersUntilVeto = Math.max(0, activeEnd - ledger);
    const ledgersUntilClaim = Math.max(0, vetoEnd - ledger);

    let severity = "OK";
    let statusMsg = `Active (${ledgersUntilVeto} ledgers left in check-in window)`;
    if (st.duress === true) {
      severity = "CRITICAL_DURESS_ALARM";
      statusMsg = "EMERGENCY DURESS LOCK TRIGGERED! Wallet frozen — owner may be under physical coercion.";
    } else if (st.pending_exit === true) {
      severity = "ALERT_FAST_EXIT_PENDING";
      statusMsg = `Fast Full-Exit requested (executes at ledger ${st.pending_exit_after})! Cancel or Panic Freeze immediately if unauthorized.`;
    } else if (st.frozen === true) {
      severity = "WARN_FROZEN";
      statusMsg = "Wallet is frozen via Panic Freeze. ML-DSA-44 unfreeze required.";
    } else if (phase === 0 && ledgersUntilVeto <= Math.max(3, Math.floor(period * 0.25))) {
      severity = "WARN_SOON";
      statusMsg = `Check-in due soon: ${ledgersUntilVeto} ledgers (~${ledgersUntilVeto * 5}s) before Veto.`;
    } else if (phase === 1) {
      severity = "ALERT_VETO";
      statusMsg = `VAULT IN VETO! ${ledgersUntilClaim} ledgers until Claimable — owner check-in required immediately.`;
    } else if (phase === 2) {
      severity = "CRITICAL_CLAIMABLE";
      statusMsg = "Vault is Claimable — heirs can submit Merkle proofs and unwind yield.";
    } else if (phase === 3) {
      severity = "INFO_STREAMING";
      statusMsg = `Streaming inheritance active (claimed ${st.claimed_bps} bps, gen ${st.generation}).`;
    }

    const prevSeverity = entry.lastSeverity;
    const prevPhase = entry.lastPhase;
    entry.lastPhase = phase;
    entry.lastLedger = ledger;
    entry.lastSeverity = severity;
    entry.lastMessage = statusMsg;
    entry.ledgersUntilVeto = ledgersUntilVeto;
    entry.ledgersUntilClaim = ledgersUntilClaim;
    entry.lastPolledAt = new Date().toISOString();
    entry.threshold = Number(st.threshold || 1);
    entry.guardianCount = Number(st.guardian_count || 1);
    entry.guardianEpoch = Number(st.guardian_epoch ?? 0);
    entry.passkeyEnabled = Boolean(st.passkey_enabled);
    entry.yieldAdapterSet = Boolean(st.yield_adapter_set);
    entry.yieldDeployed = String(st.yield_deployed ?? "0");
    entry.nextProposalId = Number(st.next_proposal_id ?? 1);
    entry.balance = st.balance_primary ?? st.balance;
    entry.balanceXlm = st.balance_xlm;

    if (prevPhase !== undefined && (prevPhase !== phase || (prevSeverity !== severity && severity !== "OK"))) {
      await emitAlert(entry, severity, statusMsg);
    }

    // Auto-TTL keeper: extend instance TTL periodically so vault never archives
    const lastExt = entry.lastExtendedAt ? Date.parse(entry.lastExtendedAt) : 0;
    if (entry.autoExtend !== false && Date.now() - lastExt > AUTO_EXTEND_INTERVAL_MS) {
      try {
        const res = await submitSponsored(entry.vaultId, "extend", []);
        entry.lastExtendedAt = new Date().toISOString();
        entry.lastExtendTx = res.hash;
        stats.autoExtendedCount += 1;
        saveJson(STATS_FILE, stats);
      } catch (extErr) {
        console.warn(`[watchdog] auto-extend skipped for ${entry.vaultId}: ${extErr.message}`);
      }
    }
  } catch (err) {
    entry.lastSeverity = "ERROR";
    entry.lastMessage = err.message;
    entry.lastPolledAt = new Date().toISOString();
  }
}

async function runWatchdogSweep() {
  try {
    const latest = await server.getLatestLedger();
    latestLedger = latest.sequence;
  } catch {}
  for (const entry of watched) {
    await pollVaultEntry(entry);
  }
  saveJson(WATCHED_FILE, watched);
  await flushWebhookRetries();
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.end(payload);
}

async function readBody(req, maxBytes = 16_384) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function clientIp(req) {
  const sock = String((req.socket && req.socket.remoteAddress) || "");
  const xf = req.headers["x-forwarded-for"];
  const xri = req.headers["x-real-ip"];
  // v4.0.1: XFF is attacker-controlled unless the TCP peer is our own loopback nginx.
  if (/^(127\.|::1$|::ffff:127\.)/.test(sock)) {
    if (typeof xri === "string" && xri.trim()) return xri.split(",").pop().trim();
    if (typeof xf === "string" && xf.trim()) {
      // nginx uses $proxy_add_x_forwarded_for: the REAL client IP is the LAST entry.
      return xf.split(",").pop().trim();
    }
  }
  return sock || "unknown";
}

function pruneRateBuckets() {
  const now = Date.now();
  for (const [key, list] of rateBuckets.entries()) {
    const live = (list || []).filter((t) => now - t < 5 * 60_000);
    if (!live.length) rateBuckets.delete(key);
    else if (live.length !== list.length) rateBuckets.set(key, live);
  }
}

const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const ip = clientIp(req);

  const origin = req.headers.origin || "";
  const allowedOrigin = origin && isAllowedOrigin(req) ? origin : "";
  if (req.method === "OPTIONS") {
    if (!allowedOrigin) return sendJson(res, 403, { ok: false, error: "Forbidden cross-origin preflight" });
    res.writeHead(204, {
      "access-control-allow-origin": allowedOrigin,
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type, x-payment-tx",
      "access-control-max-age": "600",
      "vary": "Origin",
    });
    return res.end();
  }
  if (allowedOrigin) {
    res.setHeader("access-control-allow-origin", allowedOrigin);
    res.setHeader("vary", "Origin");
  }

  try {
    if (req.method === "POST" && !isAllowedOrigin(req)) {
      return sendJson(res, 403, { ok: false, error: "Forbidden cross-origin request" });
    }
    if (req.method === "GET" && (url.pathname === "/api/health" || url.pathname === "/health" || url.pathname === "/api/status")) {
      return sendJson(res, 200, {
        ok: true,
        service: "bell-vault-relayer",
        version: "4.2.0",
        vaultVersion: "2.0.0",
        walletVersion: "4.2.0",
        network: "testnet",
        sponsor: sponsorKp?.publicKey() || null,
        balanceXlm: sponsorBalanceXlm,
        perWalletDailyQuota: MAX_SPONSOR_PER_WALLET_DAY,
        sponsoredCount: stats.sponsoredCount,
        autoExtendedCount: stats.autoExtendedCount,
        x402PaidCalls: stats.x402PaidCalls || 0,
        watchedCount: watched.length,
        webhookRetryQueueSize: webhookRetryQueue.length,
        latestLedger,
        telegramConfigured: Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID),
        selfHostable: true,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      });
    }

    // Real Persistent On-Chain Transaction & Operation History from Stellar Horizon
    if (req.method === "GET" && url.pathname === "/api/history") {
      if (!allowRate(ip, "history", 60, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const account = (url.searchParams.get("account") || "").trim();
      const limit = Math.min(25, Math.max(1, Number(url.searchParams.get("limit") || 15)));
      if (!/^G[A-Z2-7]{55}$/.test(account)) {
        return sendJson(res, 400, { ok: false, error: "Invalid Stellar G-account address" });
      }
      const r = await fetch(`${HORIZON_URL}/accounts/${encodeURIComponent(account)}/operations?order=desc&limit=${limit}`, {
        signal: AbortSignal.timeout(7000),
      });
      if (r.status === 404) {
        return sendJson(res, 200, { ok: true, account, items: [] });
      }
      if (!r.ok) {
        return sendJson(res, 502, { ok: false, error: `Horizon returned HTTP ${r.status}` });
      }
      const data = await r.json();
      const records = data?._embedded?.records || [];
      const items = records.map((op) => ({
        id: op.id,
        hash: op.transaction_hash,
        type: op.type,
        fn: op.function || null,
        amount: op.amount || op.starting_balance || null,
        asset: op.asset_type === "native" ? "XLM" : (op.asset_code || "XLM"),
        from: op.from || op.funder || op.source_account || "",
        to: op.to || op.account || "",
        createdAt: op.created_at,
        successful: op.transaction_successful !== false,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${op.transaction_hash}`,
      }));
      return sendJson(res, 200, { ok: true, account, count: items.length, items });
    }

    // SSRF-Safe Stellar SEP-2 Federation Address Resolver (name*domain.com -> G...)
    if (req.method === "GET" && url.pathname === "/api/federation") {
      if (!allowRate(ip, "federation", 30, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const q = (url.searchParams.get("q") || "").trim();
      const m = q.match(/^([a-zA-Z0-9._-]{1,64})\*([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})$/);
      if (!m) {
        return sendJson(res, 400, { ok: false, error: "Invalid Federation address (expected user*domain.com)" });
      }
      const domain = m[2].toLowerCase();
      const tomlUrl = `https://${domain}/.well-known/stellar.toml`;
      if (!isSafeWebhookUrl(tomlUrl) || !(await assertSafeUrl(tomlUrl))) {
        return sendJson(res, 400, { ok: false, error: "Blocked private/internal Federation domain" });
      }
      const tr = await fetch(tomlUrl, { redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!tr.ok) return sendJson(res, 404, { ok: false, error: `Could not read ${domain} stellar.toml (${tr.status})` });
      const declaredLen = Number(tr.headers.get("content-length") || 0);
      if (declaredLen > 256_000) {
        return sendJson(res, 400, { ok: false, error: "stellar.toml too large" });
      }
      const toml = await tr.text();
      if (toml.length > 256_000) {
        return sendJson(res, 400, { ok: false, error: "stellar.toml too large" });
      }
      const fm = toml.match(/FEDERATION_SERVER\s*=\s*"([^"]+)"/);
      if (!fm || !isSafeWebhookUrl(fm[1]) || !(await assertSafeUrl(fm[1]))) {
        return sendJson(res, 404, { ok: false, error: `${domain} does not advertise a public HTTPS FEDERATION_SERVER` });
      }
      const fedUrl = `${fm[1]}${fm[1].includes("?") ? "&" : "?"}q=${encodeURIComponent(q)}&type=name`;
      const fr = await fetch(fedUrl, { redirect: "error", signal: AbortSignal.timeout(5000) });
      const fd = await fr.json().catch(() => ({}));
      if (!fr.ok || !ADDRESS_RE.test(fd.account_id || "")) {
        return sendJson(res, 404, { ok: false, error: fd.detail || "Federation account not found" });
      }
      return sendJson(res, 200, {
        ok: true,
        stellar_address: fd.stellar_address || q,
        account_id: fd.account_id,
        memo: fd.memo || "",
        memo_type: fd.memo_type || "",
      });
    }

    if (req.method === "POST" && url.pathname === "/api/sponsor/check-in-webauthn") {
      if (!allowRate(ip, "sponsor", 30, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded. Try again shortly." });
      }
      const body = await readBody(req);
      if (!CONTRACT_RE.test(body.vaultId || "")) {
        return sendJson(res, 400, { ok: false, error: "Invalid Bell Vault contract ID" });
      }
      if (!allowWalletGasQuota(body.vaultId)) {
        return sendJson(res, 429, { ok: false, error: `Daily per-wallet gas quota (${MAX_SPONSOR_PER_WALLET_DAY} TX/day) reached` });
      }
      const authData = scBytes(body.authDataHex, 256);
      const clientData = scBytes(body.clientDataJsonHex, 1024);
      const sig = scBytes(body.sigHex, 64);
      if (Buffer.from(body.sigHex, "hex").length !== 64) {
        return sendJson(res, 400, { ok: false, error: "Signature must be 64 bytes (low-S r||s)" });
      }
      const result = await submitSponsored(body.vaultId, "check_in_webauthn", [authData, clientData, sig]);
      return sendJson(res, 200, { ok: true, mode: "webauthn-gasless", ...result });
    }

    if (req.method === "POST" && url.pathname === "/api/sponsor/check-in-passkey") {
      if (!allowRate(ip, "sponsor", 30, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded. Try again shortly." });
      }
      const body = await readBody(req);
      if (!CONTRACT_RE.test(body.vaultId || "")) {
        return sendJson(res, 400, { ok: false, error: "Invalid Bell Vault contract ID" });
      }
      if (!allowWalletGasQuota(body.vaultId)) {
        return sendJson(res, 429, { ok: false, error: `Daily per-wallet gas quota (${MAX_SPONSOR_PER_WALLET_DAY} TX/day) reached` });
      }
      const sig = scBytes(body.sigHex, 64);
      if (Buffer.from(body.sigHex, "hex").length !== 64) {
        return sendJson(res, 400, { ok: false, error: "Signature must be 64 bytes (low-S r||s)" });
      }
      const result = await submitSponsored(body.vaultId, "check_in_passkey", [sig]);
      return sendJson(res, 200, { ok: true, mode: "passkey-gasless", ...result });
    }

    if (req.method === "POST" && url.pathname === "/api/sponsor/extend") {
      if (!allowRate(ip, "sponsor", 30, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const body = await readBody(req);
      if (!CONTRACT_RE.test(body.vaultId || "")) {
        return sendJson(res, 400, { ok: false, error: "Invalid Bell Vault contract ID" });
      }
      if (!allowWalletGasQuota(body.vaultId)) {
        return sendJson(res, 429, { ok: false, error: `Daily per-wallet gas quota (${MAX_SPONSOR_PER_WALLET_DAY} TX/day) reached` });
      }
      let result;
      if (body.heir) {
        if (!ADDRESS_RE.test(body.heir)) {
          return sendJson(res, 400, { ok: false, error: "Invalid heir Stellar address" });
        }
        result = await submitSponsored(body.vaultId, "extend_heir", [Address.fromString(body.heir).toScVal()]);
      } else {
        result = await submitSponsored(body.vaultId, "extend", []);
      }
      return sendJson(res, 200, { ok: true, mode: body.heir ? "extend-heir-gasless" : "extend-gasless", ...result });
    }

    if (req.method === "POST" && url.pathname === "/api/wallet/check-in-webauthn") {
      if (!allowRate(ip, "sponsor", 30, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const body = await readBody(req);
      if (!CONTRACT_RE.test(body.walletId || "")) {
        return sendJson(res, 400, { ok: false, error: "Invalid Bell Wallet contract ID" });
      }
      if (!allowWalletGasQuota(body.walletId)) {
        return sendJson(res, 429, { ok: false, error: `Daily per-wallet gas quota (${MAX_SPONSOR_PER_WALLET_DAY} TX/day) reached` });
      }
      const result = await submitSponsored(body.walletId, "check_in_webauthn", [
        scBytes(body.authDataHex, 256),
        scBytes(body.clientDataJsonHex, 1024),
        scBytes(body.sigHex, 64),
      ]);
      return sendJson(res, 200, { ok: true, mode: "wallet-webauthn-checkin", ...result });
    }

    if (req.method === "POST" && url.pathname === "/api/wallet/check-in-passkey") {
      if (!allowRate(ip, "sponsor", 30, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const body = await readBody(req);
      if (!CONTRACT_RE.test(body.walletId || "")) {
        return sendJson(res, 400, { ok: false, error: "Invalid Bell Wallet contract ID" });
      }
      if (!/^[0-9a-fA-F]{128}$/.test(String(body.sigHex || "").trim())) {
        return sendJson(res, 400, { ok: false, error: "sigHex must be exactly 64 bytes (128 hex chars)" });
      }
      if (!allowWalletGasQuota(body.walletId)) {
        return sendJson(res, 429, { ok: false, error: `Daily per-wallet gas quota (${MAX_SPONSOR_PER_WALLET_DAY} TX/day) reached` });
      }
      const result = await submitSponsored(body.walletId, "check_in_passkey", [scBytes(body.sigHex, 64)]);
      return sendJson(res, 200, { ok: true, mode: "wallet-passkey-checkin", ...result });
    }

    if (req.method === "POST" && (url.pathname === "/api/wallet/send-passkey-raw" || url.pathname === "/api/wallet/send-passkey-webauthn")) {
      if (!allowRate(ip, "sponsor", 30, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const body = await readBody(req);
      if (!CONTRACT_RE.test(body.walletId || "") || !ADDRESS_RE.test(body.to || "")) {
        return sendJson(res, 400, { ok: false, error: "Invalid walletId or recipient" });
      }
      if (!allowWalletGasQuota(body.walletId)) {
        return sendJson(res, 429, { ok: false, error: `Daily per-wallet gas quota (${MAX_SPONSOR_PER_WALLET_DAY} TX/day) reached` });
      }
      const asset = Number(body.asset);
      if (!Number.isInteger(asset) || asset < 1 || asset > 6) {
        return sendJson(res, 400, { ok: false, error: "Invalid asset index" });
      }
      let amt;
      try {
        if (!/^\d+$/.test(String(body.amount ?? "").trim())) throw new Error("bad");
        amt = BigInt(body.amount);
      } catch {
        return sendJson(res, 400, { ok: false, error: "Invalid amount" });
      }
      if (amt <= 0n) return sendJson(res, 400, { ok: false, error: "Invalid amount" });
      const scAmt = xdr.ScVal.scvI128(new xdr.Int128Parts({
        hi: xdr.Int64.fromString((amt >> 64n).toString()),
        lo: xdr.Uint64.fromString((amt & ((1n << 64n) - 1n)).toString()),
      }));
      const isWebAuthn = url.pathname.endsWith("webauthn");
      const args = isWebAuthn
        ? [Address.fromString(body.to).toScVal(), xdr.ScVal.scvU32(asset), scAmt, scBytes(body.authDataHex, 256), scBytes(body.clientDataJsonHex, 1024), scBytes(body.sigHex, 64)]
        : [Address.fromString(body.to).toScVal(), xdr.ScVal.scvU32(asset), scAmt, scBytes(body.sigHex, 64)];
      const result = await submitSponsored(body.walletId, isWebAuthn ? "send_passkey_webauthn" : "send_passkey_raw", args);
      return sendJson(res, 200, { ok: true, mode: isWebAuthn ? "wallet-webauthn-spend" : "wallet-passkey-spend", ...result });
    }

    if (req.method === "POST" && url.pathname === "/api/wallet/instant-exit-webauthn") {
      if (!allowRate(ip, "sponsor", 15, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const body = await readBody(req, 32_768);
      if (!CONTRACT_RE.test(body.walletId || "") || !ADDRESS_RE.test(body.to || "")) {
        return sendJson(res, 400, { ok: false, error: "Invalid walletId or recipient" });
      }
      if (!allowWalletGasQuota(body.walletId)) {
        return sendJson(res, 429, { ok: false, error: `Daily per-wallet gas quota (${MAX_SPONSOR_PER_WALLET_DAY} TX/day) reached` });
      }
      const result = await submitSponsored(body.walletId, "instant_exit_all_webauthn", [
        Address.fromString(body.to).toScVal(),
        scBytes(body.authDataHex, 256),
        scBytes(body.clientDataJsonHex, 1024),
        scBytes(body.p256SigHex, 64),
        scBytes(body.mldsaSigHex, 2420),
      ]);
      return sendJson(res, 200, { ok: true, mode: "wallet-2fa-instant-exit", ...result });
    }

    if (req.method === "GET" && url.pathname === "/api/watchdog") {
      return sendJson(res, 200, {
        ok: true,
        pollIntervalSec: Math.round(POLL_INTERVAL_MS / 1000),
        latestLedger,
        watched: watched.map((w) => ({
          vaultId: w.vaultId,
          label: w.label,
          phase: PHASE_NAMES[Number(w.lastPhase)] || "Unknown",
          severity: w.lastSeverity || "PENDING",
          message: w.lastMessage || "",
          ledgersUntilVeto: w.ledgersUntilVeto ?? null,
          ledgersUntilClaim: w.ledgersUntilClaim ?? null,
          threshold: w.threshold ?? 1,
          guardianCount: w.guardianCount ?? 1,
          guardianEpoch: w.guardianEpoch ?? 0,
          passkeyEnabled: Boolean(w.passkeyEnabled),
          yieldAdapterSet: Boolean(w.yieldAdapterSet),
          yieldDeployed: String(w.yieldDeployed ?? "0"),
          nextProposalId: Number(w.nextProposalId ?? 1),
          autoExtend: w.autoExtend !== false,
          lastExtendedAt: w.lastExtendedAt || null,
          lastExtendTx: w.lastExtendTx || null,
          lastPolledAt: w.lastPolledAt || null,
          hasWebhook: Boolean(w.webhookUrl),
        })),
        alerts: alerts.slice(0, 20),
      });
    }

    if (req.method === "POST" && url.pathname === "/api/watchdog/register") {
      if (!allowRate(ip, "watchdog", 20, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const body = await readBody(req);
      const vaultId = (body.vaultId || "").trim();
      if (!CONTRACT_RE.test(vaultId)) {
        return sendJson(res, 400, { ok: false, error: "Invalid Bell Vault contract ID" });
      }
      const webhookUrl = (body.webhookUrl || "").trim();
      if (webhookUrl && !isSafeWebhookUrl(webhookUrl)) {
        return sendJson(res, 400, { ok: false, error: "Webhook must be a public HTTPS URL" });
      }
      if (watched.length >= 25 && !watched.some((w) => w.vaultId === vaultId)) {
        return sendJson(res, 400, { ok: false, error: "Watchdog capacity reached (25 vaults max on testnet)" });
      }
      // Verify it's a live Bell Vault before registering
      const status = await readVaultStatus(vaultId);

      let entry = watched.find((w) => w.vaultId === vaultId);
      const label = String(body.label || `Vault ${vaultId.slice(0, 6)}…${vaultId.slice(-4)}`).slice(0, 48);
      const existing = Boolean(entry);
      if (webhookUrl) {
        // v4.0.1: steering alert webhooks requires proof of vault ownership
        // (previously anyone knowing a vaultId could redirect CRITICAL duress alerts).
        const owner = String((status && status.owner) || "");
        const ts = Number(body.ts || 0);
        const sigHex = String(body.sigHex || "").trim().toLowerCase();
        if (!ADDRESS_RE.test(owner) || !Number.isFinite(ts) || Math.abs(Date.now() - ts) > 10 * 60_000) {
          return sendJson(res, 401, { ok: false, error: "Watchdog webhook registration requires owner proof (owner-signed ts within 10 min)" });
        }
        if (!/^[0-9a-f]{128}$/.test(sigHex)) {
          return sendJson(res, 401, { ok: false, error: "Owner signature must be 64-byte Ed25519 hex" });
        }
        let sigOk = false;
        try {
          const ownerKp = Keypair.fromPublicKey(owner);
          const msg = Buffer.from(`bell-watchdog-v1|${vaultId}|${webhookUrl}|${ts}`, "utf8");
          sigOk = ownerKp.verify(msg, Buffer.from(sigHex, "hex"));
        } catch {
          sigOk = false;
        }
        if (!sigOk) {
          return sendJson(res, 401, { ok: false, error: "Invalid owner signature — webhook unchanged" });
        }
      }

      if (!entry) {
        entry = {
          vaultId,
          label,
          webhookUrl: webhookUrl || "",
          autoExtend: body.autoExtend !== false,
          addedAt: new Date().toISOString(),
        };
        watched.push(entry);
      } else {
        entry.label = label;
        if (webhookUrl) entry.webhookUrl = webhookUrl;
        entry.autoExtend = body.autoExtend !== false;
      }
      await pollVaultEntry(entry);
      saveJson(WATCHED_FILE, watched);
      return sendJson(res, 200, { ok: true, vaultId, phase: PHASE_NAMES[entry.lastPhase], severity: entry.lastSeverity });
    }

    // Live Stellar Oracle Price Guard (Reflector-compatible + Pubnet Horizon DEX Mid-Price)
    if (req.method === "GET" && url.pathname === "/api/oracle/prices") {
      const data = await getOraclePrices();
      return sendJson(res, 200, data);
    }

    // Ephemeral Mobile Phone Passkey Bridge (QR / CTAP2 Hybrid -> Extension)
    if (req.method === "POST" && url.pathname === "/api/passkey-bridge/create") {
      if (!allowRate(ip, "pkbridge", 40, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded. Try again shortly." });
      }
      prunePasskeySessions();
      // v4.0.1: refuse new sessions instead of evicting a legitimate one (session-eviction DoS).
      if (passkeyBridgeSessions.size >= 200) {
        return sendJson(res, 429, { ok: false, error: "Passkey bridge busy — too many active sessions, retry shortly" });
      }
      const body = await readBody(req);
      const action = String(body.action || "").trim();
      const allowedActions = new Set(["register", "checkin", "send", "verify"]);
      if (!allowedActions.has(action)) {
        return sendJson(res, 400, { ok: false, error: "Invalid passkey bridge action" });
      }
      const walletId = String(body.walletId || "").trim();
      if (!CONTRACT_RE.test(walletId)) {
        return sendJson(res, 400, { ok: false, error: "Invalid Bell Wallet contract ID" });
      }
      const challengeHex = String(body.challengeHex || "").trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(challengeHex)) {
        return sendJson(res, 400, { ok: false, error: "challengeHex must be 32 bytes (64 hex chars)" });
      }
      const credIdHex = String(body.credIdHex || "").trim().toLowerCase();
      if (credIdHex && (!HEX_RE.test(credIdHex) || credIdHex.length > 512)) {
        return sendJson(res, 400, { ok: false, error: "Invalid credIdHex" });
      }
      const sid = randomBytes(16).toString("hex");
      const creatorToken = randomBytes(32).toString("hex");
      const expiresAt = Date.now() + PASSKEY_BRIDGE_TTL_MS;
      const entry = {
        sid,
        creatorToken,
        status: "pending",
        action,
        walletId,
        challengeHex,
        credIdHex,
        label: String(body.label || "Bell Wallet").slice(0, 64),
        summary: String(body.summary || "").slice(0, 160),
        expiresAt,
        result: null,
      };
      passkeyBridgeSessions.set(sid, entry);
      return sendJson(res, 200, {
        ok: true,
        sid,
        creatorToken,
        expiresAt,
        url: `https://bell.astroteam.site/wallet/p.html?s=${sid}`,
      });
    }

    const pkMatch = url.pathname.match(/^\/api\/passkey-bridge\/([0-9a-f]{32})(?:\/(complete|cancel))?$/);
    if (pkMatch) {
      const rateOk = req.method === "GET"
        ? allowRate(ip, "pkbridge-poll", 120, 60_000)
        : allowRate(ip, "pkbridge-act", 30, 5 * 60_000);
      if (!rateOk) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded. Try again shortly." });
      }
      prunePasskeySessions();
      const [, sid, sub] = pkMatch;
      const entry = passkeyBridgeSessions.get(sid);
      if (!entry) return sendJson(res, 404, { ok: false, status: "expired", error: "Passkey session expired or not found" });

      if (req.method === "GET" && !sub) {
        return sendJson(res, 200, {
          ok: true,
          sid: entry.sid,
          status: entry.status,
          action: entry.action,
          walletId: entry.walletId,
          challengeHex: entry.challengeHex,
          credIdHex: entry.credIdHex,
          label: entry.label,
          summary: entry.summary,
          expiresAt: entry.expiresAt,
          result: entry.result,
        });
      }
      if (req.method === "POST" && sub === "cancel") {
        const body = await readBody(req).catch(() => ({}));
        // v4.0.1: only the session creator (the extension holding the token) may cancel a session.
        if (!entry.creatorToken || String(body.creatorToken || "") !== entry.creatorToken) {
          return sendJson(res, 403, { ok: false, error: "Invalid passkey session creator token" });
        }
        if (entry.status === "pending") entry.status = "rejected";
        return sendJson(res, 200, { ok: true, status: entry.status });
      }
      if (req.method === "POST" && sub === "complete") {
        if (entry.status !== "pending") {
          return sendJson(res, 409, { ok: false, error: "Passkey session already completed or cancelled" });
        }
        const body = await readBody(req);
        const deviceLabel = String(body.deviceLabel || "Mobile Passkey").slice(0, 48);
        if (entry.action === "register") {
          const pk65Hex = String(body.pk65Hex || "").trim().toLowerCase();
          const credIdHex = String(body.credIdHex || "").trim().toLowerCase();
          if (!/^04[0-9a-f]{128}$/.test(pk65Hex)) {
            return sendJson(res, 400, { ok: false, error: "pk65Hex must be 65-byte uncompressed secp256r1 key (04...)" });
          }
          if (!credIdHex || !HEX_RE.test(credIdHex) || credIdHex.length > 512) {
            return sendJson(res, 400, { ok: false, error: "Invalid credential ID hex" });
          }
          const regResult = { pk65Hex, credIdHex, deviceLabel };
          const hasPop = body.authDataHex !== undefined || body.clientDataJsonHex !== undefined || body.sigHex !== undefined;
          // v4.0.1: Proof-of-Possession is mandatory — a bare key upload would let anyone
          // register a passkey they do not control.
          if (!hasPop) {
            return sendJson(res, 400, { ok: false, error: "Passkey registration requires a WebAuthn Proof-of-Possession assertion" });
          }
          {
            const authDataHex = String(body.authDataHex || "").trim().toLowerCase();
            const clientDataJsonHex = String(body.clientDataJsonHex || "").trim().toLowerCase();
            const sigHex = String(body.sigHex || "").trim().toLowerCase();
            if (!authDataHex || authDataHex.length % 2 !== 0 || !HEX_RE.test(authDataHex) || authDataHex.length > 512) {
              return sendJson(res, 400, { ok: false, error: "Invalid PoP authDataHex" });
            }
            if (!clientDataJsonHex || clientDataJsonHex.length % 2 !== 0 || !HEX_RE.test(clientDataJsonHex) || clientDataJsonHex.length > 2048) {
              return sendJson(res, 400, { ok: false, error: "Invalid PoP clientDataJsonHex" });
            }
            if (!/^[0-9a-f]{128}$/.test(sigHex)) {
              return sendJson(res, 400, { ok: false, error: "PoP sigHex must be 64-byte compact low-S secp256r1 signature" });
            }
            regResult.authDataHex = authDataHex;
            regResult.clientDataJsonHex = clientDataJsonHex;
            regResult.sigHex = sigHex;
          }
          entry.result = regResult;
        } else {
          const authDataHex = String(body.authDataHex || "").trim().toLowerCase();
          const clientDataJsonHex = String(body.clientDataJsonHex || "").trim().toLowerCase();
          const sigHex = String(body.sigHex || "").trim().toLowerCase();
          if (!authDataHex || !HEX_RE.test(authDataHex) || authDataHex.length > 512) {
            return sendJson(res, 400, { ok: false, error: "Invalid authDataHex" });
          }
          if (!clientDataJsonHex || !HEX_RE.test(clientDataJsonHex) || clientDataJsonHex.length > 2048) {
            return sendJson(res, 400, { ok: false, error: "Invalid clientDataJsonHex" });
          }
          if (!/^[0-9a-f]{128}$/.test(sigHex)) {
            return sendJson(res, 400, { ok: false, error: "sigHex must be 64-byte compact low-S secp256r1 signature" });
          }
          entry.result = { authDataHex, clientDataJsonHex, sigHex, deviceLabel };
        }
        entry.status = "completed";
        return sendJson(res, 200, { ok: true, status: "completed" });
      }
    }

    // Live Stellar DEX Strict-Send Swap Quote (Bidirectional XLM <-> USDC / EURC with raw Horizon path)
    if (req.method === "GET" && url.pathname === "/api/dex/quote") {
      if (!allowRate(ip, "dex_quote", 60, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const from = (url.searchParams.get("from") || "XLM").toUpperCase();
      const to = (url.searchParams.get("to") || "USDC").toUpperCase();
      const amount = Number(url.searchParams.get("amount") || "10");
      const rawSlip = Number(url.searchParams.get("slippageBps") || "100");
      const slippageBps = Number.isFinite(rawSlip) ? Math.min(500, Math.max(10, Math.round(rawSlip))) : 100;
      const allowed = new Set(["XLM", "USDC", "EURC"]);
      if (!allowed.has(from) || !allowed.has(to) || from === to || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
        return sendJson(res, 400, { ok: false, error: "Invalid swap pair or amount (supported: XLM, USDC, EURC)" });
      }
      const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
      const oracle = await getOraclePrices();
      const usdMap = { XLM: oracle.xlmUsd, USDC: oracle.usdcUsd, EURC: oracle.eurcUsd };
      let rate = (usdMap[from] / usdMap[to]) * 0.997; // 30 bps reference fee
      let route = [`${from}`, `${to} (Reference Oracle)`];
      let rawPath = [];
      let testnetPoolAvailable = false;
      try {
        let qs = "";
        if (from === "XLM" && to === "USDC") {
          qs = `source_asset_type=native&source_amount=${encodeURIComponent(amount.toFixed(7))}&destination_assets=USDC:${USDC_ISSUER}`;
        } else if (from === "USDC" && to === "XLM") {
          qs = `source_asset_type=credit_alphanum4&source_asset_code=USDC&source_asset_issuer=${USDC_ISSUER}&source_amount=${encodeURIComponent(amount.toFixed(7))}&destination_assets=native`;
        }
        if (qs) {
          const hr = await fetch(`${HORIZON_URL}/paths/strict-send?${qs}`, { signal: AbortSignal.timeout(4500) });
          if (hr.ok) {
            const hj = await hr.json();
            const best = (hj?._embedded?.records || []).find((r) => Number(r.destination_amount) > 0);
            if (best) {
              rate = Number(best.destination_amount) / amount;
              rawPath = (best.path || []).map((p) => ({
                asset_type: p.asset_type,
                asset_code: p.asset_code || null,
                asset_issuer: p.asset_issuer || null,
              }));
              route = [from, ...rawPath.map((p) => p.asset_code || "XLM"), `${to} (Horizon DEX)`];
              testnetPoolAvailable = true;
            }
          }
        }
      } catch {}
      const estimatedOut = Number((amount * rate).toFixed(4));
      const minOut = Number((estimatedOut * (1 - slippageBps / 10_000)).toFixed(4));
      return sendJson(res, 200, {
        ok: true,
        from,
        to,
        amountIn: amount,
        estimatedOut,
        minOut,
        rate: Number(rate.toFixed(6)),
        slippageBps,
        route,
        rawPath,
        networkFeeXlm: "0.0001",
        testnetPoolAvailable,
        pegStatus: oracle.pegStatus,
        updatedAt: oracle.updatedAt,
      });
    }

    // Real HTTP 402 (x402) Paid API Endpoint for Bell Wallet AI Agent Sub-Cards
    if ((req.method === "GET" || req.method === "POST") && url.pathname === "/api/x402/market-intel") {
      if (!allowRate(ip, "x402", 40, 5 * 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded." });
      }
      const merchant = sponsorKp.publicKey();
      const txHash = String(req.headers["x-payment-tx"] || url.searchParams.get("tx") || "").trim().toLowerCase();

      if (!txHash) {
        res.setHeader("www-authenticate", `x402 realm="bell-wallet-intel", network="stellar-testnet", payTo="${merchant}", amount="10000000"`);
        return sendJson(res, 402, {
          ok: false,
          status: 402,
          x402Version: 1,
          error: "Payment Required — pay 1.00 XLM via Bell Wallet AI Agent Sub-Card (subcard_pay) and retry with header X-Payment-Tx: <txHash>",
          accepts: [
            {
              scheme: "stellar-subcard-x402",
              network: "stellar-testnet",
              asset: "XLM",
              amountStroops: "10000000",
              amountDisplay: "1.00 XLM",
              payTo: merchant,
              resource: "/api/x402/market-intel",
              description: "Bell Wallet Live Post-Quantum Risk & Stellar Oracle Intelligence Feed",
              maxTimeoutSeconds: 180,
            },
          ],
        });
      }

      if (!/^[0-9a-f]{64}$/.test(txHash)) {
        return sendJson(res, 400, { ok: false, error: "Invalid X-Payment-Tx hash (must be 64 hex chars)" });
      }
      if (x402UsedTxs.includes(txHash) || x402InFlight.has(txHash)) {
        return sendJson(res, 409, { ok: false, error: "Payment transaction already redeemed (anti-replay guard)" });
      }
      x402InFlight.add(txHash);
      const x402Fail = (code, payload) => {
        x402InFlight.delete(txHash);
        return sendJson(res, code, payload);
      };

      // Verify on-chain Stellar/Soroban settlement, recipient binding, AND exact amount >= 1.00 XLM
      const tx = await server.getTransaction(txHash);
      if (!tx || tx.status !== "SUCCESS") {
        return x402Fail(402, { ok: false, status: 402, error: `Transaction not confirmed on Stellar Testnet (status=${tx?.status || "NOT_FOUND"})` });
      }
      const paidStroops = verifyX402XlmPaymentStroops(tx, merchant);
      if (paidStroops < REQUIRED_X402_STROOPS) {
        return x402Fail(402, {
          ok: false,
          status: 402,
          error: `Transaction ${txHash.slice(0, 10)}… paid ${paidStroops.toString()} stroops to ${merchant}; required >= ${REQUIRED_X402_STROOPS.toString()} stroops (1.00 XLM)`,
        });
      }

      x402InFlight.delete(txHash);
      x402UsedTxs.unshift(txHash);
      // v4.0.1: every redeemed hash is persisted forever (the old 500-entry slice allowed replay).
      saveJson(X402_FILE, x402UsedTxs);
      stats.x402PaidCalls = (stats.x402PaidCalls || 0) + 1;
      saveJson(STATS_FILE, stats);

      const oracle = await getOraclePrices();
      res.setHeader("x-payment-receipt", `${txHash}:${tx.ledger}`);
      return sendJson(res, 200, {
        ok: true,
        paid: true,
        protocol: "x402-stellar-subcard-v1",
        receipt: {
          txHash,
          ledger: tx.ledger,
          paidTo: merchant,
          verifiedOnChain: true,
          redeemedAt: new Date().toISOString(),
        },
        intelligence: {
          oracle,
          quantumReadiness: {
            protocol: "Stellar Protocol 30 (CAP-87)",
            algorithm: "NIST FIPS 204 ML-DSA-44",
            watchedVaults: watched.length,
            activeThreatLevel: oracle.pegStatus === "DEPEG_ALERT" ? "ELEVATED_DEPEG" : "LOW_NOMINAL",
            recommendedAction: oracle.recommendFastExit
              ? "TRIGGER_INSTANT_EXIT_AUTO_UNWIND"
              : "KEEP_PQ_SHIELD_AND_AUTO_YIELD_ACTIVE",
          },
        },
      });
    }

    return sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (err) {
    const status = err?.statusCode || 500;
    return sendJson(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

function xlmAmountToStroops(amountStr) {
  const s = String(amountStr || "").trim();
  const m = s.match(/^(\d+)(?:\.(\d{1,7}))?$/);
  if (!m) return 0n;
  const whole = BigInt(m[1]);
  const frac = BigInt((m[2] || "").padEnd(7, "0"));
  return whole * 10_000_000n + frac;
}

function verifyX402XlmPaymentStroops(tx, merchantPub) {
  let totalPaid = 0n;

  // 1) Parse TransactionEnvelope XDR and verify classic native XLM payment operations to merchantPub
  if (tx.envelopeXdr) {
    try {
      const parsed = TransactionBuilder.fromXDR(tx.envelopeXdr, NETWORK_PASSPHRASE);
      const inner = parsed?.innerTransaction || parsed;
      const txSource = inner?.source || "";
      for (const op of inner?.operations || []) {
        const opSource = op.source || txSource;
        if (
          op.type === "payment" &&
          op.destination === merchantPub &&
          opSource !== merchantPub &&
          op.asset?.isNative?.()
        ) {
          totalPaid += xlmAmountToStroops(op.amount);
        }
      }
    } catch {}
  }

  // 2) Verify authoritative native XLM SAC transfer events (e.g. Bell Wallet subcard_pay / send)
  const eventGroups = tx.events?.contractEventsXdr || [];
  for (const group of eventGroups) {
    const list = Array.isArray(group) ? group : [group];
    for (const ev of list) {
      try {
        if (ev?.type?.name !== "contract") continue;
        const cidRaw = ev.contractId?.value ?? ev.contractId;
        if (!cidRaw) continue;
        const contractId = StrKey.encodeContract(Buffer.from(cidRaw));
        if (contractId !== NATIVE_XLM_SAC_ID) continue;
        const v0 = ev.body?.v0 ?? (typeof ev.body?.value === "function" ? ev.body.value() : ev.body?.value);
        const topics = v0?.topics || [];
        if (topics.length < 3) continue;
        const eventName = scValToNative(topics[0]);
        if (eventName !== "transfer") continue;
        const fromAddr = scValToNative(topics[1]);
        const toAddr = scValToNative(topics[2]);
        if (toAddr !== merchantPub || fromAddr === merchantPub) continue;
        const rawData = scValToNative(v0.data);
        const amt = typeof rawData === "bigint"
          ? rawData
          : (rawData && typeof rawData === "object" && typeof rawData.amount === "bigint" ? rawData.amount : 0n);
        if (amt > 0n) totalPaid += amt;
      } catch {}
    }
  }

  return totalPaid;
}

async function getOraclePrices() {
  if (oracleCache.data && Date.now() - oracleCache.ts < 30_000) return oracleCache.data;
  let xlmUsd = 0.285;
  let spreadBps = 12;
  let source = "Stellar Horizon DEX (fallback reference)";
  try {
    const u = "https://horizon.stellar.org/order_book?selling_asset_type=native&buying_asset_type=credit_alphanum4&buying_asset_code=USDC&buying_asset_issuer=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN&limit=3";
    const r = await fetch(u, { signal: AbortSignal.timeout(4500) });
    if (r.ok) {
      const ob = await r.json();
      const bestBid = Number(ob?.bids?.[0]?.price || 0);
      const bestAsk = Number(ob?.asks?.[0]?.price || 0);
      if (bestBid > 0 && bestAsk > 0) {
        xlmUsd = Number(((bestBid + bestAsk) / 2).toFixed(5));
        spreadBps = Math.max(1, Math.round(((bestAsk - bestBid) / xlmUsd) * 10000));
        source = "Live Stellar Horizon XLM/USDC Orderbook";
      }
    }
  } catch {}

  // Live USDC/USD peg check (CoinGecko -> Coinbase fallback; honest pegVerified flag)
  let usdcUsd = null;
  let eurcUsd = null;
  let pegVerified = false;
  let usdcSource = "unverified-fallback";
  try {
    const cg = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=usd-coin,euro-coin&vs_currencies=usd",
      { signal: AbortSignal.timeout(4000) },
    );
    if (cg.ok) {
      const j = await cg.json();
      const uVal = Number(j?.["usd-coin"]?.usd);
      const eVal = Number(j?.["euro-coin"]?.usd);
      if (Number.isFinite(uVal) && uVal > 0) {
        usdcUsd = Number(uVal.toFixed(5));
        pegVerified = true;
        usdcSource = "CoinGecko Live USDC/USD";
      }
      if (Number.isFinite(eVal) && eVal > 0) {
        eurcUsd = Number(eVal.toFixed(5));
      }
    }
  } catch {}
  if (!pegVerified) {
    try {
      const cb = await fetch("https://api.coinbase.com/v2/prices/USDC-USD/spot", {
        signal: AbortSignal.timeout(4000),
      });
      if (cb.ok) {
        const j = await cb.json();
        const uVal = Number(j?.data?.amount);
        if (Number.isFinite(uVal) && uVal > 0) {
          usdcUsd = Number(uVal.toFixed(5));
          pegVerified = true;
          usdcSource = "Coinbase Live USDC/USD";
        }
      }
    } catch {}
  }

  const effectiveUsdcUsd = usdcUsd ?? 1.0;
  const effectiveEurcUsd = eurcUsd ?? 1.085;
  const depegAlert = (pegVerified && Math.abs(effectiveUsdcUsd - 1.0) > 0.015) || spreadBps > 450;
  const pegStatus = depegAlert ? "DEPEG_ALERT" : (pegVerified ? "HEALTHY" : "UNVERIFIED_REFERENCE");
  const data = {
    ok: true,
    source: pegVerified ? `${source} + ${usdcSource}` : source,
    updatedAt: new Date().toISOString(),
    xlmUsd,
    usdcUsd: effectiveUsdcUsd,
    eurcUsd: effectiveEurcUsd,
    pegVerified,
    usdcSource,
    spreadBps,
    pegStatus,
    recommendFastExit: depegAlert,
  };
  oracleCache = { ts: Date.now(), data };
  return data;
}

async function boot() {
  stats = loadJson(STATS_FILE, stats);
  watched = loadJson(WATCHED_FILE, []);
  alerts = loadJson(ALERTS_FILE, []);
webhookRetryQueue = loadJson(WEBHOOK_RETRY_FILE, []);
  x402UsedTxs = loadJson(X402_FILE, []);
  // v4.0.1: durable per-wallet gas quota + periodic in-memory limiter pruning.
  try {
    const storedQuota = loadJson(QUOTA_FILE, {});
    for (const [k, v] of Object.entries(storedQuota || {})) {
      if (Number.isFinite(Number(v))) walletQuotaMap.set(k, Number(v));
    }
  } catch {
    /* corrupt quota file is non-fatal */
  }
  pruneQuotaMap();
  const pruneTimer = setInterval(pruneRateBuckets, 60_000);
  if (typeof pruneTimer.unref === "function") pruneTimer.unref();

  const defaultId = detectDefaultVaultId();
  if (defaultId && !watched.some((w) => w.vaultId === defaultId)) {
    watched.unshift({
      vaultId: defaultId,
      label: "Bell Vault v1.0.0 Reference",
      webhookUrl: "",
      autoExtend: true,
      addedAt: new Date().toISOString(),
    });
  }

  await initSponsor();
  httpServer.listen(PORT, BIND_HOST, () => {
    console.log(`[bell-relayer] listening on http://${BIND_HOST}:${PORT} | sponsor=${sponsorKp.publicKey()}`);
  });
  runWatchdogSweep().catch((e) => console.error("[watchdog]", e.message));
  setInterval(() => {
    runWatchdogSweep().catch((e) => console.error("[watchdog]", e.message));
  }, POLL_INTERVAL_MS);
}

boot().catch((err) => {
  console.error("[bell-relayer] fatal boot error:", err);
  process.exit(1);
});
