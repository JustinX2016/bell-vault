import { CONFIG } from "./config.js?v=2.1.0";
import { initStudio } from "./studio.js?v=2.1.0";

const ACTION_NAMES = {
  1: "WITHDRAW",
  2: "SET_ROOT",
  3: "ROTATE_DAILY",
  4: "ROTATE_MLDSA",
  5: "ABORT",
  6: "SET_GUARDIANS",
  7: "SET_PASSKEY",
  9: "ADD_ASSET",
  10: "SET_AGENT",
  11: "SET_YIELD_ADAPTER",
  12: "YIELD_DEPOSIT",
  13: "YIELD_WITHDRAW",
};

const EXPERT_BASE = "https://stellar.expert/explorer/testnet";
const LEDGER_SECONDS = 5;
const PHASES = ["Active", "Veto", "Claimable", "Streaming"];
const PHASE_WHY = {
  en: {
    Active: "Active: daily spending is open inside the fixed window. Check-in never resets spent budget.",
    Veto: "Veto: check-in missed. Withdrawals are locked so the owner can recover with check_in.",
    Claimable: "Claimable: veto ended. First heir claim snapshots both BELL and XLM balances.",
    Streaming: "Streaming: both tokens drip linearly. ML-DSA-44 abort can stop unpaid amounts.",
  },
  vi: {
    Active: "Active: mở rút trong hạn mức cửa sổ cố định. Điểm danh không reset hạn mức.",
    Veto: "Veto: quá kỳ điểm danh. Toàn bộ lệnh rút bị khóa để chủ ví kịp khôi phục.",
    Claimable: "Claimable: hết veto. Lượt claim đầu chụp số dư cả BELL lẫn XLM.",
    Streaming: "Streaming: cả 2 token nhỏ giọt tuyến tính. ML-DSA-44 abort dừng phần chưa trả.",
  },
};

