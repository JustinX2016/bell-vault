use super::*;
use bell_math::{
    fold, leaf_hash, parent_hash, ACT_ABORT, ACT_SET_ROOT, ACT_WITHDRAW, ASSET_USDC, ASSET_XLM,
    CONTEXT, PHASE_ACTIVE, PHASE_CLAIMABLE, PHASE_STREAMING, PHASE_VETO,
};
use fips204::ml_dsa_44::{self, PrivateKey};
use fips204::traits::{SerDes, Signer};
use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, Address, Bytes, BytesN, Env, Vec};

const PERIOD: u32 = 12;
const VETO: u32 = 12;
const DRIP: u32 = 24;
const BUDGET: u32 = 10;

struct Keys {
    public: BytesN<1312>,
    secret: PrivateKey,
}

struct World<'a> {
    id: Address,
    client: BellVaultClient<'a>,
    usdc: Address,
    xlm: Address,
    owner: Address,
    keys: Keys,
}

fn set_seq(env: &Env, seq: u32) {
    env.ledger().with_mut(|info| {
        info.sequence_number = seq;
        info.protocol_version = 30;
    });
}

fn bytes_to_vec(bytes: &Bytes) -> std::vec::Vec<u8> {
    let mut out = std::vec::Vec::with_capacity(bytes.len() as usize);
    let mut i = 0u32;
    while i < bytes.len() {
        out.push(bytes.get(i).unwrap());
        i += 1;
    }
    out
}

fn strkey(address: &Address) -> std::vec::Vec<u8> {
    bytes_to_vec(&address.to_string().to_bytes())
}

/// Off-chain v2 message: network id, vault strkey, action, nonce, payload.
fn message(env: &Env, vault: &Address, action: u32, nonce: u64, payload: &[u8]) -> std::vec::Vec<u8> {
    let mut out = std::vec::Vec::new();
    out.extend_from_slice(&env.ledger().network_id().to_array());
    out.extend_from_slice(&strkey(vault));
    out.extend_from_slice(&action.to_be_bytes());
    out.extend_from_slice(&nonce.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

fn sign(
    env: &Env,
    vault: &Address,
    secret: &PrivateKey,
    action: u32,
    nonce: u64,
    payload: &[u8],
) -> BytesN<2420> {
    let msg = message(env, vault, action, nonce, payload);
    let signature = secret.try_sign(&msg, CONTEXT).unwrap();
    BytesN::from_array(env, &signature)
}

fn keys() -> Keys {
    let (public, secret) = ml_dsa_44::try_keygen().unwrap();
    let env = Env::default();
    Keys {
        public: BytesN::from_array(&env, &public.into_bytes()),
        secret,
    }
}

fn deploy<'a>(
    env: &'a Env,
    owner: &Address,
    public: &[u8; 1312],
    usdc: &Address,
    xlm: &Address,
    limit: i128,
) -> (Address, BellVaultClient<'a>) {
    let id = env.register(BellVault, ());
    let client = BellVaultClient::new(env, &id);
    client.init(
        owner,
        &BytesN::from_array(env, public),
        usdc,
        xlm,
        &limit,
        &BUDGET,
        &PERIOD,
        &VETO,
        &DRIP,
    );
    (id, client)
}

fn world(env: &Env, limit: i128) -> World<'_> {
    set_seq(env, 100);
    env.mock_all_auths();
    let owner = Address::generate(env);
    let usdc_sac = env.register_stellar_asset_contract_v2(Address::generate(env));
    let xlm_sac = env.register_stellar_asset_contract_v2(Address::generate(env));
    let keys = keys();
    let public = keys.public.to_array();
    let (id, client) = deploy(env, &owner, &public, &usdc_sac.address(), &xlm_sac.address(), limit);
    World {
        id,
        client,
        usdc: usdc_sac.address(),
        xlm: xlm_sac.address(),
        owner,
        keys: Keys {
            public: BytesN::from_array(env, &public),
            secret: keys.secret,
        },
    }
}

fn mint(env: &Env, token_id: &Address, to: &Address, amount: i128) {
    token::StellarAssetClient::new(env, token_id).mint(to, &amount);
}

fn balance(env: &Env, token_id: &Address, of: &Address) -> i128 {
    token::TokenClient::new(env, token_id).balance(of)
}

