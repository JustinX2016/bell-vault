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

fn raw_keys() -> ([u8; 1312], PrivateKey) {
    let (public, secret) = ml_dsa_44::try_keygen().unwrap();
    (public.into_bytes(), secret)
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
    let (public, secret) = raw_keys();
    let (id, client) = deploy(env, &owner, &public, &usdc_sac.address(), &xlm_sac.address(), limit);
    World {
        id,
        client,
        usdc: usdc_sac.address(),
        xlm: xlm_sac.address(),
        owner,
        keys: Keys {
            public: BytesN::from_array(env, &public),
            secret,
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

/// P2-1: Upgrade solo vault to 2-of-3 ML-DSA-44 institutional multisig.
/// Single-sig withdraw is blocked; proposal requires 2 distinct guardians;
/// duplicate approval by the same guardian is rejected; withdraw succeeds on execute.
#[test]
fn institutional_two_of_three_mldsa_multisig_flow() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 100_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &100_0000000);

    let (g1_pk, _g1_sk) = raw_keys();
    let (g2_pk, g2_sk) = raw_keys();
    let mut group = Vec::new(&env);
    group.push_back(world.keys.public.clone());
    group.push_back(BytesN::from_array(&env, &g1_pk));
    group.push_back(BytesN::from_array(&env, &g2_pk));

    let gp = super::guardians_payload(&env, &group, 2, 10);
    let upgrade_sig = sign(
        &env,
        &world.id,
        &world.keys.secret,
        ACT_SET_GUARDIANS,
        0,
        &bytes_to_vec(&gp),
    );
    world.client.set_guardians(&group, &2, &10, &upgrade_sig);

    let st = world.client.status();
    assert_eq!(st.threshold, 2);
    assert_eq!(st.guardian_count, 3);
    assert_eq!(st.rotation_timelock, 10);

    // Direct solo withdraw_pq must now fail.
    let amount = 25_0000000i128;
    let wp = super::withdraw_payload(&env, ASSET_USDC, amount, &world.owner);
    let solo_sig = sign(
        &env,
        &world.id,
        &world.keys.secret,
        ACT_WITHDRAW,
        st.nonce,
        &bytes_to_vec(&wp),
    );
    assert!(world
        .client
        .try_withdraw_pq(&world.owner, &ASSET_USDC, &amount, &solo_sig)
        .is_err());

    // Guardian 0 proposes the withdrawal.
    let prop_id = world
        .client
        .propose_pq(&0, &ACT_WITHDRAW, &wp, &solo_sig);
    assert!(world.client.try_execute_pq(&prop_id).is_err());

    // Duplicate approval by guardian 0 must revert.
    let mut approve_payload = std::vec::Vec::new();
    approve_payload.extend_from_slice(&prop_id.to_be_bytes());
    let payload_hash = env.crypto().sha256(&wp).to_array();
    approve_payload.extend_from_slice(&payload_hash);

    let dup_nonce = world.client.status().nonce;
    let dup_sig = sign(
        &env,
        &world.id,
        &world.keys.secret,
        ACT_APPROVE_PROP,
        dup_nonce,
        &approve_payload,
    );
    assert!(world.client.try_approve_pq(&prop_id, &0, &dup_sig).is_err());

    // Guardian 2 approves; execute succeeds and moves 25 tokens.
    let app_nonce = world.client.status().nonce;
    let g2_sig = sign(
        &env,
        &world.id,
        &g2_sk,
        ACT_APPROVE_PROP,
        app_nonce,
        &approve_payload,
    );
    world.client.approve_pq(&prop_id, &2, &g2_sig);
    assert_eq!(world.client.get_proposal(&prop_id).unwrap().approval_count, 2);

    world.client.execute_pq(&prop_id);
    assert_eq!(balance(&env, &world.usdc, &world.id), 75_0000000);
    // Re-executing must revert.
    assert!(world.client.try_execute_pq(&prop_id).is_err());
}

/// P2-2: Timelocked ML-DSA key rotation inside 2-of-3 governance.
#[test]
fn rotate_mldsa_respects_timelock() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    let (g1_pk, g1_sk) = raw_keys();
    let (replacement_pk, _) = raw_keys();
    let mut group = Vec::new(&env);
    group.push_back(world.keys.public.clone());
    group.push_back(BytesN::from_array(&env, &g1_pk));
    let gp = super::guardians_payload(&env, &group, 2, 10);
    let up_sig = sign(
        &env,
        &world.id,
        &world.keys.secret,
        ACT_SET_GUARDIANS,
        0,
        &bytes_to_vec(&gp),
    );
    world.client.set_guardians(&group, &2, &10, &up_sig);

    // Payload: key_index (1) || new_pk (1312)
    let mut rp_vec = std::vec::Vec::with_capacity(4 + 1312);
    rp_vec.extend_from_slice(&1u32.to_be_bytes());
    rp_vec.extend_from_slice(&replacement_pk);
    let rp = Bytes::from_slice(&env, &rp_vec);

    let prop_id = world.client.propose_pq(
        &0,
        &ACT_ROTATE_MLDSA,
        &rp,
        &sign(&env, &world.id, &world.keys.secret, ACT_ROTATE_MLDSA, 1, &rp_vec),
    );
    let mut approve_payload = std::vec::Vec::new();
    approve_payload.extend_from_slice(&prop_id.to_be_bytes());
    approve_payload.extend_from_slice(&env.crypto().sha256(&rp).to_array());
    world.client.approve_pq(
        &prop_id,
        &1,
        &sign(&env, &world.id, &g1_sk, ACT_APPROVE_PROP, 2, &approve_payload),
    );

    // Still locked before ledger 100 + 10.
    set_seq(&env, 109);
    assert!(world.client.try_execute_pq(&prop_id).is_err());

    // Succeeds once timelock elapses.
    set_seq(&env, 110);
    world.client.execute_pq(&prop_id);
    assert!(world.client.get_proposal(&prop_id).unwrap().executed);
}

