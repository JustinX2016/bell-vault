#![cfg_attr(not(test), no_std)]

/// Domain string inside each heir leaf. The contract hashes the same bytes.
pub const LEAF_DOM: &[u8] = b"bell-heir-v1";
/// Domain string inside each Merkle parent.
pub const NODE_DOM: &[u8] = b"bell-node-v1";
/// ML-DSA context. Passed to the host verify call, not prepended to the message.
/// v2: the signed message also carries the network id and the vault address.
pub const CONTEXT: &[u8] = b"bell-vault-v2";

/// About one day of 5-second ledgers.
pub const DAY_LEDGERS: u32 = 17_280;

pub const ACT_WITHDRAW: u32 = 1;
pub const ACT_SET_ROOT: u32 = 2;
pub const ACT_ROTATE_DAILY: u32 = 3;
pub const ACT_ROTATE_MLDSA: u32 = 4;
pub const ACT_ABORT: u32 = 5;
pub const ACT_SET_GUARDIANS: u32 = 6;
pub const ACT_SET_PASSKEY: u32 = 7;
pub const ACT_APPROVE_PROP: u32 = 8;
pub const ACT_PASSKEY_CHECKIN: u32 = 9;
pub const ACT_ADD_ASSET: u32 = 10;
pub const ACT_SET_AGENT: u32 = 11;
pub const ACT_SET_YIELD_ADAPTER: u32 = 12;
pub const ACT_YIELD_DEPOSIT: u32 = 13;
pub const ACT_YIELD_WITHDRAW: u32 = 14;

pub const PHASE_ACTIVE: u32 = 0;
pub const PHASE_VETO: u32 = 1;
pub const PHASE_CLAIMABLE: u32 = 2;
pub const PHASE_STREAMING: u32 = 3;

pub const ASSET_USDC: u32 = 1;
pub const ASSET_XLM: u32 = 2;

pub const BPS_DENOM: i128 = 10_000;

/// Linear drip in integer minor units.
///
/// Before the final ledger, vested = share * elapsed / drip_ledgers (toward zero).
/// On the final ledger, vested is the whole share, so the payments sum to `share`.
pub fn drip_pay(
    share: i128,
    elapsed: u32,
    drip_ledgers: u32,
    already: i128,
) -> Result<i128, &'static str> {
    if drip_ledgers == 0 {
        return Err("drip");
    }
    if share < 0 || already < 0 {
        return Err("sign");
    }
    if already > share {
        return Err("paid");
    }
    let elapsed = if elapsed > drip_ledgers {
        drip_ledgers
    } else {
        elapsed
    };
    let vested = if elapsed == drip_ledgers {
        share
    } else {
        share
            .checked_mul(i128::from(elapsed))
            .ok_or("overflow")?
            / i128::from(drip_ledgers)
    };
    if vested < already {
        return Err("vested");
    }
    Ok(vested - already)
}

/// Index of the spending window that contains `now`.
///
/// Windows are fixed slices of `window` ledgers counted from `start`
/// (the `init` ledger). A check-in does not move them, so the daily key
/// cannot open a fresh budget by checking in again.
pub fn budget_epoch(now: u32, start: u32, window: u32) -> u32 {
    if window == 0 {
        return 0;
    }
    now.saturating_sub(start) / window
}

/// First ledger of the window after the one that contains `now`.
pub fn next_budget_ledger(now: u32, start: u32, window: u32) -> u32 {
    let next = budget_epoch(now, start, window).saturating_add(1);
    start.saturating_add(next.saturating_mul(window))
}

/// Active while `now <= last_checkin + period`.
/// Veto until `last_checkin + period + veto_ledgers`.
/// Streaming wins over the clock once a heir has claimed in this generation.
pub fn phase(
    now: u32,
    last_checkin: u32,
    period: u32,
    veto_ledgers: u32,
    streaming: bool,
) -> u32 {
    if streaming {
        return PHASE_STREAMING;
    }
    let active_end = last_checkin.saturating_add(period);
    let veto_end = active_end.saturating_add(veto_ledgers);
    if now <= active_end {
        PHASE_ACTIVE
    } else if now < veto_end {
        PHASE_VETO
    } else {
        PHASE_CLAIMABLE
    }
}

