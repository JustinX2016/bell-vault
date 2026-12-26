import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign as nodeSign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  ACT_APPROVE_PROP,
  ACT_PASSKEY_CHECKIN,
  ACT_SET_AGENT,
  ACT_SET_GUARDIANS,
  ACT_SET_PASSKEY,
  ACT_SET_ROOT,
  ACT_WITHDRAW,
  ASSET_USDC,
  ASSET_XLM,
  agentPolicyPayload,
  approvePayload,
  buildTree,
  guardiansPayload,
  pqMessage,
  withdrawPayload,
} from "./codec.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RPC_URL = "https://soroban-testnet.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const FEE = "50000000";
const LIMIT = 10_0000000n;
const BUDGET_LEDGERS = 16;
const PERIOD = 16;
const VETO_LEDGERS = 12;
const DRIP_LEDGERS = 24;
const DEPOSIT = 100_0000000n;
const DEPOSIT_XLM = 20_0000000n;
const SMALL = 4_0000000n;
const LARGE = 15_0000000n;

const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;

function normalizeLowS(sig64) {
  const r = sig64.subarray(0, 32);
  let s = BigInt("0x" + sig64.subarray(32, 64).toString("hex"));
  if (s > P256_HALF_N) s = P256_N - s;
  const sBuf = Buffer.from(s.toString(16).padStart(64, "0"), "hex");
  return Buffer.concat([r, sBuf]);
}

function makePasskey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const pk65 = spki.subarray(spki.length - 65);
  if (pk65.length !== 65 || pk65[0] !== 0x04) throw new Error("invalid p256 pk");
  return { pk65, privateKey };
}

function scU64(value) {
  return xdr.ScVal.scvU64(xdr.Uint64.fromString(BigInt(value).toString()));
}

function scBool(value) {
  return xdr.ScVal.scvBool(Boolean(value));
}