fn single_heir_root(env: &Env, world: &World, heir: &Address) {
    let root = leaf_hash(&strkey(heir), 10_000);
    let nonce = world.client.status().nonce;
    let sig = sign(env, &world.id, &world.keys.secret, ACT_SET_ROOT, nonce, &root);
    world
        .client
        .set_heir_root(&BytesN::from_array(env, &root), &sig);
}

#[test]
fn host_sha256_matches_bell_math() {
    let env = Env::default();
    let mut body = Bytes::new(&env);
    body.append(&Bytes::from_slice(&env, b"bell-heir-v1"));
    body.append(&Bytes::from_slice(&env, b"alice"));
    body.append(&Bytes::from_slice(&env, &6000u32.to_be_bytes()));
    let hashed: BytesN<32> = env.crypto().sha256(&body).into();
    assert_eq!(hashed.to_array(), leaf_hash(b"alice", 6000));
}

#[test]
fn init_requires_owner_auth() {
    let env = Env::default();
    set_seq(&env, 100);
    let owner = Address::generate(&env);
    let usdc = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let xlm = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let (public, _) = ml_dsa_44::try_keygen().unwrap();
    let id = env.register(BellVault, ());
    let client = BellVaultClient::new(&env, &id);
    // No mock_all_auths: the owner has not signed.
    let failed = client.try_init(
        &owner,
        &BytesN::from_array(&env, &public.into_bytes()),
        &usdc.address(),
        &xlm.address(),
        &10,
        &BUDGET,
        &PERIOD,
        &VETO,
        &DRIP,
    );
    assert!(failed.is_err());
}

#[test]
fn deposit_check_in_and_small_withdraw() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 50_0000000);
    mint(&env, &world.xlm, &world.owner, 20_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &30_0000000);
    world.client.deposit(&world.owner, &ASSET_XLM, &8_0000000);
    assert_eq!(balance(&env, &world.usdc, &world.id), 30_0000000);
    world.client.check_in();
    world.client.withdraw(&world.owner, &ASSET_USDC, &4_0000000);
    world.client.withdraw(&world.owner, &ASSET_XLM, &1_0000000);
    let status = world.client.status();
    assert_eq!(status.balance, 26_0000000);
    assert_eq!(status.balance_xlm, 7_0000000);
    assert_eq!(status.phase, PHASE_ACTIVE);
    assert_eq!(status.spent, 5_0000000);
    assert_eq!(status.budget_resets_at, 100 + BUDGET);
}

/// P0-1 regression: a stolen daily key cannot loop check_in + withdraw.
#[test]
fn check_in_does_not_reopen_the_budget() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 40_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &40_0000000);
    world.client.withdraw(&world.owner, &ASSET_USDC, &6_0000000);
    let blocked = world
        .client
        .try_withdraw(&world.owner, &ASSET_USDC, &5_0000000);
    assert!(blocked.is_err());

    // Check in on later ledgers inside the same window: still blocked.
    for seq in [101u32, 103, 105, 109] {
        set_seq(&env, seq);
        world.client.check_in();
        let again = world
            .client
            .try_withdraw(&world.owner, &ASSET_USDC, &5_0000000);
        assert!(again.is_err(), "budget reopened at ledger {seq}");
        assert_eq!(world.client.status().spent, 6_0000000);
    }
    assert_eq!(balance(&env, &world.usdc, &world.id), 34_0000000);

    // The next fixed window opens a fresh budget.
    set_seq(&env, 100 + BUDGET);
    assert_eq!(world.client.status().spent, 0);
    world.client.withdraw(&world.owner, &ASSET_USDC, &5_0000000);
    assert_eq!(balance(&env, &world.usdc, &world.id), 29_0000000);
    assert_eq!(world.client.status().budget_resets_at, 100 + 2 * BUDGET);
}

#[test]
fn large_withdraw_needs_ml_dsa_and_nonce_does_not_replay() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 50_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &50_0000000);
    let too_big = world
        .client
        .try_withdraw(&world.owner, &ASSET_USDC, &10_0000001);
    assert!(too_big.is_err());

    let amount = 15_0000000i128;
    let payload = bytes_to_vec(&super::withdraw_payload(&env, ASSET_USDC, amount, &world.owner));
    assert_eq!(payload[0], ASSET_USDC as u8);
    assert_eq!(&payload[1..17], &amount.to_be_bytes());
    assert_eq!(&payload[17..], strkey(&world.owner).as_slice());
    let sig = sign(&env, &world.id, &world.keys.secret, ACT_WITHDRAW, 0, &payload);
    world
        .client
        .withdraw_pq(&world.owner, &ASSET_USDC, &amount, &sig);
    assert_eq!(balance(&env, &world.usdc, &world.id), 35_0000000);
    assert_eq!(world.client.status().nonce, 1);

    let replay = world
        .client
        .try_withdraw_pq(&world.owner, &ASSET_USDC, &amount, &sig);
    assert!(replay.is_err());
    assert_eq!(world.client.status().nonce, 1);
    assert_eq!(balance(&env, &world.usdc, &world.id), 35_0000000);
}

