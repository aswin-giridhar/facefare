extern crate std;
use super::*;
use ml_dsa::{KeyExport, MlDsa65, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec,
};

const RATE: i128 = 5_000_000;
const START: i128 = 1_000_000_000;

struct World<'a> {
    env: Env,
    app: FaceFareClient<'a>,
    money: TokenClient<'a>,
    owner: Address,
    buyer: Address,
    tool_key: SigningKey<MlDsa65>,
    face: u32,
    tool: u32,
}

fn world<'a>() -> World<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(admin).address();
    let app = FaceFareClient::new(&env, &env.register(FaceFare, (asset.clone(),)));
    let (owner, buyer) = (Address::generate(&env), Address::generate(&env));
    StellarAssetClient::new(&env, &asset).mint(&buyer, &START);
    let tool_key = key(7);
    let studio = Address::generate(&env);
    let tool = app.register_tool(&studio, &String::from_str(&env, "Studio"), &public(&env, &tool_key));
    let face = app.list_face(&owner, &String::from_str(&env, "Mira"), &terms(&env));
    World { money: TokenClient::new(&env, &asset), env, app, owner, buyer, tool_key, face, tool }
}

fn terms(env: &Env) -> Terms {
    Terms {
        price_per_second: RATE,
        max_clip_seconds: 10,
        expires_at: 10_000,
        allowed: vec![env, Usage::Ads, Usage::Film],
        tools: vec![env, 1],
    }
}

fn key(seed: u8) -> SigningKey<MlDsa65> {
    SigningKey::from_seed(&[seed; 32].into())
}

fn public(env: &Env, k: &SigningKey<MlDsa65>) -> BytesN<1952> {
    let raw = k.expanded_key().verifying_key().encode();
    BytesN::from_array(env, &raw.as_slice().try_into().unwrap())
}

fn clip(env: &Env, n: u8, seconds: u32) -> Clip {
    Clip { sha256: BytesN::from_array(env, &[n; 32]), look: 0xABCD, seconds }
}

fn campaign(env: &Env) -> Campaign {
    Campaign {
        brand: String::from_str(env, "Example Perfume"),
        country: String::from_str(env, "France"),
        script: BytesN::from_array(env, &[5; 32]),
    }
}

impl World<'_> {
    /// Bought, but the owner has not approved the campaign.
    fn request(&self, seconds: u32) -> u32 {
        self.app.buy_permit(&self.buyer, &self.face, &self.tool, &Usage::Ads, &seconds, &campaign(&self.env))
    }
    fn permit(&self, seconds: u32) -> u32 {
        let p = self.request(seconds);
        self.app.approve_permit(&p);
        p
    }
    fn sign(&self, k: &SigningKey<MlDsa65>, permit: u32, c: &Clip) -> BytesN<3309> {
        let m: std::vec::Vec<u8> = self.app.receipt_message(&permit, c).iter().collect();
        let s = k.expanded_key().sign_deterministic(&m, RECEIPT_CONTEXT).unwrap().encode();
        BytesN::from_array(&self.env, &s.as_slice().try_into().unwrap())
    }
    fn settle(&self, permit: u32, c: &Clip) -> u32 {
        self.app.settle(&permit, c, &self.sign(&self.tool_key, permit, c))
    }
    fn held(&self) -> i128 {
        self.money.balance(&self.app.address)
    }
}

#[test]
fn pays_per_second_then_refunds_the_rest() {
    let w = world();
    let p = w.permit(20);
    assert_eq!(w.held(), 20 * RATE);

    let c = clip(&w.env, 1, 6);
    assert_eq!(w.app.why_refused(&p, &6), None);
    let r = w.settle(p, &c);
    assert_eq!(w.money.balance(&w.owner), 6 * RATE);
    assert_eq!(w.app.find_clip(&w.tool, &c.sha256), Some(r));
    assert_eq!(w.app.receipt(&r).unwrap().paid, 6 * RATE);

    assert_eq!(w.app.refund(&p), 14 * RATE);
    assert_eq!(w.held(), 0);
    assert_eq!(w.money.balance(&w.buyer), START - 6 * RATE);
    assert_eq!(w.app.try_refund(&p), Err(Ok(Error::NothingLeft.into())));
}

#[test]
fn refuses_a_use_the_owner_did_not_allow() {
    let w = world();
    let r = w.app.try_buy_permit(&w.buyer, &w.face, &w.tool, &Usage::Politics, &5, &campaign(&w.env));
    assert_eq!(r, Err(Ok(Error::UseNotAllowed.into())));
    assert_eq!(w.held(), 0);
}

#[test]
fn a_buyer_cannot_bring_a_tool_the_owner_did_not_approve() {
    let w = world();
    let name = String::from_str(&w.env, "Buyer's own tool");
    let mine = w.app.register_tool(&w.buyer, &name, &public(&w.env, &key(9)));
    let r = w.app.try_buy_permit(&w.buyer, &w.face, &mine, &Usage::Ads, &5, &campaign(&w.env));
    assert_eq!(r, Err(Ok(Error::ToolNotApproved.into())));
}

#[test]
fn a_rogue_tool_cannot_claim_another_tools_clip() {
    let w = world();
    let rogue = Address::generate(&w.env);
    let bad = w.app.register_tool(&rogue, &String::from_str(&w.env, "Rogue"), &public(&w.env, &key(9)));
    let mut t = terms(&w.env);
    t.tools = vec![&w.env, bad];
    let fake = w.app.list_face(&rogue, &String::from_str(&w.env, "Fake"), &t);
    let c = clip(&w.env, 1, 3);
    let q = w.app.buy_permit(&w.buyer, &fake, &bad, &Usage::Ads, &3, &campaign(&w.env));
    w.app.approve_permit(&q);
    w.app.settle(&q, &c, &w.sign(&key(9), q, &c));

    let p = w.permit(10);
    assert_eq!(w.app.find_clip(&w.tool, &c.sha256), None);
    let r = w.settle(p, &c);
    assert_eq!(w.app.find_clip(&w.tool, &c.sha256), Some(r));
}

