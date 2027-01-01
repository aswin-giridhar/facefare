//! FaceFare: a pay-per-second meter for using someone's face in generated video.
//!
//! A face owner publishes terms. A buyer locks money for a number of seconds
//! and names one of the video tools the owner approved. For every clip the tool
//! signs a receipt with ML-DSA-65 and the buyer authorises settlement, which pays
//! the face owner and records the clip so anyone can look it up later.
//!
//! The tool must hold a finished clip back until it sees the receipt on chain.
//! The contract cannot enforce that, which is why owners approve tools by id.
#![no_std]

mod types;
#[cfg(test)]
mod test;

pub use types::*;
use soroban_sdk::{
    contract, contractimpl, panic_with_error, token, xdr::ToXdr, Address, Bytes, BytesN, Env,
    String,
};

/// ML-DSA context string. Stops a receipt being replayed as some other message.
pub const RECEIPT_CONTEXT: &[u8] = b"facefare-receipt-v1";

/// Keep entries alive for about 90 days, renewed when under about 30.
const TTL_LOW: u32 = 30 * 17_280;
const TTL_HIGH: u32 = 90 * 17_280;

/// Longest brand or country, in bytes.
const MAX_NAME: u32 = 64;

#[contract]
pub struct FaceFare;

#[contractimpl]
impl FaceFare {
    /// `token` is the asset every fare is paid in.
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&Key::Token, &token);
    }

    // ---- Face owner -------------------------------------------------------

    /// Publish a face and its terms. Returns the face id.
    pub fn list_face(env: Env, owner: Address, label: String, terms: Terms) -> u32 {
        owner.require_auth();
        check_terms(&env, &terms);
        let id = next_id(&env, Counter::Faces);
        put(&env, &Key::Face(id), &Face { owner, label, terms, active: true });
        FaceListed { face: id }.publish(&env);
        id
    }

    /// Change terms for future permits. Permits already sold keep their rate.
    pub fn set_terms(env: Env, face: u32, terms: Terms) {
        let mut f = load_face(&env, face);
        f.owner.require_auth();
        check_terms(&env, &terms);
        f.terms = terms;
        put(&env, &Key::Face(face), &f);
    }

    /// Withdraw (or restore) consent. Withdrawal blocks new permits and new
    /// clips at once. Buyers can take back whatever they have not used.
    pub fn set_consent(env: Env, face: u32, active: bool) {
        let mut f = load_face(&env, face);
        f.owner.require_auth();
        f.active = active;
        put(&env, &Key::Face(face), &f);
        ConsentChanged { face, active }.publish(&env);
    }

    /// Approve the campaign a permit describes. Until then no clip can be made
    /// or paid for under it, and the buyer can still take the money back.
    pub fn approve_permit(env: Env, permit: u32) {
        let mut p = load_permit(&env, permit);
        load_face(&env, p.face).owner.require_auth();
        if p.seconds_left == 0 {
            panic_with_error!(&env, Error::NothingLeft);
        }
        p.approved = true;
        put(&env, &Key::Permit(permit), &p);
        CampaignApproved { face: p.face, permit }.publish(&env);
    }

    // ---- Video tool -------------------------------------------------------

    /// Register a video tool and the ML-DSA-65 key it signs receipts with.
    pub fn register_tool(env: Env, owner: Address, name: String, key: BytesN<1952>) -> u32 {
        owner.require_auth();
        let id = next_id(&env, Counter::Tools);
        put(&env, &Key::Tool(id), &Tool { owner, name, key });
        id
    }

    // ---- Buyer ------------------------------------------------------------

    /// Lock the full fare for `seconds` of one campaign, made by one tool. The
    /// face owner must then approve the campaign.
    pub fn buy_permit(
        env: Env,
        buyer: Address,
        face: u32,
        tool: u32,
        usage: Usage,
        seconds: u32,
        campaign: Campaign,
    ) -> u32 {
        buyer.require_auth();
        let f = load_face(&env, face);
        if !env.storage().persistent().has(&Key::Tool(tool)) {
            panic_with_error!(&env, Error::ToolNotFound);
        }
        if seconds == 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if [&campaign.brand, &campaign.country].iter().any(|s| s.is_empty() || s.len() > MAX_NAME) {
            panic_with_error!(&env, Error::BadCampaign);
        }
        if let Some(e) = refusal(&env, &f, tool, &usage) {
            panic_with_error!(&env, e);
        }
        let rate = f.terms.price_per_second;
        let total = cost(&env, rate, seconds);
        token(&env).transfer(&buyer, &env.current_contract_address(), &total);
        let id = next_id(&env, Counter::Permits);
        let permit = Permit {
            buyer, face, tool, usage, rate, seconds_left: seconds, seconds_used: 0, campaign, approved: false,
        };
        put(&env, &Key::Permit(id), &permit);
        PermitBought { permit: id, face, seconds }.publish(&env);
        id
    }

    /// Ask before generating. Returns `None` when allowed, or the number of the
    /// `Error` that `settle` would fail with. It is a plain number because the
    /// host turns a returned error value into a failed call.
    pub fn why_refused(env: Env, permit: u32, seconds: u32) -> Option<u32> {
        let p = match env.storage().persistent().get::<_, Permit>(&Key::Permit(permit)) {
            Some(p) => p,
            None => return Some(Error::PermitNotFound as u32),
        };
        clip_refusal(&env, &p, seconds).map(|e| e as u32)
    }

    /// Pay for one clip. The buyer authorises it, the tool's ML-DSA signature
    /// proves which clip it is for. Returns the receipt number.
    pub fn settle(env: Env, permit: u32, clip: Clip, signature: BytesN<3309>) -> u32 {
        let mut p = load_permit(&env, permit);
        p.buyer.require_auth();
        if let Some(e) = clip_refusal(&env, &p, clip.seconds) {
            panic_with_error!(&env, e);
        }
        if env.storage().persistent().has(&Key::ByHash(p.tool, clip.sha256.clone())) {
            panic_with_error!(&env, Error::ClipAlreadyPaid);
        }
        let tool: Tool = env
            .storage()
            .persistent()
            .get(&Key::Tool(p.tool))
            .unwrap_or_else(|| panic_with_error!(&env, Error::ToolNotFound));
        env.crypto().ml_dsa_65_verify(
            &tool.key,
            &message(&env, permit, &clip),
            &signature,
            &Bytes::from_slice(&env, RECEIPT_CONTEXT),
        );

        let paid = cost(&env, p.rate, clip.seconds);
        p.seconds_left -= clip.seconds;
        p.seconds_used += clip.seconds;
        put(&env, &Key::Permit(permit), &p);

        let id = next_id(&env, Counter::Receipts);
        put(&env, &Key::ByHash(p.tool, clip.sha256.clone()), &id);
        put(
            &env,
            &Key::Receipt(id),
            &Receipt { permit, face: p.face, tool: p.tool, usage: p.usage, clip, paid, at: env.ledger().timestamp() },
        );
        let owner = load_face(&env, p.face).owner;
        token(&env).transfer(&env.current_contract_address(), &owner, &paid);
        ClipSettled { face: p.face, receipt: id, paid }.publish(&env);
        id
    }

    /// Take back the money for every unused second. Allowed at any time.
    pub fn refund(env: Env, permit: u32) -> i128 {
        let mut p = load_permit(&env, permit);
        p.buyer.require_auth();
        if p.seconds_left == 0 {
            panic_with_error!(&env, Error::NothingLeft);
        }
        let back = cost(&env, p.rate, p.seconds_left);
        p.seconds_left = 0;
        put(&env, &Key::Permit(permit), &p);
        token(&env).transfer(&env.current_contract_address(), &p.buyer, &back);
        back
    }

    // ---- Anyone -----------------------------------------------------------

    /// The exact bytes a tool must sign for a clip.
    pub fn receipt_message(env: Env, permit: u32, clip: Clip) -> Bytes {
        message(&env, permit, &clip)
    }

    /// Find the receipt for a file a given tool made, by its SHA-256.
    pub fn find_clip(env: Env, tool: u32, sha256: BytesN<32>) -> Option<u32> {
        env.storage().persistent().get(&Key::ByHash(tool, sha256))
    }

    pub fn face(env: Env, id: u32) -> Face {
        load_face(&env, id)
    }

    pub fn permit(env: Env, id: u32) -> Permit {
        load_permit(&env, id)
    }

    pub fn receipt(env: Env, id: u32) -> Option<Receipt> {
        env.storage().persistent().get(&Key::Receipt(id))
    }

    /// How many of each record exist. Ids run from 1 to the count.
    pub fn count(env: Env, of: Counter) -> u32 {
        env.storage().instance().get(&Key::Count(of)).unwrap_or(0)
    }
}