/// P2-3: Gasless WebAuthn Passkey (`secp256r1_verify`) check-in.
/// Restarts liveness clock, increments passkey_nonce, blocks replay,
/// and never reopens the fixed spending budget.
#[test]
fn passkey_secp256r1_check_in_and_replay_protection() {
    use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};

    let env = Env::default();
    let world = world(&env, 10_0000000);
    mint(&env, &world.usdc, &world.owner, 20_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &20_0000000);
    world.client.withdraw(&world.owner, &ASSET_USDC, &6_0000000);

    // Deterministic P-256 test key.
    let sk = SigningKey::from_bytes((&[42u8; 32]).into()).unwrap();
    let vk_bytes = sk.verifying_key().to_encoded_point(false);
    let pk_arr: [u8; 65] = vk_bytes.as_bytes().try_into().unwrap();
    let pk_n = BytesN::from_array(&env, &pk_arr);

    let set_sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_PASSKEY, 0, &pk_arr);
    world.client.set_passkey(&pk_n, &set_sig);
    assert!(world.client.status().passkey_enabled);

    // Advance into Veto phase and check in with Passkey (no owner auth needed).
    set_seq(&env, 113);
    assert_eq!(world.client.status().phase, PHASE_VETO);

    let msg = message(&env, &world.id, ACT_PASSKEY_CHECKIN, 0, &[]);
    let digest = env.crypto().sha256(&Bytes::from_slice(&env, &msg)).to_array();
    let sig_raw: Signature = sk.sign_prehash(&digest).unwrap();
    let sig_norm = sig_raw.normalize_s().unwrap_or(sig_raw);
    let sig_bytes: [u8; 64] = sig_norm.to_bytes().into();
    let sig_n = BytesN::from_array(&env, &sig_bytes);

    world.client.check_in_passkey(&sig_n);
    let st = world.client.status();
    assert_eq!(st.phase, PHASE_ACTIVE);
    assert_eq!(st.last_checkin, 113);
    assert_eq!(st.passkey_nonce, 1);

    // Replay must fail.
    assert!(world.client.try_check_in_passkey(&sig_n).is_err());

    // Spending budget MUST still be exhausted inside same budget window.
    set_seq(&env, 105);
    assert!(world
        .client
        .try_withdraw(&world.owner, &ASSET_USDC, &5_0000000)
        .is_err());
}