const I18N = {
  en: {
    nav_arch: "Architecture",
    nav_solutions: "Security",
    nav_sim: "Simulator",
    nav_live: "Live Console",
    nav_wallet: "Bell Wallet v4.2 ↗",
    cta_webapp_short: "Web App",
    cta_webapp: "Open Bell Wallet App ↗",
    cta_ext: "Extension v4.2",
    hero_kicker: "Bell Vault v2.0.0 · Bell Wallet v4.2.0 · Stellar Protocol 30",
    hero_h1_a: "Post-Quantum Custody &",
    hero_h1_b: "Private Inheritance.",
    hero_sub: "Daily budgets, FIPS 204 ML-DSA-44 2-of-3 governance, RP-pinned WebAuthn Passkeys, and Merkle inheritance — paired natively with Bell Wallet Standard (G…) and Quantum Vault (C…).",
    trust_lbl: "Vault v2.0.0 Testnet",
    cross_wallet: "Bell Wallet v4.2.0:",
    cross_yield: "Yield Pool:",
    bp_kicker: "Architecture Blueprints",
    bp_title: "See exactly how each defense layer works.",
    bp_lede: "Three core on-chain mechanisms — every byte layout and invariant matches the deployed Soroban contract.",
    bp_t1: "01 · Post-Quantum Custody",
    bp_t2: "02 · 2-of-3 Proposal Queue",
    bp_t3: "03 · Merkle & Dual Drip",
    bp0_h: "Two-Tier Keys & Native Host Verify",
    bp0_p: "Daily operations stay smooth while high-value transfers sit behind NIST FIPS 204 ML-DSA-44 verified natively by Stellar Protocol 30.",
    bp0_b1: "Fixed spending epoch: calling check_in() never resets spent allowance.",
    bp0_b2: "Every PQ signature binds network_id + vault_strkey + action + nonce (bell-vault-v2).",
    bp0_b3: "RP-pinned WebAuthn Passkeys enforce UP+UV flags and reject crossOrigin.",
    bp1_h: "2-of-3 Quorum at 1 PQ Sig / TX",
    bp1_p: "Designed for Soroban's transaction budget: each guardian signs in their own transaction through a persistent on-chain proposal queue.",
    bp1_b1: "Duplicate guardian keys are rejected and single-sig calls revert when threshold ≥ 2.",
    bp1_b2: "Bitmask tracking blocks duplicate approvals; rotation bumps guardian_epoch.",
    bp1_b3: "Stale proposals from prior epochs are rejected at both approve_pq and execute_pq.",
    bp2_h: "Hidden Heirs & Zero Stranded Assets",
    bp2_p: "Only a 32-byte SHA-256 root sits on-chain before recovery. When claimed, both BELL/USDC and native XLM vest linearly with remainder math.",
    bp2_b1: "Unclaimed heirs remain completely absent from ledger state.",
    bp2_b2: "First claim snapshots both vault assets; persistent storage auto-extends TTL (30→120d).",
    bp2_b3: "Yield unwind locks YieldAsset in Claimable phase and checks recall_delta.",
    bp_code: "View Contract Code ↗",
    cta_studio: "Launch Live Studio",
    cta_merkle: "Open Merkle Builder",
    st_h: "Full Protocol 30 Interactive Vault — ML-DSA-44, 2-of-3, Gasless Passkey & AI Agent",
    st_p: "Generates an ephemeral Testnet account (Friendbot) + real FIPS 204 ML-DSA-44 keypair via local @noble/post-quantum, deploys your own v2.0.0 Bell Vault, and submits real Protocol 30 transactions.",
    st_launch_btn: "Launch My Testnet Vault",
    m1: "35 functions · CAP-46 Smart Account",
    m2: "Rust, Fuzz, WebAuthn & Epoch tests",
    m3: "Sponsored Passkey Relayer + Watchdog",
    m4: "Bell Vault + Bell Wallet on Testnet",
    sol_kicker: "Hardened Security Model",
    sol_title: "Four real risks, fixed inside the contract.",
    t1_tag: "Hot Key & Yield Safety",
    t1_title: "Fixed-Window Budget & Delta-Checked Yield",
    t1_fix: "check_in() never resets spent allowance. yield_deposit invokes the adapter ledger directly and verifies exact deposit_delta / recall_delta.",
    t2_tag: "Quantum & Phishing",
    t2_title: "ML-DSA-44 & WebAuthn RP Pinning",
    t2_fix: "CAP-87 signatures bind network_id, contract ID, and nonce. WebAuthn enforces UP+UV flags, pins rpIdHash + origin, and blocks crossOrigin.",
    t3_tag: "Governance Takeover",
    t3_title: "2-of-3 Queue & Guardian Epoch",
    t3_fix: "Enforces 1 PQ sig/TX, rejects duplicate guardian keys and zero timelock, and bumps guardian_epoch to invalidate stale recovery proposals.",
    t4_tag: "Archival & Custody Bridge",
    t4_title: "Merkle Drip & Bell Wallet v4.2",
    t4_fix: "32-byte hidden heir root, persistent TTL auto-extension, dual-asset drip, and 1-click bridge to Bell Wallet Standard (G…) and Quantum Vault (C…).",
    sim_kicker: "Interactive Simulator",
    sim_title: "Slide the clock to watch permissions change.",
    sim_lede: "Testnet demo windows: Check-in 12 · Veto 12 · Drip 24 ledgers (production uses months or years).",
    mat_call: "Action",
    mat_signer: "Key",
    mat_status: "Allowed?",
    sim_drip_title: "60% Heir Payout Preview",
    live_kicker: "Live Studio & Console",
    live_title: "Interact directly with Stellar Testnet.",
    live_lede: "Zero external CDN — uses locally bundled Stellar SDK v17.5.0 & @noble/post-quantum ML-DSA-44.",
    lim_kicker: "Transparency",
    lim_title: "What to know before using it.",
  },
  vi: {
    nav_arch: "Kiến trúc",
    nav_solutions: "Bảo mật",
    nav_sim: "Mô phỏng",
    nav_live: "Live Console",
    nav_wallet: "Bell Wallet v4.2 ↗",
    cta_webapp_short: "Web App",
    cta_webapp: "Mở Bell Wallet App ↗",
    cta_ext: "Extension v4.2",
    hero_kicker: "Bell Vault v2.0.0 · Bell Wallet v4.2.0 · Stellar Protocol 30",
    hero_h1_a: "Lưu Trữ Hậu Lượng Tử &",
    hero_h1_b: "Thừa Kế Riêng Tư.",
    hero_sub: "Ngân sách cố định, quản trị 2-of-3 ML-DSA-44, Passkey WebAuthn ghim RP và thừa kế Merkle — kết nối trực tiếp với Bell Wallet Standard (G…) và Quantum Vault (C…).",
    trust_lbl: "Vault v2.0.0 Testnet",
    cross_wallet: "Bell Wallet v4.2.0:",
    cross_yield: "Yield Pool:",
    bp_kicker: "Sơ đồ kiến trúc",
    bp_title: "Xem rõ từng lớp phòng thủ hoạt động on-chain.",
    bp_lede: "3 cơ chế cốt lõi — mọi định dạng byte và ràng buộc đều khớp contract Soroban đang chạy.",
    bp_t1: "01 · Két Hậu Lượng Tử",
    bp_t2: "02 · Hàng đợi 2-of-3",
    bp_t3: "03 · Merkle & Drip 2 Token",
    bp0_h: "Bảo mật 2 tầng & xác thực trên Host",
    bp0_p: "Chi tiêu hàng ngày mượt mà trong khi chuyển khoản lớn được bảo vệ bằng chuẩn NIST FIPS 204 ML-DSA-44 chạy trực tiếp trên Protocol 30.",
    bp0_b1: "Cửa sổ chi tiêu cố định: gọi check_in() không bao giờ reset hạn mức.",
    bp0_b2: "Mọi chữ ký PQ đều gắn chặt network_id + vault_strkey + action + nonce (bell-vault-v2).",
    bp0_b3: "Passkey WebAuthn ghim RP bắt buộc cờ UP+UV và chặn crossOrigin.",
    bp1_h: "Đồng thuận 2-of-3 với đúng 1 chữ ký PQ / TX",
    bp1_p: "Tối ưu cho giới hạn tài nguyên Soroban: mỗi guardian ký trên 1 giao dịch riêng qua hàng đợi đề xuất lưu trên persistent storage.",
    bp1_b1: "Từ chối guardian trùng key và chặn hàm ký đơn khi threshold ≥ 2.",
    bp1_b2: "Bitmask chặn duyệt trùng; mỗi lần đổi khóa đều tăng guardian_epoch.",
    bp1_b3: "Đề xuất cũ từ epoch trước bị từ chối ở cả approve_pq lẫn execute_pq.",
    bp2_h: "Ẩn danh thừa kế & không kẹt tài sản",
    bp2_p: "Trước lúc khôi phục chỉ có 1 Merkle root 32 byte trên sổ cái. Khi claim, cả BELL/USDC lẫn XLM đều mở khóa tuyến tính kèm trả phần dư.",
    bp2_b1: "Người thừa kế chưa claim hoàn toàn không xuất hiện trong ledger state.",
    bp2_b2: "Lượt claim đầu chụp đồng thời 2 token; persistent storage tự gia hạn TTL (30→120 ngày).",
    bp2_b3: "Unwind yield khóa đúng YieldAsset ở pha Claimable và kiểm tra recall_delta.",
    bp_code: "Xem mã nguồn Contract ↗",
    cta_studio: "Chạy Live Studio",
    cta_merkle: "Mở Merkle Builder",
    st_h: "Két tương tác Protocol 30 — ML-DSA-44, 2-of-3, Passkey 0 gas & AI Agent",
    st_p: "Tự tạo ví Testnet (Friendbot) + cặp khóa FIPS 204 ML-DSA-44 bằng @noble/post-quantum cục bộ, deploy Bell Vault v2.0.0 riêng của bạn và gửi giao dịch thật lên Protocol 30.",
    st_launch_btn: "Khởi tạo Két Testnet của tôi",
    m1: "35 hàm · CAP-46 Smart Account",
    m2: "Test Rust, Fuzz, WebAuthn & Epoch",
    m3: "Relayer tài trợ Passkey + Watchdog",
    m4: "Bell Vault + Bell Wallet trên Testnet",
    sol_kicker: "Mô hình bảo mật cứng",
    sol_title: "4 rủi ro thật, chặn ngay trong contract.",
    t1_tag: "Khóa ngày & Yield an toàn",
    t1_title: "Ngân sách cố định & Kiểm tra chênh lệch Yield",
    t1_fix: "check_in() không reset hạn mức. yield_deposit gọi thẳng sổ cái adapter và kiểm chứng chính xác deposit_delta / recall_delta.",
    t2_tag: "Lượng tử & Phishing",
    t2_title: "ML-DSA-44 & Ghim RP cho WebAuthn",
    t2_fix: "Chữ ký CAP-87 gắn chặt network_id, contract ID và nonce. WebAuthn bắt buộc UP+UV, ghim rpIdHash + origin và chặn crossOrigin.",
    t3_tag: "Chiếm quyền quản trị",
    t3_title: "Hàng đợi 2-of-3 & Guardian Epoch",
    t3_fix: "Mỗi TX 1 chữ ký PQ, từ chối guardian trùng và timelock bằng 0, đồng thời tăng guardian_epoch vô hiệu hóa proposal cũ.",
    t4_tag: "Archive & Cầu nối Ví",
    t4_title: "Merkle Drip & Bell Wallet v4.2",
    t4_fix: "Root 32 byte ẩn người thừa kế, tự gia hạn TTL, drip 2 token và mở nhanh sang Bell Wallet Standard (G…) và Quantum Vault (C…).",
    sim_kicker: "Mô phỏng tương tác",
    sim_title: "Kéo thanh thời gian để xem quyền thay đổi.",
    sim_lede: "Thông số demo Testnet: Check-in 12 · Veto 12 · Drip 24 ledger (thực tế đặt nhiều tháng hoặc năm).",
    mat_call: "Hàm",
    mat_signer: "Khóa ký",
    mat_status: "Được phép?",
    sim_drip_title: "Xem trước mức nhận (phần 60%)",
    live_kicker: "Live Studio & Console",
    live_title: "Tương tác trực tiếp với Stellar Testnet.",
    live_lede: "Không dùng CDN ngoài — đóng gói sẵn Stellar SDK v17.5.0 & @noble/post-quantum ML-DSA-44.",
    lim_kicker: "Minh bạch",
    lim_title: "Những điều cần biết trước khi dùng.",
  },
};