// ---- Rules ------------------------------------------------------------------

fn check_terms(env: &Env, t: &Terms) {
    if t.price_per_second <= 0 || t.max_clip_seconds == 0 {
        panic_with_error!(env, Error::BadAmount);
    }
}

/// Why this face cannot be used this way right now, if it cannot.
fn refusal(env: &Env, f: &Face, tool: u32, usage: &Usage) -> Option<Error> {
    if !f.active {
        return Some(Error::ConsentWithdrawn);
    }
    if env.ledger().timestamp() >= f.terms.expires_at {
        return Some(Error::Expired);
    }
    if !f.terms.allowed.contains(usage) {
        return Some(Error::UseNotAllowed);
    }
    if !f.terms.tools.contains(tool) {
        return Some(Error::ToolNotApproved);
    }
    None
}

/// The single rule set for a clip, shared by `why_refused` and `settle`.
fn clip_refusal(env: &Env, p: &Permit, seconds: u32) -> Option<Error> {
    let f = load_face(env, p.face);
    if let Some(e) = refusal(env, &f, p.tool, &p.usage) {
        return Some(e);
    }
    if !p.approved {
        return Some(Error::AwaitingApproval);
    }
    if seconds == 0 {
        return Some(Error::BadAmount);
    }
    if seconds > f.terms.max_clip_seconds {
        return Some(Error::ClipTooLong);
    }
    if seconds > p.seconds_left {
        return Some(Error::NothingLeft);
    }
    None
}