/// P2-4: Full W3C WebAuthn (`authenticatorData || SHA-256(clientDataJSON)`) passkey check-in.
#[test]
fn passkey_webauthn_check_in_and_challenge_binding() {
    use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};

    let env = Env::default();
    let world = world(&env, 10_0000000);
    let sk = SigningKey::from_bytes((&[77u8; 32]).into()).unwrap();
    let vk_bytes = sk.verifying_key().to_encoded_point(false);
    let pk_arr: [u8; 65] = vk_bytes.as_bytes().try_into().unwrap();
    let set_sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_PASSKEY, 0, &pk_arr);
    world.client.set_passkey(&BytesN::from_array(&env, &pk_arr), &set_sig);

    set_seq(&env, 115);
    assert_eq!(world.client.status().phase, PHASE_VETO);

    let msg = message(&env, &world.id, ACT_PASSKEY_CHECKIN, 0, &[]);
    let challenge_raw = env.crypto().sha256(&Bytes::from_slice(&env, &msg)).to_array();
    let b64 = super::base64url_32(&challenge_raw);
    let b64_str = core::str::from_utf8(&b64).unwrap();
    let cdj_str = std::format!(
        "{{\"type\":\"webauthn.get\",\"challenge\":\"{b64_str}\",\"origin\":\"https://bell.astroteam.site\"}}"
    );
    let mut auth_arr = [0u8; 37];
    let rp_hash = env.crypto().sha256(&Bytes::from_slice(&env, super::WEBAUTHN_RP_ID)).to_array();
    auth_arr[0..32].copy_from_slice(&rp_hash);
    auth_arr[32] = 0x05; // UP + UV flags set

    let auth_data = Bytes::from_slice(&env, &auth_arr);
    let client_data_json = Bytes::from_slice(&env, cdj_str.as_bytes());
    let client_hash = env.crypto().sha256(&client_data_json).to_array();
    let mut signed_bytes = std::vec::Vec::from(auth_arr);
    signed_bytes.extend_from_slice(&client_hash);
    let digest = env.crypto().sha256(&Bytes::from_slice(&env, &signed_bytes)).to_array();

    let sig_raw: Signature = sk.sign_prehash(&digest).unwrap();
    let sig_norm = sig_raw.normalize_s().unwrap_or(sig_raw);
    let sig_bytes: [u8; 64] = sig_norm.to_bytes().into();
    let sig_n = BytesN::from_array(&env, &sig_bytes);

    world
        .client
        .check_in_webauthn(&auth_data, &client_data_json, &sig_n);
    assert_eq!(world.client.status().phase, PHASE_ACTIVE);
    assert_eq!(world.client.status().passkey_nonce, 1);

    // Replay with the same WebAuthn assertion fails because passkey_nonce incremented.
    assert!(world
        .client
        .try_check_in_webauthn(&auth_data, &client_data_json, &sig_n)
        .is_err());
}

// ---------- v1.0.0: Multi-Asset SEP-41, AI Agent Policy, Yield Hook & CAP-46 Smart Account ----------

#[contracttype]
#[derive(Clone)]
enum PoolKey {
    Bal(Address, Address),
}

#[contract]
struct MockYieldPool;

#[contractimpl]
impl MockYieldPool {
    pub fn deposit(env: Env, from: Address, token_addr: Address, amount: i128) {
        from.require_auth();
        token::TokenClient::new(&env, &token_addr).transfer(
            &from,
            &env.current_contract_address(),
            &amount,
        );
        let key = PoolKey::Bal(from, token_addr);
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        env.storage().persistent().set(&key, &(prev + amount));
    }

    pub fn credit_yield(env: Env, depositor: Address, token_addr: Address, amount: i128) {
        let key = PoolKey::Bal(depositor, token_addr);
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        env.storage().persistent().set(&key, &(prev + amount));
    }

    pub fn withdraw(env: Env, to: Address, token_addr: Address, amount: i128) {
        let key = PoolKey::Bal(to.clone(), token_addr.clone());
        let bal: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if bal < amount {
            panic!("insufficient_deposit");
        }
        env.storage().persistent().set(&key, &(bal - amount));
        token::TokenClient::new(&env, &token_addr).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
    }
}

