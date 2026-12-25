import { CONFIG } from "./config.js";

const EXPERT_BASE = "https://stellar.expert/explorer/testnet";
const LEDGER_SECONDS = 5;
const PHASES = ["Active", "Veto", "Claimable", "Streaming"];
const PHASE_WHY = {
  en: {
    Active: "Active: daily key can check in and spend inside the fixed window budget. Check-in does not reopen spent budget. High-value actions require ML-DSA-44.",
    Veto: "Veto: check-in lapsed. Daily key can still restore Active via check_in, but all withdrawals are blocked.",
    Claimable: "Claimable: veto window ended. An heir may reveal one Merkle leaf to snapshot both vault balances.",
    Streaming: "Streaming: an heir claimed this generation. Both tokens drip linearly. check_in cannot cancel it; ML-DSA-44 abort stops unpaid drip.",
  },
  vi: {
    Active: "Active: khóa ngày được điểm danh và rút trong hạn mức cửa sổ cố định. Điểm danh không reset hạn mức. Rút lớn cần chữ ký ML-DSA-44.",
    Veto: "Veto: đã lỡ kỳ điểm danh. Khóa ngày vẫn gọi check_in về Active được, nhưng toàn bộ lệnh rút đã bị khóa.",
    Claimable: "Claimable: hết cửa sổ veto. Người thừa kế có thể mở 1 lá Merkle để chụp số dư cả 2 token trong két.",
    Streaming: "Streaming: đã có người claim thế hệ này. Cả 2 token nhỏ giọt tuyến tính. check_in không hủy được; abort bằng ML-DSA-44 dừng phần chưa trả.",
  },
};

