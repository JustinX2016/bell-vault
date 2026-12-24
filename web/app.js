import { CONFIG } from "./config.js";

const PHASES = ["Active", "Veto", "Claimable", "Streaming"];
const PHASE_WHY = {
  Active:
    "Active: the daily key can check in and spend inside the fixed window budget. Check-in does not reset that budget. Larger moves need one ML-DSA-44 signature bound to this network and contract.",
  Veto:
    "Veto: the check-in period has lapsed. The daily key can still check in and return to Active. Daily and cold withdrawals are closed.",
  Claimable:
    "Claimable: the veto window has ended. An heir can reveal one leaf and snapshot both vault token balances.",
  Streaming:
    "Streaming: an heir has claimed this generation. Both tokens drip linearly. check_in cannot cancel it. abort can stop unpaid drip.",
};
const EXPERT_BASE = "https://stellar.expert/explorer/testnet";
const LEDGER_SECONDS = 5;

const form = document.querySelector("#look");
const input = document.querySelector("#contract");
const note = document.querySelector("#live-note");
const contractLink = document.querySelector("#contract-link");
const txList = document.querySelector("#tx-list");
const heirForm = document.querySelector("#heir-look");
const heirInput = document.querySelector("#heir-addr");
const heirNote = document.querySelector("#heir-note");
const treeForm = document.querySelector("#merkle-form");
const treeInput = document.querySelector("#merkle-input");
const treeOut = document.querySelector("#merkle-out");

if (CONFIG.contractId) {
  input.value = CONFIG.contractId;
  renderContractMeta(CONFIG.contractId);
}
renderTxList(CONFIG.labeledTxs ?? []);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const id = input.value.trim();
  renderContractMeta(id);
  read(id).catch((error) => {
    note.textContent = error instanceof Error ? error.message : "Read failed.";
  });
});

heirForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  readHeir(input.value.trim(), heirInput.value.trim()).catch((error) => {
    heirNote.textContent = error instanceof Error ? error.message : "Heir read failed.";
  });
});

treeForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  buildTreeUi(treeInput.value).catch((error) => {
    treeOut.textContent = error instanceof Error ? error.message : "Could not build tree.";
  });
});

if (treeInput && !treeInput.value.trim()) {
  treeInput.value = [
    "GBO5MHEZOFIWNUJEYHZEQTCSITDAJWH6YYC3REKHF2MEBRLS6NRYRJXK,6000",
    "GAVFGLV2TQZHB7R2ETGIRQJEEESA4FNFAYX3TGLCWL7RAHBN7AYEXCQQ,4000",
  ].join("\n");
  buildTreeUi(treeInput.value).catch(() => {});
}

if (input.value) {
  read(input.value).catch((error) => {
    note.textContent = error instanceof Error ? error.message : "Read failed.";
  });
} else {
  note.textContent = "No deployment yet. Run npm run judge:net, then paste the contract id.";
}