#[test]
fn wrong_context_does_not_spend_the_nonce() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 20_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &20_0000000);
    let amount = 12_0000000i128;
    let payload = bytes_to_vec(&super::withdraw_payload(&env, ASSET_USDC, amount, &world.owner));
    let msg = message(&env, &world.id, ACT_WITHDRAW, 0, &payload);
    let signature = world.keys.secret.try_sign(&msg, b"bell-vault-v1").unwrap();
    let sig = BytesN::from_array(&env, &signature);
    let failed = world
        .client
        .try_withdraw_pq(&world.owner, &ASSET_USDC, &amount, &sig);
    assert!(failed.is_err());
    assert_eq!(world.client.status().nonce, 0);
}

/// P0-2 regression: one ML-DSA key guards two vaults. A signature for vault A
/// at nonce 0 does not pay out of vault B at nonce 0.
#[test]
fn signature_for_one_vault_does_not_open_another() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    let public = world.keys.public.to_array();
    let (other_id, other) = deploy(&env, &world.owner, &public, &world.usdc, &world.xlm, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 100_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &50_0000000);
    other.deposit(&world.owner, &ASSET_USDC, &50_0000000);

    let amount = 20_0000000i128;
    let payload = bytes_to_vec(&super::withdraw_payload(&env, ASSET_USDC, amount, &world.owner));
    let sig_a = sign(&env, &world.id, &world.keys.secret, ACT_WITHDRAW, 0, &payload);

    let cross = other.try_withdraw_pq(&world.owner, &ASSET_USDC, &amount, &sig_a);
    assert!(cross.is_err());
    assert_eq!(other.status().nonce, 0);
    assert_eq!(balance(&env, &world.usdc, &other_id), 50_0000000);

    world
        .client
        .withdraw_pq(&world.owner, &ASSET_USDC, &amount, &sig_a);
    assert_eq!(balance(&env, &world.usdc, &world.id), 30_0000000);
}

/// P0-2 regression: a signature made for one network fails on another.
#[test]
fn signature_is_bound_to_the_network_id() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 50_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &50_0000000);
    let amount = 20_0000000i128;
    let payload = bytes_to_vec(&super::withdraw_payload(&env, ASSET_USDC, amount, &world.owner));
    let sig = sign(&env, &world.id, &world.keys.secret, ACT_WITHDRAW, 0, &payload);
    env.ledger().with_mut(|info| info.network_id = [7u8; 32]);
    let other_net = world
        .client
        .try_withdraw_pq(&world.owner, &ASSET_USDC, &amount, &sig);
    assert!(other_net.is_err());
    assert_eq!(world.client.status().nonce, 0);
}

#[test]
fn veto_check_in_returns_active_and_late_check_in_does_not() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    set_seq(&env, 113);
    assert_eq!(world.client.status().phase, PHASE_VETO);
    let blocked = world.client.try_withdraw(&world.owner, &ASSET_USDC, &1);
    assert!(blocked.is_err());
    world.client.check_in();
    assert_eq!(world.client.status().phase, PHASE_ACTIVE);
    assert_eq!(world.client.status().last_checkin, 113);

    set_seq(&env, 113 + PERIOD + VETO);
    assert_eq!(world.client.status().phase, PHASE_CLAIMABLE);
    let late = world.client.try_check_in();
    assert!(late.is_err());
    assert_eq!(world.client.status().phase, PHASE_CLAIMABLE);
}