const I18N = {
  en: {
    nav_solutions: "Security",
    nav_sim: "Simulator",
    nav_uses: "Use Cases",
    nav_live: "Live Console",
    nav_limits: "Limits",
    hero_title: 'Quantum-Safe Custody &amp; <span class="accent">Private Inheritance</span>',
    hero_sub: "A two-tier Soroban vault: an Ed25519 daily key spends inside a fixed window without resetting the budget, while one Protocol 30 host-verified ML-DSA-44 signature guards large transfers, key rotation, heir roots, and emergency abort.",
    cta_console: "Inspect Live Testnet",
    cta_sim: "Try Phase Simulator",
    arch_title: "Two-Key Security Model",
    key_hot_tag: "Daily Key",
    key_hot_desc: "Liveness check-in & fixed-window allowance only. Cannot reopen budget.",
    key_cold_tag: "Cold Key (CAP-87)",
    key_cold_desc: "Host-verified PQ signature bound to network_id + vault_strkey + nonce.",
    arch_heir: "Heir Privacy:",
    arch_assets: "Assets:",
    m1: "Optimized Soroban Wasm (22 exported functions, native host crypto)",
    m2: "Rust unit tests (8 bell_math + 19 bell_vault incl. 2-of-3 & P-256)",
    m3: "Recorded end-to-end Testnet transactions",
    m4: "Dual-asset snapshot & linear drip (no stranded XLM)",
    sol_kicker: "Threat → Defense Matrix",
    sol_title: "Four real custody failures, solved on-chain.",
    sol_lede: "Every claim below is enforced inside contracts/bell_vault/src/lib.rs and covered by automated regression tests plus live Testnet execution.",
    t1_tag: "Threat 01 · Hot Key Drain",
    t1_title: "One leaked key empties the entire treasury",
    t1_prob: "If a daily signer can reset its own spending cap by checking in, an attacker loops check_in() + withdraw() and drains 100% in seconds.",
    fix_lbl: "Bell Vault Fix (P0-1)",
    t1_fix: "Spending uses fixed budget_epoch = (now - start) / budget_ledgers. Calling check_in() extends liveness only and never resets spent.",
    t2_tag: "Threat 02 · Quantum & Replay Attacks",
    t2_title: "Classic keys are exposed; PQ sigs can replay",
    t2_prob: "Long-lived reserves face \"harvest now, decrypt later\". Naive PQ contracts allow replaying a valid signature from Vault A onto Vault B.",
    fix_lbl2: "Bell Vault Fix (P0-2)",
    t2_fix: "Native Protocol 30 ml_dsa_44_verify (CAP-87) checks network_id(32) || vault_strkey(56) || action || nonce || payload under context bell-vault-v2.",
    t3_tag: "Threat 03 · Silence, Archival & Stranded XLM",
    t3_title: "Lost owner keys lock funds forever",
    t3_prob: "Inactive vaults risk state archival on Soroban, and single-asset inheritance leaves secondary XLM balances trapped permanently.",
    fix_lbl3: "Bell Vault Fix (P0-3 & P0-4)",
    t3_fix: "Heir records live in persistent storage with auto TTL extension (30→120d). First claim snapshots and drips BOTH primary token and XLM.",
    t4_tag: "Threat 04 · Public Heirs & Lump-Sum Theft",
    t4_title: "On-chain wills paint targets on beneficiaries",
    t4_prob: "Publishing names and percentages years early leaks wealth data, and paying 100% at once turns an heir’s key into the next single point of failure.",
    fix_lbl4: "Bell Vault Fix",
    t4_fix: "Only a 32-byte SHA-256 Merkle root sits on-chain until an heir claims. Payouts vest linearly over drip_ledgers; ML-DSA-44 can abort unpaid drip.",
    sim_kicker: "Interactive Lifecycle",
    sim_title: "Scrub the vault clock. See permissions & drip live.",
    sim_lede: "Demo parameters: Check-in Period P = 12 ledgers · Veto Window V = 12 ledgers · Drip Window D = 24 ledgers (same contract fields support months or years).",
    mat_call: "Contract Call",
    mat_signer: "Signer",
    mat_status: "Status Now",
    sim_drip_title: "Simulated Dual-Asset Heir Drip (60% share)",
    use_kicker: "Real-World Applications",
    use_title: "Built as a reusable Protocol 30 custody primitive.",
    u1_t: "DAO Cold Treasury",
    u1_d: "Give ops teams a fixed weekly allowance while protecting long-term reserves with post-quantum ML-DSA-44 approvals.",
    u2_t: "Private Inheritance",
    u2_d: "Commit family allocations as one 32-byte Merkle root off-chain. Heirs receive a linear dual-asset stream instead of a risky lump sum.",
    u3_t: "Founder Continuity",
    u3_d: "Eliminate single-key-person risk for startups holding protocol funds. The veto window prevents hostile takeover while alive.",
    u4_t: "Drop-In Policy Vault",
    u4_d: "Pair with any Ed25519 account or future WebAuthn passkey signer. Fee sponsorship keeps cold-key transactions gasless for users.",
    live_kicker: "Live Testnet Verification Console",
    live_title: "Query the deployed contract directly.",
    live_lede: "Powered by the locally bundled Stellar SDK v17.5.0 (zero external CDN). Reads live RPC state from soroban-testnet.stellar.org.",
    lim_kicker: "Transparency",
    lim_title: "Honest boundaries & known limits.",
  },
  vi: {
    nav_solutions: "Bảo mật",
    nav_sim: "Mô phỏng",
    nav_uses: "Ứng dụng",
    nav_live: "Live Console",
    nav_limits: "Giới hạn",
    hero_title: 'Lưu trữ Hậu Lượng Tử &amp; <span class="accent">Thừa Kế Riêng Tư</span>',
    hero_sub: "Két Soroban 2 lớp: khóa ngày Ed25519 chi trong cửa sổ ngân sách cố định (điểm danh không reset hạn mức), còn mọi giao dịch lớn, đổi khóa, đặt gốc thừa kế và hủy khẩn cấp đều cần 1 chữ ký ML-DSA-44 xác thực trực tiếp trên host Protocol 30.",
    cta_console: "Kiểm tra Live Testnet",
    cta_sim: "Thử mô phỏng pha",
    arch_title: "Mô hình bảo mật 2 khóa",
    key_hot_tag: "Khóa ngày",
    key_hot_desc: "Chỉ điểm danh & rút trong cửa sổ cố định. Không mở lại ngân sách.",
    key_cold_tag: "Khóa lạnh (CAP-87)",
    key_cold_desc: "Chữ ký hậu lượng tử gắn chặt network_id + vault_strkey + nonce.",
    arch_heir: "Riêng tư thừa kế:",
    arch_assets: "Tài sản:",
    m1: "Wasm Soroban tối ưu (22 hàm exported, crypto chạy trên host)",
    m2: "Unit test Rust (8 bell_math + 19 bell_vault gồm 2-of-3 & P-256)",
    m3: "Giao dịch kiểm chứng end-to-end trên Testnet",
    m4: "Snapshot & nhỏ giọt cả 2 token (không kẹt XLM)",
    sol_kicker: "Ma trận Rủi ro → Phòng thủ",
    sol_title: "4 lỗ hổng lưu trữ thật, giải quyết trực tiếp on-chain.",
    sol_lede: "Mọi cam kết dưới đây được cưỡng chế trong contracts/bell_vault/src/lib.rs và đã kiểm chứng bằng unit test lẫn Testnet thật.",
    t1_tag: "Rủi ro 01 · Rút cạn từ khóa nóng",
    t1_title: "Lộ 1 khóa ngày là mất sạch quỹ",
    t1_prob: "Nếu khóa ngày tự reset hạn mức khi điểm danh, kẻ trộm chỉ cần lặp check_in() + withdraw() để rút hết trong vài giây.",
    fix_lbl: "Bản vá Bell Vault (P0-1)",
    t1_fix: "Dùng cửa sổ cố định budget_epoch = (now - start) / budget_ledgers. Gọi check_in() chỉ gia hạn đồng hồ sống, không reset spent.",
    t2_tag: "Rủi ro 02 · Lượng tử & Replay chữ ký",
    t2_title: "Khóa cổ điển lộ rủi ro; chữ ký dễ bị replay",
    t2_prob: "Quỹ giữ lâu năm chịu rủi ro \"thu thập hôm nay, giải mã ngày mai\". Contract sơ sài cho phép replay chữ ký từ Vault A sang Vault B.",
    fix_lbl2: "Bản vá Bell Vault (P0-2)",
    t2_fix: "ml_dsa_44_verify (CAP-87) kiểm tra network_id(32) || vault_strkey(56) || action || nonce || payload với context bell-vault-v2.",
    t3_tag: "Rủi ro 03 · Mất tích, archive state & kẹt XLM",
    t3_title: "Chủ ví mất khóa là tài sản đóng băng",
    t3_prob: "Két để yên nhiều tháng có thể bị archive trên Soroban, và chỉ chia 1 token sẽ làm kẹt vĩnh viễn số dư XLM thứ 2.",
    fix_lbl3: "Bản vá Bell Vault (P0-3 & P0-4)",
    t3_fix: "Hồ sơ người thừa kế lưu ở persistent storage, tự gia hạn TTL (30→120 ngày). Claim đầu tiên chụp và nhỏ giọt CẢ 2 token.",
    t4_tag: "Rủi ro 04 · Lộ danh sách thừa kế & cướp 1 cục",
    t4_title: "Di chúc công khai biến người nhận thành mục tiêu",
    t4_prob: "Công khai tên và % sớm làm lộ tài sản, còn trả 1 cục biến ví người thừa kế thành điểm lỗi tiếp theo.",
    fix_lbl4: "Giải pháp Bell Vault",
    t4_fix: "Chỉ lưu 32-byte Merkle root trên sổ cái cho tới lúc claim. Giải ngân tuyến tính theo ledger; ML-DSA-44 có thể abort phần chưa trả.",
    sim_kicker: "Mô phỏng vòng đời",
    sim_title: "Kéo thanh thời gian để xem quyền hạn & dòng tiền drip.",
    sim_lede: "Thông số demo: Period P = 12 ledger · Veto V = 12 ledger · Drip D = 24 ledger (cùng trường contract hỗ trợ nhiều tháng/năm).",
    mat_call: "Hàm contract",
    mat_signer: "Người ký",
    mat_status: "Trạng thái hiện tại",
    sim_drip_title: "Mô phỏng nhỏ giọt 2 token (phần 60%)",
    use_kicker: "Ứng dụng thực tế",
    use_title: "Xây như một module lưu trữ nền trên Protocol 30.",
    u1_t: "Kho quỹ lạnh DAO",
    u1_d: "Cấp ngân sách chi tuần cố định cho vận hành, đồng thời bảo vệ quỹ dự trữ dài hạn bằng chữ ký hậu lượng tử ML-DSA-44.",
    u2_t: "Thừa kế riêng tư",
    u2_d: "Cam kết tỷ lệ gia đình bằng 1 mã băm Merkle 32 byte. Người nhận nhận dòng tiền nhỏ giọt cả 2 token thay vì 1 cục.",
    u3_t: "Dự phòng nhân sự chủ chốt",
    u3_d: "Giảm rủi ro key-person cho startup giữ quỹ giao thức. Cửa sổ Veto chặn việc chiếm quyền khi chủ ví còn hoạt động.",
    u4_t: "Policy Vault dễ ghép nối",
    u4_d: "Kết nối với ví Ed25519 hiện tại hoặc Passkey WebAuthn sau này. Hỗ trợ tài trợ phí để ký khóa lạnh mượt mà.",
    live_kicker: "Bảng kiểm chứng trực tiếp Testnet",
    live_title: "Đọc trạng thái contract live trên mạng.",
    live_lede: "Chạy bằng Stellar SDK v17.5.0 đóng gói cục bộ (không gọi CDN ngoài). Đọc thẳng từ soroban-testnet.stellar.org.",
    lim_kicker: "Minh bạch",
    lim_title: "Giới hạn thực tế & ranh giới kỹ thuật.",
  },
};