function getSdk() {
  const sdk = globalThis.StellarSdk;
  if (!sdk?.rpc?.Server) {
    throw new Error("Local Stellar SDK bundle failed to load (web/vendor/stellar-sdk.min.js).");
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
  if (!contractLink) return;
  if (contractId && contractId.startsWith("C")) {
    contractLink.href = `${EXPERT_BASE}/contract/${encodeURIComponent(contractId)}`;
    contractLink.textContent = `View ${contractId.slice(0, 8)}…${contractId.slice(-6)} on Stellar Expert`;
    contractLink.hidden = false;
  } else {
    contractLink.hidden = true;
  }
}

function renderTxList(items) {
  if (!txList) return;
  txList.innerHTML = "";
  if (!items.length) {
    const li = document.createElement("li");
    li.textContent = "No recorded transactions yet. Run npm run judge:net.";
    txList.appendChild(li);
    return;
  }
  for (const item of items) {
    const li = document.createElement("li");
    const step = document.createElement("span");
    step.className = "tx-step";
    step.textContent = item.step;
    const link = document.createElement("a");
    link.href = `${EXPERT_BASE}/tx/${encodeURIComponent(item.hash)}`;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = `${item.hash.slice(0, 12)}…${item.hash.slice(-8)}`;
    li.append(step, link);
    txList.appendChild(li);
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
  const simulation = await server.simulateTransaction(tx);
  if (sdk.rpc.Api.isSimulationError(simulation)) {
    throw new Error(`Simulation failed for ${method}.`);
  }
  return sdk.scValToNative(simulation.result.retval);
}

async function read(contractId) {
  if (!contractId.startsWith("C")) {
    note.textContent = "Paste a testnet contract id starting with C.";
    return;
  }
  note.textContent = "Reading from Stellar Testnet…";
  const status = await simulateCall(contractId, "status");
  const phaseIdx = Number(status.phase);
  const phaseName = PHASES[phaseIdx] ?? String(status.phase);
  const ledger = Number(status.ledger);
  const lastCheckin = Number(status.last_checkin);
  const period = Number(status.period);
  const vetoLedgers = Number(status.veto_ledgers);
  const assetCode = CONFIG.assetCode || "BELL";

  set("phase", phaseName);
  markPhase(phaseName);
  set("ledger", String(ledger));
  set("checkin", `${lastCheckin} (${countdownText(phaseIdx, ledger, lastCheckin, period, vetoLedgers)})`);
  set("budget", `${fmtAmount(status.spent, assetCode)} / ${fmtAmount(status.daily_limit, assetCode)} (resets @ ${status.budget_resets_at})`);
  set("balances", `${fmtAmount(status.balance, assetCode)} · ${fmtAmount(status.balance_xlm, "XLM")}`);
  set("snapshot", `${fmtAmount(status.snapshot, assetCode)} · ${fmtAmount(status.snapshot_xlm, "XLM")}`);
  set("nonce", `${String(status.nonce)} (gen ${String(status.generation)})`);
  set("claimed", `${String(status.claimed_bps)} bps`);
  set("root", toHex(status.heir_root));
  set("owner", String(status.owner));

  const why = PHASE_WHY[phaseName] ?? "";
  const wasmNote = CONFIG.wasmHash ? ` Wasm: ${CONFIG.wasmHash.slice(0, 12)}….` : "";
  note.textContent = `${why}${wasmNote}`;
}

async function readHeir(contractId, heirAddr) {
  const sdk = getSdk();
  if (!contractId.startsWith("C")) {
    heirNote.textContent = "Enter a valid contract id first.";
    return;
  }
  if (!heirAddr.startsWith("G") && !heirAddr.startsWith("C")) {
    heirNote.textContent = "Enter a valid heir G- or C-address.";
    return;
  }
  heirNote.textContent = "Querying persistent heir record…";
  const record = await simulateCall(contractId, "heir", [sdk.Address.fromString(heirAddr).toScVal()]);
  if (!record) {
    heirNote.textContent = "Not claimed yet (or hidden in the Merkle root until claimed).";
    return;
  }
  const code = CONFIG.assetCode || "BELL";
  heirNote.textContent =
    `Claimed (gen ${record.generation}, ${record.share_bps} bps at ledger ${record.claim_ledger}): ` +
    `${fmtAmount(record.paid, code)} / ${fmtAmount(record.share_amount, code)} paid · ` +
    `${fmtAmount(record.paid_xlm, "XLM")} / ${fmtAmount(record.share_xlm, "XLM")} paid.`;
}

function countdownText(phaseIdx, ledger, last, period, veto) {
  const vetoAt = last + period;
  const claimAt = vetoAt + veto;
  if (phaseIdx === 0) {
    const left = Math.max(0, vetoAt - ledger);
    return `veto in ${left} ledgers (~${left * LEDGER_SECONDS}s)`;
  }
  if (phaseIdx === 1) {
    const left = Math.max(0, claimAt - ledger);
    return `claimable in ${left} ledgers (~${left * LEDGER_SECONDS}s)`;
  }
  if (phaseIdx === 2) return `open since ledger ${claimAt}`;
  return `streaming active`;
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

const enc = new TextEncoder();

async function leafHash(heir, shareBps) {
  const bps = new Uint8Array(4);
  new DataView(bps.buffer).setUint32(0, shareBps, false);
  return sha256(concatBytes([enc.encode("bell-heir-v1"), enc.encode(heir), bps]));
}

async function parentHash(left, right) {
  return sha256(concatBytes([enc.encode("bell-node-v1"), left, right]));
}

async function buildTreeUi(raw) {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length || lines.length > 8) {
    throw new Error("Enter between 1 and 8 lines in format: address,share_bps");
  }
  const items = lines.map((line) => {
    const [heirRaw, bpsRaw] = line.split(/[,\s]+/);
    const heir = (heirRaw || "").trim();
    const shareBps = Number(bpsRaw);
    if (!heir || !Number.isInteger(shareBps) || shareBps <= 0 || shareBps > 10000) {
      throw new Error(`Invalid row: "${line}". Expected address,integer_bps (1..10000).`);
    }
    return { heir, shareBps };
  });
  const totalBps = items.reduce((sum, item) => sum + item.shareBps, 0);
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
      if (i + 1 === nodes.length) {
        next.push(nodes[i]);
        continue;
      }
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
  const warning =
    totalBps === 10000
      ? "OK: shares sum to 10000 bps (100%)."
      : totalBps > 10000
        ? `WARNING: shares sum to ${totalBps} bps (> 10000). Late claimants will revert!`
        : `NOTE: shares sum to ${totalBps} bps (< 10000). Unassigned ${10000 - totalBps} bps remain in vault.`;
  const linesOut = [
    warning,
    `Root: ${toHex(root.hash)}`,
    "",
    ...root.members.map(
      (m) =>
        `${m.heir} (${m.shareBps} bps) | sides=${m.sides} | siblings=[${m.siblings.map((s) => `${s.slice(0, 10)}…`).join(", ")}]`,
    ),
  ];
  treeOut.textContent = linesOut.join("\n");
  treeOut.className = totalBps > 10000 ? "merkle-out warn" : "merkle-out";
}

function set(id, text) {
  const el = document.querySelector(`#${id}`);
  if (el) el.textContent = text;
}

function markPhase(name) {
  document.querySelectorAll("[data-phase]").forEach((node) => {
    const on = node.dataset.phase === name;
    node.classList.toggle("on", on);
    if (on) node.setAttribute("aria-current", "true");
    else node.removeAttribute("aria-current");
  });
}
