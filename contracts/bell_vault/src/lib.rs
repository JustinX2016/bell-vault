//! Bell Vault v2 — Protocol 30 Quantum-Safe & Institutional Custody.
//!
//! * Daily tier: Ed25519 owner account (`check_in` + fixed-window `withdraw`)
//!   AND optional WebAuthn/Passkey (`secp256r1_verify`) for gasless sponsored
//!   `check_in_passkey`. Neither resets the fixed spending budget.
//! * Cold tier (CAP-87): `ML-DSA-44` host verification (`ml_dsa_44_verify`)
//!   supporting solo mode (`threshold = 1`, single-TX fast path) AND
//!   institutional M-of-N multisig (`threshold >= 2`, up to 5 guardians) via
//!   an on-chain proposal queue (`propose_pq` -> `approve_pq` -> `execute_pq`)
//!   so every transaction verifies at most ONE ML-DSA-44 signature.
//! * Timelock: sensitive governance proposals (`rotate_mldsa`, `set_guardians`)
//!   cannot execute until `ledger >= created + rotation_timelock`.
//! * Replay protection (`bell-vault-v2`): every signed message binds
//!   `network_id(32) || vault_strkey(56) || action_u32_be || nonce_u64_be || payload`.
//! * Inheritance privacy & durability: SHA-256 Merkle heir root, persistent
//!   heir & proposal records with auto TTL extension (`30 -> 120` days), and
//!   dual-asset snapshot + linear remainder drip (`BELL`/`USDC` + `XLM`).

#![cfg_attr(not(test), no_std)]

use bell_math::{
    budget_epoch, next_budget_ledger, phase, ACT_ABORT, ACT_APPROVE_PROP, ACT_PASSKEY_CHECKIN,
    ACT_ROTATE_DAILY, ACT_ROTATE_MLDSA, ACT_SET_GUARDIANS, ACT_SET_PASSKEY, ACT_SET_ROOT,
    ACT_WITHDRAW, ASSET_USDC, ASSET_XLM, BPS_DENOM, CONTEXT, DAY_LEDGERS, PHASE_ACTIVE,
    PHASE_CLAIMABLE, PHASE_STREAMING, PHASE_VETO,
};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, token, Address, Bytes, BytesN, Env,
    String, Vec,
};

const MAX_PROOF: u32 = 8;
const MAX_GUARDIANS: u32 = 5;

/// Extend instance and persistent entries when fewer than 30 days remain.
pub const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
/// Extend them to about 120 days. Below the network maximum entry TTL.
pub const TTL_EXTEND_TO: u32 = 120 * DAY_LEDGERS;