#[test]
fn multi_asset_sep41_add_deposit_and_three_token_drip() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    let rwa_sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let rwa_addr = rwa_sac.address();
    let heir = Address::generate(&env);

    // Add 3rd asset (asset index 3, e.g., EURC / tokenized RWA) with ML-DSA-44.
    let add_payload = strkey(&rwa_addr);
    let add_sig = sign(&env, &world.id, &world.keys.secret, ACT_ADD_ASSET, 0, &add_payload);
    world.client.add_asset(&rwa_addr, &add_sig);
    assert_eq!(world.client.assets().len(), 3);
    assert_eq!(world.client.status().extra_asset_count, 1);

    // Duplicate asset must fail.
    let dup_sig = sign(&env, &world.id, &world.keys.secret, ACT_ADD_ASSET, 1, &add_payload);
    assert!(world.client.try_add_asset(&rwa_addr, &dup_sig).is_err());

    // Mint & deposit all 3 assets into the vault.
    token::StellarAssetClient::new(&env, &world.usdc).mint(&world.owner, &100_0000000);
    token::StellarAssetClient::new(&env, &world.xlm).mint(&world.owner, &50_0000000);
    token::StellarAssetClient::new(&env, &rwa_addr).mint(&world.owner, &200_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &100_0000000);
    world.client.deposit(&world.owner, &ASSET_XLM, &50_0000000);
    world.client.deposit(&world.owner, &3, &200_0000000);

    // Commit single-heir Merkle root (50% = 5000 bps).
    let leaf = leaf_hash(&strkey(&heir), 5000);
    let root_sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_ROOT, 1, &leaf);
    world
        .client
        .set_heir_root(&BytesN::from_array(&env, &leaf), &root_sig);

    // Advance past check-in + veto -> Claimable, then claim.
    set_seq(&env, 100 + PERIOD + VETO);
    world.client.claim(&heir, &5000, &Vec::new(&env), &0);
    let extras = world.client.heir_extra(&heir);
    assert_eq!(extras.len(), 1);
    assert_eq!(extras.get(0).unwrap().share, 100_0000000);

    // Halfway drip pays 50% of heir share across ALL 3 assets; full window pays 100%.
    set_seq(&env, 100 + PERIOD + VETO + DRIP / 2);
    world.client.withdraw_drip(&heir);
    assert_eq!(token::TokenClient::new(&env, &rwa_addr).balance(&heir), 50_0000000);

    set_seq(&env, 100 + PERIOD + VETO + DRIP);
    world.client.withdraw_drip(&heir);
    assert_eq!(token::TokenClient::new(&env, &world.usdc).balance(&heir), 50_0000000);
    assert_eq!(token::TokenClient::new(&env, &world.xlm).balance(&heir), 25_0000000);
    assert_eq!(token::TokenClient::new(&env, &rwa_addr).balance(&heir), 100_0000000);
}

#[test]
fn ai_agent_policy_enforces_merchant_whitelist_budget_and_kill_switch() {
    let env = Env::default();
    let world = world(&env, 50_0000000);
    let agent = Address::generate(&env);
    let merchant_ok = Address::generate(&env);
    let merchant_bad = Address::generate(&env);

    token::StellarAssetClient::new(&env, &world.usdc).mint(&world.owner, &100_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &100_0000000);

    let mut wl = Vec::new(&env);
    wl.push_back(merchant_ok.clone());
    let payload = env.as_contract(&world.id, || {
        bytes_to_vec(&agent_policy_payload(
            &env,
            &agent,
            5_0000000,
            10,
            true,
            &wl,
        ))
    });
    let sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_AGENT, 0, &payload);
    world
        .client
        .set_agent_policy(&agent, &5_0000000, &10, &wl, &true, &sig);

    // Approved merchant within budget succeeds.
    world
        .client
        .agent_pay(&agent, &merchant_ok, &ASSET_USDC, &3_0000000);
    assert_eq!(
        token::TokenClient::new(&env, &world.usdc).balance(&merchant_ok),
        3_0000000
    );

    // Unapproved merchant MUST revert.
    assert!(world
        .client
        .try_agent_pay(&agent, &merchant_bad, &ASSET_USDC, &1_0000000)
        .is_err());

    // Exceeding fixed-window budget MUST revert.
    assert!(world
        .client
        .try_agent_pay(&agent, &merchant_ok, &ASSET_USDC, &3_0000000)
        .is_err());

    // Next budget window reopens agent's budget.
    set_seq(&env, 110);
    world
        .client
        .agent_pay(&agent, &merchant_ok, &ASSET_USDC, &4_0000000);
    assert_eq!(
        token::TokenClient::new(&env, &world.usdc).balance(&merchant_ok),
        7_0000000
    );

    // Daily owner hits instant kill-switch -> further agent payments revert.
    world.client.revoke_agent(&agent);
    assert!(!world.client.get_agent_policy(&agent).unwrap().enabled);
    assert!(world
        .client
        .try_agent_pay(&agent, &merchant_ok, &ASSET_USDC, &1_0000000)
        .is_err());
}