let lang = "en";
let lastStatus = null;
let lastComputedRoot = "";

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
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast("Copy failed");
  }
}

function applyLang(next) {
  lang = next;
  document.documentElement.lang = next;
  document.querySelectorAll(".lang-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.lang === next);
  });
  const dict = I18N[next];
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    const key = node.dataset.i18n;
    if (dict[key]) node.textContent = dict[key];
  });
  document.querySelectorAll("[data-i18n-html]").forEach((node) => {
    const key = node.dataset.i18nHtml;
    if (dict[key]) node.innerHTML = dict[key];
  });
  updateSimulator(Number(el("sim-slider").value));
  if (lastStatus) {
    const name = PHASES[Number(lastStatus.phase)] ?? "Active";
    el("live-note").textContent = PHASE_WHY[lang][name] ?? "";
  }
}

document.querySelectorAll(".lang-btn").forEach((btn) => {
  btn.addEventListener("click", () => applyLang(btn.dataset.lang));
});

/* ---------------- Phase Simulator ---------------- */
const SIM_CALLS = [
  { call: "check_in", signer: "Daily Ed25519", allow: [0, 1] },
  { call: "withdraw", signer: "Daily (budget)", allow: [0] },
  { call: "withdraw_pq", signer: "ML-DSA-44", allow: [0] },
  { call: "set_heir_root / rotate_*", signer: "ML-DSA-44", allow: [0, 1] },
  { call: "abort", signer: "ML-DSA-44", allow: [0, 1, 2, 3] },
  { call: "claim", signer: "Heir + proof", allow: [2, 3] },
  { call: "withdraw_drip", signer: "Heir", allow: [3] },
];