const server = new rpc.Server(RPC_URL);
const txs = [];
const labeledTxs = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stellarBin() {
  const candidates = [
    process.env.STELLAR_CLI,
    path.join(root, ".tools", "stellar.exe"),
    path.join(root, ".tools", "stellar"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "stellar";
}

function run(command, args, options = {}) {
  const capture = options.capture === true;
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: capture ? ["pipe", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    input: options.input,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const detail = capture ? result.stderr : "";
    throw new Error(`${command} ${args.join(" ")} failed ${detail ?? ""}`.trim());
  }
  return result.stdout ?? "";
}

function keygen() {
  const stdout = run("cargo", ["run", "-q", "--release", "-p", "bell_sign", "--", "keygen"], {
    capture: true,
  });
  const [publicHex, secretHex] = stdout.trim().split(/\r?\n/);
  if (!publicHex || !secretHex || publicHex.length !== 1312 * 2) {
    throw new Error("bell_sign keygen");
  }
  return { publicHex, secretHex };
}

function sign(secretHex, message) {
  const stdout = run(
    "cargo",
    ["run", "-q", "--release", "-p", "bell_sign", "--", "sign", message.toString("hex")],
    { capture: true, input: `${secretHex}\n` },
  );
  const signature = Buffer.from(stdout.trim(), "hex");
  if (signature.length !== 2420) {
    throw new Error(`sig ${signature.length}`);
  }
  return signature;
}

async function fund(publicKey) {
  const response = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`);
  if (!response.ok) {
    throw new Error(`friendbot ${response.status}`);
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      return await server.getAccount(publicKey);
    } catch {
      await sleep(1000);
    }
  }
  throw new Error(`account ${publicKey} did not appear`);
}

function scAddress(value) {
  return Address.fromString(value).toScVal();
}

function scBytes(buffer) {
  return xdr.ScVal.scvBytes(Buffer.from(buffer));
}

function scU32(value) {
  return xdr.ScVal.scvU32(value);
}

function scI128(value) {
  const amount = BigInt(value);
  return xdr.ScVal.scvI128(
    new xdr.Int128Parts({
      hi: xdr.Int64.fromString((amount >> 64n).toString()),
      lo: xdr.Uint64.fromString((amount & ((1n << 64n) - 1n)).toString()),
    }),
  );
}

async function prepare(source, operations) {
  const account = await server.getAccount(source.publicKey());
  const builder = new TransactionBuilder(account, { fee: FEE, networkPassphrase: PASSPHRASE });
  for (const operation of operations) builder.addOperation(operation);
  return builder.setTimeout(180).build();
}

function retval(got) {
  const value = got.returnValue ?? got.result?.retval;
  if (!value) {
    throw new Error(`missing return value (${Object.keys(got).join(",")})`);
  }
  return value;
}

async function submitClassic(source, operations, label = "classic") {
  const tx = await prepare(source, operations);
  tx.sign(source);
  let sent = await server.sendTransaction(tx);
  for (let attempt = 0; attempt < 4 && sent.status === "TRY_AGAIN_LATER"; attempt += 1) {
    await sleep(1200);
    sent = await server.sendTransaction(tx);
  }
  if (sent.status === "ERROR" || sent.status === "DUPLICATE") {
    throw new Error(JSON.stringify(sent));
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(1500);
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") {
      txs.push(sent.hash);
      labeledTxs.push({ step: label, hash: sent.hash });
      console.log(`tx [${label}] ${sent.hash}`);
      return got;
    }
    if (got.status === "FAILED") {
      throw new Error(JSON.stringify(got));
    }
  }
  throw new Error(`timeout ${sent.hash}`);
}

async function submit(source, operations, label = "soroban") {
  const tx = await prepare(source, operations);
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(JSON.stringify(simulation.error ?? simulation));
  }
  const prepared = rpc.assembleTransaction(tx, simulation).build();
  prepared.sign(source);
  let sent = await server.sendTransaction(prepared);
  for (let attempt = 0; attempt < 4 && sent.status === "TRY_AGAIN_LATER"; attempt += 1) {
    await sleep(1200);
    sent = await server.sendTransaction(prepared);
  }
  if (sent.status === "ERROR" || sent.status === "DUPLICATE") {
    throw new Error(JSON.stringify(sent));
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(1500);
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") {
      txs.push(sent.hash);
      labeledTxs.push({ step: label, hash: sent.hash });
      console.log(`tx [${label}] ${sent.hash}`);
      return got;
    }
    if (got.status === "FAILED") {
      throw new Error(JSON.stringify(got));
    }
  }
  throw new Error(`timeout ${sent.hash}`);
}

async function expectRevert(source, operations) {
  const tx = await prepare(source, operations);
  const simulation = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationError(simulation)) {
    throw new Error("expected the simulation to fail");
  }
}

async function statusOf(source, contractId) {
  const tx = await prepare(source, [new Contract(contractId).call("status")]);
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(JSON.stringify(simulation.error ?? simulation));
  }
  return scValToNative(simulation.result.retval);
}

async function waitLedger(target) {
  const started = Date.now();
  while (Date.now() - started < 6 * 60 * 1000) {
    const latest = await server.getLatestLedger();
    if (latest.sequence >= target) return latest.sequence;
    await sleep(2500);
  }
  throw new Error(`ledger did not reach ${target}`);
}

function num(value) {
  return typeof value === "bigint" ? Number(value) : Number(value);
}

async function main() {
  const stellar = stellarBin();
  console.log(`build with ${stellar}`);
  run(stellar, ["contract", "build"]);
  const wasmPath = path.join(root, "target", "wasm32v1-none", "release", "bell_vault.wasm");
  const wasm = readFileSync(wasmPath);
  const wasmSha = createHash("sha256").update(wasm).digest("hex");
  console.log(`wasm ${wasmSha}`);

  const sponsor = Keypair.random();
  const issuer = Keypair.random();
  const heir = Keypair.random();
  const other = Keypair.random();
  const agent = Keypair.random();
  console.log(`sponsor ${sponsor.publicKey()}`);
  console.log(`heir ${heir.publicKey()}`);
  await fund(sponsor.publicKey());
  await fund(issuer.publicKey());
  await fund(heir.publicKey());
  await fund(other.publicKey());
  await fund(agent.publicKey());

  const bell = new Asset("BELL", issuer.publicKey());
  await submit(issuer, [Operation.createStellarAssetContract({ asset: bell })], "create_bell_sac");
  const bellSac = bell.contractId(PASSPHRASE);
  const xlmSac = Asset.native().contractId(PASSPHRASE);
  console.log(`bell sac ${bellSac}`);
  console.log(`native sac ${xlmSac}`);
  await submitClassic(sponsor, [Operation.changeTrust({ asset: bell })], "trust_sponsor_bell");
  await submitClassic(heir, [Operation.changeTrust({ asset: bell })], "trust_heir_bell");
  await submit(
    issuer,
    [new Contract(bellSac).call("mint", scAddress(sponsor.publicKey()), scI128(DEPOSIT))],
    "mint_bell",
  );

  const { publicHex, secretHex } = keygen();
  const uploaded = await submit(sponsor, [Operation.uploadContractWasm({ wasm })], "upload_wasm");
  const wasmHash = Buffer.from(scValToNative(retval(uploaded)));
  console.log(`uploaded ${wasmHash.toString("hex")}`);
  const created = await submit(
    sponsor,
    [
      Operation.createCustomContract({
        address: new Address(sponsor.publicKey()),
        wasmHash,
        salt: randomBytes(32),
      }),
    ],
    "deploy_vault",
  );
  const createdNative = scValToNative(retval(created));
  const contractId =
    typeof createdNative === "string"
      ? createdNative
      : Address.fromScVal(retval(created)).toString();
  console.log(`contract ${contractId}`);

  const vault = new Contract(contractId);
  await submit(
    sponsor,
    [
      vault.call(
        "init",
        scAddress(sponsor.publicKey()),
        scBytes(Buffer.from(publicHex, "hex")),
        scAddress(bellSac),
        scAddress(xlmSac),
        scI128(LIMIT),
        scU32(BUDGET_LEDGERS),
        scU32(PERIOD),
        scU32(VETO_LEDGERS),
        scU32(DRIP_LEDGERS),
      ),
    ],
    "init",
  );
  await submit(
    sponsor,
    [vault.call("deposit", scAddress(sponsor.publicKey()), scU32(ASSET_USDC), scI128(DEPOSIT))],
    "deposit_bell",
  );
  await submit(
    sponsor,
    [vault.call("deposit", scAddress(sponsor.publicKey()), scU32(ASSET_XLM), scI128(DEPOSIT_XLM))],
    "deposit_xlm",
  );
  await submit(sponsor, [vault.call("withdraw", scAddress(sponsor.publicKey()), scU32(ASSET_USDC), scI128(SMALL))], "withdraw_daily");
  await submit(sponsor, [vault.call("check_in")], "check_in");
  // P0-1 live check: after check_in inside the same spending window, withdrawing 7 BELL (4+7 > 10) must still revert.
  await expectRevert(sponsor, [
    vault.call("withdraw", scAddress(sponsor.publicKey()), scU32(ASSET_USDC), scI128(7_0000000n)),
  ]);
  console.log("budget did not reset on check_in");
  await expectRevert(sponsor, [
    vault.call("withdraw", scAddress(sponsor.publicKey()), scU32(ASSET_USDC), scI128(LARGE)),
  ]);
  console.log("large daily withdraw reverted");

  // v1.0.0 Passkey P-256 registration + on-chain secp256r1_verify check-in
  const passkey = makePasskey();
  let state = await statusOf(sponsor, contractId);
  const pkMsg = pqMessage(PASSPHRASE, contractId, ACT_SET_PASSKEY, num(state.nonce), passkey.pk65);
  await submit(
    sponsor,
    [vault.call("set_passkey", scBytes(passkey.pk65), scBytes(sign(secretHex, pkMsg)))],
    "set_passkey_mldsa44",
  );
  state = await statusOf(sponsor, contractId);
  const ciMsg = pqMessage(PASSPHRASE, contractId, ACT_PASSKEY_CHECKIN, num(state.passkey_nonce), Buffer.alloc(0));
  const ciSig = normalizeLowS(nodeSign("sha256", ciMsg, { key: passkey.privateKey, dsaEncoding: "ieee-p1363" }));
  await submit(sponsor, [vault.call("check_in_passkey", scBytes(ciSig))], "check_in_passkey_p256");

  // v1.0.0 AI Agent Spending Policy (x402/MPP whitelist + fixed budget + kill-switch)
  state = await statusOf(sponsor, contractId);
  const agentLimit = 5_0000000n;
  const agentPayload = agentPolicyPayload(agent.publicKey(), agentLimit, 12, true, [sponsor.publicKey()]);
  const agentMsg = pqMessage(PASSPHRASE, contractId, ACT_SET_AGENT, num(state.nonce), agentPayload);
  await submit(
    sponsor,
    [
      vault.call(
        "set_agent_policy",
        scAddress(agent.publicKey()),
        scI128(agentLimit),
        scU32(12),
        xdr.ScVal.scvVec([scAddress(sponsor.publicKey())]),
        scBool(true),
        scBytes(sign(secretHex, agentMsg)),
      ),
    ],
    "set_agent_policy_mldsa44",
  );
  await submit(
    agent,
    [vault.call("agent_pay", scAddress(agent.publicKey()), scAddress(sponsor.publicKey()), scU32(ASSET_XLM), scI128(2_0000000n))],
    "agent_pay_x402",
  );
  await expectRevert(agent, [
    vault.call("agent_pay", scAddress(agent.publicKey()), scAddress(other.publicKey()), scU32(ASSET_XLM), scI128(1_0000000n)),
  ]);
  console.log("unapproved merchant reverted for AI agent");
  await submit(sponsor, [vault.call("revoke_agent", scAddress(agent.publicKey()))], "revoke_agent_killswitch");

  // Solo ML-DSA-44 withdraw + Merkle Heir Root commit
  state = await statusOf(sponsor, contractId);
  const withdrawMessage = pqMessage(
    PASSPHRASE,
    contractId,
    ACT_WITHDRAW,
    num(state.nonce),
    withdrawPayload(ASSET_USDC, LARGE, sponsor.publicKey()),
  );
  await submit(
    sponsor,
    [
      vault.call(
        "withdraw_pq",
        scAddress(sponsor.publicKey()),
        scU32(ASSET_USDC),
        scI128(LARGE),
        scBytes(sign(secretHex, withdrawMessage)),
      ),
    ],
    "withdraw_pq_mldsa44",
  );

  const tree = buildTree([
    { heir: heir.publicKey(), shareBps: 6000 },
    { heir: other.publicKey(), shareBps: 4000 },
  ]);
  state = await statusOf(sponsor, contractId);
  const rootMessage = pqMessage(PASSPHRASE, contractId, ACT_SET_ROOT, num(state.nonce), tree.hash);
  await submit(
    sponsor,
    [vault.call("set_heir_root", scBytes(tree.hash), scBytes(sign(secretHex, rootMessage)))],
    "set_heir_root_mldsa44",
  );

  // Refresh liveness via Passkey right before 2-of-3 PQ governance test
  state = await statusOf(sponsor, contractId);
  const ciMsg2 = pqMessage(PASSPHRASE, contractId, ACT_PASSKEY_CHECKIN, num(state.passkey_nonce), Buffer.alloc(0));
  const ciSig2 = normalizeLowS(nodeSign("sha256", ciMsg2, { key: passkey.privateKey, dsaEncoding: "ieee-p1363" }));
  await submit(sponsor, [vault.call("check_in_passkey", scBytes(ciSig2))], "check_in_passkey_refresh");

  // v1.0.0 Institutional 2-of-3 ML-DSA-44 Proposal Queue (1 PQ sig per TX)
  const g2 = keygen();
  const g3 = keygen();
  const gKeys = [Buffer.from(publicHex, "hex"), Buffer.from(g2.publicHex, "hex"), Buffer.from(g3.publicHex, "hex")];
  state = await statusOf(sponsor, contractId);
  const govPayload = guardiansPayload(gKeys, 2, 2);
  const govMsg = pqMessage(PASSPHRASE, contractId, ACT_SET_GUARDIANS, num(state.nonce), govPayload);
  await submit(
    sponsor,
    [
      vault.call(
        "set_guardians",
        xdr.ScVal.scvVec(gKeys.map((k) => scBytes(k))),
        scU32(2),
        scU32(2),
        scBytes(sign(secretHex, govMsg)),
      ),
    ],
    "set_guardians_2of3",
  );

  const propPayload = withdrawPayload(ASSET_XLM, 1_0000000n, sponsor.publicKey());
  state = await statusOf(sponsor, contractId);
  const propMsg = pqMessage(PASSPHRASE, contractId, ACT_WITHDRAW, num(state.nonce), propPayload);
  const propRes = await submit(
    sponsor,
    [vault.call("propose_pq", scU32(0), scU32(ACT_WITHDRAW), scBytes(propPayload), scBytes(sign(secretHex, propMsg)))],
    "propose_pq_g1",
  );
  const proposalId = Number(scValToNative(retval(propRes)));

  state = await statusOf(sponsor, contractId);
  const apprPayload = approvePayload(proposalId, propPayload);
  const apprMsg = pqMessage(PASSPHRASE, contractId, ACT_APPROVE_PROP, num(state.nonce), apprPayload);
  await submit(
    sponsor,
    [vault.call("approve_pq", scU64(proposalId), scU32(1), scBytes(sign(g2.secretHex, apprMsg)))],
    "approve_pq_g2",
  );
  await submit(sponsor, [vault.call("execute_pq", scU64(proposalId))], "execute_pq_2of3");

  state = await statusOf(sponsor, contractId);
  const claimAt = num(state.last_checkin) + num(state.period) + num(state.veto_ledgers);
  console.log(`waiting for ledger ${claimAt}`);
  await waitLedger(claimAt);
  const member = tree.members.find((item) => item.heir === heir.publicKey());
  await submit(
    heir,
    [
      vault.call(
        "claim",
        scAddress(heir.publicKey()),
        scU32(member.shareBps),
        xdr.ScVal.scvVec(member.siblings.map((sibling) => scBytes(sibling))),
        scU32(member.sides),
      ),
    ],
    "claim_heir",
  );
  state = await statusOf(heir, contractId);
  const dripAt = num(state.ledger) + 4;
  console.log(`waiting for ledger ${dripAt}`);
  await waitLedger(dripAt);
  await submit(heir, [vault.call("withdraw_drip", scAddress(heir.publicKey()))], "withdraw_drip_dual");

  const finalStatus = await statusOf(heir, contractId);
  console.log(
    `final snapshot bell=${finalStatus.snapshot} xlm=${finalStatus.snapshot_xlm} claimed_bps=${finalStatus.claimed_bps}`,
  );

  const deployment = {
    version: "2.0.0",
    network: "testnet",
    networkPassphrase: PASSPHRASE,
    rpc: RPC_URL,
    contractId,
    wasmHash: wasmSha,
    asset: { code: "BELL", sac: bellSac, issuer: issuer.publicKey() },
    nativeSac: xlmSac,
    circleUsdcSac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    labeledTxs,
    txs,
  };
  writeFileSync(path.join(root, "deployments.json"), `${JSON.stringify(deployment, null, 2)}\n`);
  writeFileSync(
    path.join(root, "web", "config.js"),
    `export const CONFIG = ${JSON.stringify(
      {
        version: "2.0.0",
        rpc: RPC_URL,
        networkPassphrase: PASSPHRASE,
        contractId,
        asset: bellSac,
        assetCode: "BELL",
        nativeSac: xlmSac,
        circleUsdcSac: deployment.circleUsdcSac,
        wasmHash: wasmSha,
        labeledTxs,
      },
      null,
      2,
    )};\n`,
  );
  console.log(`JUDGE_NET_OK ${contractId}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