#[test]
fn yield_adapter_deploy_and_permissionless_claimable_unwind() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    let pool_id = env.register(MockYieldPool, ());

    token::StellarAssetClient::new(&env, &world.usdc).mint(&world.owner, &100_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &100_0000000);

    // Set yield adapter + deploy 60 USDC into pool via ML-DSA-44.
    let set_sig = sign(
        &env,
        &world.id,
        &world.keys.secret,
        ACT_SET_YIELD_ADAPTER,
        0,
        &strkey(&pool_id),
    );
    world.client.set_yield_adapter(&pool_id, &set_sig);
    assert!(world.client.status().yield_adapter_set);

    let dep_payload = bytes_to_vec(&yield_payload(&env, ASSET_USDC, 60_0000000));
    let dep_sig = sign(&env, &world.id, &world.keys.secret, ACT_YIELD_DEPOSIT, 1, &dep_payload);
    world.client.yield_deposit(&ASSET_USDC, &60_0000000, &dep_sig);
    assert_eq!(world.client.status().yield_deployed, 60_0000000);
    assert_eq!(token::TokenClient::new(&env, &world.usdc).balance(&pool_id), 60_0000000);

    // Simulate +5 USDC yield accrued in pool.
    token::StellarAssetClient::new(&env, &world.usdc).mint(&pool_id, &5_0000000);
    MockYieldPoolClient::new(&env, &pool_id).credit_yield(&world.id, &world.usdc, &5_0000000);

    // Advance into Claimable phase: anyone can permissionlessly unwind principal + yield back to vault!
    set_seq(&env, 100 + PERIOD + VETO);
    world.client.yield_recall(&ASSET_USDC, &65_0000000);
    assert_eq!(world.client.status().yield_deployed, 0);
    assert_eq!(world.client.status().balance, 105_0000000);
}