function updateSimulator(step) {
  let phaseIdx = 0;
  if (step <= 12) phaseIdx = 0;
  else if (step < 24) phaseIdx = 1;
  else if (step === 24) phaseIdx = 2;
  else phaseIdx = 3;

  const phaseName = PHASES[phaseIdx];
  const badge = el("sim-phase-badge");
  badge.className = `phase-badge phase-${phaseName}`;
  badge.textContent = phaseName;
  el("sim-ledger-lbl").textContent = `L + ${step} ledgers (~${step * LEDGER_SECONDS}s)`;

  const explains = {
    en: [
      "Active: owner is checking in. Fixed-window allowance and ML-DSA-44 actions are open; heirs cannot claim.",
      "Veto: check-in lapsed. All withdrawals are frozen, giving the owner a recovery window to check in or rotate keys.",
      "Claimable: veto window closed. check_in is rejected; first heir claim snapshots both BELL and XLM balances.",
      "Streaming: heir claimed at L+24. Linear drip unlocks both tokens; ML-DSA-44 abort can still freeze unpaid remainder.",
    ],
    vi: [
      "Active: chủ ví còn điểm danh. Cửa sổ chi tiêu cố định và lệnh ML-DSA-44 mở bình thường; chưa thể claim.",
      "Veto: quá kỳ điểm danh. Toàn bộ lệnh rút bị khóa để chủ ví có thời gian gọi check_in hoặc đổi khóa.",
      "Claimable: hết veto. check_in bị từ chối; lượt claim đầu chụp số dư cả BELL lẫn XLM.",
      "Streaming: người thừa kế đã claim ở L+24. Dòng drip mở dần cả 2 token; ML-DSA-44 vẫn abort được phần chưa trả.",
    ],
  };
  el("sim-explain").textContent = explains[lang][phaseIdx];

  const tbody = el("sim-matrix");
  tbody.innerHTML = "";
  for (const row of SIM_CALLS) {
    const ok = row.allow.includes(phaseIdx);
    const tr = document.createElement("tr");
    tr.innerHTML = `<td><code>${row.call}</code></td><td style="color:var(--muted)">${row.signer}</td><td class="${ok ? "perm-yes" : "perm-no"}">${ok ? "✓ Allowed" : "— Blocked"}</td>`;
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

  document.querySelectorAll(".sim-jump").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.sim) === step);
  });
}