#[cfg(feature = "hash")]
pub fn leaf_hash(heir: &[u8], share_bps: u32) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(LEAF_DOM);
    hasher.update(heir);
    hasher.update(share_bps.to_be_bytes());
    hasher.finalize().into()
}

#[cfg(feature = "hash")]
pub fn parent_hash(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(NODE_DOM);
    hasher.update(left);
    hasher.update(right);
    hasher.finalize().into()
}

/// `sides` bit i set means the running node is the right child at that level.
#[cfg(feature = "hash")]
pub fn fold(leaf: [u8; 32], siblings: &[[u8; 32]], sides: u32) -> [u8; 32] {
    let mut node = leaf;
    for (i, sibling) in siblings.iter().enumerate() {
        let on_right = ((sides >> i) & 1) == 1;
        node = if on_right {
            parent_hash(sibling, &node)
        } else {
            parent_hash(&node, sibling)
        };
    }
    node
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        const H: &[u8; 16] = b"0123456789abcdef";
        let mut out = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            out.push(H[(byte >> 4) as usize] as char);
            out.push(H[(byte & 0xf) as usize] as char);
        }
        out
    }

    #[test]
    fn drip_pays_remainder_on_last_ledger() {
        // share 10 over 3 ledgers: 3, then 3, then 4.
        assert_eq!(drip_pay(10, 1, 3, 0).unwrap(), 3);
        assert_eq!(drip_pay(10, 2, 3, 3).unwrap(), 3);
        assert_eq!(drip_pay(10, 3, 3, 6).unwrap(), 4);
        assert_eq!(drip_pay(10, 9, 3, 6).unwrap(), 4);
    }

    #[test]
    fn drip_zero_elapsed_pays_nothing() {
        assert_eq!(drip_pay(50, 0, 24, 0).unwrap(), 0);
    }

    #[test]
    fn drip_rejects_bad_inputs() {
        assert!(drip_pay(1, 0, 0, 0).is_err());
        assert!(drip_pay(-1, 1, 4, 0).is_err());
        assert!(drip_pay(5, 1, 4, 6).is_err());
    }

    #[test]
    fn drip_is_monotonic_for_small_shares() {
        for share in 0..40 {
            for window in 1..12 {
                let mut previous = 0;
                for elapsed in 0..=window {
                    let pay = drip_pay(share, elapsed, window, previous).unwrap();
                    previous += pay;
                }
                assert_eq!(previous, share);
            }
        }
    }

    #[test]
    fn phase_boundaries() {
        assert_eq!(phase(112, 100, 12, 12, false), PHASE_ACTIVE);
        assert_eq!(phase(113, 100, 12, 12, false), PHASE_VETO);
        assert_eq!(phase(123, 100, 12, 12, false), PHASE_VETO);
        assert_eq!(phase(124, 100, 12, 12, false), PHASE_CLAIMABLE);
        assert_eq!(phase(112, 100, 12, 12, true), PHASE_STREAMING);
    }

    #[test]
    fn budget_windows_ignore_check_ins() {
        assert_eq!(budget_epoch(100, 100, 10), 0);
        assert_eq!(budget_epoch(109, 100, 10), 0);
        assert_eq!(budget_epoch(110, 100, 10), 1);
        assert_eq!(budget_epoch(99, 100, 10), 0);
        assert_eq!(budget_epoch(500, 100, 0), 0);
        assert_eq!(next_budget_ledger(100, 100, 10), 110);
        assert_eq!(next_budget_ledger(115, 100, 10), 120);
        assert_eq!(next_budget_ledger(100, 100, DAY_LEDGERS), 100 + DAY_LEDGERS);
    }

    #[test]
    fn known_sha256_vectors() {
        let alice = leaf_hash(b"alice", 6000);
        assert_eq!(
            hex(&alice),
            "62bd04ea2cad069b4969719581efd42045a1baeb711d003852f7aa9978b6c5bd"
        );
        let bob = leaf_hash(b"bob", 4000);
        let root = parent_hash(&alice, &bob);
        assert_eq!(
            hex(&root),
            "e7e1dfbe5cd6f0216c48044cad98bb316c001efa1d6688b83cc3d29d0854672e"
        );
        assert_eq!(fold(alice, &[bob], 0), root);
        assert_eq!(fold(bob, &[alice], 1), root);
    }

    #[test]
    fn three_leaf_paths() {
        let a = leaf_hash(b"a", 1);
        let b = leaf_hash(b"b", 2);
        let c = leaf_hash(b"c", 3);
        let ab = parent_hash(&a, &b);
        let root = parent_hash(&ab, &c);
        assert_eq!(fold(a, &[b, c], 0b00), root);
        assert_eq!(fold(b, &[a, c], 0b01), root);
        assert_eq!(fold(c, &[ab], 0b1), root);
        assert_ne!(fold(a, &[b, c], 0b01), root);
    }

    // Deterministic XorShift64 PRNG for zero-dependency property fuzzing.
    fn next_rand(state: &mut u64) -> u64 {
        let mut x = *state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        *state = x;
        x
    }

    #[test]
    fn fuzz_drip_pay_conservation_and_monotonicity() {
        let mut seed = 0x5EED_BEEF_CAFE_1337u64;
        for _ in 0..2_000 {
            let share = (next_rand(&mut seed) % 10_000_000_000_000) as i128;
            let window = ((next_rand(&mut seed) % 500) + 1) as u32;
            let steps = ((next_rand(&mut seed) % 12) + 1) as usize;
            let mut elapsed = 0u32;
            let mut paid = 0i128;
            for _ in 0..steps {
                let jump = (next_rand(&mut seed) % (window as u64 + 5)) as u32;
                elapsed = elapsed.saturating_add(jump);
                let pay = drip_pay(share, elapsed, window, paid).unwrap();
                assert!(pay >= 0);
                paid = paid.checked_add(pay).unwrap();
                assert!(paid <= share);
            }
            // Final settlement at or beyond window must sum to exact share (zero dust lost).
            let final_pay = drip_pay(share, window, window, paid).unwrap();
            assert_eq!(paid + final_pay, share);
            assert_eq!(drip_pay(share, window.saturating_add(99), window, share).unwrap(), 0);
        }
    }

    #[test]
    fn fuzz_budget_epoch_monotonic_and_next_boundary() {
        let mut seed = 0xB0D9_E710_1234_5678u64;
        for _ in 0..5_000 {
            let start = (next_rand(&mut seed) % 1_000_000) as u32;
            let window = ((next_rand(&mut seed) % 100_000) + 1) as u32;
            let now = start.saturating_add((next_rand(&mut seed) % 5_000_000) as u32);
            let ep = budget_epoch(now, start, window);
            let next_boundary = next_budget_ledger(now, start, window);
            assert!(next_boundary > now);
            assert_eq!(budget_epoch(next_boundary - 1, start, window), ep);
            assert_eq!(budget_epoch(next_boundary, start, window), ep + 1);
        }
    }

    #[test]
    fn fuzz_phase_transitions_total_ordering() {
        let mut seed = 0xFA5E_0000_9999_AAAAu64;
        for _ in 0..5_000 {
            let last = (next_rand(&mut seed) % 5_000_000) as u32;
            let period = ((next_rand(&mut seed) % 50_000) + 1) as u32;
            let veto = ((next_rand(&mut seed) % 50_000) + 1) as u32;
            let active_end = last + period;
            let veto_end = active_end + veto;
            assert_eq!(phase(last, last, period, veto, false), PHASE_ACTIVE);
            assert_eq!(phase(active_end, last, period, veto, false), PHASE_ACTIVE);
            assert_eq!(phase(active_end + 1, last, period, veto, false), PHASE_VETO);
            assert_eq!(phase(veto_end - 1, last, period, veto, false), PHASE_VETO);
            assert_eq!(phase(veto_end, last, period, veto, false), PHASE_CLAIMABLE);
            assert_eq!(phase(last, last, period, veto, true), PHASE_STREAMING);
            assert_eq!(phase(veto_end + 100, last, period, veto, true), PHASE_STREAMING);
        }
    }
}