#[contract]
pub struct BellVault;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Owner,
    MldsaPk,
    Guardians,
    Threshold,
    RotationTimelock,
    NextProposalId,
    Proposal(u64),
    PasskeyPk,
    PasskeyNonce,
    Nonce,
    LastCheckin,
    Period,
    VetoLedgers,
    DripLedgers,
    DailyLimit,
    BudgetStart,
    BudgetLedgers,
    Spent,
    SpentEpoch,
    HeirRoot,
    ClaimedBps,
    Snapshot,
    SnapshotXlm,
    FirstClaim,
    ClaimGen,
    Usdc,
    Xlm,
    Generation,
    Heir(Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HeirState {
    pub share_bps: u32,
    pub share_amount: i128,
    pub paid: i128,
    pub share_xlm: i128,
    pub paid_xlm: i128,
    pub claim_ledger: u32,
    pub generation: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub id: u64,
    pub action: u32,
    pub payload: Bytes,
    pub approvals: u32,
    pub approval_count: u32,
    pub execute_after: u32,
    pub executed: bool,
    pub cancelled: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    pub phase: u32,
    pub last_checkin: u32,
    pub ledger: u32,
    pub period: u32,
    pub veto_ledgers: u32,
    pub drip_ledgers: u32,
    pub daily_limit: i128,
    pub spent: i128,
    pub budget_ledgers: u32,
    pub budget_resets_at: u32,
    pub nonce: u64,
    pub claimed_bps: u32,
    pub snapshot: i128,
    pub snapshot_xlm: i128,
    pub balance: i128,
    pub balance_xlm: i128,
    pub generation: u32,
    pub heir_root: BytesN<32>,
    pub owner: Address,
    pub threshold: u32,
    pub guardian_count: u32,
    pub rotation_timelock: u32,
    pub next_proposal_id: u64,
    pub passkey_enabled: bool,
    pub passkey_nonce: u64,
}

#[contractevent(topics = ["deposited"], data_format = "vec")]
#[derive(Clone)]
struct Deposited {
    from: Address,
    asset: u32,
    amount: i128,
}

#[contractevent(topics = ["checked_in"], data_format = "vec")]
#[derive(Clone)]
struct CheckedIn {
    ledger: u32,
    via_passkey: u32,
}

#[contractevent(topics = ["withdrawn"], data_format = "vec")]
#[derive(Clone)]
struct Withdrawn {
    to: Address,
    asset: u32,
    amount: i128,
    via_pq: u32,
}

#[contractevent(topics = ["root_set"], data_format = "single-value")]
#[derive(Clone)]
struct RootSet {
    root: BytesN<32>,
}

#[contractevent(topics = ["mode"], data_format = "single-value")]
#[derive(Clone)]
struct Mode {
    phase: u32,
}

#[contractevent(topics = ["claimed"], data_format = "vec")]
#[derive(Clone)]
struct Claimed {
    heir: Address,
    share_bps: u32,
    share_amount: i128,
    share_xlm: i128,
}

#[contractevent(topics = ["dripped"], data_format = "vec")]
#[derive(Clone)]
struct Dripped {
    heir: Address,
    pay: i128,
    pay_xlm: i128,
}

#[contractevent(topics = ["aborted"], data_format = "single-value")]
#[derive(Clone)]
struct Aborted {
    generation: u32,
}

#[contractevent(topics = ["proposed"], data_format = "vec")]
#[derive(Clone)]
struct Proposed {
    id: u64,
    action: u32,
    key_index: u32,
    execute_after: u32,
}

#[contractevent(topics = ["approved"], data_format = "vec")]
#[derive(Clone)]
struct Approved {
    id: u64,
    key_index: u32,
    approval_count: u32,
}

#[contractevent(topics = ["executed"], data_format = "vec")]
#[derive(Clone)]
struct Executed {
    id: u64,
    action: u32,
}

#[contractevent(topics = ["gov_set"], data_format = "vec")]
#[derive(Clone)]
struct GovSet {
    guardian_count: u32,
    threshold: u32,
    timelock: u32,
}

#[contractevent(topics = ["passkey_set"], data_format = "single-value")]
#[derive(Clone)]
struct PasskeySet {
    enabled: u32,
}

#[contractimpl]
impl BellVault {
    #[allow(clippy::too_many_arguments)]
    pub fn init(
        env: Env,
        owner: Address,
        mldsa_pk: BytesN<1312>,
        usdc: Address,
        xlm: Address,
        daily_limit: i128,
        budget_ledgers: u32,
        period: u32,
        veto_ledgers: u32,
        drip_ledgers: u32,
    ) {
        if env.storage().instance().has(&DataKey::Owner) {
            panic!("init");
        }
        owner.require_auth();
        if usdc == xlm
            || daily_limit <= 0
            || budget_ledgers == 0
            || period == 0
            || veto_ledgers == 0
            || drip_ledgers == 0
        {
            panic!("config");
        }
        let now = env.ledger().sequence();
        let mut guardians: Vec<BytesN<1312>> = Vec::new(&env);
        guardians.push_back(mldsa_pk.clone());

        let store = env.storage().instance();
        store.set(&DataKey::Owner, &owner);
        store.set(&DataKey::MldsaPk, &mldsa_pk);
        store.set(&DataKey::Guardians, &guardians);
        store.set(&DataKey::Threshold, &1u32);
        store.set(&DataKey::RotationTimelock, &12u32);
        store.set(&DataKey::NextProposalId, &1u64);
        store.set(&DataKey::PasskeyNonce, &0u64);
        store.set(&DataKey::Nonce, &0u64);
        store.set(&DataKey::LastCheckin, &now);
        store.set(&DataKey::Period, &period);
        store.set(&DataKey::VetoLedgers, &veto_ledgers);
        store.set(&DataKey::DripLedgers, &drip_ledgers);
        store.set(&DataKey::DailyLimit, &daily_limit);
        store.set(&DataKey::BudgetStart, &now);
        store.set(&DataKey::BudgetLedgers, &budget_ledgers);
        store.set(&DataKey::Spent, &0i128);
        store.set(&DataKey::SpentEpoch, &0u32);
        store.set(&DataKey::HeirRoot, &BytesN::<32>::from_array(&env, &[0u8; 32]));
        store.set(&DataKey::ClaimedBps, &0u32);
        store.set(&DataKey::Snapshot, &0i128);
        store.set(&DataKey::SnapshotXlm, &0i128);
        store.set(&DataKey::FirstClaim, &0u32);
        store.set(&DataKey::ClaimGen, &0u32);
        store.set(&DataKey::Usdc, &usdc);
        store.set(&DataKey::Xlm, &xlm);
        store.set(&DataKey::Generation, &1u32);
        bump(&env);
        Mode { phase: PHASE_ACTIVE }.publish(&env);
    }

    pub fn extend(env: Env) {
        require_init(&env);
        bump(&env);
    }

    pub fn extend_heir(env: Env, heir: Address) {
        require_init(&env);
        let key = DataKey::Heir(heir);
        if !env.storage().persistent().has(&key) {
            panic!("heir");
        }
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    pub fn status(env: Env) -> Status {
        require_init(&env);
        let now = env.ledger().sequence();
        let guardians = read_guardians(&env);
        Status {
            phase: current_phase(&env, now),
            last_checkin: read_u32(&env, &DataKey::LastCheckin),
            ledger: now,
            period: read_u32(&env, &DataKey::Period),
            veto_ledgers: read_u32(&env, &DataKey::VetoLedgers),
            drip_ledgers: read_u32(&env, &DataKey::DripLedgers),
            daily_limit: read_i128(&env, &DataKey::DailyLimit),
            spent: allowance_spent(&env, now),
            budget_ledgers: read_u32(&env, &DataKey::BudgetLedgers),
            budget_resets_at: next_budget_ledger(
                now,
                read_u32(&env, &DataKey::BudgetStart),
                read_u32(&env, &DataKey::BudgetLedgers),
            ),
            nonce: read_u64(&env, &DataKey::Nonce),
            claimed_bps: read_u32(&env, &DataKey::ClaimedBps),
            snapshot: read_i128(&env, &DataKey::Snapshot),
            snapshot_xlm: read_i128(&env, &DataKey::SnapshotXlm),
            balance: token_balance(&env, ASSET_USDC),
            balance_xlm: token_balance(&env, ASSET_XLM),
            generation: read_u32(&env, &DataKey::Generation),
            heir_root: read_root(&env),
            owner: read_owner(&env),
            threshold: read_u32(&env, &DataKey::Threshold),
            guardian_count: guardians.len(),
            rotation_timelock: read_u32(&env, &DataKey::RotationTimelock),
            next_proposal_id: read_u64(&env, &DataKey::NextProposalId),
            passkey_enabled: env.storage().instance().has(&DataKey::PasskeyPk),
            passkey_nonce: read_u64(&env, &DataKey::PasskeyNonce),
        }
    }

    pub fn heir(env: Env, heir: Address) -> Option<HeirState> {
        require_init(&env);
        env.storage().persistent().get(&DataKey::Heir(heir))
    }

    pub fn get_proposal(env: Env, id: u64) -> Option<Proposal> {
        require_init(&env);
        env.storage().persistent().get(&DataKey::Proposal(id))
    }

    pub fn deposit(env: Env, from: Address, asset: u32, amount: i128) {
        require_init(&env);
        from.require_auth();
        pull(&env, asset, &from, amount);
        bump(&env);
        Deposited { from, asset, amount }.publish(&env);
    }

    /// Daily Ed25519 check-in. Does not reopen the spending budget.
    pub fn check_in(env: Env) {
        require_init(&env);
        read_owner(&env).require_auth();
        do_check_in(&env, 0);
    }

    /// Permissionless/gasless raw P-256 Passkey check-in (host `secp256r1_verify`).
    /// Does not reopen the spending budget.
    pub fn check_in_passkey(env: Env, sig: BytesN<64>) {
        require_init(&env);
        let pk: BytesN<65> = env
            .storage()
            .instance()
            .get(&DataKey::PasskeyPk)
            .unwrap_or_else(|| panic!("passkey"));
        let nonce = read_u64(&env, &DataKey::PasskeyNonce);
        let message = pq_message(&env, ACT_PASSKEY_CHECKIN, nonce, &Bytes::new(&env));
        let digest = env.crypto().sha256(&message);
        env.crypto().secp256r1_verify(&pk, &digest, &sig);
        let next = nonce.checked_add(1).unwrap_or_else(|| panic!("nonce"));
        env.storage().instance().set(&DataKey::PasskeyNonce, &next);
        do_check_in(&env, 1);
    }

    /// Permissionless/gasless W3C WebAuthn Passkey check-in (TouchID / FaceID / Windows Hello).
    /// Verifies `authenticatorData || SHA-256(clientDataJSON)` with `secp256r1_verify`,
    /// binding `clientDataJSON.challenge` to `base64url(SHA-256(v2_message))`.
    pub fn check_in_webauthn(
        env: Env,
        auth_data: Bytes,
        client_data_json: Bytes,
        sig: BytesN<64>,
    ) {
        require_init(&env);
        let pk: BytesN<65> = env
            .storage()
            .instance()
            .get(&DataKey::PasskeyPk)
            .unwrap_or_else(|| panic!("passkey"));
        if auth_data.len() < 37 || client_data_json.len() == 0 || client_data_json.len() > 1024 {
            panic!("webauthn");
        }
        // User Present (UP) flag bit 0 must be set in authenticatorData[32].
        if (auth_data.get(32).unwrap() & 0x01) == 0 {
            panic!("webauthn");
        }
        let nonce = read_u64(&env, &DataKey::PasskeyNonce);
        let message = pq_message(&env, ACT_PASSKEY_CHECKIN, nonce, &Bytes::new(&env));
        let challenge_raw = env.crypto().sha256(&message).to_array();
        let challenge_b64 = base64url_32(&challenge_raw);

        let mut cdj_buf = [0u8; 1024];
        let cdj_len = client_data_json.len() as usize;
        client_data_json.copy_into_slice(&mut cdj_buf[..cdj_len]);
        let cdj = &cdj_buf[..cdj_len];

        if !contains_bytes(cdj, b"\"type\":\"webauthn.get\"") {
            panic!("webauthn");
        }
        let mut needle = [0u8; 13 + 43 + 1];
        needle[..13].copy_from_slice(b"\"challenge\":\"");
        needle[13..56].copy_from_slice(&challenge_b64);
        needle[56] = b'"';
        if !contains_bytes(cdj, &needle) {
            panic!("challenge");
        }

        let client_hash = env.crypto().sha256(&client_data_json).to_array();
        let mut signed = auth_data;
        signed.append(&Bytes::from_slice(&env, &client_hash));
        let digest = env.crypto().sha256(&signed);
        env.crypto().secp256r1_verify(&pk, &digest, &sig);

        let next = nonce.checked_add(1).unwrap_or_else(|| panic!("nonce"));
        env.storage().instance().set(&DataKey::PasskeyNonce, &next);
        do_check_in(&env, 2);
    }

    pub fn withdraw(env: Env, to: Address, asset: u32, amount: i128) {
        require_init(&env);
        read_owner(&env).require_auth();
        only_active(&env);
        take_allowance(&env, amount);
        push(&env, asset, &to, amount);
        bump(&env);
        Withdrawn {
            to,
            asset,
            amount,
            via_pq: 0,
        }
        .publish(&env);
    }

    // ---------- Solo-mode fast path (requires threshold == 1) ----------

    pub fn withdraw_pq(env: Env, to: Address, asset: u32, amount: i128, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        only_active(&env);
        let payload = withdraw_payload(&env, asset, amount, &to);
        authorize_guardian(&env, 0, ACT_WITHDRAW, &payload, &sig);
        push(&env, asset, &to, amount);
        bump(&env);
        Withdrawn {
            to,
            asset,
            amount,
            via_pq: 1,
        }
        .publish(&env);
    }

    pub fn set_heir_root(env: Env, root: BytesN<32>, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        only_owner_window(&env);
        let payload = Bytes::from_slice(&env, &root.to_array());
        authorize_guardian(&env, 0, ACT_SET_ROOT, &payload, &sig);
        env.storage().instance().set(&DataKey::HeirRoot, &root);
        bump(&env);
        RootSet { root }.publish(&env);
    }

    pub fn rotate_daily(env: Env, new_owner: Address, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        only_owner_window(&env);
        let payload = strkey_bytes(&new_owner);
        authorize_guardian(&env, 0, ACT_ROTATE_DAILY, &payload, &sig);
        env.storage().instance().set(&DataKey::Owner, &new_owner);
        bump(&env);
    }

    pub fn rotate_mldsa(env: Env, new_pk: BytesN<1312>, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        only_owner_window(&env);
        let payload = Bytes::from_slice(&env, &new_pk.to_array());
        authorize_guardian(&env, 0, ACT_ROTATE_MLDSA, &payload, &sig);
        set_single_pk(&env, 0, new_pk);
        bump(&env);
    }

    pub fn abort(env: Env, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        authorize_guardian(&env, 0, ACT_ABORT, &Bytes::new(&env), &sig);
        do_abort(&env);
    }

    /// Upgrade from solo mode to M-of-N institutional multisig with timelock.
    pub fn set_guardians(
        env: Env,
        new_keys: Vec<BytesN<1312>>,
        threshold: u32,
        timelock: u32,
        sig: BytesN<2420>,
    ) {
        require_init(&env);
        require_solo(&env);
        only_owner_window(&env);
        let payload = guardians_payload(&env, &new_keys, threshold, timelock);
        authorize_guardian(&env, 0, ACT_SET_GUARDIANS, &payload, &sig);
        apply_guardians(&env, &new_keys, threshold, timelock);
        bump(&env);
    }

    /// Register or clear (65 zero bytes) a `secp256r1` Passkey public key.
    pub fn set_passkey(env: Env, pk: BytesN<65>, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        only_owner_window(&env);
        let payload = Bytes::from_slice(&env, &pk.to_array());
        authorize_guardian(&env, 0, ACT_SET_PASSKEY, &payload, &sig);
        apply_passkey(&env, pk);
        bump(&env);
    }

    // ---------- Institutional M-of-N ML-DSA-44 Queue (1 sig per TX) ----------

    pub fn propose_pq(
        env: Env,
        key_index: u32,
        action: u32,
        payload: Bytes,
        sig: BytesN<2420>,
    ) -> u64 {
        require_init(&env);
        if key_index >= MAX_GUARDIANS || !is_proposal_action(action) {
            panic!("action");
        }
        authorize_guardian(&env, key_index, action, &payload, &sig);
        let now = env.ledger().sequence();
        let delay = if action == ACT_ROTATE_MLDSA || action == ACT_SET_GUARDIANS {
            read_u32(&env, &DataKey::RotationTimelock)
        } else {
            0
        };
        let id = read_u64(&env, &DataKey::NextProposalId);
        let next_id = id.checked_add(1).unwrap_or_else(|| panic!("id"));
        env.storage()
            .instance()
            .set(&DataKey::NextProposalId, &next_id);

        let proposal = Proposal {
            id,
            action,
            payload,
            approvals: 1u32 << key_index,
            approval_count: 1,
            execute_after: now.saturating_add(delay),
            executed: false,
            cancelled: false,
        };
        write_proposal(&env, &proposal);
        bump(&env);
        Proposed {
            id,
            action,
            key_index,
            execute_after: proposal.execute_after,
        }
        .publish(&env);
        id
    }

    pub fn approve_pq(env: Env, proposal_id: u64, key_index: u32, sig: BytesN<2420>) {
        require_init(&env);
        if key_index >= MAX_GUARDIANS {
            panic!("key");
        }
        let key = DataKey::Proposal(proposal_id);
        let mut proposal: Proposal = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic!("proposal"));
        if proposal.executed || proposal.cancelled {
            panic!("closed");
        }
        let bit = 1u32 << key_index;
        if (proposal.approvals & bit) != 0 {
            panic!("dup");
        }
        let mut approval_payload = Bytes::new(&env);
        approval_payload.append(&Bytes::from_slice(&env, &proposal_id.to_be_bytes()));
        approval_payload.append(&Bytes::from_slice(
            &env,
            &env.crypto().sha256(&proposal.payload).to_array(),
        ));
        authorize_guardian(&env, key_index, ACT_APPROVE_PROP, &approval_payload, &sig);

        proposal.approvals |= bit;
        proposal.approval_count = proposal.approval_count.saturating_add(1);
        write_proposal(&env, &proposal);
        bump(&env);
        Approved {
            id: proposal_id,
            key_index,
            approval_count: proposal.approval_count,
        }
        .publish(&env);
    }

    /// Permissionless execution once threshold approvals and timelock are met.
    pub fn execute_pq(env: Env, proposal_id: u64) {
        require_init(&env);
        let key = DataKey::Proposal(proposal_id);
        let mut proposal: Proposal = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic!("proposal"));
        if proposal.executed || proposal.cancelled {
            panic!("closed");
        }
        let threshold = read_u32(&env, &DataKey::Threshold);
        if proposal.approval_count < threshold {
            panic!("threshold");
        }
        let now = env.ledger().sequence();
        if now < proposal.execute_after {
            panic!("timelock");
        }
        // Checks-effects-interactions: mark executed before external calls.
        proposal.executed = true;
        write_proposal(&env, &proposal);

        match proposal.action {
            ACT_WITHDRAW => {
                only_active(&env);
                let (asset, amount, to) = parse_withdraw_payload(&env, &proposal.payload);
                push(&env, asset, &to, amount);
                Withdrawn {
                    to,
                    asset,
                    amount,
                    via_pq: 1,
                }
                .publish(&env);
            }
            ACT_SET_ROOT => {
                only_owner_window(&env);
                if proposal.payload.len() != 32 {
                    panic!("payload");
                }
                let mut arr = [0u8; 32];
                proposal.payload.copy_into_slice(&mut arr);
                let root = BytesN::from_array(&env, &arr);
                env.storage().instance().set(&DataKey::HeirRoot, &root);
                RootSet { root }.publish(&env);
            }
            ACT_ROTATE_DAILY => {
                only_owner_window(&env);
                let new_owner = parse_address(&env, &proposal.payload);
                env.storage().instance().set(&DataKey::Owner, &new_owner);
            }
            ACT_ROTATE_MLDSA => {
                only_owner_window(&env);
                if proposal.payload.len() != 4 + 1312 {
                    panic!("payload");
                }
                let mut idx_bytes = [0u8; 4];
                proposal.payload.slice(0..4).copy_into_slice(&mut idx_bytes);
                let idx = u32::from_be_bytes(idx_bytes);
                let mut pk_bytes = [0u8; 1312];
                proposal
                    .payload
                    .slice(4..(4 + 1312))
                    .copy_into_slice(&mut pk_bytes);
                set_single_pk(&env, idx, BytesN::from_array(&env, &pk_bytes));
            }
            ACT_ABORT => {
                do_abort(&env);
            }
            ACT_SET_GUARDIANS => {
                only_owner_window(&env);
                let (keys, th, tl) = parse_guardians_payload(&env, &proposal.payload);
                apply_guardians(&env, &keys, th, tl);
            }
            ACT_SET_PASSKEY => {
                only_owner_window(&env);
                if proposal.payload.len() != 65 {
                    panic!("payload");
                }
                let mut pk = [0u8; 65];
                proposal.payload.copy_into_slice(&mut pk);
                apply_passkey(&env, BytesN::from_array(&env, &pk));
            }
            _ => panic!("action"),
        }
        bump(&env);
        Executed {
            id: proposal_id,
            action: proposal.action,
        }
        .publish(&env);
    }

    // ---------- Inheritance Claim & Dual-Asset Drip ----------

    pub fn claim(
        env: Env,
        heir: Address,
        share_bps: u32,
        siblings: Vec<BytesN<32>>,
        sides: u32,
    ) {
        require_init(&env);
        heir.require_auth();
        if share_bps == 0 || i128::from(share_bps) > BPS_DENOM {
            panic!("bps");
        }
        let now = env.ledger().sequence();
        let current = current_phase(&env, now);
        if current != PHASE_CLAIMABLE && current != PHASE_STREAMING {
            panic!("phase");
        }
        verify_proof(&env, &heir, share_bps, &siblings, sides);
        let generation = read_u32(&env, &DataKey::Generation);
        let key = DataKey::Heir(heir.clone());
        if let Some(prev) = env.storage().persistent().get::<_, HeirState>(&key) {
            if prev.generation == generation {
                panic!("claimed");
            }
        }
        let mut snapshot = read_i128(&env, &DataKey::Snapshot);
        let mut snapshot_xlm = read_i128(&env, &DataKey::SnapshotXlm);
        let mut claimed = read_u32(&env, &DataKey::ClaimedBps);
        if read_u32(&env, &DataKey::ClaimGen) != generation {
            snapshot = token_balance(&env, ASSET_USDC);
            snapshot_xlm = token_balance(&env, ASSET_XLM);
            let store = env.storage().instance();
            store.set(&DataKey::Snapshot, &snapshot);
            store.set(&DataKey::SnapshotXlm, &snapshot_xlm);
            store.set(&DataKey::FirstClaim, &now);
            store.set(&DataKey::ClaimGen, &generation);
            claimed = 0;
        }
        if claimed.saturating_add(share_bps) > 10_000 {
            panic!("bps");
        }
        let share_amount = bps_of(snapshot, share_bps);
        let share_xlm = bps_of(snapshot_xlm, share_bps);
        if share_amount <= 0 && share_xlm <= 0 {
            panic!("share");
        }
        claimed = claimed.saturating_add(share_bps);
        env.storage()
            .instance()
            .set(&DataKey::ClaimedBps, &claimed);
        let state = HeirState {
            share_bps,
            share_amount,
            paid: 0,
            share_xlm,
            paid_xlm: 0,
            claim_ledger: now,
            generation,
        };
        write_heir(&env, &key, &state);
        bump(&env);
        Claimed {
            heir,
            share_bps,
            share_amount,
            share_xlm,
        }
        .publish(&env);
        Mode { phase: PHASE_STREAMING }.publish(&env);
    }

    pub fn withdraw_drip(env: Env, heir: Address) {
        require_init(&env);
        heir.require_auth();
        let now = env.ledger().sequence();
        if current_phase(&env, now) != PHASE_STREAMING {
            panic!("phase");
        }
        let key = DataKey::Heir(heir.clone());
        let mut state: HeirState = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic!("heir"));
        if state.generation != read_u32(&env, &DataKey::Generation) {
            panic!("generation");
        }
        let elapsed = now.saturating_sub(state.claim_ledger);
        let window = read_u32(&env, &DataKey::DripLedgers);
        let pay = bell_math::drip_pay(state.share_amount, elapsed, window, state.paid)
            .unwrap_or_else(|_| panic!("drip"));
        let pay_xlm = bell_math::drip_pay(state.share_xlm, elapsed, window, state.paid_xlm)
            .unwrap_or_else(|_| panic!("drip"));
        if pay <= 0 && pay_xlm <= 0 {
            panic!("nothing");
        }
        state.paid = state
            .paid
            .checked_add(pay)
            .unwrap_or_else(|| panic!("overflow"));
        state.paid_xlm = state
            .paid_xlm
            .checked_add(pay_xlm)
            .unwrap_or_else(|| panic!("overflow"));
        write_heir(&env, &key, &state);
        if pay > 0 {
            push(&env, ASSET_USDC, &heir, pay);
        }
        if pay_xlm > 0 {
            push(&env, ASSET_XLM, &heir, pay_xlm);
        }
        bump(&env);
        Dripped { heir, pay, pay_xlm }.publish(&env);
    }
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || needle.len() > haystack.len() {
        return false;
    }
    let mut i = 0;
    let end = haystack.len() - needle.len();
    while i <= end {
        let mut j = 0;
        while j < needle.len() && haystack[i + j] == needle[j] {
            j += 1;
        }
        if j == needle.len() {
            return true;
        }
        i += 1;
    }
    false
}