el("sim-slider").addEventListener("input", (e) => updateSimulator(Number(e.target.value)));
document.querySelectorAll(".sim-jump").forEach((btn) => {
  btn.addEventListener("click", () => {
    el("sim-slider").value = btn.dataset.sim;
    updateSimulator(Number(btn.dataset.sim));
  });
});
updateSimulator(0);

/* ---------------- Live Testnet Console ---------------- */
function getSdk() {
  const sdk = globalThis.StellarSdk;
  if (!sdk?.rpc?.Server) {
    throw new Error("Local Stellar SDK bundle missing (web/vendor/stellar-sdk.min.js).");
  }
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
  const short = contractId && contractId.startsWith("C")
    ? `${contractId.slice(0, 6)}…${contractId.slice(-4)}`
    : "—";
  el("hero-contract").textContent = short;
  const link = el("contract-link");
  const heroExpert = el("hero-expert");
  if (contractId && contractId.startsWith("C")) {
    const url = `${EXPERT_BASE}/contract/${encodeURIComponent(contractId)}`;
    link.href = url;
    link.hidden = false;
    heroExpert.href = url;
  } else {
    link.hidden = true;
  }
}

async function simulateCall(contractId, method, args = []) {
  const sdk = getSdk();
  const server = new sdk.rpc.Server(CONFIG.rpc);
  const account = new sdk.Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const tx = new sdk.TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(new sdk.Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sdk.rpc.Api.isSimulationError(sim)) {
    throw new Error(`Simulation failed for ${method}.`);
  }
  return sdk.scValToNative(sim.result.retval);
}