/// network id (32) | contract address XDR (40) | permit | seconds | sha256 | look
fn message(env: &Env, permit: u32, clip: &Clip) -> Bytes {
    let mut m: Bytes = env.ledger().network_id().into();
    m.append(&env.current_contract_address().to_xdr(env));
    m.extend_from_array(&permit.to_be_bytes());
    m.extend_from_array(&clip.seconds.to_be_bytes());
    m.append(&clip.sha256.clone().into());
    m.extend_from_array(&clip.look.to_be_bytes());
    m
}

// ---- Storage helpers ----------------------------------------------------------

fn cost(env: &Env, rate: i128, seconds: u32) -> i128 {
    rate.checked_mul(seconds as i128).unwrap_or_else(|| panic_with_error!(env, Error::BadAmount))
}

fn token(env: &Env) -> token::TokenClient<'_> {
    let id: Address = env.storage().instance().get(&Key::Token).unwrap();
    token::TokenClient::new(env, &id)
}

fn next_id(env: &Env, c: Counter) -> u32 {
    let s = env.storage().instance();
    let id = s.get::<_, u32>(&Key::Count(c.clone())).unwrap_or(0) + 1;
    s.set(&Key::Count(c), &id);
    s.extend_ttl(TTL_LOW, TTL_HIGH);
    id
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, value: &V) {
    let s = env.storage().persistent();
    s.set(key, value);
    s.extend_ttl(key, TTL_LOW, TTL_HIGH);
}

fn load_face(env: &Env, id: u32) -> Face {
    env.storage()
        .persistent()
        .get(&Key::Face(id))
        .unwrap_or_else(|| panic_with_error!(env, Error::FaceNotFound))
}

fn load_permit(env: &Env, id: u32) -> Permit {
    env.storage()
        .persistent()
        .get(&Key::Permit(id))
        .unwrap_or_else(|| panic_with_error!(env, Error::PermitNotFound))
}