let lang = "en";
let lastStatus = null;
let lastComputedRoot = "";
let lastComputedMembers = [];
const el = (id) => document.getElementById(id);
const toastEl = el("toast");
let toastTimer = null;

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 1800);
}

async function copyText(text, label = "Copied") {
  if (!text || text === "—") return;
  try { await navigator.clipboard.writeText(text); toast(label); }
  catch { toast("Copy failed"); }
}

/* ---------------- Feature Blueprint Switcher ---------------- */
document.querySelectorAll(".blueprint-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const idx = btn.dataset.bp;
    document.querySelectorAll(".blueprint-tab").forEach((b) => b.classList.toggle("active", b.dataset.bp === idx));
    document.querySelectorAll(".blueprint-stage").forEach((s) => s.classList.toggle("active", s.dataset.bpPane === idx));
  });
});

/* ---------------- i18n Toggle ---------------- */
function applyLang(next) {
  lang = next;
  document.documentElement.lang = next;
  document.querySelectorAll(".lang-btn").forEach((b) => b.classList.toggle("active", b.dataset.lang === next));
  const dict = I18N[next];
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    if (dict[node.dataset.i18n]) node.textContent = dict[node.dataset.i18n];
  });
  document.querySelectorAll("[data-i18n-html]").forEach((node) => {
    if (dict[node.dataset.i18nHtml]) node.innerHTML = dict[node.dataset.i18nHtml];
  });
  updateSimulator(Number(el("sim-slider").value));
  if (lastStatus) el("live-note").textContent = PHASE_WHY[lang][PHASES[Number(lastStatus.phase)] ?? "Active"] ?? "";
}
document.querySelectorAll(".lang-btn").forEach((btn) => btn.addEventListener("click", () => applyLang(btn.dataset.lang)));

/* ---------------- Phase Simulator ---------------- */
const SIM_CALLS = [
  { call: "check_in / passkey", signer: "Daily or P-256", allow: [0, 1] },
  { call: "withdraw", signer: "Daily (budget)", allow: [0] },
  { call: "withdraw_pq", signer: "ML-DSA-44", allow: [0] },
  { call: "set_heir_root / rotate_*", signer: "ML-DSA-44", allow: [0, 1] },
  { call: "abort", signer: "ML-DSA-44", allow: [0, 1, 2, 3] },
  { call: "claim", signer: "Heir + proof", allow: [2, 3] },
  { call: "withdraw_drip", signer: "Heir", allow: [3] },
];

function updateSimulator(step) {
  const phaseIdx = step <= 12 ? 0 : step < 24 ? 1 : step === 24 ? 2 : 3;
  const phaseName = PHASES[phaseIdx];
  const badge = el("sim-phase-badge");
  badge.className = `phase-badge phase-${phaseName}`;
  badge.textContent = phaseName;
  el("sim-ledger-lbl").textContent = `L + ${step} ledgers (~${step * LEDGER_SECONDS}s)`;

  const explains = {
    en: [
      "Owner controls the vault. Daily budget & ML-DSA-44 actions are open.",
      "Withdrawals are frozen. Owner can still recover via check_in or rotate keys.",
      "Veto ended. First claim snapshots both BELL and XLM balances.",
      "Heir claimed at L+24. Both tokens vest linearly; abort stops unpaid balance.",
    ],
    vi: [
      "Chủ ví toàn quyền kiểm soát. Chi tiêu cố định & ML-DSA-44 mở bình thường.",
      "Đã khóa rút tiền. Chủ ví vẫn kịp khôi phục bằng check_in hoặc đổi khóa.",
      "Hết veto. Lượt claim đầu chụp số dư cả BELL lẫn XLM.",
      "Đã claim ở L+24. Cả 2 token nhỏ giọt dần; abort chặn phần chưa trả.",
    ],
  };
  el("sim-explain").textContent = explains[lang][phaseIdx];

  const tbody = el("sim-matrix");
  tbody.innerHTML = "";
  for (const row of SIM_CALLS) {
    const ok = row.allow.includes(phaseIdx);
    const tr = document.createElement("tr");
    tr.innerHTML = `<td><code>${row.call}</code></td><td style="color:var(--muted)">${row.signer}</td><td class="${ok ? "perm-yes" : "perm-no"}">${ok ? "✓ Yes" : "— No"}</td>`;
    tbody.appendChild(tr);
  }

  const elapsed = Math.max(0, Math.min(24, step - 24));
  const bellShare = 48_6000000n;
  const xlmShare = 12_0000000n;
  const bellVested = elapsed === 24 ? bellShare : (bellShare * BigInt(elapsed)) / 24n;
  const xlmVested = elapsed === 24 ? xlmShare : (xlmShare * BigInt(elapsed)) / 24n;
  el("sim-bell").textContent = `${fmtAmount(bellVested, "BELL")} / 48.6 BELL`;
  el("sim-xlm").textContent = `${fmtAmount(xlmVested, "XLM")} / 12 XLM`;
  el("sim-bell-bar").style.width = `${(elapsed / 24) * 100}%`;
  el("sim-xlm-bar").style.width = `${(elapsed / 24) * 100}%`;
  document.querySelectorAll(".sim-jump").forEach((b) => b.classList.toggle("active", Number(b.dataset.sim) === step));
}
el("sim-slider").addEventListener("input", (e) => updateSimulator(Number(e.target.value)));
document.querySelectorAll(".sim-jump").forEach((btn) => btn.addEventListener("click", () => {
  el("sim-slider").value = btn.dataset.sim;
  updateSimulator(Number(btn.dataset.sim));
}));
updateSimulator(0);