async function read(contractId) {
  if (!contractId.startsWith("C")) {
    el("live-note").textContent = "Paste a valid testnet contract ID starting with C.";
    return;
  }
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
  const pct = limit > 0n ? Math.min(100, Number((spent * 100n) / limit)) : 0;
  el("budget").textContent = `${fmtAmount(spent, code)} / ${fmtAmount(limit, code)}`;
  el("budget-reset").textContent = `resets @ ${status.budget_resets_at}`;
  el("budget-bar").style.width = `${pct}%`;

  const claimedBps = Number(status.claimed_bps ?? 0);
  el("claimed").textContent = `${claimedBps} / 10000 bps`;
  el("claimed-bar").style.width = `${Math.min(100, claimedBps / 100)}%`;

  el("balances").textContent = `${fmtAmount(status.balance, code)} · ${fmtAmount(status.balance_xlm, "XLM")}`;
  el("snapshot").textContent = `${fmtAmount(status.snapshot, code)} · ${fmtAmount(status.snapshot_xlm, "XLM")}`;
  el("nonce").textContent = `nonce ${status.nonce} · gen ${status.generation}`;
  el("root").textContent = toHex(status.heir_root);
  el("owner").textContent = String(status.owner);

  if (status.threshold !== undefined && el("gov")) {
    const mode = Number(status.threshold) > 1 ? "Institutional" : "Solo Fast-Path";
    el("gov").textContent = `${status.threshold}-of-${status.guardian_count} (${mode})`;
    el("gov-sub").textContent = `rotation timelock: ${status.rotation_timelock} ledgers`;
  }
  if (status.passkey_enabled !== undefined && el("passkey")) {
    el("passkey").textContent = status.passkey_enabled ? "Enabled (P-256)" : "Not Registered";
    el("passkey-sub").textContent = `passkey nonce: ${status.passkey_nonce}`;
  }
  if (status.next_proposal_id !== undefined && el("proposals")) {
    const created = Math.max(0, Number(status.next_proposal_id) - 1);
    el("proposals").textContent = `${created} submitted`;
  }

  el("live-note").textContent = PHASE_WHY[lang][phaseName] ?? "";
}

function countdownText(phaseIdx, ledger, last, period, veto) {
  const vetoAt = last + period;
  const claimAt = vetoAt + veto;
  if (phaseIdx === 0) {
    const left = Math.max(0, vetoAt - ledger);
    return `last ${last} · veto in ${left} ledgers (~${left * LEDGER_SECONDS}s)`;
  }
  if (phaseIdx === 1) {
    const left = Math.max(0, claimAt - ledger);
    return `last ${last} · claimable in ${left} ledgers (~${left * LEDGER_SECONDS}s)`;
  }
  if (phaseIdx === 2) return `open since ledger ${claimAt}`;
  return `last ${last} · streaming active`;
}

async function readHeir(contractId, heirAddr) {
  const sdk = getSdk();
  const out = el("heir-note");
  if (!contractId.startsWith("C")) { out.textContent = "Enter a valid contract ID first."; return; }
  if (!heirAddr.startsWith("G") && !heirAddr.startsWith("C")) { out.textContent = "Enter a valid G- or C-address."; return; }
  out.textContent = "Querying persistent heir record…";
  const record = await simulateCall(contractId, "heir", [sdk.Address.fromString(heirAddr).toScVal()]);
  if (!record) {
    out.textContent = "Not claimed yet (or still private inside the Merkle root).";
    return;
  }
  const code = CONFIG.assetCode || "BELL";
  out.textContent =
    `Claimed (gen ${record.generation}, ${record.share_bps} bps @ ledger ${record.claim_ledger}): ` +
    `${fmtAmount(record.paid, code)} / ${fmtAmount(record.share_amount, code)} paid · ` +
    `${fmtAmount(record.paid_xlm, "XLM")} / ${fmtAmount(record.share_xlm, "XLM")} paid.`;
}