#[test]
fn heir_claim_drips_the_remainder_and_hides_the_unrevealed_leaf() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 100_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &100_0000000);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let mut heirs = [(alice.clone(), 6000u32), (bob.clone(), 4000u32)];
    heirs.sort_by(|left, right| strkey(&left.0).cmp(&strkey(&right.0)));
    let left_hash = leaf_hash(&strkey(&heirs[0].0), heirs[0].1);
    let right_hash = leaf_hash(&strkey(&heirs[1].0), heirs[1].1);
    let root = parent_hash(&left_hash, &right_hash);
    let root_n = BytesN::from_array(&env, &root);
    let sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_ROOT, 0, &root);
    world.client.set_heir_root(&root_n, &sig);

    assert!(world.client.heir(&bob).is_none());

    set_seq(&env, 124);
    assert_eq!(world.client.status().phase, PHASE_CLAIMABLE);
    let early = world.client.try_claim(&alice, &6000, &Vec::new(&env), &0);
    assert!(early.is_err());

    let (sibling, sides) = if heirs[0].0 == alice {
        (right_hash, 0u32)
    } else {
        (left_hash, 1u32)
    };
    let mut siblings = Vec::new(&env);
    siblings.push_back(BytesN::from_array(&env, &sibling));
    assert_eq!(fold(leaf_hash(&strkey(&alice), 6000), &[sibling], sides), root);

    set_seq(&env, 100);
    let too_soon = world.client.try_claim(&alice, &6000, &siblings, &sides);
    assert!(too_soon.is_err());

    set_seq(&env, 124);
    world.client.claim(&alice, &6000, &siblings, &sides);
    let state = world.client.heir(&alice).unwrap();
    assert_eq!(state.share_amount, 60_0000000);
    assert_eq!(state.share_xlm, 0);
    assert_eq!(state.paid, 0);
    assert_eq!(world.client.status().phase, PHASE_STREAMING);
    assert_eq!(world.client.status().claimed_bps, 6000);
    assert!(world.client.heir(&bob).is_none());

    let nothing = world.client.try_withdraw_drip(&alice);
    assert!(nothing.is_err());

    set_seq(&env, 124 + 8);
    world.client.withdraw_drip(&alice);
    assert_eq!(balance(&env, &world.usdc, &alice), 20_0000000);
    assert_eq!(world.client.heir(&alice).unwrap().paid, 20_0000000);

    set_seq(&env, 124 + DRIP);
    world.client.withdraw_drip(&alice);
    assert_eq!(balance(&env, &world.usdc, &alice), 60_0000000);
    let done = world.client.try_withdraw_drip(&alice);
    assert!(done.is_err());

    let (other_sibling, other_sides) = if heirs[0].0 == bob {
        (right_hash, 0u32)
    } else {
        (left_hash, 1u32)
    };
    let mut other_siblings = Vec::new(&env);
    other_siblings.push_back(BytesN::from_array(&env, &other_sibling));
    let wrong_share = world
        .client
        .try_claim(&bob, &1, &other_siblings, &other_sides);
    assert!(wrong_share.is_err());
    world.client.claim(&bob, &4000, &other_siblings, &other_sides);
    let over = world
        .client
        .try_claim(&Address::generate(&env), &1000, &siblings, &sides);
    assert!(over.is_err());
    assert_eq!(world.client.status().claimed_bps, 10000);
}

/// P0-4 regression: the secondary token is snapshotted and dripped too,
/// so nothing is stranded when the owner is gone.
#[test]
fn drip_pays_both_tokens() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 100_0000000);
    mint(&env, &world.xlm, &world.owner, 48_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &100_0000000);
    world.client.deposit(&world.owner, &ASSET_XLM, &48_0000000);
    let heir = Address::generate(&env);
    single_heir_root(&env, &world, &heir);

    set_seq(&env, 124);
    world.client.claim(&heir, &10_000, &Vec::new(&env), &0);
    let status = world.client.status();
    assert_eq!(status.snapshot, 100_0000000);
    assert_eq!(status.snapshot_xlm, 48_0000000);
    let state = world.client.heir(&heir).unwrap();
    assert_eq!(state.share_amount, 100_0000000);
    assert_eq!(state.share_xlm, 48_0000000);

    set_seq(&env, 124 + 6);
    world.client.withdraw_drip(&heir);
    // 6 of 24 ledgers: a quarter of each share.
    assert_eq!(balance(&env, &world.usdc, &heir), 25_0000000);
    assert_eq!(balance(&env, &world.xlm, &heir), 12_0000000);

    set_seq(&env, 124 + DRIP + 5);
    world.client.withdraw_drip(&heir);
    assert_eq!(balance(&env, &world.usdc, &heir), 100_0000000);
    assert_eq!(balance(&env, &world.xlm, &heir), 48_0000000);
    assert_eq!(balance(&env, &world.usdc, &world.id), 0);
    assert_eq!(balance(&env, &world.xlm, &world.id), 0);
}