/// Encodes 32 raw bytes into 43 unpadded RFC 4648 base64url ASCII bytes.
fn base64url_32(input: &[u8; 32]) -> [u8; 43] {
    const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = [0u8; 43];
    let mut i = 0;
    let mut o = 0;
    while i < 30 {
        let b0 = input[i] as usize;
        let b1 = input[i + 1] as usize;
        let b2 = input[i + 2] as usize;
        out[o] = TBL[b0 >> 2];
        out[o + 1] = TBL[((b0 & 0x03) << 4) | (b1 >> 4)];
        out[o + 2] = TBL[((b1 & 0x0f) << 2) | (b2 >> 6)];
        out[o + 3] = TBL[b2 & 0x3f];
        i += 3;
        o += 4;
    }
    // Last 2 bytes (30, 31) -> 3 base64url characters (no '=' padding).
    let b0 = input[30] as usize;
    let b1 = input[31] as usize;
    out[40] = TBL[b0 >> 2];
    out[41] = TBL[((b0 & 0x03) << 4) | (b1 >> 4)];
    out[42] = TBL[(b1 & 0x0f) << 2];
    out
}

fn do_check_in(env: &Env, via_passkey: u32) {
    let now = env.ledger().sequence();
    let current = current_phase(env, now);
    if current != PHASE_ACTIVE && current != PHASE_VETO {
        panic!("phase");
    }
    env.storage().instance().set(&DataKey::LastCheckin, &now);
    bump(env);
    CheckedIn {
        ledger: now,
        via_passkey,
    }
    .publish(env);
    Mode { phase: PHASE_ACTIVE }.publish(env);
}

