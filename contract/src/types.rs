use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, String, Vec};

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    FaceNotFound = 1,
    PermitNotFound = 2,
    ToolNotFound = 3,
    /// The owner has switched this face off.
    ConsentWithdrawn = 4,
    /// The owner's terms have run out.
    Expired = 5,
    /// The owner does not allow this kind of use.
    UseNotAllowed = 6,
    ClipTooLong = 7,
    /// The permit has too few seconds left.
    NothingLeft = 8,
    ClipAlreadyPaid = 9,
    BadAmount = 10,
    /// The owner has not approved this video tool.
    ToolNotApproved = 11,
    /// The owner has not approved this campaign yet.
    AwaitingApproval = 12,
    /// The brand or country is empty or too long.
    BadCampaign = 13,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Usage {
    Ads,
    Film,
    Social,
    Politics,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Terms {
    /// In the token's smallest unit.
    pub price_per_second: i128,
    pub max_clip_seconds: u32,
    /// Unix seconds.
    pub expires_at: u64,
    pub allowed: Vec<Usage>,
    /// Video tools the owner trusts to report seconds honestly.
    pub tools: Vec<u32>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Face {
    pub owner: Address,
    pub label: String,
    pub terms: Terms,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tool {
    pub owner: Address,
    pub name: String,
    pub key: BytesN<1952>,
}

/// The one job a permit is for. Brand and country are public.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Campaign {
    pub brand: String,
    pub country: String,
    /// SHA-256 of the script, so the words themselves stay off chain.
    pub script: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Permit {
    pub buyer: Address,
    pub face: u32,
    pub tool: u32,
    pub usage: Usage,
    pub rate: i128,
    pub seconds_left: u32,
    pub seconds_used: u32,
    pub campaign: Campaign,
    /// Set by the face owner, for this campaign only.
    pub approved: bool,
}

/// What the tool made.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Clip {
    pub sha256: BytesN<32>,
    /// 64-bit perceptual hash, used to look for re-encoded copies.
    pub look: u64,
    pub seconds: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Receipt {
    pub permit: u32,
    pub face: u32,
    pub tool: u32,
    pub usage: Usage,
    pub clip: Clip,
    pub paid: i128,
    pub at: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Counter {
    Faces,
    Tools,
    Permits,
    Receipts,
}

#[contracttype]
#[derive(Clone)]
pub enum Key {
    Token,
    Count(Counter),
    Face(u32),
    Tool(u32),
    Permit(u32),
    Receipt(u32),
    /// Scoped by tool, so one tool cannot claim a file another tool made.
    ByHash(u32, BytesN<32>),
}

#[contractevent]
pub struct FaceListed {
    #[topic]
    pub face: u32,
}

#[contractevent]
pub struct ConsentChanged {
    #[topic]
    pub face: u32,
    pub active: bool,
}

#[contractevent]
pub struct PermitBought {
    #[topic]
    pub face: u32,
    pub permit: u32,
    pub seconds: u32,
}

#[contractevent]
pub struct CampaignApproved {
    #[topic]
    pub face: u32,
    pub permit: u32,
}

#[contractevent]
pub struct ClipSettled {
    #[topic]
    pub face: u32,
    pub receipt: u32,
    pub paid: i128,
}