#[test]
fn cap46_smart_account_check_auth_mldsa_passkey_and_guards() {
    use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
    use soroban_sdk::auth::{Context, ContractContext};
    use soroban_sdk::{vec, IntoVal, Symbol};

    let env = Env::default();
    let world = world(&env, 10_0000000);
    let external_dapp = Address::generate(&env);

    // Register a P-256 passkey on the vault.
    let sk = SigningKey::from_bytes((&[55u8; 32]).into()).unwrap();
    let pk_arr: [u8; 65] = sk
        .verifying_key()
        .to_encoded_point(false)
        .as_bytes()
        .try_into()
        .unwrap();
    let set_sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_PASSKEY, 0, &pk_arr);
    world
        .client
        .set_passkey(&BytesN::from_array(&env, &pk_arr), &set_sig);

    let payload = BytesN::from_array(&env, &[0xAB; 32]);
    let ext_contexts = vec![
        &env,
        Context::Contract(ContractContext {
            contract: external_dapp.clone(),
            fn_name: Symbol::new(&env, "swap"),
            args: vec![&env, 100_i128.into_val(&env)],
        }),
    ];

    // 1) ML-DSA-44 Smart Account auth succeeds on external dApp while Active.
    let pq_sig = BytesN::from_array(
        &env,
        &world
            .keys
            .secret
            .try_sign(&payload.to_array(), CONTEXT)
            .unwrap(),
    );
    assert_eq!(
        env.try_invoke_contract_check_auth::<AuthError>(
            &world.id,
            &payload,
            VaultAuthSig::Mldsa(0, pq_sig.clone()).into_val(&env),
            &ext_contexts,
        ),
        Ok(())
    );

    // 2) PasskeyRaw Smart Account auth succeeds on external dApp while Active.
    let raw_p256: Signature = sk.sign_prehash(&payload.to_array()).unwrap();
    let norm_p256 = raw_p256.normalize_s().unwrap_or(raw_p256);
    let p256_bytes: [u8; 64] = norm_p256.to_bytes().into();
    assert_eq!(
        env.try_invoke_contract_check_auth::<AuthError>(
            &world.id,
            &payload,
            VaultAuthSig::PasskeyRaw(BytesN::from_array(&env, &p256_bytes)).into_val(&env),
            &ext_contexts,
        ),
        Ok(())
    );

    // 3) Full W3C WebAuthn Smart Account auth succeeds on external dApp while Active.
    let b64 = super::base64url_32(&payload.to_array());
    let b64_str = core::str::from_utf8(&b64).unwrap();
    let cdj_str = std::format!(
        "{{\"type\":\"webauthn.get\",\"challenge\":\"{b64_str}\",\"origin\":\"https://bell.astroteam.site\"}}"
    );
    let mut auth_arr = [0u8; 37];
    let rp_hash = env.crypto().sha256(&Bytes::from_slice(&env, super::WEBAUTHN_RP_ID)).to_array();
    auth_arr[0..32].copy_from_slice(&rp_hash);
    auth_arr[32] = 0x05;
    let auth_data = Bytes::from_slice(&env, &auth_arr);
    let cdj = Bytes::from_slice(&env, cdj_str.as_bytes());
    let ch = env.crypto().sha256(&cdj).to_array();
    let mut wa_msg = std::vec::Vec::from(auth_arr);
    wa_msg.extend_from_slice(&ch);
    let wa_digest = env.crypto().sha256(&Bytes::from_slice(&env, &wa_msg)).to_array();
    let wa_raw: Signature = sk.sign_prehash(&wa_digest).unwrap();
    let wa_norm = wa_raw.normalize_s().unwrap_or(wa_raw);
    let wa_sig: [u8; 64] = wa_norm.to_bytes().into();
    assert_eq!(
        env.try_invoke_contract_check_auth::<AuthError>(
            &world.id,
            &payload,
            VaultAuthSig::PasskeyWebAuthn(auth_data, cdj, BytesN::from_array(&env, &wa_sig))
                .into_val(&env),
            &ext_contexts,
        ),
        Ok(())
    );

    // 4) Self-reentrant call to BellVault itself is strictly forbidden through __check_auth.
    let self_contexts = vec![
        &env,
        Context::Contract(ContractContext {
            contract: world.id.clone(),
            fn_name: Symbol::new(&env, "withdraw"),
            args: vec![&env],
        }),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AuthError>(
            &world.id,
            &payload,
            VaultAuthSig::Mldsa(0, pq_sig.clone()).into_val(&env),
            &self_contexts,
        ),
        Err(Ok(AuthError::SelfCallForbidden))
    );

    // 5) Once vault enters Veto phase, __check_auth blocks all external dApp calls!
    set_seq(&env, 100 + PERIOD + 1);
    assert_eq!(
        env.try_invoke_contract_check_auth::<AuthError>(
            &world.id,
            &payload,
            VaultAuthSig::Mldsa(0, pq_sig).into_val(&env),
            &ext_contexts,
        ),
        Err(Ok(AuthError::VaultNotActive))
    );
}

