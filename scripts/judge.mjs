import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  budgetEpoch,
  buildTree,
  CONTEXT,
  dripPay,
  fold,
  leafHash,
  nextBudgetLedger,
  parentHash,
  pqMessage,
} from "./codec.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

assert.equal(dripPay(10n, 1, 3, 0n), 3n);
assert.equal(dripPay(10n, 2, 3, 3n), 3n);
assert.equal(dripPay(10n, 3, 3, 6n), 4n);

const alice = leafHash("alice", 6000);
assert.equal(alice.toString("hex"), "62bd04ea2cad069b4969719581efd42045a1baeb711d003852f7aa9978b6c5bd");
const bob = leafHash("bob", 4000);
const parent = parentHash(alice, bob);
assert.equal(parent.toString("hex"), "e7e1dfbe5cd6f0216c48044cad98bb316c001efa1d6688b83cc3d29d0854672e");
assert.equal(fold(alice, [bob], 0).toString("hex"), parent.toString("hex"));

const tree = buildTree([
  { heir: "a", shareBps: 1 },
  { heir: "b", shareBps: 2 },
  { heir: "c", shareBps: 3 },
]);
assert.equal(tree.members.length, 3);
assert.equal(CONTEXT, "bell-vault-v2");
assert.equal(budgetEpoch(109, 100, 10), 0);
assert.equal(budgetEpoch(110, 100, 10), 1);
assert.equal(nextBudgetLedger(115, 100, 10), 120);
const msg = pqMessage("Test SDF Network ; September 2015", "CDDQFAQZRKD4W2E47KCLE6E46URSQSLUONEDQP7KHKJWWBHTQITQLUXV", 1, 0, Buffer.from([1, 2]));
assert.equal(msg.length, 32 + 56 + 4 + 8 + 2);

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run("cargo", ["test", "-p", "bell_math"]);
run("cargo", ["test", "-p", "bell_vault"]);
console.log("JUDGE_LOCAL_OK");
console.log("Testnet sequence: npm run judge:net");
