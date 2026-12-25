import { createHash } from "node:crypto";

export const CONTEXT = "bell-vault-v2";
export const DAY_LEDGERS = 17_280;
export const ACT_WITHDRAW = 1;
export const ACT_SET_ROOT = 2;
export const ACT_ROTATE_DAILY = 3;
export const ACT_ROTATE_MLDSA = 4;
export const ACT_ABORT = 5;
export const ACT_SET_GUARDIANS = 6;
export const ACT_SET_PASSKEY = 7;
export const ACT_APPROVE_PROP = 8;
export const ACT_PASSKEY_CHECKIN = 9;
export const ASSET_USDC = 1;
export const ASSET_XLM = 2;

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest();
}

export function i128be(value) {
  const amount = BigInt(value);
  if (amount < 0n || amount >= 1n << 127n) {
    throw new Error("i128");
  }
  const out = Buffer.alloc(16);
  let rest = amount;
  for (let i = 15; i >= 0; i -= 1) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

export function leafHash(heir, shareBps) {
  const bps = Buffer.alloc(4);
  bps.writeUInt32BE(shareBps);
  return sha256(Buffer.concat([Buffer.from("bell-heir-v1"), Buffer.from(heir), bps]));
}

export function parentHash(left, right) {
  return sha256(Buffer.concat([Buffer.from("bell-node-v1"), Buffer.from(left), Buffer.from(right)]));
}

export function fold(leaf, siblings, sides) {
  let node = Buffer.from(leaf);
  siblings.forEach((sibling, index) => {
    const onRight = ((sides >> index) & 1) === 1;
    node = onRight ? parentHash(sibling, node) : parentHash(node, sibling);
  });
  return node;
}

export function buildTree(items) {
  if (items.length === 0 || items.length > 8) {
    throw new Error("heirs");
  }
  const sorted = [...items].sort((a, b) => (a.heir < b.heir ? -1 : a.heir > b.heir ? 1 : 0));
  let nodes = sorted.map((item) => ({
    hash: leafHash(item.heir, item.shareBps),
    members: [{ heir: item.heir, shareBps: item.shareBps, siblings: [], sides: 0 }],
  }));
  while (nodes.length > 1) {
    const next = [];
    for (let i = 0; i < nodes.length; i += 2) {
      if (i + 1 === nodes.length) {
        next.push(nodes[i]);
        continue;
      }
      const left = nodes[i];
      const right = nodes[i + 1];
      for (const member of left.members) {
        member.siblings.push(right.hash);
      }
      for (const member of right.members) {
        const bit = member.siblings.length;
        member.siblings.push(left.hash);
        member.sides |= 1 << bit;
      }
      next.push({
        hash: parentHash(left.hash, right.hash),
        members: [...left.members, ...right.members],
      });
    }
    nodes = next;
  }
  const root = nodes[0];
  for (const member of root.members) {
    const got = fold(leafHash(member.heir, member.shareBps), member.siblings, member.sides);
    if (!got.equals(root.hash)) {
      throw new Error("tree");
    }
  }
  return root;
}

export function budgetEpoch(now, start, window) {
  if (window === 0) return 0;
  return Math.floor(Math.max(0, now - start) / window);
}

export function nextBudgetLedger(now, start, window) {
  return start + (budgetEpoch(now, start, window) + 1) * window;
}

/**
 * v2 ML-DSA message:
 * network_id(32) || vault_strkey(utf8) || action_u32_be || nonce_u64_be || payload
 */
export function pqMessage(networkPassphrase, vaultId, action, nonce, payload) {
  const networkId = sha256(Buffer.from(networkPassphrase, "utf8"));
  const vaultBytes = Buffer.from(vaultId, "utf8");
  const head = Buffer.alloc(12);
  head.writeUInt32BE(action, 0);
  head.writeBigUInt64BE(BigInt(nonce), 4);
  return Buffer.concat([networkId, vaultBytes, head, Buffer.from(payload)]);
}

export function withdrawPayload(asset, amount, toStr) {
  return Buffer.concat([Buffer.from([asset]), i128be(amount), Buffer.from(toStr, "utf8")]);
}

export function dripPay(share, elapsed, dripLedgers, already) {
  const total = BigInt(share);
  const paid = BigInt(already);
  const window = BigInt(dripLedgers);
  if (window === 0n || total < 0n || paid < 0n || paid > total) {
    throw new Error("drip");
  }
  const steps = BigInt(elapsed > dripLedgers ? dripLedgers : elapsed);
  const vested = steps === window ? total : (total * steps) / window;
  return vested - paid;
}