fn do_abort(env: &Env) {
    let next = read_u32(env, &DataKey::Generation).saturating_add(1);
    let now = env.ledger().sequence();
    let store = env.storage().instance();
    store.set(&DataKey::Generation, &next);
    store.set(&DataKey::ClaimedBps, &0u32);
    store.set(&DataKey::Snapshot, &0i128);
    store.set(&DataKey::SnapshotXlm, &0i128);
    store.set(&DataKey::FirstClaim, &0u32);
    store.set(&DataKey::ClaimGen, &0u32);
    store.set(&DataKey::LastCheckin, &now);
    bump(env);
    Aborted { generation: next }.publish(env);
    Mode { phase: PHASE_ACTIVE }.publish(env);
}

fn is_proposal_action(action: u32) -> bool {
    matches!(
        action,
        ACT_WITHDRAW
            | ACT_SET_ROOT
            | ACT_ROTATE_DAILY
            | ACT_ROTATE_MLDSA
            | ACT_ABORT
            | ACT_SET_GUARDIANS
            | ACT_SET_PASSKEY
    )
}

fn require_solo(env: &Env) {
    if read_u32(env, &DataKey::Threshold) != 1 {
        panic!("multisig");
    }
}

fn read_guardians(env: &Env) -> Vec<BytesN<1312>> {
    env.storage()
        .instance()
        .get(&DataKey::Guardians)
        .unwrap_or_else(|| {
            let mut v = Vec::new(env);
            let pk: BytesN<1312> = env.storage().instance().get(&DataKey::MldsaPk).unwrap();
            v.push_back(pk);
            v
        })
}