/* ---------------- TX Groups ---------------- */
const TX_GROUP_MAP = [
  { title: "1 · Setup & Token Mint", keys: ["create_bell_sac", "trust_sponsor_bell", "trust_heir_bell", "mint_bell"] },
  { title: "2 · Deploy & Funding", keys: ["upload_wasm", "deploy_vault", "init", "deposit_bell", "deposit_xlm"] },
  { title: "3 · Daily Guard & ML-DSA-44", keys: ["withdraw_daily", "check_in", "withdraw_pq_mldsa44", "set_heir_root_mldsa44"] },
  { title: "4 · Inheritance & Dual-Asset Drip", keys: ["claim_heir", "withdraw_drip_dual"] },
];

function renderTxGroups(items) {
  const container = el("tx-groups");
  container.innerHTML = "";
  const byStep = new Map(items.map((x) => [x.step, x]));
  for (const grp of TX_GROUP_MAP) {
    const matched = grp.keys.map((k) => byStep.get(k)).filter(Boolean);
    if (!matched.length) continue;
    const card = document.createElement("div");
    card.className = "tx-group";
    const h4 = document.createElement("h4");
    h4.textContent = grp.title;
    const ul = document.createElement("ul");
    ul.className = "tx-list";
    for (const item of matched) {
      const li = document.createElement("li");
      const step = document.createElement("span");
      step.className = "tx-step";
      step.textContent = item.step;
      const a = document.createElement("a");
      a.href = `${EXPERT_BASE}/tx/${encodeURIComponent(item.hash)}`;
      a.target = "_blank";
      a.rel = "noreferrer";
      a.textContent = `${item.hash.slice(0, 10)}…${item.hash.slice(-8)} ↗`;
      li.append(step, a);
      ul.appendChild(li);
    }
    card.append(h4, ul);
    container.appendChild(card);
  }
}

/* ---------------- Merkle Heir Tree Builder ---------------- */
const enc = new TextEncoder();
const heirRowsEl = el("heir-rows");

function addHeirRow(addr = "", bps = "") {
  if (heirRowsEl.children.length >= 8) { toast("Max 8 heirs"); return; }
  const row = document.createElement("div");
  row.className = "heir-row";
  row.innerHTML = `
    <input type="text" class="h-addr" placeholder="G… or C… heir address" value="${addr}" spellcheck="false">
    <input type="number" class="h-bps" placeholder="bps" min="1" max="10000" value="${bps}">
    <button type="button" class="btn ghost sm icon-only h-del" title="Remove">✕</button>
  `;
  row.querySelector(".h-del").addEventListener("click", () => {
    row.remove();
    updateBpsMeter();
  });
  row.querySelector(".h-bps").addEventListener("input", updateBpsMeter);
  heirRowsEl.appendChild(row);
  updateBpsMeter();
}

function getHeirItems() {
  return Array.from(heirRowsEl.querySelectorAll(".heir-row")).map((row) => ({
    heir: row.querySelector(".h-addr").value.trim(),
    shareBps: Number(row.querySelector(".h-bps").value),
  }));
}