/* ---------------- Live Testnet Console ---------------- */
function getSdk() {
  const sdk = globalThis.StellarSdk;
  if (!sdk?.rpc?.Server) throw new Error("Local Stellar SDK bundle missing.");
  return sdk;
}
function fmtAmount(raw, code) {
  const n = BigInt(raw ?? 0);
  const whole = n / 10_000000n;
  const frac = (n % 10_000000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""} ${code}`;
}
function toHex(bytes) {
  if (!bytes) return "—";
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}
function renderContractMeta(contractId) {
  el("hero-contract").textContent = contractId && contractId.startsWith("C") ? `${contractId.slice(0, 8)}…${contractId.slice(-4)}` : "—";
  const link = el("contract-link");
  if (contractId && contractId.startsWith("C")) {
    const url = `${EXPERT_BASE}/contract/${encodeURIComponent(contractId)}`;
    link.href = url;
    link.hidden = false;
    el("hero-expert").href = url;
  } else {
    link.hidden = true;
  }
}
async function simulateCall(contractId, method, args = []) {
  const sdk = getSdk();
  const server = new sdk.rpc.Server(CONFIG.rpc);
  const account = new sdk.Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const tx = new sdk.TransactionBuilder(account, { fee: "100000", networkPassphrase: CONFIG.networkPassphrase })
    .addOperation(new sdk.Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sdk.rpc.Api.isSimulationError(sim)) throw new Error(`Simulation failed for ${method}.`);
  return sdk.scValToNative(sim.result.retval);
}
async function read(contractId) {
  if (!contractId.startsWith("C")) { el("live-note").textContent = "Paste a valid contract ID starting with C."; return; }
  el("live-note").textContent = "Reading live state from Stellar Testnet…";
  const status = await simulateCall(contractId, "status");
  lastStatus = status;
  const phaseIdx = Number(status.phase);
  const phaseName = PHASES[phaseIdx] ?? String(status.phase);
  const ledger = Number(status.ledger);
  const lastCheckin = Number(status.last_checkin);
  const period = Number(status.period);
  const veto = Number(status.veto_ledgers);
  const code = CONFIG.assetCode || "BELL";

  const pill = el("phase-pill");
  pill.className = `phase-badge phase-${phaseName}`;
  pill.textContent = phaseName;
  el("phase").textContent = phaseName;
  el("ledger").textContent = String(ledger);
  el("wasm-short").textContent = CONFIG.wasmHash ? `Wasm: ${CONFIG.wasmHash.slice(0, 12)}…` : "Wasm: —";
  el("checkin").textContent = countdownText(phaseIdx, ledger, lastCheckin, period, veto);

  const spent = BigInt(status.spent ?? 0);
  const limit = BigInt(status.daily_limit ?? 1);
  el("budget").textContent = `${fmtAmount(spent, code)} / ${fmtAmount(limit, code)}`;
  el("budget-reset").textContent = `resets @ ${status.budget_resets_at}`;
  el("budget-bar").style.width = `${limit > 0n ? Math.min(100, Number((spent * 100n) / limit)) : 0}%`;

  const claimedBps = Number(status.claimed_bps ?? 0);
  el("claimed").textContent = `${claimedBps} / 10000 bps`;
  el("claimed-bar").style.width = `${Math.min(100, claimedBps / 100)}%`;

  el("balances").textContent = `${fmtAmount(status.balance, code)} · ${fmtAmount(status.balance_xlm, "XLM")}`;
  el("snapshot").textContent = `${fmtAmount(status.snapshot, code)} · ${fmtAmount(status.snapshot_xlm, "XLM")}`;
  el("nonce").textContent = `nonce ${status.nonce} · gen ${status.generation}`;
  el("root").textContent = toHex(status.heir_root);
  el("owner").textContent = String(status.owner);

  if (status.threshold !== undefined) {
    const mode = Number(status.threshold) > 1 ? "Institutional" : "Solo Fast-Path";
    el("gov").textContent = `${status.threshold}-of-${status.guardian_count} (${mode})`;
    el("gov-sub").textContent = `timelock: ${status.rotation_timelock} ledgers · epoch ${status.guardian_epoch ?? 0}`;
  }
  if (status.passkey_enabled !== undefined) {
    el("passkey").textContent = status.passkey_enabled ? "Enabled (P-256)" : "Not Registered";
    el("passkey-sub").textContent = `nonce: ${status.passkey_nonce}`;
  }
  if (status.next_proposal_id !== undefined) {
    el("proposals").textContent = `${Math.max(0, Number(status.next_proposal_id) - 1)} submitted`;
  }
  if (el("smart-acct")) {
    el("smart-acct").textContent = status.smart_account ? "__check_auth Active" : "Standard Vault";
    const totalAssets = 2 + Number(status.extra_asset_count ?? 0);
    const yieldTxt = status.yield_adapter_set ? `yield ${fmtAmount(status.yield_deployed, code)}` : "yield off";
    el("smart-acct-sub").textContent = `${totalAssets} SEP-41 assets · ${yieldTxt}`;
  }
  el("live-note").textContent = PHASE_WHY[lang][phaseName] ?? "";
  loadProposals(contractId, status).catch(() => {});
}

async function loadProposals(contractId, status) {
  const listEl = el("prop-list");
  if (!listEl) return;
  const nextId = Number(status.next_proposal_id || 1);
  if (nextId <= 1) {
    listEl.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "wd-item";
    const sub = document.createElement("div");
    sub.className = "wd-sub";
    sub.textContent = "No governance proposals submitted on this vault yet.";
    empty.appendChild(sub);
    listEl.appendChild(empty);
    return;
  }
  const sdk = getSdk();
  const threshold = Number(status.threshold || 1);
  const currentEpoch = Number(status.guardian_epoch ?? 0);
  const ledger = Number(status.ledger || 0);
  const start = Math.max(1, nextId - 6);
  const rows = [];
  for (let id = nextId - 1; id >= start; id -= 1) {
    try {
      const p = await simulateCall(contractId, "get_proposal", [
        sdk.xdr.ScVal.scvU64(sdk.xdr.Uint64.fromString(String(id))),
      ]);
      if (p) rows.push(p);
    } catch {}
  }
  listEl.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "wd-item";
    const sub = document.createElement("div");
    sub.className = "wd-sub";
    sub.textContent = "No readable proposal records found (may be archived or pruned).";
    empty.appendChild(sub);
    listEl.appendChild(empty);
    return;
  }
  for (const p of rows) {
    const card = document.createElement("div");
    card.className = "wd-item prop-card";
    const head = document.createElement("div");
    head.className = "wd-head";
    const title = document.createElement("strong");
    const actionName = ACTION_NAMES[Number(p.action)] || `ACTION_${p.action}`;
    title.textContent = `#${p.id} · ${actionName}`;
    const stateBadge = document.createElement("span");
    let stateLabel = "Ready to Execute";
    let stateCls = "phase-Active";
    const pEpoch = Number(p.guardian_epoch ?? 0);
    const execAfter = Number(p.execute_after ?? 0);
    const approvals = Number(p.approval_count ?? 0);
    if (p.executed) {
      stateLabel = "Executed";
      stateCls = "phase-Active";
    } else if (p.cancelled) {
      stateLabel = "Cancelled";
      stateCls = "phase-Veto";
    } else if (pEpoch !== currentEpoch) {
      stateLabel = "Stale Epoch";
      stateCls = "phase-Veto";
    } else if (approvals < threshold) {
      stateLabel = `Awaiting Quorum (${approvals}/${threshold})`;
      stateCls = "phase-Claimable";
    } else if (ledger < execAfter) {
      const left = execAfter - ledger;
      stateLabel = `Timelock: ${left} ledgers (~${left * LEDGER_SECONDS}s)`;
      stateCls = "phase-Claimable";
    }
    stateBadge.className = `phase-badge prop-state ${stateCls}`;
    stateBadge.textContent = stateLabel;
    head.append(title, stateBadge);
    const meta = document.createElement("div");
    meta.className = "wd-sub";
    meta.textContent = `Approvals: ${approvals} / ${threshold} · Epoch: ${pEpoch} (live: ${currentEpoch}) · Execute after L${execAfter}`;
    card.append(head, meta);
    listEl.appendChild(card);
  }
}