/// A vault that holds only the secondary token still pays its heir.
#[test]
fn secondary_only_vault_is_claimable() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.xlm, &world.owner, 24_0000000);
    world.client.deposit(&world.owner, &ASSET_XLM, &24_0000000);
    let heir = Address::generate(&env);
    single_heir_root(&env, &world, &heir);
    set_seq(&env, 124);
    world.client.claim(&heir, &10_000, &Vec::new(&env), &0);
    set_seq(&env, 124 + 12);
    world.client.withdraw_drip(&heir);
    assert_eq!(balance(&env, &world.xlm, &heir), 12_0000000);
    assert_eq!(balance(&env, &world.usdc, &heir), 0);
}

/// P0-3 regression: heir records are persistent entries with their own TTL,
/// and state-changing calls keep the instance alive.
#[test]
fn heir_records_are_persistent_and_ttls_are_extended() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 10_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &10_0000000);
    let instance_ttl = env.as_contract(&world.id, || env.storage().instance().get_ttl());
    assert!(instance_ttl >= TTL_THRESHOLD, "instance ttl {instance_ttl}");

    let heir = Address::generate(&env);
    single_heir_root(&env, &world, &heir);
    set_seq(&env, 124);
    world.client.claim(&heir, &10_000, &Vec::new(&env), &0);
    let key = DataKey::Heir(heir.clone());
    let (in_instance, heir_ttl) = env.as_contract(&world.id, || {
        (
            env.storage().instance().has(&key),
            env.storage().persistent().get_ttl(&key),
        )
    });
    assert!(!in_instance);
    assert!(heir_ttl >= TTL_THRESHOLD, "heir ttl {heir_ttl}");
    world.client.extend_heir(&heir);
    let stranger = world.client.try_extend_heir(&Address::generate(&env));
    assert!(stranger.is_err());
}

#[test]
fn abort_stops_the_drip_and_leaves_paid_tokens() {
    let env = Env::default();
    let world = world(&env, 30_0000000);
    mint(&env, &world.usdc, &world.owner, 100_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &100_0000000);
    let heir = Address::generate(&env);
    single_heir_root(&env, &world, &heir);
    set_seq(&env, 124);
    world.client.claim(&heir, &10_000, &Vec::new(&env), &0);
    set_seq(&env, 124 + 6);
    world.client.withdraw_drip(&heir);
    assert_eq!(balance(&env, &world.usdc, &heir), 25_0000000);

    let abort_sig = sign(&env, &world.id, &world.keys.secret, ACT_ABORT, 1, &[]);
    world.client.abort(&abort_sig);
    assert_eq!(world.client.status().phase, PHASE_ACTIVE);
    assert_eq!(world.client.status().generation, 2);
    let stopped = world.client.try_withdraw_drip(&heir);
    assert!(stopped.is_err());
    assert_eq!(balance(&env, &world.usdc, &heir), 25_0000000);

    world.client.withdraw(&world.owner, &ASSET_USDC, &10_0000000);
    assert_eq!(balance(&env, &world.usdc, &world.id), 65_0000000);
}

#[test]
fn init_rejects_a_second_call_and_zero_windows() {
    let env = Env::default();
    let world = world(&env, 10);
    let again = world.client.try_init(
        &world.owner,
        &world.keys.public,
        &world.usdc,
        &world.xlm,
        &10,
        &BUDGET,
        &PERIOD,
        &VETO,
        &DRIP,
    );
    assert!(again.is_err());
    for (budget, period) in [(BUDGET, 0u32), (0u32, PERIOD)] {
        let fresh = env.register(BellVault, ());
        let zero = BellVaultClient::new(&env, &fresh).try_init(
            &world.owner,
            &world.keys.public,
            &world.usdc,
            &Address::generate(&env),
            &10,
            &budget,
            &period,
            &VETO,
            &DRIP,
        );
        assert!(zero.is_err());
    }
}

#[test]
fn negative_deposit_and_empty_root_claim_fail() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    let negative = world.client.try_deposit(&world.owner, &ASSET_USDC, &-1);
    assert!(negative.is_err());
    set_seq(&env, 124);
    let claim = world
        .client
        .try_claim(&Address::generate(&env), &1000, &Vec::new(&env), &0);
    assert!(claim.is_err());
}