function updateBpsMeter() {
  const total = getHeirItems().reduce((s, x) => s + (Number.isFinite(x.shareBps) ? x.shareBps : 0), 0);
  el("bps-total").textContent = `${total} / 10000 bps`;
  const prog = el("bps-progress");
  prog.className = total === 10000 ? "progress ok" : total > 10000 ? "progress danger" : "progress warn";
  el("bps-bar").style.width = `${Math.min(100, (total / 10000) * 100)}%`;
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

async function leafHash(heir, shareBps) {
  const bps = new Uint8Array(4);
  new DataView(bps.buffer).setUint32(0, shareBps, false);
  return sha256(concatBytes([enc.encode("bell-heir-v1"), enc.encode(heir), bps]));
}

async function parentHash(left, right) {
  return sha256(concatBytes([enc.encode("bell-node-v1"), left, right]));
}

async function computeMerkle() {
  const out = el("merkle-out");
  const items = getHeirItems();
  if (!items.length || items.length > 8) {
    out.className = "merkle-out warn";
    out.textContent = "Add between 1 and 8 heirs.";
    return;
  }
  for (const item of items) {
    if (!item.heir || !Number.isInteger(item.shareBps) || item.shareBps <= 0 || item.shareBps > 10000) {
      out.className = "merkle-out warn";
      out.textContent = `Invalid entry: address="${item.heir}" bps=${item.shareBps}`;
      return;
    }
  }
  const total = items.reduce((s, x) => s + x.shareBps, 0);
  const sorted = [...items].sort((a, b) => (a.heir < b.heir ? -1 : a.heir > b.heir ? 1 : 0));
  let nodes = [];
  for (const item of sorted) {
    nodes.push({
      hash: await leafHash(item.heir, item.shareBps),
      members: [{ heir: item.heir, shareBps: item.shareBps, siblings: [], sides: 0 }],
    });
  }
  while (nodes.length > 1) {
    const next = [];
    for (let i = 0; i < nodes.length; i += 2) {
      if (i + 1 === nodes.length) { next.push(nodes[i]); continue; }
      const left = nodes[i];
      const right = nodes[i + 1];
      for (const m of left.members) m.siblings.push(toHex(right.hash));
      for (const m of right.members) {
        const bit = m.siblings.length;
        m.siblings.push(toHex(left.hash));
        m.sides |= 1 << bit;
      }
      next.push({
        hash: await parentHash(left.hash, right.hash),
        members: [...left.members, ...right.members],
      });
    }
    nodes = next;
  }
  const root = nodes[0];
  lastComputedRoot = toHex(root.hash);
  const header =
    total === 10000
      ? "OK · Shares sum to 10,000 bps (100%)"
      : total > 10000
        ? `WARNING · Shares sum to ${total} bps (> 10,000). Late claimants will revert!`
        : `NOTE · Shares sum to ${total} bps (< 10,000). ${10000 - total} bps remain unclaimed in vault.`;
  const proofJson = root.members.map((m) => ({
    heir: m.heir,
    share_bps: m.shareBps,
    sides: m.sides,
    siblings: m.siblings,
  }));
  out.className = total > 10000 ? "merkle-out warn" : "merkle-out ok";
  out.textContent = `${header}\nRoot: ${lastComputedRoot}\n\n${JSON.stringify(proofJson, null, 2)}`;
}

/* ---------------- Wire Events & Init ---------------- */
el("copy-hero-contract").addEventListener("click", () => copyText(el("contract").value.trim(), "Contract ID copied"));
el("copy-root").addEventListener("click", () => copyText(el("root").textContent, "On-chain root copied"));
el("copy-merkle-root").addEventListener("click", () => copyText(lastComputedRoot, "Computed root copied"));
el("add-heir-row").addEventListener("click", () => addHeirRow("", 1000));
el("compute-merkle").addEventListener("click", () => computeMerkle().catch((e) => { el("merkle-out").textContent = e.message; }));

el("look").addEventListener("submit", (e) => {
  e.preventDefault();
  const id = el("contract").value.trim();
  renderContractMeta(id);
  read(id).catch((err) => { el("live-note").textContent = err.message || "Read failed."; });
});

el("heir-look").addEventListener("submit", (e) => {
  e.preventDefault();
  readHeir(el("contract").value.trim(), el("heir-addr").value.trim()).catch((err) => {
    el("heir-note").textContent = err.message || "Heir read failed.";
  });
});

addHeirRow("GBO5MHEZOFIWNUJEYHZEQTCSITDAJWH6YYC3REKHF2MEBRLS6NRYRJXK", 6000);
addHeirRow("GCLMZ6V24JGT6GPNMOEYBAQ22SUZ5BKIBE4U4LIPTQBD7JRJ4VZFDI4M", 4000);
computeMerkle().catch(() => {});

renderTxGroups(CONFIG.labeledTxs ?? []);
if (CONFIG.contractId) {
  el("contract").value = CONFIG.contractId;
  renderContractMeta(CONFIG.contractId);
  read(CONFIG.contractId).catch((err) => { el("live-note").textContent = err.message || "Read failed."; });
}