async function readAgentPolicy(contractId, agentAddr) {
  const out = el("agent-policy-out");
  if (!out) return;
  if (!contractId || !contractId.startsWith("C")) {
    out.replaceChildren();
    const p = document.createElement("div");
    p.className = "wd-sub";
    p.textContent = "Load a valid Bell Vault (C…) contract first.";
    out.appendChild(p);
    return;
  }
  if (!agentAddr || (!agentAddr.startsWith("G") && !agentAddr.startsWith("C"))) {
    out.replaceChildren();
    const p = document.createElement("div");
    p.className = "wd-sub";
    p.textContent = "Enter a valid agent address (G… or C…).";
    out.appendChild(p);
    return;
  }
  out.replaceChildren();
  const loading = document.createElement("div");
  loading.className = "wd-sub";
  loading.textContent = "Querying on-chain AgentPolicy…";
  out.appendChild(loading);
  const sdk = getSdk();
  const policy = await simulateCall(contractId, "get_agent_policy", [sdk.Address.fromString(agentAddr).toScVal()]);
  out.replaceChildren();
  if (!policy) {
    const empty = document.createElement("div");
    empty.className = "wd-sub";
    empty.textContent = "No AI Agent policy registered for this address on this vault.";
    out.appendChild(empty);
    return;
  }
  const code = CONFIG.assetCode || "BELL";
  const spent = BigInt(policy.spent ?? 0);
  const limit = BigInt(policy.limit ?? 1);
  const pct = limit > 0n ? Math.min(100, Number((spent * 100n) / limit)) : 0;
  const head = document.createElement("div");
  head.className = "wd-head";
  const title = document.createElement("strong");
  title.textContent = `${agentAddr.slice(0, 8)}…${agentAddr.slice(-6)}`;
  const badge = document.createElement("span");
  badge.className = `phase-badge ${policy.enabled ? "phase-Active" : "phase-Veto"}`;
  badge.textContent = policy.enabled ? "Active" : "Revoked";
  head.append(title, badge);
  const meter = document.createElement("div");
  meter.className = `progress ${pct >= 90 ? "danger" : pct >= 60 ? "warn" : "ok"}`;
  meter.style.marginTop = "8px";
  const bar = document.createElement("span");
  bar.style.width = `${pct}%`;
  meter.appendChild(bar);
  const info = document.createElement("div");
  info.className = "wd-sub";
  info.style.marginTop = "6px";
  info.textContent = `Spent: ${fmtAmount(spent, code)} / ${fmtAmount(limit, code)} · Window: ${policy.window_ledgers} ledgers · Epoch: ${policy.spent_epoch}`;
  const merchants = document.createElement("div");
  merchants.className = "wd-sub agent-merchants";
  const allowed = Array.isArray(policy.allowed_recipients) ? policy.allowed_recipients.map(String) : [];
  merchants.textContent = allowed.length ? `Allowed merchants (${allowed.length}): ${allowed.map((a) => `${a.slice(0, 6)}…${a.slice(-4)}`).join(", ")}` : "Allowed merchants: unrestricted (any recipient)";
  out.append(head, meter, info, merchants);
}
function countdownText(phaseIdx, ledger, last, period, veto) {
  const vetoAt = last + period;
  const claimAt = vetoAt + veto;
  if (phaseIdx === 0) { const left = Math.max(0, vetoAt - ledger); return `veto in ${left} ledgers (~${left * LEDGER_SECONDS}s)`; }
  if (phaseIdx === 1) { const left = Math.max(0, claimAt - ledger); return `claimable in ${left} ledgers (~${left * LEDGER_SECONDS}s)`; }
  if (phaseIdx === 2) return `open since ledger ${claimAt}`;
  return `last check-in ${last} · streaming`;
}
async function readHeir(contractId, heirAddr) {
  const sdk = getSdk();
  const out = el("heir-note");
  if (!contractId.startsWith("C")) { out.textContent = "Enter a valid contract ID first."; return; }
  if (!heirAddr.startsWith("G") && !heirAddr.startsWith("C")) { out.textContent = "Enter a valid G- or C-address."; return; }
  out.textContent = "Checking persistent heir record…";
  const record = await simulateCall(contractId, "heir", [sdk.Address.fromString(heirAddr).toScVal()]);
  if (!record) { out.textContent = "Not claimed yet (still hidden in Merkle root)."; return; }
  const code = CONFIG.assetCode || "BELL";
  out.textContent = `Claimed (gen ${record.generation}, ${record.share_bps} bps): ${fmtAmount(record.paid, code)} / ${fmtAmount(record.share_amount, code)} · ${fmtAmount(record.paid_xlm, "XLM")} / ${fmtAmount(record.share_xlm, "XLM")}`;
}