#[test]
fn webauthn_rejects_wrong_rpid_origin_and_cross_origin() {
    use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};

    let env = Env::default();
    let world = world(&env, 10_0000000);
    let sk = SigningKey::from_bytes((&[88u8; 32]).into()).unwrap();
    let pk_arr: [u8; 65] = sk
        .verifying_key()
        .to_encoded_point(false)
        .as_bytes()
        .try_into()
        .unwrap();
    let set_sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_PASSKEY, 0, &pk_arr);
    world.client.set_passkey(&BytesN::from_array(&env, &pk_arr), &set_sig);

    let msg = message(&env, &world.id, ACT_PASSKEY_CHECKIN, 0, &[]);
    let challenge_raw = env.crypto().sha256(&Bytes::from_slice(&env, &msg)).to_array();
    let b64 = super::base64url_32(&challenge_raw);
    let b64_str = core::str::from_utf8(&b64).unwrap();
    let good_rp = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, super::WEBAUTHN_RP_ID))
        .to_array();
    let bad_rp = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"evil.example"))
        .to_array();

    let sign_case = |rp: [u8; 32], flags: u8, cdj_str: std::string::String| {
        let mut auth_arr = [0u8; 37];
        auth_arr[0..32].copy_from_slice(&rp);
        auth_arr[32] = flags;
        let auth_data = Bytes::from_slice(&env, &auth_arr);
        let cdj = Bytes::from_slice(&env, cdj_str.as_bytes());
        let ch = env.crypto().sha256(&cdj).to_array();
        let mut signed = std::vec::Vec::from(auth_arr);
        signed.extend_from_slice(&ch);
        let digest = env.crypto().sha256(&Bytes::from_slice(&env, &signed)).to_array();
        let sig_raw: Signature = sk.sign_prehash(&digest).unwrap();
        let sig_norm = sig_raw.normalize_s().unwrap_or(sig_raw);
        let sig_bytes: [u8; 64] = sig_norm.to_bytes().into();
        (auth_data, cdj, BytesN::from_array(&env, &sig_bytes))
    };

    // Wrong rpIdHash
    let (a, c, s) = sign_case(
        bad_rp,
        0x05,
        std::format!("{{\"type\":\"webauthn.get\",\"challenge\":\"{b64_str}\",\"origin\":\"https://bell.astroteam.site\"}}"),
    );
    assert!(world.client.try_check_in_webauthn(&a, &c, &s).is_err());

    // Wrong origin
    let (a, c, s) = sign_case(
        good_rp,
        0x05,
        std::format!("{{\"type\":\"webauthn.get\",\"challenge\":\"{b64_str}\",\"origin\":\"https://evil.example\"}}"),
    );
    assert!(world.client.try_check_in_webauthn(&a, &c, &s).is_err());

    // crossOrigin: true
    let (a, c, s) = sign_case(
        good_rp,
        0x05,
        std::format!("{{\"type\":\"webauthn.get\",\"challenge\":\"{b64_str}\",\"origin\":\"https://bell.astroteam.site\",\"crossOrigin\":true}}"),
    );
    assert!(world.client.try_check_in_webauthn(&a, &c, &s).is_err());

    // Missing UV flag (UP only = 0x01)
    let (a, c, s) = sign_case(
        good_rp,
        0x01,
        std::format!("{{\"type\":\"webauthn.get\",\"challenge\":\"{b64_str}\",\"origin\":\"https://bell.astroteam.site\"}}"),
    );
    assert!(world.client.try_check_in_webauthn(&a, &c, &s).is_err());
}

