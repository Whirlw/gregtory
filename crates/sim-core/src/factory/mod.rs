mod simulation;
use crate::Size;
fn single() -> Size {
    [1; 3]
}
fn is_single(s: &Size) -> bool {
    *s == single()
}
fn origin(s: &Size) -> bool {
    *s == [0; 3]
}
fn exterior(size: Size, c: Size, d: usize) -> bool {
    (0..3).all(|i| c[i] < size[i])
        && match d {
            0 => c[0] + 1 == size[0],
            1 => c[1] + 1 == size[1],
            2 => c[0] == 0,
            3 => c[1] == 0,
            4 => c[2] + 1 == size[2],
            5 => c[2] == 0,
            _ => false,
        }
}
fn direction(face: &str) -> usize {
    FACES.iter().position(|&s| s == face).unwrap_or(6)
}
fn unit_for(carries: &str) -> Option<&'static str> {
    match carries {
        "item" => Some("item"),
        "fluid" => Some("ml"),
        _ => None,
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Hatch {
    id: String,
    name: String,
    carries: String,
    mode: String,
    rate: u32,
    /// Items taken from the factory stock to install one, returned when it is removed.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    cost: Amounts,
    /// Items that must all have reached the factory stock before this shows up, on top
    /// of having had any one of its materials.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unlock: Vec<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Socket {
    #[serde(default, skip_serializing_if = "origin")]
    cell: Size,
    face: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    accepts: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hatch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resource: Option<String>,
}
impl Socket {
    fn allows(&self, id: &str) -> bool {
        self.accepts
            .as_ref()
            .is_none_or(|ids| ids.iter().any(|s| s == id))
    }
}

pub use simulation::live;
pub const FACES: [&str; 6] = ["east", "south", "west", "north", "up", "down"];
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Port {
    #[serde(default, skip_serializing_if = "origin")]
    cell: Size,
    face: String,
    /// Left out, the port moves any item the machine holds a slot for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resource: Option<String>,
    mode: String,
    rate: u32,
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Pipe {
    /// "fluid" carries resources measured in ml, "item" carries the rest.
    carries: String,
    rate: u32,
}

use serde::{Deserialize, Serialize};
pub use simulation::*;
use std::collections::{BTreeMap as Map, BTreeSet as Set};

type Amounts = Map<String, u32>;
pub type Result<T> = std::result::Result<T, String>;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pack {
    pub id: String,
    version: String,
    api: u32,
    requires: Map<String, String>,
    resources: Vec<Resource>,
    #[serde(default)]
    tools: Vec<Kind>,
    #[serde(default)]
    materials: Vec<Material>,
    #[serde(default)]
    hatches: Vec<Hatch>,
    machines: Vec<Machine>,
    recipes: Vec<Recipe>,
    #[serde(default)]
    crafts: Vec<Craft>,
    #[serde(default)]
    spots: Vec<Spot>,
    #[serde(default)]
    floors: Vec<Floor>,
    #[serde(default)]
    quests: Vec<Quest>,
    /// The fewest layers a world must have for what this pack adds, such as a machine
    /// that stands taller than the scenario was drawn for.
    #[serde(default)]
    layers: u32,
}
/// A kind of ground. The ground is flat and never changes: every cell of the bottom
/// layer stands on one floor. Nothing is built on the bottom layer over a floor that
/// is not solid, except a machine that asks for that floor.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Floor {
    pub id: String,
    name: String,
    /// How the client paints it, by the name of one of its ground looks.
    look: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tint: Option<u32>,
    #[serde(default = "yes", skip_serializing_if = "is_yes")]
    pub solid: bool,
}
fn yes() -> bool {
    true
}
fn is_yes(b: &bool) -> bool {
    *b
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Resource {
    pub id: String,
    name: String,
    unit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tint: Option<u32>,
    /// How many of this item one slot of the factory stock holds; 64 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stack: Option<u32>,
    /// Present on tools. A tool never stacks and every one held wears on its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tool: Option<Tool>,
    /// Where an item stands between ore and machine: "material", "part", "component"
    /// or "machine". A part is never made bare-handed: a hand craft that makes one
    /// names the tool it takes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    layer: Option<String>,
}
/// What a tool takes apart, as the classes of the things built, and how many times
/// it can be used before it breaks. A tool that takes nothing apart is for crafting only.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Tool {
    works: Vec<String>,
    uses: u32,
    /// How many times faster than bare hands it gathers; 1 when absent.
    #[serde(default = "one", skip_serializing_if = "is_one")]
    speed: u32,
    /// The hardest spot it gets anything out of; 1 when absent.
    #[serde(default = "one", skip_serializing_if = "is_one")]
    level: u32,
    /// Set on tools made out of a kind and a material. A tool a pack writes out in full
    /// is a kind of its own.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    material: Option<String>,
}
impl Resource {
    /// What crafts and quests ask for when they ask for a tool.
    fn kind(&self) -> Option<&str> {
        let t = self.tool.as_ref()?;
        Some(t.kind.as_deref().unwrap_or(&self.id))
    }
}
/// A kind of tool: what it works on and what it looks like, whatever it is made of.
/// Together with a material it makes one tool, an item with an id and a name of its own.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Kind {
    pub id: String,
    name: String,
    /// The client's template for it, drawn in the colours of the material.
    icon: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    works: Vec<String>,
    /// Percent of the material's uses and speed; 100 when absent.
    #[serde(default = "whole", skip_serializing_if = "is_whole")]
    uses: u32,
    #[serde(default = "whole", skip_serializing_if = "is_whole")]
    speed: u32,
}
/// What tools are made of: how fast, how hard and how lasting they are, and the colours
/// a template is drawn in.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Material {
    pub id: String,
    name: String,
    level: u32,
    speed: u32,
    uses: u32,
    /// The colours the template's shadows, body and highlights turn into.
    dark: u32,
    tint: u32,
    light: u32,
    /// How rough the surface looks, in percent.
    #[serde(default, skip_serializing_if = "is_zero")]
    grain: u32,
    /// The kinds of tool made of it.
    tools: Vec<String>,
}
fn whole() -> u32 {
    100
}
fn is_whole(n: &u32) -> bool {
    *n == 100
}
fn one() -> u32 {
    1
}
fn is_one(n: &u32) -> bool {
    *n == 1
}
/// The class of anything built whose pack does not name one.
pub const CLASS: &str = "machine";
pub const STACK: u32 = 64;
pub const SLOTS: u32 = 24;
/// Atlas names are short lowercase identifiers; the client decides whether one exists.
fn art(name: &Option<String>) -> bool {
    name.as_ref().is_none_or(|s| {
        (1..=32).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}
fn rgb(tint: Option<u32>) -> bool {
    tint.is_none_or(|v| v <= 0xffffff)
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Machine {
    pub id: String,
    name: String,
    slots: Amounts,
    #[serde(default = "single", skip_serializing_if = "is_single")]
    pub size: Size,
    #[serde(skip_serializing_if = "Option::is_none")]
    ports: Option<Vec<Port>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sockets: Option<Vec<Socket>>,
    #[serde(default)]
    pipe: Option<Pipe>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tint: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parts: Option<Vec<Part>>,
    /// Items taken from the factory stock to build one, returned when it is removed.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    cost: Amounts,
    /// What it is made of, which decides the tool that takes it apart: "machine" when
    /// absent. Hatches are always "machine".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    class: Option<String>,
    /// Items that must all have reached the factory stock before this shows up, on top
    /// of having had any one of its materials.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unlock: Vec<String>,
    /// A floor it has to stand on with at least one cell of its bottom layer, which
    /// also lets it stand there when the floor is not solid. A pump asks for water.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floor: Option<String>,
}
impl Machine {
    fn class(&self) -> &str {
        self.class.as_deref().unwrap_or(CLASS)
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Part {
    shape: String,
    center: [f64; 3],
    size: [f64; 3],
    /// Name in the client's material table; the core only checks its form.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    material: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    /// Pre-material packs named an atlas tile here; the client maps it to a material.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    texture: Option<String>,
    /// A drum only. It stands unless `axis` lays it along "x" or "y"; `top` and
    /// `bottom` are the diameters of its two ends as a share of the size, 1 when
    /// absent, which makes cones and hoppers; `sides` makes it a prism.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    axis: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    top: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bottom: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sides: Option<u32>,
}
impl Part {
    // The two sizes across a drum's axis are its diameter and have to be equal.
    fn round(&self) -> bool {
        let [a, b] = match self.axis.as_deref() {
            None => [0, 1],
            Some("x") => [1, 2],
            Some("y") => [0, 2],
            _ => return false,
        };
        let share = |v: Option<f64>| v.is_none_or(|v| (0. ..=1.).contains(&v));
        self.size[a] == self.size[b]
            && share(self.top)
            && share(self.bottom)
            && self.top.unwrap_or(1.).max(self.bottom.unwrap_or(1.)) > 0.
            && self.sides.is_none_or(|n| (3..=16).contains(&n))
    }
    fn valid(&self, extent: Size) -> bool {
        let plain = self.axis.is_none()
            && self.top.is_none()
            && self.bottom.is_none()
            && self.sides.is_none();
        (self.shape == "box" && plain || self.shape == "drum" && self.round())
            && art(&self.material)
            && art(&self.texture)
            && self.color.as_ref().is_none_or(|c| {
                c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
            })
            && (0..3).all(|i| {
                let half = extent[i] as f64 / 2.;
                self.size[i] > 0.
                    && (self.center[i] - if i == 2 { half } else { half - 0.5 }).abs()
                        + self.size[i] / 2.
                        <= half + 0.000001
            })
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Recipe {
    pub id: String,
    machine: String,
    duration_ticks: u32,
    energy_per_tick: u32,
    inputs: Amounts,
    outputs: Amounts,
}
/// Something the player makes by hand from the factory stock. It takes time and waits
/// its turn in the crafting queue.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Craft {
    pub id: String,
    /// Ticks to make one.
    time: u32,
    inputs: Amounts,
    outputs: Amounts,
    /// A machine that has to stand somewhere in the world, such as a workbench.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    station: Option<String>,
    /// Kinds of tool that have to be in the stock, of any material; one of each loses
    /// one use per item made.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    tools: Vec<String>,
    /// Items that must all have reached the factory stock before this shows up, on top
    /// of having had any one of its materials.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unlock: Vec<String>,
}
/// A step of the quest tree that guides a stock world. It opens once every quest in
/// `after` is done and is done once the stock holds `have` and the world has `build`
/// standing; a quest that delivers is done only when the player hands `have` in.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Quest {
    pub id: String,
    name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub after: Vec<String>,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub have: Amounts,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub build: Amounts,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deliver: bool,
}
/// Something on the map the player takes from by clicking: a tree, a rock, an open ore.
/// Nothing can be built on the cells it covers, and unless it is a rock it never runs out.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Spot {
    pub id: String,
    name: String,
    /// Decides the tool, as for machines: an axe for "wood", a pickaxe for "stone".
    class: String,
    /// The level a tool needs to get anything out of it; 1 when absent.
    #[serde(default = "one", skip_serializing_if = "is_one")]
    level: u32,
    /// Ticks one gathering takes at speed 1, which is also bare hands.
    time: u32,
    /// What one gathering puts into the factory stock.
    yields: Amounts,
    /// Whether bare hands will do. Anything else that does not work on the class, or is
    /// not up to the level, takes `WASTE` times as long and gets nothing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    hand: bool,
    /// Cells it covers east and south of its own, and how many layers high it stands.
    /// It may stand taller than the world; a tree does.
    #[serde(default = "single", skip_serializing_if = "is_single")]
    pub size: Size,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    parts: Vec<Part>,
    /// A rock: one cell of a mountain, filled to its edges and drawn by the client.
    /// It is gathered once and then gone, leaving the cell free, and only while one of
    /// its faces is open to the air; a rock shut in by other rocks is out of sight and
    /// out of reach.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rock: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tint: Option<u32>,
}
/// How many times longer gathering takes with the wrong tool.
pub const WASTE: u32 = 10;
/// Most orders the crafting queue holds, and most items in one order.
pub const ORDERS: usize = 12;
pub const BATCH: u32 = 99;
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Scenario {
    pub monitor: Option<String>,
    pub size: [u32; 3],
    /// The factory stock a new world starts with. Building is free when this is absent.
    #[serde(default)]
    pub stock: Option<Amounts>,
    /// How many slots the factory stock has; 24 when absent.
    #[serde(default)]
    pub slots: Option<u32>,
    /// A stock world for trying things out: the player may conjure any item, and
    /// nothing waits to be unlocked. Everything else plays by the usual rules.
    #[serde(default)]
    pub creative: bool,
    /// Cell, machine id, link mask (pipes only).
    pub fixtures: Vec<(u32, String, u8)>,
    /// Cell and spot id of every resource spot in a new world.
    #[serde(default)]
    pub spots: Vec<(u32, String)>,
    /// The floor of every cell of the bottom layer. Without it the world is a bare
    /// yard where no floor rule holds.
    #[serde(default)]
    pub floor: Option<Ground>,
    /// The mountains of a new world, as rocks stacked on the ground.
    #[serde(default)]
    pub relief: Option<Relief>,
    /// Kept for a generated world; nothing reads it yet.
    #[serde(default)]
    pub seed: u64,
    pub nodes: Vec<Node>,
    pub links: Vec<Link>,
    pub cases: Vec<Case>,
}
/// The ground as a map drawn in text: one string per row from north to south, one
/// character per cell from west to east, and the floor each character stands for.
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Ground {
    pub legend: Map<String, String>,
    pub rows: Vec<String>,
}
/// Rocks as a map drawn in text, laid out like the ground: each character stands for
/// a column of rock spots from the bottom layer up, and may stand for none.
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Relief {
    pub legend: Map<String, Vec<String>>,
    pub rows: Vec<String>,
}
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Node {
    #[serde(default)]
    pub rot: i64,
    pub key: String,
    pub cell: u32,
    pub machine: String,
    pub recipe: Option<String>,
    pub initial: Amounts,
}
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Link {
    pub from: String,
    pub to: String,
    pub resource: String,
    pub rate: u32,
    pub control: Option<String>,
}
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Case {
    pub name: String,
    pub rates: Amounts,
}
#[derive(Default, Serialize)]
pub struct Registry {
    pub resources: Map<String, Resource>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub tools: Map<String, Kind>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub materials: Map<String, Material>,
    pub machines: Map<String, Machine>,
    pub recipes: Map<String, Recipe>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub hatches: Map<String, Hatch>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub crafts: Map<String, Craft>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub spots: Map<String, Spot>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub floors: Map<String, Floor>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub quests: Map<String, Quest>,
    /// The fewest layers the packs ask of a world; zero when none asks.
    #[serde(skip_serializing_if = "is_zero")]
    pub layers: u32,
}
fn is_zero(n: &u32) -> bool {
    *n == 0
}
fn token(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"_-".contains(&c))
}
impl Registry {
    /// How large the world of a scenario is under these packs. The height is never
    /// fixed by one file: it is the scenario's or what the packs ask, whichever is more.
    pub fn world(&self, [w, h, n]: Size) -> Size {
        [w, h, n.max(self.layers)]
    }
    pub fn load(packs: Vec<Pack>) -> Result<Self> {
        let mut pending = Map::new();
        for p in packs {
            if p.api != 1 || !token(&p.id) || p.version.is_empty() || pending.contains_key(&p.id) {
                return Err(format!("invalid api/version or duplicate pack {}", p.id));
            }
            pending.insert(p.id.clone(), p);
        }
        for p in pending.values() {
            for (k, v) in &p.requires {
                if pending.get(k).map(|p| &p.version) != Some(v) {
                    return Err(format!("{} requires {k}@{v}", p.id));
                }
            }
        }
        let mut reg = Self::default();
        let mut ids = Set::new();
        while !pending.is_empty() {
            let key = pending
                .iter()
                .find(|(_, p)| p.requires.keys().all(|k| !pending.contains_key(k)))
                .map(|(k, _)| k.clone())
                .ok_or_else(|| format!("dependency cycle {:?}", pending.keys()))?;
            let p = pending.remove(&key).unwrap();
            reg.layers = reg.layers.max(p.layers);
            let allowed = |id: &str| {
                id.split_once(':')
                    .is_some_and(|(ns, _)| ns == key || p.requires.contains_key(ns))
            };
            let mut check = |id: &str| -> Result<()> {
                if !id.strip_prefix(&format!("{key}:")).is_some_and(token)
                    || !ids.insert(id.to_owned())
                {
                    return Err(format!("{key}: invalid or duplicate id {id}"));
                }
                Ok(())
            };
            for r in p.resources {
                check(&r.id)?;
                if !matches!(r.unit.as_str(), "item" | "ml")
                    || r.name.trim().is_empty()
                    || !art(&r.icon)
                    || !rgb(r.tint)
                    || r.stack.is_some_and(|n| n == 0 || r.unit != "item")
                {
                    return Err(format!("{} unit/name", r.id));
                }
                if r.layer.as_deref().is_some_and(|l| {
                    r.unit != "item" || !matches!(l, "material" | "part" | "component" | "machine")
                }) {
                    return Err(format!("{} layer", r.id));
                }
                if r.tool.as_ref().is_some_and(|t| {
                    r.unit != "item"
                        || r.stack.is_some()
                        || t.uses == 0
                        || t.speed == 0
                        || t.level == 0
                        || !t.works.iter().all(|c| token(c))
                }) {
                    return Err(format!("{} tool", r.id));
                }
                reg.resources.insert(r.id.clone(), r);
            }
            for k in p.tools {
                check(&k.id)?;
                if k.name.trim().is_empty()
                    || !art(&Some(k.icon.clone()))
                    || k.uses == 0
                    || k.speed == 0
                    || !k.works.iter().all(|c| token(c))
                {
                    return Err(format!("{} tool", k.id));
                }
                reg.tools.insert(k.id.clone(), k);
            }
            // Materials are named after what they are, so they may share an id with it.
            for m in p.materials {
                if !m.id.strip_prefix(&format!("{key}:")).is_some_and(token)
                    || reg.materials.contains_key(&m.id)
                    || m.name.trim().is_empty()
                    || m.level == 0
                    || m.speed == 0
                    || m.uses == 0
                    || m.grain > 100
                    || ![m.dark, m.tint, m.light].iter().all(|&c| rgb(Some(c)))
                {
                    return Err(format!("{} material", m.id));
                }
                for id in &m.tools {
                    let k = reg
                        .tools
                        .get(id)
                        .filter(|_| allowed(id))
                        .ok_or_else(|| format!("{} material {id}", m.id))?;
                    let share = |n: u32, percent: u32| {
                        (n as u64 * percent as u64 / 100).clamp(1, u32::MAX as u64) as u32
                    };
                    let r = Resource {
                        id: format!("{}_{}", m.id, id.split_once(':').unwrap().1),
                        name: format!("{}{}", m.name, k.name),
                        unit: "item".into(),
                        icon: Some(k.icon.clone()),
                        tint: Some(m.tint),
                        stack: None,
                        tool: Some(Tool {
                            works: k.works.clone(),
                            uses: share(m.uses, k.uses),
                            speed: share(m.speed, k.speed),
                            level: m.level,
                            kind: Some(id.clone()),
                            material: Some(m.id.clone()),
                        }),
                        layer: None,
                    };
                    check(&r.id)?;
                    reg.resources.insert(r.id.clone(), r);
                }
                reg.materials.insert(m.id.clone(), m);
            }
            for f in p.floors {
                check(&f.id)?;
                if f.name.trim().is_empty()
                    || f.name.chars().count() > 40
                    || !art(&Some(f.look.clone()))
                    || !rgb(f.tint)
                {
                    return Err(format!("{} floor", f.id));
                }
                reg.floors.insert(f.id.clone(), f);
            }
            // A build cost is paid in whole items, never in fluids.
            let priced = |cost: &Amounts, reg: &Self| {
                cost.iter().all(|(id, &n)| {
                    n > 0 && allowed(id) && reg.resources.get(id).is_some_and(|r| r.unit == "item")
                })
            };
            // Quests are checked last, since they name machines, but gates may name them.
            let quests = p.quests;
            for q in &quests {
                check(&q.id)?;
            }
            let named: Set<String> = quests.iter().map(|q| q.id.clone()).collect();
            let gates = |ids: &Vec<String>, reg: &Self| {
                ids.iter().all(|id| {
                    allowed(id)
                        && (reg.resources.get(id).is_some_and(|r| r.unit == "item")
                            || reg.tools.contains_key(id)
                            || named.contains(id)
                            || reg.quests.contains_key(id))
                })
            };
            for h in p.hatches {
                check(&h.id)?;
                if !gates(&h.unlock, &reg) {
                    return Err(format!("{} unlock", h.id));
                }
                if !priced(&h.cost, &reg) {
                    return Err(format!("{} cost", h.id));
                }
                if h.name.trim().is_empty()
                    || h.rate == 0
                    || unit_for(&h.carries).is_none()
                    || !matches!(h.mode.as_str(), "in" | "out")
                {
                    return Err(format!("{} invalid hatch", h.id));
                }
                reg.hatches.insert(h.id.clone(), h);
            }
            for mut m in p.machines {
                check(&m.id)?;
                if m.size.iter().any(|d| !(1..=4).contains(d)) {
                    return Err(format!("{} size", m.id));
                }
                if !priced(&m.cost, &reg) {
                    return Err(format!("{} cost", m.id));
                }
                if !gates(&m.unlock, &reg) {
                    return Err(format!("{} unlock", m.id));
                }
                if m.class.as_ref().is_some_and(|c| !token(c)) {
                    return Err(format!("{} class", m.id));
                }
                if m.floor
                    .as_ref()
                    .is_some_and(|id| !allowed(id) || !reg.floors.contains_key(id))
                {
                    return Err(format!("{} floor", m.id));
                }
                let visual = match (&m.model, &m.parts) {
                    (Some(t), None) => {
                        matches!(
                            t.as_str(),
                            "miner"
                                | "crusher"
                                | "washer"
                                | "press"
                                | "kiln"
                                | "assembler"
                                | "crate"
                                | "pump"
                                | "tank"
                                | "purifier"
                                | "generator"
                                | "transformer"
                                | "station"
                                | "battery"
                                | "pipe"
                        ) && rgb(m.tint)
                    }
                    (None, Some(parts)) => {
                        (1..=32).contains(&parts.len())
                            && parts.iter().all(|part| part.valid(m.size))
                    }
                    _ => false,
                };
                if !visual || m.name.trim().is_empty() || m.name.chars().count() > 40 {
                    return Err(format!("{} model/name", m.id));
                }
                for (id, &cap) in &m.slots {
                    if cap == 0 || !allowed(id) || !reg.resources.contains_key(id) {
                        return Err(format!("{} slots.{id}", m.id));
                    }
                }

                let mut faces = Set::new();
                if let Some(sockets) = &m.sockets {
                    if m.ports.is_some() || m.pipe.is_some() {
                        return Err(format!("{} sockets conflict", m.id));
                    }
                    for s in sockets {
                        let valid_id = |id: &String| allowed(id) && reg.hatches.contains_key(id);
                        if !exterior(m.size, s.cell, direction(&s.face))
                            || !faces.insert((s.cell, &s.face))
                            || !s.accepts.iter().flatten().all(valid_id)
                            || s.hatch
                                .as_ref()
                                .is_some_and(|id| !valid_id(id) || !s.allows(id))
                        {
                            return Err(format!("{} invalid socket {}", m.id, s.face));
                        }
                        if let Some(r) = &s.resource {
                            let matches = |h: &Hatch| {
                                unit_for(&h.carries) == Some(reg.resources[r].unit.as_str())
                            };
                            if !m.slots.contains_key(r)
                                || !reg.hatches.values().any(|h| s.allows(&h.id) && matches(h))
                                || s.hatch
                                    .as_ref()
                                    .is_some_and(|id| !matches(&reg.hatches[id]))
                                || s.accepts
                                    .iter()
                                    .flatten()
                                    .any(|id| !matches(&reg.hatches[id]))
                            {
                                return Err(format!("{} socket resource", m.id));
                            }
                        }
                    }
                } else {
                    // Legacy registry JSON always includes ports, even if omitted by the pack.
                    m.ports.get_or_insert_default();
                }
                for port in m.ports.iter().flatten() {
                    if !exterior(m.size, port.cell, direction(&port.face))
                        || !faces.insert((port.cell, &port.face))
                        || !port.resource.as_ref().map_or_else(
                            || m.slots.keys().any(|id| reg.resources[id].unit != "ml"),
                            |id| m.slots.contains_key(id),
                        )
                        || port.rate == 0
                        || !matches!(port.mode.as_str(), "in" | "out" | "both")
                    {
                        return Err(format!("{} invalid port {}", m.id, port.face));
                    }
                }
                if let Some(pipe) = &m.pipe {
                    if !m.slots.is_empty()
                        || m.size != single()
                        || m.ports.as_ref().is_some_and(|p| !p.is_empty())
                        || pipe.rate == 0
                        || unit_for(&pipe.carries).is_none()
                    {
                        return Err(format!("{} invalid pipe", m.id));
                    }
                }
                reg.machines.insert(m.id.clone(), m);
            }
            for r in p.recipes {
                check(&r.id)?;
                let m = reg
                    .machines
                    .get(&r.machine)
                    .filter(|_| allowed(&r.machine))
                    .ok_or_else(|| format!("{} machine {}", r.id, r.machine))?;
                if r.duration_ticks == 0 || r.outputs.is_empty() {
                    return Err(format!("{} duration_ticks/outputs", r.id));
                }
                for (id, &amount) in r.inputs.iter().chain(&r.outputs) {
                    if !allowed(id)
                        || amount == 0
                        || amount > m.slots.get(id).copied().unwrap_or(0)
                        || r.inputs.contains_key(id) && r.outputs.contains_key(id)
                    {
                        return Err(format!("{} invalid amount or slot {id}", r.id));
                    }
                }
                reg.recipes.insert(r.id.clone(), r);
            }
            for c in p.crafts {
                check(&c.id)?;
                if !gates(&c.unlock, &reg) {
                    return Err(format!("{} unlock", c.id));
                }
                let tool = |id: &String| {
                    let of = |r: &Resource| r.kind() == Some(id);
                    allowed(id)
                        && (reg.tools.contains_key(id) || reg.resources.get(id).is_some_and(of))
                        && !c.inputs.keys().any(|i| of(&reg.resources[i]))
                };
                if c.time == 0
                    || c.outputs.is_empty()
                    || !priced(&c.inputs, &reg)
                    || !priced(&c.outputs, &reg)
                    || c.inputs.keys().any(|id| c.outputs.contains_key(id))
                    || !c.tools.iter().all(tool)
                    || c.tools.iter().collect::<Set<_>>().len() != c.tools.len()
                    || c.station
                        .as_ref()
                        .is_some_and(|id| !allowed(id) || !reg.machines.contains_key(id))
                {
                    return Err(format!("{} craft", c.id));
                }
                if c.tools.is_empty()
                    && c.outputs
                        .keys()
                        .any(|id| reg.resources[id].layer.as_deref() == Some("part"))
                {
                    return Err(format!("{} tools", c.id));
                }
                reg.crafts.insert(c.id.clone(), c);
            }
            for s in p.spots {
                check(&s.id)?;
                if s.name.trim().is_empty()
                    || s.time == 0
                    || s.level == 0
                    || s.name.chars().count() > 40
                    || !token(&s.class)
                    || s.yields.is_empty()
                    || !priced(&s.yields, &reg)
                    || !rgb(s.tint)
                    || if s.rock {
                        !s.parts.is_empty() || s.size != [1; 3]
                    } else {
                        s.parts.is_empty() || s.tint.is_some()
                    }
                    || s.parts.len() > 32
                    || s.size[..2].iter().any(|d| !(1..=4).contains(d))
                    || !(1..=8).contains(&s.size[2])
                    || !s.parts.iter().all(|part| part.valid(s.size))
                {
                    return Err(format!("{} spot", s.id));
                }
                reg.spots.insert(s.id.clone(), s);
            }
            // A quest may only follow quests listed before it, so the tree has no loops.
            for q in quests {
                let before = |id: &String| allowed(id) && reg.quests.contains_key(id);
                // Any tool of a kind will do to have, but a delivery names the item.
                let held = |(id, &n): (&String, &u32)| {
                    n > 0
                        && allowed(id)
                        && (reg.resources.get(id).is_some_and(|r| r.unit == "item")
                            || !q.deliver && reg.tools.contains_key(id))
                };
                let built = |(id, &n): (&String, &u32)| {
                    n > 0 && allowed(id) && reg.machines.contains_key(id)
                };
                if q.name.trim().is_empty()
                    || q.name.chars().count() > 40
                    || q.text.chars().count() > 200
                    || !q.after.iter().all(before)
                    || !q.have.iter().all(held)
                    || !q.build.iter().all(built)
                    || q.have.is_empty() && q.build.is_empty()
                    || q.deliver && (q.have.is_empty() || !q.build.is_empty())
                {
                    return Err(format!("{} quest", q.id));
                }
                reg.quests.insert(q.id.clone(), q);
            }
        }
        if reg.machines.len() > u16::MAX as usize {
            return Err("too many machines".into());
        }
        if reg.floors.len() > u8::MAX as usize {
            return Err("too many floors".into());
        }
        Ok(reg)
    }
}