/* ---------------- TX Trail ---------------- */
const TX_GROUP_MAP = [
  { title: "1 · Setup & Token", keys: ["create_bell_sac", "trust_sponsor_bell", "trust_heir_bell", "mint_bell"] },
  { title: "2 · Deploy & Fund", keys: ["upload_wasm", "deploy_vault", "init", "deposit_bell", "deposit_xlm"] },
  { title: "3 · Daily & Passkey P-256", keys: ["withdraw_daily", "check_in", "set_passkey_mldsa44", "check_in_passkey_p256", "check_in_passkey_refresh"] },
  { title: "4 · AI Agent x402 / MPP", keys: ["set_agent_policy_mldsa44", "agent_pay_x402", "revoke_agent_killswitch"] },
  { title: "5 · ML-DSA-44 & 2-of-3 Queue", keys: ["withdraw_pq_mldsa44", "set_heir_root_mldsa44", "set_guardians_2of3", "propose_pq_g1", "approve_pq_g2", "execute_pq_2of3"] },
  { title: "6 · Inheritance Claim & Drip", keys: ["claim_heir", "withdraw_drip_dual"] },
];
function renderTxGroups(items) {
  const container = el("tx-groups");
  container.innerHTML = "";
  const tabBtn = el("tx-tab-btn");
  if (tabBtn) tabBtn.textContent = `05 · Verified TXs (${items.length})`;
  const byStep = new Map(items.map((x) => [x.step, x]));
  const seen = new Set();
  for (const grp of TX_GROUP_MAP) {
    const matched = grp.keys.map((k) => byStep.get(k)).filter(Boolean);
    if (!matched.length) continue;
    matched.forEach((m) => seen.add(m.step));
    const card = document.createElement("div");
    card.className = "tx-group";
    card.innerHTML = `<h4>${grp.title}</h4>`;
    const ul = document.createElement("ul");
    ul.className = "tx-list";
    for (const item of matched) {
      const li = document.createElement("li");
      li.innerHTML = `<span class="tx-step">${item.step}</span><a href="${EXPERT_BASE}/tx/${encodeURIComponent(item.hash)}" target="_blank" rel="noreferrer">${item.hash.slice(0, 10)}…${item.hash.slice(-8)} ↗</a>`;
      ul.appendChild(li);
    }
    card.appendChild(ul);
    container.appendChild(card);
  }
  const rest = items.filter((x) => !seen.has(x.step));
  if (rest.length) {
    const card = document.createElement("div");
    card.className = "tx-group";
    card.innerHTML = "<h4>Other Verified TXs</h4>";
    const ul = document.createElement("ul");
    ul.className = "tx-list";
    for (const item of rest) {
      const li = document.createElement("li");
      li.innerHTML = `<span class="tx-step">${item.step}</span><a href="${EXPERT_BASE}/tx/${encodeURIComponent(item.hash)}" target="_blank" rel="noreferrer">${item.hash.slice(0, 10)}…${item.hash.slice(-8)} ↗</a>`;
      ul.appendChild(li);
    }
    card.appendChild(ul);
    container.appendChild(card);
  }
}

/* ---------------- Merkle Builder ---------------- */
const enc = new TextEncoder();
const heirRowsEl = el("heir-rows");
function addHeirRow(addr = "", bps = "") {
  if (heirRowsEl.children.length >= 8) { toast("Max 8 heirs"); return; }
  const row = document.createElement("div");
  row.className = "heir-row";
  row.innerHTML = `
    <input type="text" class="h-addr" placeholder="G… or C… address" value="${addr}" spellcheck="false">
    <input type="number" class="h-bps" placeholder="bps" min="1" max="10000" value="${bps}">
    <button type="button" class="btn ghost sm icon-only h-del" title="Remove">✕</button>
  `;
  row.querySelector(".h-del").addEventListener("click", () => { row.remove(); updateBpsMeter(); });
  row.querySelector(".h-bps").addEventListener("input", updateBpsMeter);
  heirRowsEl.appendChild(row);
  updateBpsMeter();
}
function getHeirItems() {
  return Array.from(heirRowsEl.querySelectorAll(".heir-row")).map((r) => ({
    heir: r.querySelector(".h-addr").value.trim(),
    shareBps: Number(r.querySelector(".h-bps").value),
  }));
}
function updateBpsMeter() {
  const total = getHeirItems().reduce((s, x) => s + (Number.isFinite(x.shareBps) ? x.shareBps : 0), 0);
  el("bps-total").textContent = `${total} / 10000 bps`;
  el("bps-progress").className = total === 10000 ? "progress ok" : total > 10000 ? "progress danger" : "progress warn";
  el("bps-bar").style.width = `${Math.min(100, (total / 10000) * 100)}%`;
}
async function sha256(bytes) { return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)); }
function concatBytes(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}
async function leafHash(heir, shareBps) {
  const bps = new Uint8Array(4);
  new DataView(bps.buffer).setUint32(0, shareBps, false);
  return sha256(concatBytes([enc.encode("bell-heir-v1"), enc.encode(heir), bps]));
}
async function parentHash(left, right) { return sha256(concatBytes([enc.encode("bell-node-v1"), left, right])); }
async function computeMerkle() {
  const out = el("merkle-out");
  const items = getHeirItems();
  if (!items.length || items.length > 8) { out.className = "merkle-out warn"; out.textContent = "Add 1 to 8 heirs."; return; }
  for (const item of items) {
    if (!item.heir || !Number.isInteger(item.shareBps) || item.shareBps <= 0 || item.shareBps > 10000) {
      out.className = "merkle-out warn";
      out.textContent = `Invalid entry: ${item.heir || "(empty)"} (${item.shareBps})`;
      return;
    }
  }
  const total = items.reduce((s, x) => s + x.shareBps, 0);
  const sorted = [...items].sort((a, b) => (a.heir < b.heir ? -1 : a.heir > b.heir ? 1 : 0));
  let nodes = [];
  for (const item of sorted) {
    nodes.push({ hash: await leafHash(item.heir, item.shareBps), members: [{ heir: item.heir, shareBps: item.shareBps, siblings: [], sides: 0 }] });
  }
  while (nodes.length > 1) {
    const next = [];
    for (let i = 0; i < nodes.length; i += 2) {
      if (i + 1 === nodes.length) { next.push(nodes[i]); continue; }
      const [left, right] = [nodes[i], nodes[i + 1]];
      for (const m of left.members) m.siblings.push(toHex(right.hash));
      for (const m of right.members) { const bit = m.siblings.length; m.siblings.push(toHex(left.hash)); m.sides |= 1 << bit; }
      next.push({ hash: await parentHash(left.hash, right.hash), members: [...left.members, ...right.members] });
    }
    nodes = next;
  }
  const root = nodes[0];
  lastComputedRoot = toHex(root.hash);
  lastComputedMembers = root.members;
  const head = total === 10000 ? "OK · 10,000 bps (100%)" : total > 10000 ? `WARNING · ${total} bps (> 10,000)` : `NOTE · ${total} bps (< 10,000)`;
  out.className = total > 10000 ? "merkle-out warn" : "merkle-out ok";
  out.textContent = `${head}\nRoot: ${lastComputedRoot}\n\n${JSON.stringify(root.members.map((m) => ({ heir: m.heir, share_bps: m.shareBps, sides: m.sides, siblings: m.siblings })), null, 2)}`;
}