fn set_single_pk(env: &Env, index: u32, new_pk: BytesN<1312>) {
    let mut guardians = read_guardians(env);
    if index >= guardians.len() {
        panic!("key");
    }
    guardians.set(index, new_pk.clone());
    env.storage().instance().set(&DataKey::Guardians, &guardians);
    if index == 0 {
        env.storage().instance().set(&DataKey::MldsaPk, &new_pk);
    }
}

fn apply_guardians(env: &Env, new_keys: &Vec<BytesN<1312>>, threshold: u32, timelock: u32) {
    let count = new_keys.len();
    if count == 0 || count > MAX_GUARDIANS || threshold == 0 || threshold > count {
        panic!("gov");
    }
    env.storage().instance().set(&DataKey::Guardians, new_keys);
    env.storage().instance().set(&DataKey::Threshold, &threshold);
    env.storage()
        .instance()
        .set(&DataKey::RotationTimelock, &timelock);
    env.storage()
        .instance()
        .set(&DataKey::MldsaPk, &new_keys.get(0).unwrap());
    GovSet {
        guardian_count: count,
        threshold,
        timelock,
    }
    .publish(env);
}

fn apply_passkey(env: &Env, pk: BytesN<65>) {
    let zero = BytesN::<65>::from_array(env, &[0u8; 65]);
    if pk == zero {
        env.storage().instance().remove(&DataKey::PasskeyPk);
        PasskeySet { enabled: 0 }.publish(env);
    } else {
        env.storage().instance().set(&DataKey::PasskeyPk, &pk);
        PasskeySet { enabled: 1 }.publish(env);
    }
}

