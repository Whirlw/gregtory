use super::{
    content::{canonical, PackId},
    footprint, grounded, hash,
    land::Now,
    player::{effort, Order, Picking},
    Block, Config, Content, Domain, Flow, Found, Ground, Id, Key, Log, Machine, Mode, Owner, Pace,
    Page, Player, Port, Pos, State, Terrain, Tube, World, BLOCK, BURST, PERIOD,
};
use crate::{factory::ORDERS, Size};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use std::{
    collections::{BTreeMap as Map, BTreeSet as Set},
    sync::Arc,
};

// Version of the records themselves, and of the rules that run on them.
pub const FORMAT: u32 = 2;
pub const RULES: u32 = 1;
// Ticks and ids read from a record stay below this, so counting on from them never wraps.
pub(super) const LIMIT: u64 = 1 << 63;

// A u64 the way records carry it: a decimal string, like `Id`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct U(u64);
impl Serialize for U {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        Id(self.0).serialize(s)
    }
}
impl<'de> Deserialize<'de> for U {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(Self(Id::deserialize(d)?.0))
    }
}

// One struct per kind of record, for reading. What was read is written out again and has
// to come out as the same text, so nothing that is missing, doubled, misspelt or out of
// place ever gets in.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorldRecord {
    block: i32,
    format: u32,
    generator: Generator,
    height: u32,
    id: String,
    mode: Mode,
    #[serde(rename = "nextId")]
    next_id: Id,
    packs: Vec<PackId>,
    rng: Map<String, Vec<U>>,
    rules: u32,
    scenario: String,
    tick: U,
}
// What the natural world is generated from. It is carried along whole; nothing here
// reads the parameters. The fields stand in byte order of their names, the order they are
// written in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Generator {
    id: String,
    params: Value,
    #[serde(rename = "paramsHash")]
    params_hash: String,
    seed: U,
    version: u32,
}
impl Generator {
    // `params` has to be an object without fractions.
    pub fn new(id: &str, version: u32, seed: u64, params: Value) -> Option<Self> {
        let g = Self {
            id: id.to_owned(),
            params_hash: hash(canonical(&params).as_bytes()),
            params,
            seed: U(seed),
            version,
        };
        g.sound().then_some(g)
    }
    // What the record of a world says it was generated from. Its ground is needed before
    // the rest can be read.
    pub fn of(world: &[u8]) -> Result<Self, &'static str> {
        let r: WorldRecord = read(world)?;
        if r.format != FORMAT || r.rules != RULES || r.block != BLOCK {
            return Err("version");
        }
        r.generator
            .sound()
            .then_some(r.generator)
            .ok_or("generator")
    }
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn version(&self) -> u32 {
        self.version
    }
    pub fn seed(&self) -> u64 {
        self.seed.0
    }
    pub fn params(&self) -> &Value {
        &self.params
    }
    fn sound(&self) -> bool {
        fn whole(v: &Value) -> bool {
            match v {
                Value::Number(n) => !n.is_f64(),
                Value::Array(list) => list.iter().all(whole),
                Value::Object(map) => map.values().all(whole),
                _ => true,
            }
        }
        !self.id.is_empty()
            && self.params.is_object()
            && whole(&self.params)
            && self.params_hash == hash(canonical(&self.params).as_bytes())
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlayerRecord {
    picking: Option<PickingRecord>,
    quests: Vec<String>,
    queue: Vec<OrderRecord>,
    seen: Vec<String>,
    stock: Option<Map<String, U>>,
    tools: Map<String, Vec<u32>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PickingRecord {
    left: u32,
    origin: Pos,
    spot: String,
    time: u32,
    tool: Option<String>,
    waste: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OrderRecord {
    count: u32,
    craft: String,
    left: u32,
    owed: Map<String, U>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TerrainRecord {
    features: Vec<FeatureRecord>,
    floors: Vec<FloorRecord>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FeatureRecord {
    kind: String,
    left: u32,
    lx: u8,
    ly: u8,
    z: u32,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FloorRecord {
    floor: String,
    lx: u8,
    ly: u8,
    z: u32,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MachineRecord {
    anchor: Pos,
    batches: U,
    done: Option<U>,
    energy: U,
    hatches: Vec<HatchRecord>,
    machine: String,
    paid: Option<Map<String, u32>>,
    ports: Vec<PortRecord>,
    recipe: Option<String>,
    rot: u8,
    slots: Vec<SlotRecord>,
    stopped: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HatchRecord {
    at: Size,
    face: u8,
    hatch: String,
    paid: Option<Map<String, u32>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PortRecord {
    at: Size,
    credit: U,
    face: u8,
    mode: u8,
    rate: u32,
    resource: Option<String>,
    served: Option<PortKey>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SlotRecord {
    produced: U,
    resource: String,
    stock: u32,
}
// `Port` declares its fields in the order it sorts by, which is not the order of names.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PortKey {
    face: u8,
    id: Id,
    pos: Pos,
}
impl From<PortKey> for Port {
    fn from(p: PortKey) -> Self {
        Self {
            face: p.face,
            id: p.id,
            pos: p.pos,
        }
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PipesRecord {
    cells: Vec<TubeRecord>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TubeRecord {
    credit: U,
    i: u8,
    links: u8,
    pipe: String,
    paid: Option<Map<String, u32>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
// Fields nobody reads are worked out again and compared.
#[allow(dead_code)]
struct NetworkRecord {
    due: Option<U>,
    first: Pos,
    left: Option<u8>,
    members: String,
    next: Option<PortKey>,
    since: Option<U>,
    sleeping: bool,
}
impl NetworkRecord {
    // Awake with a round to come, or asleep with a whole period to wait once woken.
    fn pace(&self) -> Result<Pace, &'static str> {
        match (self.sleeping, self.due, self.left, self.since) {
            (false, Some(due), None, None) => Ok(Pace::Due(due.0)),
            (true, None, Some(left), since) if left as u32 == PERIOD => Ok(Pace::Asleep {
                since: since.map(|s| s.0),
            }),
            _ => Err("network"),
        }
    }
}
impl State {
    // The key of every record there is.
    pub fn keys(&self) -> impl Iterator<Item = Key> + '_ {
        [Key::World, Key::Player]
            .into_iter()
            .chain(self.land().blocks().map(Key::Terrain))
            .chain(self.machines().keys().copied().map(Key::Machine))
            .chain(self.space().pages().map(Key::Pipes))
            .chain(self.flow().domains().map(|(id, _)| Key::Network(id)))
    }
    pub fn records(&self) -> Map<Key, String> {
        let keys = self.keys();
        keys.map(|key| (key, self.record(&key).unwrap())).collect()
    }
}

// Why a world could not be loaded.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Damage {
    // The record at fault, as it was named in what was read.
    pub key: String,
    pub why: &'static str,
    // Set when nothing is wrong yet but the ground under these blocks has to be loaded
    // first, which is what "unloaded" means.
    pub missing: Vec<Block>,
}
impl std::fmt::Display for Damage {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{}: {}", self.key, self.why)
    }
}
fn damage<T>(key: impl ToString, why: &'static str) -> Result<T, Damage> {
    Err(Damage {
        key: key.to_string(),
        why,
        missing: vec![],
    })
}
fn read<T: DeserializeOwned>(text: &[u8]) -> Result<T, &'static str> {
    serde_json::from_slice(text).map_err(|_| "form")
}

// The capacity of the factory stock is the scenario's, not the world's, so it has to be
// supplied to check what the record claims to hold.
pub(super) fn load<T, I, K, V>(
    content: Arc<Content>,
    scenario: &str,
    slots: u64,
    terrain: &T,
    records: I,
) -> Result<State, Damage>
where
    T: Terrain + ?Sized,
    I: IntoIterator<Item = (K, V)>,
    K: AsRef<str>,
    V: AsRef<[u8]>,
{
    let mut all: Map<Key, V> = Map::new();
    for (name, text) in records {
        let name = name.as_ref();
        let Ok(key) = name.parse::<Key>() else {
            return damage(name, "key");
        };
        if all.insert(key, text).is_some() {
            return damage(key, "twice");
        }
    }
    let get = |key: Key| match all.get(&key) {
        Some(text) => Ok(text.as_ref()),
        None => damage(key, "missing"),
    };
    let world = get(Key::World)?;
    let world = read(world)
        .and_then(|r| world_from(&content, scenario, terrain, r))
        .or_else(|why| damage(Key::World, why))?;
    let player = get(Key::Player)?;
    let player = read(player)
        .and_then(|r| player_from(&content, &world, slots, r))
        .or_else(|why| damage(Key::Player, why))?;
    let mut state = State::new(content, world, player);
    let mut missing = Set::new();
    let mut domains = vec![];
    // What became of the ground comes first: everything else stands on it.
    for (&key, text) in &all {
        if let Key::Terrain(b) = key {
            read(text.as_ref())
                .and_then(|r| terrain_from(&mut state, b, r, terrain, &mut missing))
                .or_else(|why| damage(key, why))?
        }
    }
    picked(&state, terrain, &mut missing).or_else(|why| damage(Key::Player, why))?;
    for (&key, text) in &all {
        let text = text.as_ref();
        let done = match key {
            Key::World | Key::Player | Key::Terrain(_) => Ok(()),
            Key::Machine(id) => {
                read(text).and_then(|r| machine_from(&mut state, id, r, terrain, &mut missing))
            }
            Key::Pipes(page) => {
                read(text).and_then(|r| pipes_from(&mut state, page, r, terrain, &mut missing))
            }
            Key::Network(id) => read(text).and_then(|r| {
                let r: NetworkRecord = r;
                if !issued(&state, id) || all.contains_key(&Key::Machine(id)) {
                    return Err("id");
                }
                let domain = Domain {
                    pace: r.pace()?,
                    next: r.next.map(Port::from),
                };
                domains.push((id, domain, r.first));
                Ok(())
            }),
        };
        done.or_else(|why| damage(key, why))?
    }
    for (&id, m) in state.machines() {
        for end in m.ends.values() {
            if end.served.is_some_and(|to| !served(&state, &all, to)) {
                return damage(Key::Machine(id), "port");
            }
        }
    }
    let flow = Flow::load(&state, state.nodes(), state.world().tick, domains);
    let flow = flow.or_else(|why| damage("network", why))?;
    state.connect(flow);
    // Whatever the checks above let through that the world did not take up word for word
    // was not written by these rules.
    let written = state.records();
    for (key, text) in &all {
        if written.get(key).map(String::as_bytes) != Some(text.as_ref()) {
            return damage(key, "form");
        }
    }
    if !missing.is_empty() {
        return Err(Damage {
            key: Key::World.to_string(),
            why: "unloaded",
            missing: missing.into_iter().collect(),
        });
    }
    state.log = Log::default();
    Ok(state)
}
fn issued(state: &State, id: Id) -> bool {
    id.0 != 0 && id.0 < state.world().next_id
}
// The destination a face delivered to last may be gone since, but it was a face of some
// machine, and if that machine still stands it still covers the cell.
fn served<V>(state: &State, all: &Map<Key, V>, to: Port) -> bool {
    to.face < 6
        && to.pos.z < state.world().height
        && issued(state, to.id)
        && !all.contains_key(&Key::Network(to.id))
        && (!all.contains_key(&Key::Machine(to.id))
            || state.space().owner(to.pos) == Owner::Machine(to.id))
}
fn world_from<T: Terrain + ?Sized>(
    c: &Content,
    scenario: &str,
    terrain: &T,
    r: WorldRecord,
) -> Result<World, &'static str> {
    if r.format != FORMAT || r.rules != RULES || r.block != BLOCK {
        return Err("version");
    }
    if r.packs != c.packs {
        return Err("content");
    }
    if r.scenario != scenario {
        return Err("scenario");
    }
    let other = terrain.generator().is_some_and(|g| *g != r.generator);
    if other || !r.generator.sound() {
        return Err("generator");
    }
    let counters = r.tick.0 < LIMIT && (1..LIMIT).contains(&r.next_id.0);
    if r.id.is_empty() || r.height == 0 || !r.rng.is_empty() || !counters {
        return Err("range");
    }
    Ok(World {
        id: r.id,
        scenario: r.scenario,
        mode: r.mode,
        height: r.height,
        generator: r.generator,
        tick: r.tick.0,
        next_id: r.next_id.0,
    })
}
fn player_from(
    c: &Content,
    world: &World,
    slots: u64,
    r: PlayerRecord,
) -> Result<Player, &'static str> {
    if world.mode == Mode::Sandbox {
        let idle = r.picking.is_none()
            && r.quests.is_empty()
            && r.queue.is_empty()
            && r.seen.is_empty()
            && r.tools.is_empty();
        if !idle {
            return Err("player");
        }
    } else if r.stock.is_none() {
        return Err("mode");
    }
    let stock = r.stock.map(|stock| {
        let items = stock.iter().map(|(id, n)| (id.as_str(), n.0));
        c.stocked(items, slots, world.mode)
    });
    let mut p = Player {
        stock: stock.transpose()?,
        ..Player::default()
    };
    for (id, list) in r.tools {
        let res = c.resource(&id).ok_or("unknown")?;
        let tool = c.resources[res as usize].tool.as_ref().ok_or("tools")?;
        // Most worn first, and none of them used up.
        if !list.is_sorted() || !list.iter().all(|n| (1..=tool.uses).contains(n)) {
            return Err("tools");
        }
        p.tools.insert(res, list);
    }
    let held = p.stock.iter().flatten();
    let held = held.filter(|(&r, _)| c.resources[r as usize].tool.is_some());
    let kept = p.tools.iter().map(|(&r, list)| (r, list.len() as u64));
    if !held.map(|(&r, &n)| (r, n)).eq(kept) {
        return Err("tools");
    }
    for (i, o) in r.queue.into_iter().enumerate() {
        let owed = o
            .owed
            .iter()
            .map(|(id, n)| Ok((c.resource(id).ok_or("unknown")?, n.0)));
        let order = Order {
            id: i as u64 + 1,
            craft: c.craft(&o.craft).ok_or("unknown")?,
            count: o.count,
            left: o.left,
            owed: owed.collect::<Result<_, &str>>()?,
        };
        if i >= ORDERS || !order.sound(c, i == 0) {
            return Err("queue");
        }
        p.last = order.id;
        p.queue.push_back(order)
    }
    for id in &r.seen {
        p.seen.insert(c.name(id).ok_or("unknown")?);
    }
    // Whatever is held has been seen. A kind of tool is seen with a tool of that kind, and
    // in no other way.
    let mut kinds = Set::new();
    for res in &c.resources {
        if let (Some(t), Some(n)) = (&res.tool, res.name) {
            if p.seen.contains(&n) {
                kinds.insert(t.kind);
            }
        }
    }
    let item = |n: &u16| c.resource(&c.names[*n as usize]).is_some();
    let held = p
        .stock
        .iter()
        .flatten()
        .filter_map(|(&r, _)| c.resources[r as usize].name);
    let odd = |n: &u16| !item(n) && !kinds.contains(n);
    let sandbox = world.mode == Mode::Sandbox;
    if !sandbox && !held.into_iter().all(|n| p.seen.contains(&n))
        || !kinds.is_subset(&p.seen)
        || p.seen.iter().any(odd)
    {
        return Err("seen");
    }
    for id in &r.quests {
        p.quests.insert(c.quest(id).ok_or("unknown")?);
    }
    let after = |q: &u16| &c.quests[*q as usize].after;
    if !p
        .quests
        .iter()
        .flat_map(after)
        .all(|q| p.quests.contains(q))
    {
        return Err("quests");
    }
    if let Some(r) = r.picking {
        let spot = c.spot(&r.spot).ok_or("unknown")?;
        let tool = match &r.tool {
            Some(id) => Some(c.resource(id).ok_or("unknown")?),
            None => None,
        };
        // The tool may be gone by now, but it was one.
        let odd = tool.is_some_and(|t| c.resources[t as usize].tool.is_none());
        let effort = effort(c, &c.spots[spot as usize], tool);
        let timed = (r.time, r.waste) == effort && (1..=r.time).contains(&r.left);
        if odd || !timed || r.origin.z >= world.height {
            return Err("picking");
        }
        p.picking = Some(Picking {
            origin: r.origin,
            spot,
            tool,
            time: r.time,
            left: r.left,
            waste: r.waste,
        });
    }
    Ok(p)
}
// What is being gathered still stands there, and is what it was.
fn picked<T: Terrain + ?Sized>(
    state: &State,
    terrain: &T,
    missing: &mut Set<Block>,
) -> Result<(), &'static str> {
    let Some(p) = &state.player().picking else {
        return Ok(());
    };
    let land = Now(terrain, state.land());
    if land.at(p.origin) == Ground::Unloaded {
        missing.insert(p.origin.block());
        return Ok(());
    }
    let same = |f: Found| (f.kind, f.origin) == (p.spot, p.origin);
    match land.found(p.origin).is_some_and(same) {
        true => Ok(()),
        false => Err("picking"),
    }
}
// Every change has to be one to ground that is really there: to a natural thing at its
// origin, or to a floor.
fn terrain_from<T: Terrain + ?Sized>(
    state: &mut State,
    block: Block,
    r: TerrainRecord,
    terrain: &T,
    missing: &mut Set<Block>,
) -> Result<(), &'static str> {
    let c = state.content.clone();
    if r.features.is_empty() && r.floors.is_empty() {
        return Err("empty");
    }
    let height = state.world().height;
    let cell = |lx: u8, ly: u8, z: u32| {
        let at = |b: i32, l: u8| i32::try_from(b as i64 * BLOCK as i64 + l as i64).ok();
        let inside = (lx as i32) < BLOCK && (ly as i32) < BLOCK && z < height;
        Some(Pos::new(at(block.x, lx)?, at(block.y, ly)?, z)).filter(|_| inside)
    };
    for f in r.features {
        let at = cell(f.lx, f.ly, f.z).ok_or("bounds")?;
        let kind = c.spot(&f.kind).ok_or("unknown")?;
        // Only rocks are ever used up, and at once.
        if f.left != 0 || !c.rock(kind) {
            return Err("left");
        }
        if terrain.at(at) == Ground::Unloaded {
            missing.insert(block);
        } else if terrain.found(at).map(|f| (f.kind, f.origin)) != Some((kind, at)) {
            return Err("spot");
        }
        state.set_feature(at, kind, Some(f.left))
    }
    for f in r.floors {
        let at = cell(f.lx, f.ly, f.z).ok_or("bounds")?;
        let floor = c.floor(&f.floor).ok_or("unknown")?;
        let ground = match terrain.at(at) {
            Ground::Blocked => terrain.found(at).map_or(Ground::Blocked, |f| f.under),
            ground => ground,
        };
        match ground {
            Ground::Unloaded => drop(missing.insert(block)),
            Ground::Floor(was) if was != floor => {}
            _ => return Err("floor"),
        }
        state.set_floor(at, Some(floor))
    }
    Ok(())
}
impl Content {
    // A factory stock as the rules allow it: items that are carried, none of them zero,
    // within the slots there are. A sandbox has no tools.
    pub(super) fn stocked<'a>(
        &self,
        items: impl Iterator<Item = (&'a str, u64)>,
        slots: u64,
        mode: Mode,
    ) -> Result<Map<u32, u64>, &'static str> {
        let mut stock = Map::new();
        for (id, n) in items {
            let r = self.resource(id).ok_or("unknown")?;
            let def = &self.resources[r as usize];
            if n == 0 || def.fluid || def.tool.is_some() && mode == Mode::Sandbox {
                return Err("inventory");
            }
            stock.insert(r, n);
        }
        if self.used(&stock) > slots as u128 {
            return Err("inventory");
        }
        Ok(stock)
    }
    // How many slots a stock takes: every started stack takes one.
    pub(super) fn used(&self, stock: &Map<u32, u64>) -> u128 {
        let slots = |(&r, &n): (&u32, &u64)| n.div_ceil(self.resources[r as usize].stack) as u128;
        stock.iter().map(slots).sum()
    }
}
fn paid(
    state: &mut State,
    key: (Pos, u8),
    price: &super::content::Amounts,
    paid: Option<Map<String, u32>>,
) -> Result<(), &'static str> {
    if let Some(items) = paid {
        let mut amounts = vec![];
        for (id, n) in items {
            let r = state.content.resource(&id).ok_or("unknown")?;
            if n == 0 || !price.iter().any(|&(k, max)| k == r && n <= max) {
                return Err("paid");
            }
            amounts.push((r, n))
        }
        if state.world().mode == Mode::Sandbox || amounts == *price {
            return Err("paid");
        }
        state.paid.insert(key, amounts);
    }
    Ok(())
}
fn machine_from<T: Terrain + ?Sized>(
    state: &mut State,
    id: Id,
    r: MachineRecord,
    terrain: &T,
    missing: &mut Set<Block>,
) -> Result<(), &'static str> {
    let c = state.content.clone();
    if !issued(state, id) {
        return Err("id");
    }
    let kind = c.machine(&r.machine).ok_or("unknown")?;
    let def = &c.machines[kind as usize];
    if def.pipe.is_some() || r.rot > 3 {
        return Err("unknown");
    }
    let cells = footprint(r.anchor, def.size, r.rot, state.world().height).ok_or("bounds")?;
    if cells
        .iter()
        .any(|&at| state.space().owner(at) != Owner::Nobody)
    {
        return Err("occupied");
    }
    grounded(&c, &Now(terrain, state.land()), kind, &cells, missing)?;
    paid(state, (r.anchor, 6), &def.price.cost, r.paid)?;
    let mut m = Machine::new(&c, kind, r.anchor, r.rot);
    m.recipe = match &r.recipe {
        Some(id) => Some(c.recipe(id).ok_or("unknown")?),
        None => None,
    };
    if r.slots.len() != m.slots.len() {
        return Err("slots");
    }
    for ((slot, &(res, _)), s) in m.slots.iter_mut().zip(&def.slots).zip(r.slots) {
        if s.resource != c.resources[res as usize].id {
            return Err("slots");
        }
        slot.stock = s.stock;
        slot.produced = s.produced.0;
    }
    (m.done, m.batches, m.energy) = (r.done.map(|d| d.0), r.batches.0, r.energy.0);
    m.stopped = r.stopped;
    // An offset names a cell of the machine and a face of it that looks outwards.
    let outer = |at: Size, face: u8| {
        let pos = r.anchor.shift(at.map(i64::from))?;
        let out = face < 6 && cells.contains(&pos);
        let next = pos.step(face);
        (out && next.is_none_or(|n| !cells.contains(&n))).then_some((pos, face))
    };
    for h in r.hatches {
        let at = outer(h.at, h.face).ok_or("socket")?;
        let hatch = c.hatch(&h.hatch).ok_or("unknown")?;
        paid(state, at, &c.hatches[hatch as usize].price.cost, h.paid)?;
        if !m.allows(&c, at, hatch) {
            return Err("socket");
        }
        let mount = m.mounts.get_mut(&at).unwrap();
        if mount.hatch.replace(hatch).is_some() {
            return Err("socket");
        }
    }
    // Faces left out stay closed, the ones the machine was built with included.
    m.ends.clear();
    for p in r.ports {
        let at = outer(p.at, p.face).ok_or("port")?;
        let config = Config {
            resource: p.resource,
            mode: p.mode,
            rate: p.rate,
        };
        let mut end = m.port(&c, at, &config)?;
        end.credit = p.credit.0;
        end.served = p.served.map(Port::from);
        if m.ends.insert(at, end).is_some() {
            return Err("port");
        }
    }
    m.sound(&c, id, state.world().tick)?;
    state.restore(id, m);
    Ok(())
}
fn pipes_from<T: Terrain + ?Sized>(
    state: &mut State,
    page: Page,
    r: PipesRecord,
    terrain: &T,
    missing: &mut Set<Block>,
) -> Result<(), &'static str> {
    let c = state.content.clone();
    if r.cells.is_empty() {
        return Err("empty");
    }
    for t in r.cells {
        let at = page.cell(t.i).ok_or("bounds")?;
        let kind = c.machine(&t.pipe).ok_or("unknown")?;
        let (_, rate) = c.machines[kind as usize].pipe.ok_or("unknown")?;
        if at.z >= state.world().height {
            return Err("bounds");
        }
        if state.space().owner(at) != Owner::Nobody {
            return Err("occupied");
        }
        if t.links > 63 {
            return Err("links");
        }
        if t.credit.0 > rate as u64 * BURST {
            return Err("credit");
        }
        grounded(&c, &Now(terrain, state.land()), kind, &[at], missing)?;
        let tube = Tube {
            kind,
            links: t.links,
            credit: t.credit.0,
        };
        state.set_tube(at, Some(tube));
        paid(
            state,
            (at, 6),
            &c.machines[kind as usize].price.cost,
            t.paid,
        )?;
    }
    Ok(())
}