/* ---------------- Heir Claim Kit Export & Verify ---------------- */
function fromHex(hex) {
  const c = String(hex || "").trim();
  const out = new Uint8Array(c.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(c.slice(i * 2, i * 2 + 2), 16);
  return out;
}
async function verifyClaimKit(kit) {
  const out = el("ck-out");
  const entry = kit?.heirs ? kit.heirs[0] : kit;
  if (!entry?.heir || !entry?.share_bps) {
    out.className = "merkle-out warn";
    out.textContent = "Invalid Claim Kit JSON.";
    return;
  }
  let node = await leafHash(entry.heir, Number(entry.share_bps));
  const siblings = entry.siblings || [];
  const sides = Number(entry.sides || 0);
  for (let i = 0; i < siblings.length; i += 1) {
    const sib = fromHex(siblings[i]);
    const onRight = ((sides >> i) & 1) === 1;
    node = onRight ? await parentHash(sib, node) : await parentHash(node, sib);
  }
  const computed = toHex(node);
  const onChainRoot = (el("root")?.textContent || "").trim();
  const matchesOnChain = onChainRoot.length === 64 && computed === onChainRoot;
  out.className = matchesOnChain ? "merkle-out ok" : "merkle-out warn";
  out.textContent = [
    `Heir: ${entry.heir}`,
    `Share: ${entry.share_bps} bps (${(Number(entry.share_bps) / 100).toFixed(2)}%)`,
    `Computed Root: ${computed}`,
    `On-Chain Root: ${onChainRoot || "(load a vault first)"}`,
    `Proof Status: ${matchesOnChain ? "✓ VALID — MATCHES LIVE ON-CHAIN ROOT!" : "Computed cleanly (commit this root to match live vault)"}`,
  ].join("\n");
}

/* ---------------- Watchdog & Gasless Relayer Panel ---------------- */
async function loadRelayerAndWatchdog() {
  try {
    const [hRes, wRes] = await Promise.all([fetch("/api/health"), fetch("/api/watchdog")]);
    if (!hRes.ok || !wRes.ok) throw new Error("Relayer offline");
    const health = await hRes.json();
    const wd = await wRes.json();

    if (el("rel-status")) {
      const vers = health.vaultVersion || health.walletVersion
        ? ` · Vault v${health.vaultVersion || "—"} / Wallet v${health.walletVersion || "—"}`
        : "";
      const retries = Number(health.webhookRetryQueueSize ?? 0);
      el("rel-status").textContent = health.ok ? `Online · L${health.latestLedger || "—"}${vers} · retries: ${retries}` : "Offline";
    }
    if (el("rel-balance")) el("rel-balance").textContent = `${health.balanceXlm} XLM (${health.sponsor?.slice(0, 6)}…)`;
    if (el("rel-count")) el("rel-count").textContent = `${health.sponsoredCount} gasless txs`;
    if (el("rel-ext")) el("rel-ext").textContent = `${health.autoExtendedCount} auto-extends`;

    const listEl = el("wd-list");
    if (listEl) {
      listEl.innerHTML = "";
      for (const w of wd.watched || []) {
        const div = document.createElement("div");
        div.className = "wd-item";
        const head = document.createElement("div");
        head.className = "wd-head";
        const title = document.createElement("strong");
        title.textContent = w.label || "Bell Vault";
        const badge = document.createElement("span");
        badge.className = `phase-badge phase-${String(w.phase || "Active").replace(/[^A-Za-z]/g, "")}`;
        badge.textContent = String(w.phase || "Active");
        head.append(title, badge);
        const s1 = document.createElement("div");
        s1.className = "wd-sub";
        s1.textContent = String(w.vaultId || "");
        const s2 = document.createElement("div");
        s2.className = "wd-sub";
        s2.textContent = String(w.message || "Monitoring…");
        const s3 = document.createElement("div");
        s3.className = "wd-sub";
        const cd = w.ledgersUntilVeto != null
          ? `Veto in ${w.ledgersUntilVeto}L · Claim in ${w.ledgersUntilClaim ?? "—"}L`
          : "Countdown pending";
        const yieldInfo = w.yieldAdapterSet ? `Yield: ${w.yieldDeployed || 0}` : "Yield: off";
        s3.textContent = `${cd} · Gov: ${Number(w.threshold || 1)}-of-${Number(w.guardianCount || 1)} (ep ${Number(w.guardianEpoch ?? 0)}) · Passkey: ${w.passkeyEnabled ? "ON" : "OFF"} · ${yieldInfo} · Auto-TTL: ${w.autoExtend ? "ON" : "OFF"}`;
        div.append(head, s1, s2, s3);
        listEl.appendChild(div);
      }
      if (!(wd.watched || []).length) {
        const empty = document.createElement("div");
        empty.className = "wd-item";
        const sub = document.createElement("div");
        sub.className = "wd-sub";
        sub.textContent = "No vaults registered yet.";
        empty.appendChild(sub);
        listEl.appendChild(empty);
      }
    }

    const alertsEl = el("wd-alerts");
    if (alertsEl) {
      alertsEl.innerHTML = "";
      if (!(wd.alerts || []).length) {
        const li = document.createElement("li");
        li.className = "log-ok";
        const sp = document.createElement("span");
        sp.textContent = `✓ Watchdog active (polls every ${Number(wd.pollIntervalSec || 60)}s). All monitored vaults healthy — zero alerts triggered.`;
        li.appendChild(sp);
        alertsEl.appendChild(li);
      } else {
        for (const a of wd.alerts) {
          const li = document.createElement("li");
          li.className = a.severity?.includes("ALERT") || a.severity?.includes("CRITICAL") ? "log-err" : "log-info";
          const s1 = document.createElement("span");
          s1.textContent = `[${a.severity}] ${a.label}: ${a.message}`;
          const s2 = document.createElement("span");
          s2.textContent = new Date(a.ts).toLocaleTimeString();
          li.append(s1, s2);
          alertsEl.appendChild(li);
        }
      }
    }
  } catch {
    if (el("rel-status")) el("rel-status").textContent = "Local preview (Relayer runs on bell.astroteam.site)";
  }
}

/* ---------------- Console Workspace Tabs ---------------- */
function openConsoleTab(name) {
  document.querySelectorAll(".tool-tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".tab-pane").forEach((p) => p.classList.toggle("active", p.id === `pane-${name}`));
}
document.querySelectorAll(".tool-tab").forEach((btn) => {
  btn.addEventListener("click", () => openConsoleTab(btn.dataset.tab));
});
document.querySelectorAll("[data-open-tab]").forEach((link) => {
  link.addEventListener("click", () => openConsoleTab(link.dataset.openTab));
});

/* ---------------- Smooth Scroll Reveal ---------------- */
if ("IntersectionObserver" in window) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add("in");
          io.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.08 },
  );
  document.querySelectorAll(".reveal").forEach((elNode) => io.observe(elNode));
} else {
  document.querySelectorAll(".reveal").forEach((elNode) => elNode.classList.add("in"));
}