fn guardians_payload(
    env: &Env,
    new_keys: &Vec<BytesN<1312>>,
    threshold: u32,
    timelock: u32,
) -> Bytes {
    let mut out = Bytes::new(env);
    out.append(&Bytes::from_slice(env, &threshold.to_be_bytes()));
    out.append(&Bytes::from_slice(env, &timelock.to_be_bytes()));
    out.append(&Bytes::from_slice(env, &new_keys.len().to_be_bytes()));
    let mut i = 0u32;
    while i < new_keys.len() {
        out.append(&Bytes::from_slice(env, &new_keys.get(i).unwrap().to_array()));
        i += 1;
    }
    out
}

fn parse_guardians_payload(env: &Env, payload: &Bytes) -> (Vec<BytesN<1312>>, u32, u32) {
    if payload.len() < 12 {
        panic!("payload");
    }
    let mut b4 = [0u8; 4];
    payload.slice(0..4).copy_into_slice(&mut b4);
    let threshold = u32::from_be_bytes(b4);
    payload.slice(4..8).copy_into_slice(&mut b4);
    let timelock = u32::from_be_bytes(b4);
    payload.slice(8..12).copy_into_slice(&mut b4);
    let count = u32::from_be_bytes(b4);
    if count == 0 || count > MAX_GUARDIANS || payload.len() != 12 + count * 1312 {
        panic!("payload");
    }
    let mut keys = Vec::new(env);
    let mut i = 0u32;
    while i < count {
        let start = 12 + i * 1312;
        let mut pk = [0u8; 1312];
        payload.slice(start..(start + 1312)).copy_into_slice(&mut pk);
        keys.push_back(BytesN::from_array(env, &pk));
        i += 1;
    }
    (keys, threshold, timelock)
}