#[test]
fn withdrawing_consent_stops_new_clips_but_not_refunds() {
    let w = world();
    let p = w.permit(10);
    w.app.set_consent(&w.face, &false);
    assert_eq!(w.app.why_refused(&p, &3), Some(Error::ConsentWithdrawn as u32));
    let c = clip(&w.env, 1, 3);
    let s = w.sign(&w.tool_key, p, &c);
    assert_eq!(w.app.try_settle(&p, &c, &s), Err(Ok(Error::ConsentWithdrawn.into())));
    assert_eq!(w.app.refund(&p), 10 * RATE);
}

#[test]
fn rejects_a_receipt_signed_by_another_tool() {
    let w = world();
    let p = w.permit(10);
    let c = clip(&w.env, 1, 3);
    assert!(w.app.try_settle(&p, &c, &w.sign(&key(8), p, &c)).is_err());
    assert_eq!(w.money.balance(&w.owner), 0);
}

#[test]
fn rejects_a_receipt_whose_seconds_were_changed() {
    let w = world();
    let p = w.permit(10);
    let s = w.sign(&w.tool_key, p, &clip(&w.env, 1, 3));
    assert!(w.app.try_settle(&p, &clip(&w.env, 1, 4), &s).is_err());
}

#[test]
fn rejects_a_receipt_moved_to_another_permit() {
    let w = world();
    let (a, b) = (w.permit(10), w.permit(10));
    let c = clip(&w.env, 1, 3);
    assert!(w.app.try_settle(&b, &c, &w.sign(&w.tool_key, a, &c)).is_err());
}

#[test]
fn one_clip_is_paid_once() {
    let w = world();
    let p = w.permit(10);
    let c = clip(&w.env, 1, 3);
    w.settle(p, &c);
    let s = w.sign(&w.tool_key, p, &c);
    assert_eq!(w.app.try_settle(&p, &c, &s), Err(Ok(Error::ClipAlreadyPaid.into())));
}

#[test]
fn enforces_clip_length_permit_balance_and_expiry() {
    let w = world();
    let p = w.permit(12);
    assert_eq!(w.app.why_refused(&p, &11), Some(Error::ClipTooLong as u32));
    w.settle(p, &clip(&w.env, 1, 10));
    assert_eq!(w.app.why_refused(&p, &3), Some(Error::NothingLeft as u32));
    assert_eq!(w.app.why_refused(&p, &0), Some(Error::BadAmount as u32));
    w.env.ledger().set_timestamp(10_000);
    assert_eq!(w.app.why_refused(&p, &1), Some(Error::Expired as u32));
    assert_eq!(w.app.why_refused(&99, &1), Some(Error::PermitNotFound as u32));
}

#[test]
fn a_price_rise_does_not_touch_permits_already_sold() {
    let w = world();
    let p = w.permit(10);
    let mut t = terms(&w.env);
    t.price_per_second = RATE * 100;
    w.app.set_terms(&w.face, &t);
    w.settle(p, &clip(&w.env, 1, 10));
    assert_eq!(w.money.balance(&w.owner), 10 * RATE);
}

#[test]
fn settling_needs_the_buyer() {
    let w = world();
    let p = w.permit(10);
    let c = clip(&w.env, 1, 3);
    let s = w.sign(&w.tool_key, p, &c);
    w.env.set_auths(&[]);
    assert!(w.app.try_settle(&p, &c, &s).is_err());
    assert!(w.app.try_refund(&p).is_err());
    assert!(w.app.try_set_consent(&w.face, &false).is_err());
}

#[test]
fn no_clip_until_the_owner_approves_the_campaign() {
    let w = world();
    let p = w.request(10);
    assert_eq!(w.app.why_refused(&p, &3), Some(Error::AwaitingApproval as u32));
    let c = clip(&w.env, 1, 3);
    let s = w.sign(&w.tool_key, p, &c);
    assert_eq!(w.app.try_settle(&p, &c, &s), Err(Ok(Error::AwaitingApproval.into())));

    w.app.approve_permit(&p);
    assert_eq!(w.env.auths()[0].0, w.owner);
    assert_eq!(w.app.why_refused(&p, &3), None);
    w.settle(p, &c);
    // Approval covers one campaign only.
    assert_eq!(w.app.why_refused(&w.request(10), &3), Some(Error::AwaitingApproval as u32));
}

#[test]
fn an_unapproved_campaign_is_fully_refunded_and_then_closed() {
    let w = world();
    let p = w.request(10);
    assert_eq!(w.app.refund(&p), 10 * RATE);
    assert_eq!(w.money.balance(&w.buyer), START);
    assert_eq!(w.app.try_approve_permit(&p), Err(Ok(Error::NothingLeft.into())));
}

#[test]
fn a_campaign_must_name_a_brand_and_a_country() {
    let w = world();
    let empty = String::from_str(&w.env, "");
    let long = String::from_str(&w.env, &"x".repeat(65));
    for bad in [
        Campaign { brand: empty.clone(), ..campaign(&w.env) },
        Campaign { country: empty, ..campaign(&w.env) },
        Campaign { brand: long, ..campaign(&w.env) },
    ] {
        let r = w.app.try_buy_permit(&w.buyer, &w.face, &w.tool, &Usage::Ads, &5, &bad);
        assert_eq!(r, Err(Ok(Error::BadCampaign.into())));
    }
}