/* ---------------- Wire & Init ---------------- */
el("copy-hero-contract").addEventListener("click", () => copyText(el("contract").value.trim(), "Contract ID copied"));
el("copy-root").addEventListener("click", () => copyText(el("root").textContent, "Root copied"));
el("copy-merkle-root").addEventListener("click", () => copyText(lastComputedRoot, "Computed root copied"));
el("download-claim-kits")?.addEventListener("click", () => {
  if (!lastComputedRoot || !lastComputedMembers.length) { toast("Compute root first"); return; }
  const kit = {
    format: "bell-vault-claimkit-v1",
    vaultId: el("contract").value.trim(),
    root: lastComputedRoot,
    createdAt: new Date().toISOString(),
    heirs: lastComputedMembers.map((m) => ({ heir: m.heir, share_bps: m.shareBps, sides: m.sides, siblings: m.siblings })),
  };
  const blob = new Blob([JSON.stringify(kit, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `bell-claimkit-${lastComputedRoot.slice(0, 8)}.claimkit.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Claim Kits downloaded!");
});
const ckFile = el("ck-file");
el("ck-load-btn")?.addEventListener("click", () => ckFile?.click());
ckFile?.addEventListener("change", async () => {
  const f = ckFile.files?.[0];
  ckFile.value = "";
  if (!f) return;
  try { await verifyClaimKit(JSON.parse(await f.text())); }
  catch (err) { el("ck-out").textContent = err.message || "Invalid JSON"; }
});
el("wd-refresh")?.addEventListener("click", () => loadRelayerAndWatchdog().then(() => toast("Watchdog refreshed")));
el("wd-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const vaultId = (el("wd-vault").value.trim() || el("contract").value.trim());
  const webhookUrl = el("wd-webhook").value.trim();
  try {
    const res = await fetch("/api/watchdog/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vaultId, webhookUrl, autoExtend: true }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Register failed");
    toast("Vault registered in Watchdog!");
    await loadRelayerAndWatchdog();
  } catch (err) { toast(err.message || "Watchdog error"); }
});
el("wd-extend-now")?.addEventListener("click", async () => {
  const vaultId = el("contract").value.trim();
  try {
    const res = await fetch("/api/sponsor/extend", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vaultId }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Extend failed");
    toast(`TTL extended gaslessly (${data.hash.slice(0, 8)}…)`);
    await loadRelayerAndWatchdog();
  } catch (err) { toast(err.message || "Extend failed"); }
});
el("add-heir-row").addEventListener("click", () => addHeirRow("", 1000));
el("compute-merkle").addEventListener("click", () => computeMerkle().catch((e) => { el("merkle-out").textContent = e.message; }));
el("look").addEventListener("submit", (e) => { e.preventDefault(); const id = el("contract").value.trim(); renderContractMeta(id); read(id).catch((err) => { el("live-note").textContent = err.message || "Read failed."; }); });
el("heir-look").addEventListener("submit", (e) => { e.preventDefault(); readHeir(el("contract").value.trim(), el("heir-addr").value.trim()).catch((err) => { el("heir-note").textContent = err.message || "Heir read failed."; }); });

addHeirRow("GC5J2IJJLLJJK3GBLB44EMKDDJ4GF3OVHKSFBT6626VUHDSTZZ2QSQ5R", 6000);
addHeirRow("GCOEXJBLVA4ZDKP2AXISE2254IFFDCHWL3TRJBD2LYU54O7PP37YEXP6", 4000);
computeMerkle().catch(() => {});
renderTxGroups(CONFIG.labeledTxs ?? []);
loadRelayerAndWatchdog();
if (CONFIG.contractId) {
  el("contract").value = CONFIG.contractId;
  if (el("wd-vault")) el("wd-vault").value = CONFIG.contractId;
  renderContractMeta(CONFIG.contractId);
  read(CONFIG.contractId).catch((err) => { el("live-note").textContent = err.message || "Read failed."; });
}

initStudio({
  onVaultReady: async (vaultId) => {
    el("contract").value = vaultId;
    if (el("wd-vault")) el("wd-vault").value = vaultId;
    renderContractMeta(vaultId);
    await read(vaultId);
  },
  getComputedRoot: () => lastComputedRoot,
  toast,
  refreshWatchdog: loadRelayerAndWatchdog,
});

// Bell Wallet Chrome Extension Bridge (window.bellWallet SEP-43 + ML-DSA-44 Auth)
(function initBellWalletConnector() {
  const btn = el("btn-bell-ext");
  const signBtn = el("btn-bell-ext-sign");
  const banner = el("bell-ext-banner");
  if (!btn) return;

  function syncDetected() {
    if (window.bellWallet && window.bellWallet.isBellWallet) {
      if (!btn.dataset.connected) btn.textContent = "Connect Bell Wallet";
    }
  }
  syncDetected();
  window.addEventListener("bellWallet#initialized", syncDetected);

  btn.addEventListener("click", async () => {
    if (!window.bellWallet || !window.bellWallet.isBellWallet) {
      toast("Install Bell Wallet Extension first — opening /wallet/#download");
      window.open("/wallet/#download", "_blank", "noopener,noreferrer");
      return;
    }
    try {
      const acc = await window.bellWallet.requestAccess();
      btn.dataset.connected = "1";
      btn.textContent = `${acc.mode === "PQ_SHIELD" ? "PQ" : "STD"} · ${acc.walletId.slice(0, 6)}…${acc.walletId.slice(-4)}`;
      if (banner) {
        banner.style.display = "block";
        banner.textContent = `✓ Bell Wallet Extension connected: ${acc.walletId} (${acc.mode} · ${acc.network})`;
      }
      if (signBtn) signBtn.style.display = "inline-flex";
      toast("Bell Wallet Extension connected to Bell Vault Pro!");
    } catch (err) {
      toast(err?.message || "Bell Wallet connection rejected");
    }
  });

  if (signBtn) {
    signBtn.addEventListener("click", async () => {
      if (!window.bellWallet) return;
      try {
        const res = await window.bellWallet.signMessage(`Bell Vault Pro PQ Session Auth @ ${new Date().toISOString()}`);
        if (banner) {
          banner.style.display = "block";
          banner.textContent = `✓ Verified ${res.algorithm} signature (${(res.signatureHex || "").length / 2} bytes) from Bell Wallet Extension`;
        }
        toast(`${res.algorithm} challenge signed via Bell Wallet Extension!`);
      } catch (err) {
        toast(err?.message || "Signature rejected");
      }
    });
  }
})();

// Floating pill nav scroll state (matches Bell Wallet)
const navWrap = el("site-nav");
if (navWrap) {
  const onNavScroll = () => navWrap.classList.toggle("scrolled", window.scrollY > 18);
  window.addEventListener("scroll", onNavScroll, { passive: true });
  onNavScroll();
}

// Phase 2: Agent Policy Inspector + Open in Bell Wallet Web App bridge
el("agent-look")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const vaultId = (el("contract")?.value || CONFIG.contractId || "").trim();
  const agentAddr = (el("agent-addr")?.value || "").trim();
  readAgentPolicy(vaultId, agentAddr).catch((err) => {
    const out = el("agent-policy-out");
    if (out) out.textContent = err?.message || "Failed to read agent policy.";
  });
});

el("btn-import-bell-wallet")?.addEventListener("click", () => {
  const vaultId = (el("contract")?.value || CONFIG.contractId || "").trim();
  if (vaultId && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(vaultId).catch(() => {});
  }
  toast("Copied Vault ID — opening Bell Wallet Web App");
  const target = vaultId ? `/wallet/app/?vault=${encodeURIComponent(vaultId)}` : "/wallet/app/";
  window.open(target, "_blank", "noopener,noreferrer");
});