#[test]
fn guardian_rotation_invalidates_stale_proposal() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    let (g1_pk, g1_sk) = raw_keys();
    let (g2_pk, _g2_sk) = raw_keys();
    let (replacement_pk, _) = raw_keys();
    let mut group = Vec::new(&env);
    group.push_back(world.keys.public.clone());
    group.push_back(BytesN::from_array(&env, &g1_pk));
    group.push_back(BytesN::from_array(&env, &g2_pk));
    let gp = super::guardians_payload(&env, &group, 2, 10);
    let up_sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_GUARDIANS, 0, &bytes_to_vec(&gp));
    world.client.set_guardians(&group, &2, &10, &up_sig);
    assert_eq!(world.client.status().guardian_epoch, 1);

    // P1: withdraw proposal created in epoch 1 (not yet approved/executed)
    let wp = super::withdraw_payload(&env, ASSET_USDC, 5_0000000, &world.owner);
    let p1 = world.client.propose_pq(
        &0,
        &ACT_WITHDRAW,
        &wp,
        &sign(&env, &world.id, &world.keys.secret, ACT_WITHDRAW, 1, &bytes_to_vec(&wp)),
    );
    assert_eq!(world.client.get_proposal(&p1).unwrap().guardian_epoch, 1);

    // P2: rotate guardian 1 key in epoch 1
    let mut rp_vec = std::vec::Vec::with_capacity(4 + 1312);
    rp_vec.extend_from_slice(&1u32.to_be_bytes());
    rp_vec.extend_from_slice(&replacement_pk);
    let rp = Bytes::from_slice(&env, &rp_vec);
    let p2 = world.client.propose_pq(
        &0,
        &ACT_ROTATE_MLDSA,
        &rp,
        &sign(&env, &world.id, &world.keys.secret, ACT_ROTATE_MLDSA, 2, &rp_vec),
    );
    let mut ap2 = std::vec::Vec::with_capacity(8 + 32);
    ap2.extend_from_slice(&p2.to_be_bytes());
    ap2.extend_from_slice(&env.crypto().sha256(&rp).to_array());
    world.client.approve_pq(
        &p2,
        &1,
        &sign(&env, &world.id, &g1_sk, ACT_APPROVE_PROP, 3, &ap2),
    );
    set_seq(&env, 110);
    world.client.execute_pq(&p2);
    assert_eq!(world.client.status().guardian_epoch, 2);

    // Approving P1 from stale epoch 1 must fail!
    let mut ap1 = std::vec::Vec::with_capacity(8 + 32);
    ap1.extend_from_slice(&p1.to_be_bytes());
    ap1.extend_from_slice(&env.crypto().sha256(&wp).to_array());
    assert!(world
        .client
        .try_approve_pq(
            &p1,
            &1,
            &sign(&env, &world.id, &world.keys.secret, ACT_APPROVE_PROP, 4, &ap1),
        )
        .is_err());
    assert!(world.client.try_execute_pq(&p1).is_err());
}

#[test]
fn set_guardians_rejects_duplicate_keys_and_zero_timelock() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    let (g1_pk, _) = raw_keys();

    // Duplicate keys
    let mut dup_group = Vec::new(&env);
    dup_group.push_back(world.keys.public.clone());
    dup_group.push_back(world.keys.public.clone());
    let dup_gp = super::guardians_payload(&env, &dup_group, 2, 10);
    let dup_sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_GUARDIANS, 0, &bytes_to_vec(&dup_gp));
    assert!(world.client.try_set_guardians(&dup_group, &2, &10, &dup_sig).is_err());

    // Timelock below MIN_ROTATION_TIMELOCK (0)
    let mut ok_group = Vec::new(&env);
    ok_group.push_back(world.keys.public.clone());
    ok_group.push_back(BytesN::from_array(&env, &g1_pk));
    let zero_gp = super::guardians_payload(&env, &ok_group, 2, 0);
    let zero_sig = sign(&env, &world.id, &world.keys.secret, ACT_SET_GUARDIANS, 0, &bytes_to_vec(&zero_gp));
    assert!(world.client.try_set_guardians(&ok_group, &2, &0, &zero_sig).is_err());
}

#[test]
fn yield_recall_rejects_wrong_asset_in_claimable_phase() {
    let env = Env::default();
    let world = world(&env, 10_0000000);
    let pool_id = env.register(MockYieldPool, ());

    token::StellarAssetClient::new(&env, &world.usdc).mint(&world.owner, &50_0000000);
    world.client.deposit(&world.owner, &ASSET_USDC, &50_0000000);

    let set_sig = sign(
        &env,
        &world.id,
        &world.keys.secret,
        ACT_SET_YIELD_ADAPTER,
        0,
        &strkey(&pool_id),
    );
    world.client.set_yield_adapter(&pool_id, &set_sig);
    let dep_payload = bytes_to_vec(&yield_payload(&env, ASSET_USDC, 30_0000000));
    let dep_sig = sign(&env, &world.id, &world.keys.secret, ACT_YIELD_DEPOSIT, 1, &dep_payload);
    world.client.yield_deposit(&ASSET_USDC, &30_0000000, &dep_sig);

    // Move to Claimable phase; trying to recall ASSET_XLM instead of ASSET_USDC must fail.
    set_seq(&env, 100 + PERIOD + VETO);
    assert!(world.client.try_yield_recall(&ASSET_XLM, &10_0000000).is_err());
    // Recalling the actual configured YieldAsset succeeds.
    world.client.yield_recall(&ASSET_USDC, &30_0000000);
    assert_eq!(world.client.status().yield_deployed, 0);
}