fn parse_withdraw_payload(env: &Env, payload: &Bytes) -> (u32, i128, Address) {
    if payload.len() < 1 + 16 + 1 {
        panic!("payload");
    }
    let asset = payload.get(0).unwrap() as u32;
    if asset != ASSET_USDC && asset != ASSET_XLM {
        panic!("asset");
    }
    let mut amt_bytes = [0u8; 16];
    payload.slice(1..17).copy_into_slice(&mut amt_bytes);
    let amount = i128::from_be_bytes(amt_bytes);
    if amount <= 0 {
        panic!("amount");
    }
    let to = parse_address(env, &payload.slice(17..payload.len()));
    (asset, amount, to)
}

fn parse_address(env: &Env, raw: &Bytes) -> Address {
    let mut buf = [0u8; 64];
    let len = raw.len() as usize;
    if len == 0 || len > buf.len() {
        panic!("addr");
    }
    raw.copy_into_slice(&mut buf[..len]);
    let s = String::from_bytes(env, &buf[..len]);
    Address::from_string(&s)
}

fn bump(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn write_heir(env: &Env, key: &DataKey, state: &HeirState) {
    let store = env.storage().persistent();
    store.set(key, state);
    store.extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn write_proposal(env: &Env, proposal: &Proposal) {
    let key = DataKey::Proposal(proposal.id);
    let store = env.storage().persistent();
    store.set(&key, proposal);
    store.extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bps_of(amount: i128, share_bps: u32) -> i128 {
    amount
        .checked_mul(i128::from(share_bps))
        .unwrap_or_else(|| panic!("overflow"))
        / BPS_DENOM
}

fn require_init(env: &Env) {
    if !env.storage().instance().has(&DataKey::Owner) {
        panic!("init");
    }
}

fn only_active(env: &Env) {
    if current_phase(env, env.ledger().sequence()) != PHASE_ACTIVE {
        panic!("phase");
    }
}

fn only_owner_window(env: &Env) {
    let current = current_phase(env, env.ledger().sequence());
    if current != PHASE_ACTIVE && current != PHASE_VETO {
        panic!("phase");
    }
}

fn current_phase(env: &Env, now: u32) -> u32 {
    let generation = read_u32(env, &DataKey::Generation);
    let streaming = read_u32(env, &DataKey::ClaimGen) == generation
        && read_u32(env, &DataKey::FirstClaim) != 0;
    phase(
        now,
        read_u32(env, &DataKey::LastCheckin),
        read_u32(env, &DataKey::Period),
        read_u32(env, &DataKey::VetoLedgers),
        streaming,
    )
}

fn current_epoch(env: &Env, now: u32) -> u32 {
    budget_epoch(
        now,
        read_u32(env, &DataKey::BudgetStart),
        read_u32(env, &DataKey::BudgetLedgers),
    )
}

fn allowance_spent(env: &Env, now: u32) -> i128 {
    if read_u32(env, &DataKey::SpentEpoch) != current_epoch(env, now) {
        0
    } else {
        read_i128(env, &DataKey::Spent)
    }
}

fn take_allowance(env: &Env, amount: i128) {
    if amount <= 0 {
        panic!("amount");
    }
    let now = env.ledger().sequence();
    let limit = read_i128(env, &DataKey::DailyLimit);
    let next = allowance_spent(env, now)
        .checked_add(amount)
        .unwrap_or_else(|| panic!("overflow"));
    if next > limit {
        panic!("limit");
    }
    let store = env.storage().instance();
    store.set(&DataKey::Spent, &next);
    store.set(&DataKey::SpentEpoch, &current_epoch(env, now));
}

/// `network_id || vault_strkey || action_u32_be || nonce_u64_be || payload`
fn pq_message(env: &Env, action: u32, nonce: u64, payload: &Bytes) -> Bytes {
    let mut message = Bytes::new(env);
    message.append(&Bytes::from_slice(
        env,
        &env.ledger().network_id().to_array(),
    ));
    message.append(&strkey_bytes(&env.current_contract_address()));
    message.append(&Bytes::from_slice(env, &action.to_be_bytes()));
    message.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
    message.append(payload);
    message
}

fn authorize_guardian(
    env: &Env,
    key_index: u32,
    action: u32,
    payload: &Bytes,
    sig: &BytesN<2420>,
) {
    let guardians = read_guardians(env);
    if key_index >= guardians.len() {
        panic!("key");
    }
    let pk = guardians.get(key_index).unwrap();
    let nonce = read_u64(env, &DataKey::Nonce);
    let message = pq_message(env, action, nonce, payload);
    let context = Bytes::from_slice(env, CONTEXT);
    env.crypto().ml_dsa_44_verify(&pk, &message, sig, &context);
    let next = nonce.checked_add(1).unwrap_or_else(|| panic!("nonce"));
    env.storage().instance().set(&DataKey::Nonce, &next);
}

fn withdraw_payload(env: &Env, asset: u32, amount: i128, to: &Address) -> Bytes {
    if asset != ASSET_USDC && asset != ASSET_XLM {
        panic!("asset");
    }
    if amount <= 0 {
        panic!("amount");
    }
    let mut payload = Bytes::new(env);
    payload.append(&Bytes::from_slice(env, &[asset as u8]));
    payload.append(&Bytes::from_slice(env, &amount.to_be_bytes()));
    payload.append(&strkey_bytes(to));
    payload
}

fn strkey_bytes(address: &Address) -> Bytes {
    let text: String = address.to_string();
    text.to_bytes()
}

fn verify_proof(
    env: &Env,
    heir: &Address,
    share_bps: u32,
    siblings: &Vec<BytesN<32>>,
    sides: u32,
) {
    let count = siblings.len();
    if count > MAX_PROOF {
        panic!("depth");
    }
    let root = read_root(env);
    if root == BytesN::<32>::from_array(env, &[0u8; 32]) {
        panic!("root");
    }
    let mut node = leaf_node(env, heir, share_bps);
    let mut index = 0u32;
    while index < count {
        let sibling = siblings.get(index).unwrap();
        let on_right = ((sides >> index) & 1) == 1;
        node = if on_right {
            parent_node(env, &sibling, &node)
        } else {
            parent_node(env, &node, &sibling)
        };
        index += 1;
    }
    if node != root {
        panic!("proof");
    }
}

fn leaf_node(env: &Env, heir: &Address, share_bps: u32) -> BytesN<32> {
    let mut body = Bytes::new(env);
    body.append(&Bytes::from_slice(env, bell_math::LEAF_DOM));
    body.append(&strkey_bytes(heir));
    body.append(&Bytes::from_slice(env, &share_bps.to_be_bytes()));
    env.crypto().sha256(&body).into()
}

fn parent_node(env: &Env, left: &BytesN<32>, right: &BytesN<32>) -> BytesN<32> {
    let mut body = Bytes::new(env);
    body.append(&Bytes::from_slice(env, bell_math::NODE_DOM));
    body.append(&Bytes::from_slice(env, &left.to_array()));
    body.append(&Bytes::from_slice(env, &right.to_array()));
    env.crypto().sha256(&body).into()
}

fn asset_id(env: &Env, asset: u32) -> Address {
    match asset {
        ASSET_USDC => env.storage().instance().get(&DataKey::Usdc).unwrap(),
        ASSET_XLM => env.storage().instance().get(&DataKey::Xlm).unwrap(),
        _ => panic!("asset"),
    }
}

fn token_balance(env: &Env, asset: u32) -> i128 {
    token::TokenClient::new(env, &asset_id(env, asset)).balance(&env.current_contract_address())
}

fn pull(env: &Env, asset: u32, from: &Address, amount: i128) {
    if amount <= 0 {
        panic!("amount");
    }
    token::TokenClient::new(env, &asset_id(env, asset)).transfer(
        from,
        &env.current_contract_address(),
        &amount,
    );
}

fn push(env: &Env, asset: u32, to: &Address, amount: i128) {
    if amount <= 0 {
        panic!("amount");
    }
    token::TokenClient::new(env, &asset_id(env, asset)).transfer(
        &env.current_contract_address(),
        to,
        &amount,
    );
}

fn read_owner(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Owner).unwrap()
}

fn read_root(env: &Env) -> BytesN<32> {
    env.storage().instance().get(&DataKey::HeirRoot).unwrap()
}

fn read_u32(env: &Env, key: &DataKey) -> u32 {
    env.storage().instance().get(key).unwrap()
}

fn read_u64(env: &Env, key: &DataKey) -> u64 {
    env.storage().instance().get(key).unwrap()
}

fn read_i128(env: &Env, key: &DataKey) -> i128 {
    env.storage().instance().get(key).unwrap()
}

#[cfg(test)]
mod test;
