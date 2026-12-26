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
    budget_epoch, next_budget_ledger, phase, ACT_ABORT, ACT_ADD_ASSET, ACT_APPROVE_PROP,
    ACT_PASSKEY_CHECKIN, ACT_ROTATE_DAILY, ACT_ROTATE_MLDSA, ACT_SET_AGENT, ACT_SET_GUARDIANS,
    ACT_SET_PASSKEY, ACT_SET_ROOT, ACT_SET_YIELD_ADAPTER, ACT_WITHDRAW, ACT_YIELD_DEPOSIT,
    ACT_YIELD_WITHDRAW, ASSET_USDC, ASSET_XLM, BPS_DENOM, CONTEXT, DAY_LEDGERS, PHASE_ACTIVE,
    PHASE_CLAIMABLE, PHASE_STREAMING, PHASE_VETO,
};
use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface, InvokerContractAuthEntry, SubContractInvocation},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    token, vec, Address, Bytes, BytesN, Env, IntoVal, String, Symbol, Vec,
};

const MAX_PROOF: u32 = 8;
const MAX_GUARDIANS: u32 = 5;
const MAX_EXTRA_ASSETS: u32 = 4;
const MAX_AGENT_MERCHANTS: u32 = 8;
/// Minimum governance rotation timelock (blocks timelock = 0 bypass while keeping Testnet demos fast; raise to 17_280 for Mainnet).
pub const MIN_ROTATION_TIMELOCK: u32 = 2;
/// Fixed Relying Party binding for on-chain WebAuthn assertions.
pub const WEBAUTHN_RP_ID: &[u8] = b"bell.astroteam.site";
pub const WEBAUTHN_ORIGIN_SNIPPET: &[u8] = b"\"origin\":\"https://bell.astroteam.site\"";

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
    ExtraAssets,
    ExtraSnapshots,
    Generation,
    Heir(Address),
    HeirExtra(Address),
    Agent(Address),
    YieldAdapter,
    YieldAsset,
    YieldDeployed,
    GuardianEpoch,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AuthError {
    NotInitialized = 1,
    VaultNotActive = 2,
    SelfCallForbidden = 3,
    UnsupportedContext = 4,
    MultisigRequired = 5,
    PasskeyNotSet = 6,
    InvalidWebAuthn = 7,
    InvalidKeyIndex = 8,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum VaultAuthSig {
    Mldsa(u32, BytesN<2420>),
    PasskeyRaw(BytesN<64>),
    PasskeyWebAuthn(Bytes, Bytes, BytesN<64>),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExtraDrip {
    pub share: i128,
    pub paid: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPolicy {
    pub limit: i128,
    pub window_ledgers: u32,
    pub start_ledger: u32,
    pub spent: i128,
    pub spent_epoch: u32,
    pub allowed_recipients: Vec<Address>,
    pub enabled: bool,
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
    pub guardian_epoch: u32,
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
    pub guardian_epoch: u32,
    pub rotation_timelock: u32,
    pub next_proposal_id: u64,
    pub passkey_enabled: bool,
    pub passkey_nonce: u64,
    pub extra_asset_count: u32,
    pub yield_adapter_set: bool,
    pub yield_deployed: i128,
    pub smart_account: bool,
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

#[contractevent(topics = ["asset_added"], data_format = "vec")]
#[derive(Clone)]
struct AssetAdded {
    asset_index: u32,
    token: Address,
}

#[contractevent(topics = ["agent_set"], data_format = "vec")]
#[derive(Clone)]
struct AgentSet {
    agent: Address,
    limit: i128,
    window_ledgers: u32,
    enabled: u32,
}

#[contractevent(topics = ["agent_paid"], data_format = "vec")]
#[derive(Clone)]
struct AgentPaid {
    agent: Address,
    to: Address,
    asset: u32,
    amount: i128,
}

#[contractevent(topics = ["yield_moved"], data_format = "vec")]
#[derive(Clone)]
struct YieldMoved {
    adapter: Address,
    asset: u32,
    amount: i128,
    direction: u32,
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
        store.set(&DataKey::GuardianEpoch, &0u32);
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
        store.set(&DataKey::ExtraAssets, &Vec::<Address>::new(&env));
        store.set(&DataKey::ExtraSnapshots, &Vec::<i128>::new(&env));
        store.set(&DataKey::YieldDeployed, &0i128);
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
        let key = DataKey::Heir(heir.clone());
        if !env.storage().persistent().has(&key) {
            panic!("heir");
        }
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        let extra_key = DataKey::HeirExtra(heir);
        if env.storage().persistent().has(&extra_key) {
            env.storage()
                .persistent()
                .extend_ttl(&extra_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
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
            guardian_epoch: read_u32_or(&env, &DataKey::GuardianEpoch, 0),
            rotation_timelock: read_u32(&env, &DataKey::RotationTimelock),
            next_proposal_id: read_u64(&env, &DataKey::NextProposalId),
            passkey_enabled: env.storage().instance().has(&DataKey::PasskeyPk),
            passkey_nonce: read_u64(&env, &DataKey::PasskeyNonce),
            extra_asset_count: read_extra_assets(&env).len(),
            yield_adapter_set: env.storage().instance().has(&DataKey::YieldAdapter),
            yield_deployed: read_yield_deployed(&env),
            smart_account: true,
        }
    }

    pub fn assets(env: Env) -> Vec<Address> {
        require_init(&env);
        let mut out = Vec::new(&env);
        out.push_back(asset_id(&env, ASSET_USDC));
        out.push_back(asset_id(&env, ASSET_XLM));
        let extra = read_extra_assets(&env);
        let mut i = 0u32;
        while i < extra.len() {
            out.push_back(extra.get(i).unwrap());
            i += 1;
        }
        out
    }

    pub fn heir_extra(env: Env, heir: Address) -> Vec<ExtraDrip> {
        require_init(&env);
        env.storage()
            .persistent()
            .get(&DataKey::HeirExtra(heir))
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn get_agent_policy(env: Env, agent: Address) -> Option<AgentPolicy> {
        require_init(&env);
        env.storage().persistent().get(&DataKey::Agent(agent))
    }

    pub fn get_yield_adapter(env: Env) -> Option<Address> {
        require_init(&env);
        env.storage().instance().get(&DataKey::YieldAdapter)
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
        let nonce = read_u64(&env, &DataKey::PasskeyNonce);
        let message = pq_message(&env, ACT_PASSKEY_CHECKIN, nonce, &Bytes::new(&env));
        let challenge_raw = env.crypto().sha256(&message).to_array();
        if !verify_webauthn_challenge(&env, &pk, &challenge_raw, &auth_data, &client_data_json, &sig) {
            panic!("webauthn");
        }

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

    /// Add an extra SEP-41 token (e.g., EURC, Benji/USDY RWA) to the vault (asset indices 3..=6).
    pub fn add_asset(env: Env, token: Address, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        only_owner_window(&env);
        let payload = strkey_bytes(&token);
        authorize_guardian(&env, 0, ACT_ADD_ASSET, &payload, &sig);
        apply_add_asset(&env, token);
        bump(&env);
    }

    /// Configure an AI Agent spending policy (fixed window + optional merchant whitelist).
    pub fn set_agent_policy(
        env: Env,
        agent: Address,
        limit: i128,
        window_ledgers: u32,
        allowed_recipients: Vec<Address>,
        enabled: bool,
        sig: BytesN<2420>,
    ) {
        require_init(&env);
        require_solo(&env);
        only_owner_window(&env);
        let payload = agent_policy_payload(&env, &agent, limit, window_ledgers, enabled, &allowed_recipients);
        authorize_guardian(&env, 0, ACT_SET_AGENT, &payload, &sig);
        apply_agent_policy(&env, agent, limit, window_ledgers, allowed_recipients, enabled);
        bump(&env);
    }

    /// Instant kill-switch allowing daily owner to disable an AI Agent immediately.
    pub fn revoke_agent(env: Env, agent: Address) {
        require_init(&env);
        read_owner(&env).require_auth();
        let key = DataKey::Agent(agent.clone());
        let mut policy: AgentPolicy = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic!("agent"));
        policy.enabled = false;
        write_agent_policy(&env, &key, &policy);
        bump(&env);
        AgentSet {
            agent,
            limit: policy.limit,
            window_ledgers: policy.window_ledgers,
            enabled: 0,
        }
        .publish(&env);
    }

    /// Execute an x402 / MPP payment from the vault under an AI Agent's fixed-window policy.
    pub fn agent_pay(env: Env, agent: Address, to: Address, asset: u32, amount: i128) {
        require_init(&env);
        only_active(&env);
        agent.require_auth();
        if amount <= 0 {
            panic!("amount");
        }
        let key = DataKey::Agent(agent.clone());
        let mut policy: AgentPolicy = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic!("agent"));
        if !policy.enabled {
            panic!("agent");
        }
        if !policy.allowed_recipients.is_empty() && !vec_contains_addr(&policy.allowed_recipients, &to) {
            panic!("merchant");
        }
        let now = env.ledger().sequence();
        let ep = budget_epoch(now, policy.start_ledger, policy.window_ledgers);
        let prev_spent = if policy.spent_epoch == ep {
            policy.spent
        } else {
            0
        };
        let next_spent = prev_spent
            .checked_add(amount)
            .unwrap_or_else(|| panic!("overflow"));
        if next_spent > policy.limit {
            panic!("agent_limit");
        }
        policy.spent = next_spent;
        policy.spent_epoch = ep;
        write_agent_policy(&env, &key, &policy);
        push(&env, asset, &to, amount);
        bump(&env);
        AgentPaid {
            agent,
            to,
            asset,
            amount,
        }
        .publish(&env);
    }

    /// Register an approved DeFi/RWA yield adapter contract (solo mode).
    pub fn set_yield_adapter(env: Env, adapter: Address, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        only_owner_window(&env);
        let payload = strkey_bytes(&adapter);
        authorize_guardian(&env, 0, ACT_SET_YIELD_ADAPTER, &payload, &sig);
        env.storage().instance().set(&DataKey::YieldAdapter, &adapter);
        bump(&env);
    }

    /// Route idle vault funds into the approved DeFi/RWA yield adapter (ML-DSA-44 authorized).
    pub fn yield_deposit(env: Env, asset: u32, amount: i128, sig: BytesN<2420>) {
        require_init(&env);
        require_solo(&env);
        only_active(&env);
        let payload = yield_payload(&env, asset, amount);
        authorize_guardian(&env, 0, ACT_YIELD_DEPOSIT, &payload, &sig);
        do_yield_deposit(&env, asset, amount);
        bump(&env);
    }

    /// Recall funds from the yield adapter back into the vault.
    /// Owner may recall during Active/Veto; permissionless auto-unwind allowed during Claimable.
    pub fn yield_recall(env: Env, asset: u32, amount: i128) {
        require_init(&env);
        let now = env.ledger().sequence();
        let phase = current_phase(&env, now);
        if phase == PHASE_ACTIVE || phase == PHASE_VETO {
            read_owner(&env).require_auth();
        } else if phase != PHASE_CLAIMABLE {
            panic!("phase");
        } else if let Some(ya) = env.storage().instance().get::<_, u32>(&DataKey::YieldAsset) {
            if asset != ya {
                panic!("yield_asset");
            }
        }
        do_yield_recall(&env, asset, amount);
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
            guardian_epoch: read_u32_or(&env, &DataKey::GuardianEpoch, 0),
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
        if proposal.guardian_epoch != read_u32_or(&env, &DataKey::GuardianEpoch, 0) {
            panic!("stale_epoch");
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
        if proposal.guardian_epoch != read_u32_or(&env, &DataKey::GuardianEpoch, 0) {
            panic!("stale_epoch");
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
            ACT_ADD_ASSET => {
                only_owner_window(&env);
                let token = parse_address(&env, &proposal.payload);
                apply_add_asset(&env, token);
            }
            ACT_SET_AGENT => {
                only_owner_window(&env);
                let (agent, limit, window, enabled, recipients) =
                    parse_agent_policy_payload(&env, &proposal.payload);
                apply_agent_policy(&env, agent, limit, window, recipients, enabled);
            }
            ACT_SET_YIELD_ADAPTER => {
                only_owner_window(&env);
                if proposal.payload.len() == 0 {
                    env.storage().instance().remove(&DataKey::YieldAdapter);
                } else {
                    let adapter = parse_address(&env, &proposal.payload);
                    env.storage().instance().set(&DataKey::YieldAdapter, &adapter);
                }
            }
            ACT_YIELD_DEPOSIT => {
                only_active(&env);
                let (asset, amount) = parse_yield_payload(&proposal.payload);
                do_yield_deposit(&env, asset, amount);
            }
            ACT_YIELD_WITHDRAW => {
                only_owner_window(&env);
                let (asset, amount) = parse_yield_payload(&proposal.payload);
                do_yield_recall(&env, asset, amount);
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
        let mut extra_snaps = read_extra_snapshots(&env);
        let extra_assets = read_extra_assets(&env);
        let mut claimed = read_u32(&env, &DataKey::ClaimedBps);
        if read_u32(&env, &DataKey::ClaimGen) != generation {
            snapshot = token_balance(&env, ASSET_USDC);
            snapshot_xlm = token_balance(&env, ASSET_XLM);
            extra_snaps = Vec::new(&env);
            let mut i = 0u32;
            while i < extra_assets.len() {
                extra_snaps.push_back(token_balance(&env, 3 + i));
                i += 1;
            }
            let store = env.storage().instance();
            store.set(&DataKey::Snapshot, &snapshot);
            store.set(&DataKey::SnapshotXlm, &snapshot_xlm);
            store.set(&DataKey::ExtraSnapshots, &extra_snaps);
            store.set(&DataKey::FirstClaim, &now);
            store.set(&DataKey::ClaimGen, &generation);
            claimed = 0;
        }
        if claimed.saturating_add(share_bps) > 10_000 {
            panic!("bps");
        }
        let share_amount = bps_of(snapshot, share_bps);
        let share_xlm = bps_of(snapshot_xlm, share_bps);
        let mut extra_drips: Vec<ExtraDrip> = Vec::new(&env);
        let mut extra_share_sum: i128 = 0;
        let mut i = 0u32;
        while i < extra_snaps.len() {
            let s = bps_of(extra_snaps.get(i).unwrap(), share_bps);
            extra_share_sum = extra_share_sum.saturating_add(s);
            extra_drips.push_back(ExtraDrip { share: s, paid: 0 });
            i += 1;
        }
        if share_amount <= 0 && share_xlm <= 0 && extra_share_sum <= 0 {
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
        if !extra_drips.is_empty() {
            let extra_key = DataKey::HeirExtra(heir.clone());
            env.storage().persistent().set(&extra_key, &extra_drips);
            env.storage()
                .persistent()
                .extend_ttl(&extra_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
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

        let extra_key = DataKey::HeirExtra(heir.clone());
        let mut extra_drips: Vec<ExtraDrip> = env
            .storage()
            .persistent()
            .get(&extra_key)
            .unwrap_or_else(|| Vec::new(&env));
        let mut extra_pays: Vec<i128> = Vec::new(&env);
        let mut extra_paid_any = false;
        let mut i = 0u32;
        while i < extra_drips.len() {
            let mut item = extra_drips.get(i).unwrap();
            let p = bell_math::drip_pay(item.share, elapsed, window, item.paid)
                .unwrap_or_else(|_| panic!("drip"));
            if p > 0 {
                extra_paid_any = true;
                item.paid = item.paid.checked_add(p).unwrap_or_else(|| panic!("overflow"));
                extra_drips.set(i, item);
            }
            extra_pays.push_back(p);
            i += 1;
        }

        if pay <= 0 && pay_xlm <= 0 && !extra_paid_any {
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
        if !extra_drips.is_empty() {
            env.storage().persistent().set(&extra_key, &extra_drips);
            env.storage()
                .persistent()
                .extend_ttl(&extra_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
        if pay > 0 {
            push(&env, ASSET_USDC, &heir, pay);
        }
        if pay_xlm > 0 {
            push(&env, ASSET_XLM, &heir, pay_xlm);
        }
        let mut j = 0u32;
        while j < extra_pays.len() {
            let p = extra_pays.get(j).unwrap();
            if p > 0 {
                push(&env, 3 + j, &heir, p);
            }
            j += 1;
        }
        bump(&env);
        Dripped { heir, pay, pay_xlm }.publish(&env);
    }
}

/// CAP-46 Soroban Custom Smart Account (`__check_auth`):
/// Allows BellVault (`C...`) to act directly as a Protocol 30 quantum-safe or
/// Passkey-authenticated smart account across Stellar DeFi dApps while Active.
#[contractimpl]
impl CustomAccountInterface for BellVault {
    type Signature = VaultAuthSig;
    type Error = AuthError;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signatures: VaultAuthSig,
        auth_contexts: Vec<Context>,
    ) -> Result<(), AuthError> {
        if !env.storage().instance().has(&DataKey::Owner) {
            return Err(AuthError::NotInitialized);
        }
        if current_phase(&env, env.ledger().sequence()) != PHASE_ACTIVE {
            return Err(AuthError::VaultNotActive);
        }
        let me = env.current_contract_address();
        for ctx in auth_contexts.iter() {
            match ctx {
                Context::Contract(c) => {
                    if c.contract == me {
                        return Err(AuthError::SelfCallForbidden);
                    }
                }
                Context::CreateContractHostFn(_) | Context::CreateContractWithCtorHostFn(_) => {
                    return Err(AuthError::UnsupportedContext);
                }
            }
        }
        match signatures {
            VaultAuthSig::Mldsa(key_index, sig) => {
                if read_u32(&env, &DataKey::Threshold) != 1 {
                    return Err(AuthError::MultisigRequired);
                }
                let guardians = read_guardians(&env);
                if key_index >= guardians.len() {
                    return Err(AuthError::InvalidKeyIndex);
                }
                let pk = guardians.get(key_index).unwrap();
                let msg = Bytes::from_slice(&env, &signature_payload.to_array());
                let context = Bytes::from_slice(&env, CONTEXT);
                env.crypto().ml_dsa_44_verify(&pk, &msg, &sig, &context);
                Ok(())
            }
            VaultAuthSig::PasskeyRaw(sig) => {
                let pk: BytesN<65> = env
                    .storage()
                    .instance()
                    .get(&DataKey::PasskeyPk)
                    .ok_or(AuthError::PasskeyNotSet)?;
                env.crypto()
                    .secp256r1_verify(&pk, &signature_payload, &sig);
                Ok(())
            }
            VaultAuthSig::PasskeyWebAuthn(auth_data, client_data_json, sig) => {
                let pk: BytesN<65> = env
                    .storage()
                    .instance()
                    .get(&DataKey::PasskeyPk)
                    .ok_or(AuthError::PasskeyNotSet)?;
                let challenge = signature_payload.to_array();
                if !verify_webauthn_challenge(
                    &env,
                    &pk,
                    &challenge,
                    &auth_data,
                    &client_data_json,
                    &sig,
                ) {
                    return Err(AuthError::InvalidWebAuthn);
                }
                Ok(())
            }
        }
    }
}

fn verify_webauthn_challenge(
    env: &Env,
    pk: &BytesN<65>,
    challenge_raw: &[u8; 32],
    auth_data: &Bytes,
    client_data_json: &Bytes,
    sig: &BytesN<64>,
) -> bool {
    if auth_data.len() < 37 || client_data_json.len() == 0 || client_data_json.len() > 1024 {
        return false;
    }
    // User Present (UP) and User Verified (UV) flags must both be set in authenticatorData[32].
    if (auth_data.get(32).unwrap() & 0x05) != 0x05 {
        return false;
    }
    // Pin Relying Party ID hash (authData[0..32] == SHA-256(WEBAUTHN_RP_ID)).
    let mut rp = [0u8; 32];
    auth_data.slice(0..32).copy_into_slice(&mut rp);
    let expect_rp = env
        .crypto()
        .sha256(&Bytes::from_slice(env, WEBAUTHN_RP_ID))
        .to_array();
    let mut rp_diff = 0u8;
    for i in 0..32 {
        rp_diff |= rp[i] ^ expect_rp[i];
    }
    if rp_diff != 0 {
        return false;
    }
    let challenge_b64 = base64url_32(challenge_raw);
    let mut cdj_buf = [0u8; 1024];
    let cdj_len = client_data_json.len() as usize;
    client_data_json.copy_into_slice(&mut cdj_buf[..cdj_len]);
    let cdj = &cdj_buf[..cdj_len];
    if cdj[0] != b'{' || cdj[cdj_len - 1] != b'}' {
        return false;
    }
    // Reject any crossOrigin assertion unless explicitly false.
    if contains_bytes(cdj, b"crossOrigin") && !contains_bytes(cdj, b"\"crossOrigin\":false") {
        return false;
    }
    if !contains_bytes(cdj, WEBAUTHN_ORIGIN_SNIPPET) {
        return false;
    }

    if !contains_bytes(cdj, b"\"type\":\"webauthn.get\"") {
        return false;
    }
    let mut needle = [0u8; 13 + 43 + 1];
    needle[..13].copy_from_slice(b"\"challenge\":\"");
    needle[13..56].copy_from_slice(&challenge_b64);
    needle[56] = b'"';
    if !contains_bytes(cdj, &needle) {
        return false;
    }

    let client_hash = env.crypto().sha256(client_data_json).to_array();
    let mut signed = auth_data.clone();
    signed.append(&Bytes::from_slice(env, &client_hash));
    let digest = env.crypto().sha256(&signed);
    env.crypto().secp256r1_verify(pk, &digest, sig);
    true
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
    store.set(&DataKey::ExtraSnapshots, &Vec::<i128>::new(env));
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
            | ACT_ADD_ASSET
            | ACT_SET_AGENT
            | ACT_SET_YIELD_ADAPTER
            | ACT_YIELD_DEPOSIT
            | ACT_YIELD_WITHDRAW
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
    let epoch = read_u32_or(env, &DataKey::GuardianEpoch, 0).saturating_add(1);
    env.storage().instance().set(&DataKey::GuardianEpoch, &epoch);
}

fn apply_guardians(env: &Env, new_keys: &Vec<BytesN<1312>>, threshold: u32, timelock: u32) {
    let count = new_keys.len();
    if count == 0 || count > MAX_GUARDIANS || threshold == 0 || threshold > count {
        panic!("gov");
    }
    if timelock < MIN_ROTATION_TIMELOCK {
        panic!("timelock");
    }
    for i in 0..count {
        for j in (i + 1)..count {
            if new_keys.get(i).unwrap() == new_keys.get(j).unwrap() {
                panic!("dup_guardian");
            }
        }
    }
    let store = env.storage().instance();
    store.set(&DataKey::Guardians, new_keys);
    store.set(&DataKey::Threshold, &threshold);
    store.set(&DataKey::RotationTimelock, &timelock);
    store.set(&DataKey::MldsaPk, &new_keys.get(0).unwrap());
    let epoch = read_u32_or(env, &DataKey::GuardianEpoch, 0).saturating_add(1);
    store.set(&DataKey::GuardianEpoch, &epoch);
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
    let _ = asset_id(env, asset);
    let mut amt_bytes = [0u8; 16];
    payload.slice(1..17).copy_into_slice(&mut amt_bytes);
    let amount = i128::from_be_bytes(amt_bytes);
    if amount <= 0 {
        panic!("amount");
    }
    let to = parse_address(env, &payload.slice(17..payload.len()));
    (asset, amount, to)
}

fn apply_add_asset(env: &Env, token: Address) {
    let usdc: Address = env.storage().instance().get(&DataKey::Usdc).unwrap();
    let xlm: Address = env.storage().instance().get(&DataKey::Xlm).unwrap();
    if token == usdc || token == xlm {
        panic!("dup");
    }
    let mut extra = read_extra_assets(env);
    if extra.len() >= MAX_EXTRA_ASSETS {
        panic!("max_assets");
    }
    if vec_contains_addr(&extra, &token) {
        panic!("dup");
    }
    extra.push_back(token.clone());
    let index = 2 + extra.len();
    env.storage().instance().set(&DataKey::ExtraAssets, &extra);
    AssetAdded {
        asset_index: index,
        token,
    }
    .publish(env);
}

fn agent_policy_payload(
    env: &Env,
    agent: &Address,
    limit: i128,
    window_ledgers: u32,
    enabled: bool,
    recipients: &Vec<Address>,
) -> Bytes {
    let mut out = Bytes::new(env);
    let ab = strkey_bytes(agent);
    out.append(&Bytes::from_slice(env, &(ab.len() as u16).to_be_bytes()));
    out.append(&ab);
    out.append(&Bytes::from_slice(env, &limit.to_be_bytes()));
    out.append(&Bytes::from_slice(env, &window_ledgers.to_be_bytes()));
    out.append(&Bytes::from_slice(env, &[if enabled { 1 } else { 0 }]));
    out.append(&Bytes::from_slice(
        env,
        &(recipients.len() as u16).to_be_bytes(),
    ));
    let mut i = 0u32;
    while i < recipients.len() {
        let rb = strkey_bytes(&recipients.get(i).unwrap());
        out.append(&Bytes::from_slice(env, &(rb.len() as u16).to_be_bytes()));
        out.append(&rb);
        i += 1;
    }
    out
}

fn parse_agent_policy_payload(
    env: &Env,
    payload: &Bytes,
) -> (Address, i128, u32, bool, Vec<Address>) {
    if payload.len() < 2 + 1 + 16 + 4 + 1 + 2 {
        panic!("payload");
    }
    let mut b2 = [0u8; 2];
    payload.slice(0..2).copy_into_slice(&mut b2);
    let alen = u16::from_be_bytes(b2) as u32;
    let mut pos = 2u32;
    if pos + alen + 23 > payload.len() {
        panic!("payload");
    }
    let agent = parse_address(env, &payload.slice(pos..(pos + alen)));
    pos += alen;
    let mut b16 = [0u8; 16];
    payload.slice(pos..(pos + 16)).copy_into_slice(&mut b16);
    let limit = i128::from_be_bytes(b16);
    pos += 16;
    let mut b4 = [0u8; 4];
    payload.slice(pos..(pos + 4)).copy_into_slice(&mut b4);
    let window = u32::from_be_bytes(b4);
    pos += 4;
    let enabled = payload.get(pos).unwrap() != 0;
    pos += 1;
    payload.slice(pos..(pos + 2)).copy_into_slice(&mut b2);
    let rcount = u16::from_be_bytes(b2) as u32;
    pos += 2;
    if rcount > MAX_AGENT_MERCHANTS {
        panic!("merchants");
    }
    let mut recipients = Vec::new(env);
    let mut i = 0u32;
    while i < rcount {
        if pos + 2 > payload.len() {
            panic!("payload");
        }
        payload.slice(pos..(pos + 2)).copy_into_slice(&mut b2);
        let rlen = u16::from_be_bytes(b2) as u32;
        pos += 2;
        if pos + rlen > payload.len() {
            panic!("payload");
        }
        recipients.push_back(parse_address(env, &payload.slice(pos..(pos + rlen))));
        pos += rlen;
        i += 1;
    }
    if pos != payload.len() {
        panic!("payload");
    }
    (agent, limit, window, enabled, recipients)
}

fn apply_agent_policy(
    env: &Env,
    agent: Address,
    limit: i128,
    window_ledgers: u32,
    allowed_recipients: Vec<Address>,
    enabled: bool,
) {
    if enabled && (limit <= 0 || window_ledgers == 0 || allowed_recipients.len() > MAX_AGENT_MERCHANTS) {
        panic!("config");
    }
    let now = env.ledger().sequence();
    let policy = AgentPolicy {
        limit,
        window_ledgers,
        start_ledger: now,
        spent: 0,
        spent_epoch: 0,
        allowed_recipients,
        enabled,
    };
    let key = DataKey::Agent(agent.clone());
    write_agent_policy(env, &key, &policy);
    AgentSet {
        agent,
        limit,
        window_ledgers,
        enabled: if enabled { 1 } else { 0 },
    }
    .publish(env);
}

fn yield_payload(env: &Env, asset: u32, amount: i128) -> Bytes {
    if asset == 0 || asset > 2 + MAX_EXTRA_ASSETS {
        panic!("asset");
    }
    if amount <= 0 {
        panic!("amount");
    }
    let mut out = Bytes::new(env);
    out.append(&Bytes::from_slice(env, &[asset as u8]));
    out.append(&Bytes::from_slice(env, &amount.to_be_bytes()));
    out
}

fn parse_yield_payload(payload: &Bytes) -> (u32, i128) {
    if payload.len() != 17 {
        panic!("payload");
    }
    let asset = payload.get(0).unwrap() as u32;
    let mut b16 = [0u8; 16];
    payload.slice(1..17).copy_into_slice(&mut b16);
    let amount = i128::from_be_bytes(b16);
    if amount <= 0 {
        panic!("amount");
    }
    (asset, amount)
}

fn do_yield_deposit(env: &Env, asset: u32, amount: i128) {
    if amount <= 0 {
        panic!("amount");
    }
    let adapter: Address = env
        .storage()
        .instance()
        .get(&DataKey::YieldAdapter)
        .unwrap_or_else(|| panic!("adapter"));
    let prev = read_yield_deployed(env);
    if prev > 0 {
        if let Some(cur) = env.storage().instance().get::<_, u32>(&DataKey::YieldAsset) {
            if cur != asset {
                panic!("yield_asset");
            }
        }
    }
    let me = env.current_contract_address();
    let token = asset_id(env, asset);
    let before = token_balance(env, asset);
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: token.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args: vec![
                    env,
                    me.into_val(env),
                    adapter.into_val(env),
                    amount.into_val(env),
                ],
            },
            sub_invocations: vec![env],
        }),
    ]);
    env.invoke_contract::<()>(
        &adapter,
        &Symbol::new(env, "deposit"),
        vec![
            env,
            me.into_val(env),
            token.into_val(env),
            amount.into_val(env),
        ],
    );
    let after = token_balance(env, asset);
    if before.saturating_sub(after) != amount {
        panic!("deposit_delta");
    }
    env.storage().instance().set(&DataKey::YieldAsset, &asset);
    let next = prev.checked_add(amount).unwrap_or_else(|| panic!("overflow"));
    env.storage()
        .instance()
        .set(&DataKey::YieldDeployed, &next);
    YieldMoved {
        adapter,
        asset,
        amount,
        direction: 1,
    }
    .publish(env);
}

fn do_yield_recall(env: &Env, asset: u32, amount: i128) {
    if amount <= 0 {
        panic!("amount");
    }
    let adapter: Address = env
        .storage()
        .instance()
        .get(&DataKey::YieldAdapter)
        .unwrap_or_else(|| panic!("adapter"));
    let token = asset_id(env, asset);
    let me = env.current_contract_address();
    let before = token_balance(env, asset);
    env.invoke_contract::<()>(
        &adapter,
        &Symbol::new(env, "withdraw"),
        vec![env, me.into_val(env), token.into_val(env), amount.into_val(env)],
    );
    let after = token_balance(env, asset);
    if after.saturating_sub(before) < amount {
        panic!("recall_delta");
    }
    let prev = read_yield_deployed(env);
    let next = if amount >= prev { 0 } else { prev - amount };
    env.storage().instance().set(&DataKey::YieldDeployed, &next);
    YieldMoved {
        adapter,
        asset,
        amount,
        direction: 2,
    }
    .publish(env);
}

fn vec_contains_addr(list: &Vec<Address>, target: &Address) -> bool {
    let mut i = 0u32;
    while i < list.len() {
        if list.get(i).unwrap() == *target {
            return true;
        }
        i += 1;
    }
    false
}

fn write_agent_policy(env: &Env, key: &DataKey, policy: &AgentPolicy) {
    let store = env.storage().persistent();
    store.set(key, policy);
    store.extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn read_extra_assets(env: &Env) -> Vec<Address> {
    env.storage()
        .instance()
        .get(&DataKey::ExtraAssets)
        .unwrap_or_else(|| Vec::new(env))
}

fn read_extra_snapshots(env: &Env) -> Vec<i128> {
    env.storage()
        .instance()
        .get(&DataKey::ExtraSnapshots)
        .unwrap_or_else(|| Vec::new(env))
}

fn read_yield_deployed(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::YieldDeployed)
        .unwrap_or(0)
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
    if asset == 0 || asset > 2 + MAX_EXTRA_ASSETS {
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
        n if n >= 3 => {
            let extra = read_extra_assets(env);
            let idx = n - 3;
            if idx >= extra.len() {
                panic!("asset");
            }
            extra.get(idx).unwrap()
        }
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

fn read_u32_or(env: &Env, key: &DataKey, default: u32) -> u32 {
    env.storage().instance().get(key).unwrap_or(default)
}

fn read_u64(env: &Env, key: &DataKey) -> u64 {
    env.storage().instance().get(key).unwrap()
}

fn read_i128(env: &Env, key: &DataKey) -> i128 {
    env.storage().instance().get(key).unwrap()
}

#[cfg(test)]
mod test;
