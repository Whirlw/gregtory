use super::{hash, Carrier, Res};
use crate::{
    factory::{Pack, Registry, CLASS, FACES, STACK},
    Size,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map as Object, Value};
use std::{
    collections::{BTreeMap as Map, BTreeSet as Set},
    sync::Arc,
};

// Every number below is an index into one of these tables. They are in order of id, so a
// number never depends on the order packs were loaded in, but another set of packs numbers
// things differently: records name content by id.
pub type Kind = u16;

// The packs of a world as its rules use them: ids resolved to numbers, slots, ports and
// recipes bound to each other.
pub struct Content {
    pub packs: Vec<PackId>,
    pub(super) definitions: Map<String, Value>,
    pub(super) resources: Vec<Resource>,
    pub(super) machines: Vec<Machine>,
    pub(super) recipes: Vec<Recipe>,
    pub(super) hatches: Vec<Hatch>,
    pub(super) crafts: Vec<Craft>,
    pub(super) spots: Vec<Spot>,
    pub(super) quests: Vec<Quest>,
    floors: Vec<Floor>,
    // The class of every hatch, which is that of a machine that names none.
    pub(super) mounting: u16,
    // Everything a player can have seen: items, and kinds of tool.
    pub(super) names: Vec<String>,
}
// A pack as a world remembers it. The hash covers what the pack's definitions mean to the
// rules and leaves out how they look, so a new name or colour does not close old worlds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackId {
    pub hash: String,
    pub id: String,
    pub version: String,
}
// Number of an id among `Content::names`.
pub(super) type Name = u16;
// Something that has to have happened before a thing shows up.
pub(super) enum Gate {
    Seen(Name),
    Done(u16),
}
// Items and amounts, by resource id.
pub(super) type Amounts = Vec<(Res, u32)>;
// What building something takes, and what it takes to be shown at all.
pub(super) struct Price {
    pub cost: Amounts,
    // It shows up once any of these has been seen and every gate is open.
    pub materials: Vec<Name>,
    pub gates: Vec<Gate>,
}
pub(super) struct Tool {
    // Classes of what it takes apart or gathers from.
    pub works: Vec<u16>,
    pub uses: u32,
    pub speed: u32,
    pub level: u32,
    // What crafts and quests ask for: one written out in full is a kind of its own.
    pub kind: Name,
}
pub(super) struct Craft {
    pub id: String,
    pub time: u32,
    // `cost` is what it uses up for one, and the tools count as materials too.
    pub price: Price,
    pub outputs: Amounts,
    pub station: Option<Kind>,
    pub tools: Vec<Name>,
}
pub(super) struct Spot {
    pub id: String,
    pub class: u16,
    pub level: u32,
    pub time: u32,
    pub yields: Amounts,
    pub hand: bool,
    pub size: Size,
    pub rock: bool,
}
pub(super) enum Have {
    Item(Res),
    // Any tool of the kind.
    Kind(Name),
}
pub(super) struct Quest {
    pub id: String,
    pub after: Vec<u16>,
    pub have: Vec<(Have, u32)>,
    pub build: Vec<(Kind, u32)>,
    pub deliver: bool,
}
pub(super) struct Resource {
    pub id: String,
    pub fluid: bool,
    // None of a fluid, which is never held.
    pub name: Option<Name>,
    pub tool: Option<Tool>,
    // How many one slot of the factory stock holds.
    pub stack: u64,
}
pub(super) struct Machine {
    pub id: String,
    pub size: Size,
    pub pipe: Option<(Carrier, u32)>,
    // By resource id.
    pub slots: Vec<(Res, u32)>,
    // The same slots the way `flow::moved` asks for them.
    pub goods: Vec<(Res, bool)>,
    pub ports: Vec<Port>,
    // None on a machine whose ports are configured freely.
    pub sockets: Option<Vec<Socket>>,
    pub floor: Option<u16>,
    // What it can run, by recipe id, and what those take in and give out.
    pub recipes: Vec<u16>,
    pub takes: Option<Set<Res>>,
    pub gives: Option<Set<Res>>,
    pub price: Price,
    // Decides the tool that takes it apart.
    pub class: u16,
}
pub(super) struct Port {
    pub cell: Size,
    pub face: u8,
    pub slot: Option<u16>,
    pub mode: u8,
    pub rate: u32,
}
pub(super) struct Socket {
    pub cell: Size,
    pub face: u8,
    pub accepts: Option<Vec<u16>>,
    // Built in, and neither taken off nor swapped.
    pub hatch: Option<u16>,
    pub slot: Option<u16>,
}
pub(super) struct Hatch {
    pub id: String,
    pub fluid: bool,
    pub mode: u8,
    pub rate: u32,
    pub price: Price,
}
pub(super) struct Recipe {
    pub id: String,
    // Slot of the machine and amount, in slot order.
    pub inputs: Vec<(u16, u32)>,
    pub outputs: Vec<(u16, u32)>,
    pub duration: u32,
    pub power: u32,
}
struct Floor {
    id: String,
    solid: bool,
}

impl Content {
    // `packs` are parsed pack files, in any order.
    pub fn load(packs: Vec<Value>) -> Result<Arc<Self>, String> {
        let mut versions = Map::new();
        let mut parsed: Vec<Pack> = vec![];
        for p in packs {
            let version = p["version"].as_str().unwrap_or_default().to_owned();
            let pack: Pack = serde_json::from_value(p).map_err(|e| e.to_string())?;
            versions.insert(pack.id.clone(), version);
            parsed.push(pack);
        }
        let registry = json!(Registry::load(parsed)?);
        let mut definitions = Map::new();
        let packs = versions
            .into_iter()
            .map(|(id, version)| {
                let rules = rules(&registry, &id);
                for (section, all) in rules.as_object().unwrap() {
                    for (key, value) in all.as_object().unwrap() {
                        definitions.insert(format!("{section}/{key}"), value.clone());
                    }
                }
                let hash = hash(canonical(&rules).as_bytes());
                PackId { hash, id, version }
            })
            .collect();
        let source: source::Registry =
            serde_json::from_value(registry).map_err(|e| e.to_string())?;
        let mut c = Self::bind(packs, source);
        c.definitions = definitions;
        Ok(Arc::new(c))
    }
    // The registry has been checked by now: every id it names exists.
    fn bind(packs: Vec<PackId>, source: source::Registry) -> Self {
        let items = source.resources.iter().filter(|(_, r)| r.unit != "ml");
        let names = items.map(|(id, _)| id).chain(source.tools.keys());
        let names: Vec<String> = names.cloned().collect::<Set<_>>().into_iter().collect();
        let name = |id: &str| find(&names, id, |n| n).map(|n| n as Name);
        let tools = source.resources.values().filter_map(|r| r.tool.as_ref());
        let classes: Set<&str> = tools
            .flat_map(|t| &t.works)
            .chain(source.machines.values().filter_map(|m| m.class.as_ref()))
            .chain(source.spots.values().map(|s| &s.class))
            .map(String::as_str)
            .chain([CLASS])
            .collect();
        let class = |id: &str| classes.iter().position(|&c| c == id).unwrap() as u16;
        let resources: Vec<Resource> = source
            .resources
            .iter()
            .map(|(id, r)| Resource {
                id: id.clone(),
                fluid: r.unit == "ml",
                name: if r.unit == "ml" { None } else { name(id) },
                stack: if r.tool.is_some() {
                    1
                } else {
                    r.stack.unwrap_or(STACK) as u64
                },
                tool: r.tool.as_ref().map(|t| Tool {
                    works: t.works.iter().map(|c| class(c)).collect(),
                    uses: t.uses,
                    speed: t.speed,
                    level: t.level,
                    kind: name(t.kind.as_ref().unwrap_or(id)).unwrap(),
                }),
            })
            .collect();
        let quest = |id: &str| source.quests.keys().position(|k| k == id);
        let amounts = |a: &source::Amounts| -> Amounts {
            let res = |id: &str| find(&resources, id, |r| &r.id).unwrap() as Res;
            a.iter().map(|(id, &n)| (res(id), n)).collect()
        };
        let price = |cost: &source::Amounts, tools: &[String], unlock: &[String]| Price {
            cost: amounts(cost),
            materials: cost
                .keys()
                .chain(tools)
                .map(|id| name(id).unwrap())
                .collect(),
            gates: unlock
                .iter()
                .map(|id| match name(id) {
                    Some(n) => Gate::Seen(n),
                    None => Gate::Done(quest(id).unwrap() as u16),
                })
                .collect(),
        };
        let kind = |id: &String| source.machines.keys().position(|k| k == id).unwrap() as Kind;
        let crafts = source
            .crafts
            .iter()
            .map(|(id, c)| Craft {
                id: id.clone(),
                time: c.time,
                price: price(&c.inputs, &c.tools, &c.unlock),
                outputs: amounts(&c.outputs),
                station: c.station.as_ref().map(kind),
                tools: c.tools.iter().map(|id| name(id).unwrap()).collect(),
            })
            .collect();
        let spots = source
            .spots
            .iter()
            .map(|(id, s)| Spot {
                id: id.clone(),
                class: class(&s.class),
                level: s.level,
                time: s.time,
                yields: amounts(&s.yields),
                hand: s.hand,
                size: s.size,
                rock: s.rock,
            })
            .collect();
        let have = |(id, &n): (&String, &u32)| {
            let what = if source.tools.contains_key(id) {
                Have::Kind(name(id).unwrap())
            } else {
                Have::Item(find(&resources, id, |r| &r.id).unwrap() as Res)
            };
            (what, n)
        };
        let quests = source
            .quests
            .iter()
            .map(|(id, q)| Quest {
                id: id.clone(),
                after: q.after.iter().map(|id| quest(id).unwrap() as u16).collect(),
                have: q.have.iter().map(have).collect(),
                build: q.build.iter().map(|(id, &n)| (kind(id), n)).collect(),
                deliver: q.deliver,
            })
            .collect();
        let floors: Vec<Floor> = source
            .floors
            .iter()
            .map(|(id, f)| Floor {
                id: id.clone(),
                solid: f.solid,
            })
            .collect();
        let hatches: Vec<Hatch> = source
            .hatches
            .iter()
            .map(|(id, h)| Hatch {
                id: id.clone(),
                price: price(&h.cost, &[], &h.unlock),
                fluid: h.carries == "fluid",
                mode: mode(&h.mode),
                rate: h.rate,
            })
            .collect();
        let res = |id: &str| find(&resources, id, |r| &r.id).unwrap();
        let hatch = |id: &String| find(&hatches, id, |h| &h.id).unwrap() as u16;
        let slots: Map<String, Vec<(Res, u32)>> = source
            .machines
            .iter()
            .map(|(id, m)| {
                let slots = m.slots.iter().map(|(r, &cap)| (res(r) as Res, cap));
                (id.clone(), slots.collect())
            })
            .collect();
        let slot = |machine: &str, r: &str| {
            let r = res(r) as Res;
            slots[machine].binary_search_by_key(&r, |s| s.0).unwrap() as u16
        };
        let mut run: Map<String, Vec<u16>> = Map::new();
        let mut recipes = vec![];
        for (id, r) in &source.recipes {
            let bind =
                |a: &Map<String, u32>| a.iter().map(|(k, &n)| (slot(&r.machine, k), n)).collect();
            recipes.push(Recipe {
                id: id.clone(),
                inputs: bind(&r.inputs),
                outputs: bind(&r.outputs),
                duration: r.duration_ticks,
                power: r.energy_per_tick,
            });
            run.entry(r.machine.clone())
                .or_default()
                .push(recipes.len() as u16 - 1);
        }
        let machines = source
            .machines
            .iter()
            .map(|(id, m)| {
                let list = run.remove(id).unwrap_or_default();
                let moved = |of: fn(&Recipe) -> &Vec<(u16, u32)>| {
                    (!list.is_empty()).then(|| {
                        let all = list.iter().flat_map(|&r| of(&recipes[r as usize]));
                        all.map(|&(k, _)| slots[id][k as usize].0).collect()
                    })
                };
                let place = |r: &Option<String>| r.as_ref().map(|r| slot(id, r));
                Machine {
                    size: m.size,
                    pipe: m.pipe.as_ref().map(|p| {
                        let carrier = if p.carries == "fluid" {
                            Carrier::Fluid
                        } else {
                            Carrier::Item
                        };
                        (carrier, p.rate)
                    }),
                    goods: slots[id]
                        .iter()
                        .map(|&(r, _)| (r, resources[r as usize].fluid))
                        .collect(),
                    ports: m
                        .ports
                        .iter()
                        .flatten()
                        .map(|p| Port {
                            cell: p.cell,
                            face: side(&p.face),
                            slot: place(&p.resource),
                            mode: mode(&p.mode),
                            rate: p.rate,
                        })
                        .collect(),
                    sockets: m.sockets.as_ref().map(|list| {
                        list.iter()
                            .map(|s| Socket {
                                cell: s.cell,
                                face: side(&s.face),
                                accepts: s
                                    .accepts
                                    .as_ref()
                                    .map(|ids| ids.iter().map(hatch).collect()),
                                hatch: s.hatch.as_ref().map(hatch),
                                slot: place(&s.resource),
                            })
                            .collect()
                    }),
                    floor: m
                        .floor
                        .as_ref()
                        .map(|f| find(&floors, f, |f| &f.id).unwrap() as u16),
                    takes: moved(|r| &r.inputs),
                    gives: moved(|r| &r.outputs),
                    recipes: list,
                    slots: slots[id].clone(),
                    price: price(&m.cost, &[], &m.unlock),
                    class: class(m.class.as_deref().unwrap_or(CLASS)),
                    id: id.clone(),
                }
            })
            .collect();
        Self {
            packs,
            definitions: Map::new(),
            machines,
            recipes,
            hatches,
            crafts,
            spots,
            quests,
            floors,
            mounting: class(CLASS),
            resources,
            names,
        }
    }
    pub(super) fn machine(&self, id: &str) -> Option<Kind> {
        find(&self.machines, id, |m| &m.id).map(|k| k as Kind)
    }
    pub(super) fn resource(&self, id: &str) -> Option<Res> {
        find(&self.resources, id, |r| &r.id).map(|k| k as Res)
    }
    pub(super) fn recipe(&self, id: &str) -> Option<u16> {
        find(&self.recipes, id, |r| &r.id).map(|k| k as u16)
    }
    pub(super) fn hatch(&self, id: &str) -> Option<u16> {
        find(&self.hatches, id, |h| &h.id).map(|k| k as u16)
    }
    pub(super) fn craft(&self, id: &str) -> Option<u16> {
        find(&self.crafts, id, |c| &c.id).map(|k| k as u16)
    }
    pub(super) fn quest(&self, id: &str) -> Option<u16> {
        find(&self.quests, id, |q| &q.id).map(|k| k as u16)
    }
    pub(super) fn name(&self, id: &str) -> Option<Name> {
        find(&self.names, id, |n| n).map(|k| k as Name)
    }
    // The number a `Terrain` calls a kind of natural thing by, and the cells one keeps
    // free: its size, from its origin east, south and up.
    pub fn spot(&self, id: &str) -> Option<u16> {
        find(&self.spots, id, |s| &s.id).map(|k| k as u16)
    }
    pub fn spot_size(&self, spot: u16) -> Size {
        self.spots[spot as usize].size
    }
    pub(super) fn rock(&self, spot: u16) -> bool {
        self.spots[spot as usize].rock
    }
    // The number a `Terrain` calls a floor by.
    pub fn floor(&self, id: &str) -> Option<u16> {
        find(&self.floors, id, |f| &f.id).map(|k| k as u16)
    }
    pub(super) fn floors(&self) -> u16 {
        self.floors.len() as u16
    }
    pub(super) fn floor_id(&self, floor: u16) -> &str {
        &self.floors[floor as usize].id
    }
    pub(super) fn solid(&self, floor: u16) -> bool {
        self.floors[floor as usize].solid
    }
}
fn find<T>(table: &[T], id: &str, key: impl Fn(&T) -> &String) -> Option<usize> {
    table.binary_search_by(|t| key(t).as_str().cmp(id)).ok()
}
fn side(face: &str) -> u8 {
    FACES.iter().position(|&f| f == face).unwrap() as u8
}
fn mode(s: &str) -> u8 {
    match s {
        "in" => 1,
        "out" => 2,
        _ => 3,
    }
}

// What a definition says about looks and words only.
const LOOKS: [&str; 11] = [
    "name", "text", "icon", "tint", "type", "parts", "look", "dark", "light", "grain", "layer",
];
// Everything one pack defines, without its looks.
fn rules(registry: &Value, pack: &str) -> Value {
    let mut sections = Object::new();
    for (section, all) in registry.as_object().unwrap() {
        // The least height the packs ask for is written into the world by itself.
        let Some(all) = all.as_object() else { continue };
        let own: Object<String, Value> = all
            .iter()
            .filter(|(id, _)| id.split_once(':').is_some_and(|(ns, _)| ns == pack))
            .map(|(id, def)| {
                let mut def = def.clone();
                if let Some(def) = def.as_object_mut() {
                    def.retain(|k, _| !LOOKS.contains(&k.as_str()))
                }
                (id.clone(), def)
            })
            .collect();
        if !own.is_empty() {
            sections.insert(section.clone(), own.into());
        }
    }
    sections.into()
}
// The one way a value is written: no spaces, fields in byte order of their names.
// `serde_json` keeps objects sorted unless it is built to preserve their order, which
// would change every hash, so the order is settled here.
pub(super) fn canonical(v: &Value) -> String {
    match v {
        Value::Array(list) => {
            let list: Vec<_> = list.iter().map(canonical).collect();
            format!("[{}]", list.join(","))
        }
        Value::Object(map) => {
            let map: Map<_, _> = map.iter().collect();
            let map: Vec<_> = map
                .into_iter()
                .map(|(k, v)| format!("{}:{}", json!(k), canonical(v)))
                .collect();
            format!("{{{}}}", map.join(","))
        }
        v => v.to_string(),
    }
}

// The parts of a loaded registry the rules need, in the form it serializes to, where every
// id is resolved and every default filled in.
mod source {
    use super::*;
    pub type Amounts = Map<String, u32>;
    #[derive(Deserialize)]
    pub struct Registry {
        pub resources: Map<String, Resource>,
        #[serde(default)]
        pub tools: Map<String, Value>,
        pub machines: Map<String, Machine>,
        pub recipes: Map<String, Recipe>,
        #[serde(default)]
        pub hatches: Map<String, Hatch>,
        #[serde(default)]
        pub crafts: Map<String, Craft>,
        #[serde(default)]
        pub spots: Map<String, Spot>,
        #[serde(default)]
        pub floors: Map<String, Floor>,
        #[serde(default)]
        pub quests: Map<String, Quest>,
    }
    #[derive(Deserialize)]
    pub struct Resource {
        pub unit: String,
        pub stack: Option<u32>,
        pub tool: Option<Tool>,
    }
    fn one() -> u32 {
        1
    }
    #[derive(Deserialize)]
    pub struct Tool {
        pub works: Vec<String>,
        pub uses: u32,
        #[serde(default = "one")]
        pub speed: u32,
        #[serde(default = "one")]
        pub level: u32,
        pub kind: Option<String>,
    }
    #[derive(Deserialize)]
    pub struct Craft {
        pub time: u32,
        pub inputs: Amounts,
        pub outputs: Amounts,
        pub station: Option<String>,
        #[serde(default)]
        pub tools: Vec<String>,
        #[serde(default)]
        pub unlock: Vec<String>,
    }
    #[derive(Deserialize)]
    pub struct Spot {
        pub class: String,
        #[serde(default = "one")]
        pub level: u32,
        pub time: u32,
        pub yields: Amounts,
        #[serde(default)]
        pub hand: bool,
        #[serde(default = "single")]
        pub size: Size,
        #[serde(default)]
        pub rock: bool,
    }
    #[derive(Deserialize)]
    pub struct Quest {
        #[serde(default)]
        pub after: Vec<String>,
        #[serde(default)]
        pub have: Amounts,
        #[serde(default)]
        pub build: Amounts,
        #[serde(default)]
        pub deliver: bool,
    }
    #[derive(Deserialize)]
    pub struct Machine {
        pub slots: Amounts,
        #[serde(default = "single")]
        pub size: Size,
        pub ports: Option<Vec<Port>>,
        pub sockets: Option<Vec<Socket>>,
        pub pipe: Option<Pipe>,
        pub floor: Option<String>,
        pub class: Option<String>,
        #[serde(default)]
        pub cost: Amounts,
        #[serde(default)]
        pub unlock: Vec<String>,
    }
    fn single() -> Size {
        [1; 3]
    }
    #[derive(Deserialize)]
    pub struct Port {
        #[serde(default)]
        pub cell: Size,
        pub face: String,
        pub resource: Option<String>,
        pub mode: String,
        pub rate: u32,
    }
    #[derive(Deserialize)]
    pub struct Socket {
        #[serde(default)]
        pub cell: Size,
        pub face: String,
        pub accepts: Option<Vec<String>>,
        pub hatch: Option<String>,
        pub resource: Option<String>,
    }
    #[derive(Deserialize)]
    pub struct Pipe {
        pub carries: String,
        pub rate: u32,
    }
    #[derive(Deserialize)]
    pub struct Recipe {
        pub machine: String,
        pub duration_ticks: u32,
        pub energy_per_tick: u32,
        pub inputs: Amounts,
        pub outputs: Amounts,
    }
    #[derive(Deserialize)]
    pub struct Hatch {
        pub carries: String,
        pub mode: String,
        pub rate: u32,
        #[serde(default)]
        pub cost: Amounts,
        #[serde(default)]
        pub unlock: Vec<String>,
    }
    #[derive(Deserialize)]
    pub struct Floor {
        #[serde(default = "solid")]
        pub solid: bool,
    }
    fn solid() -> bool {
        true
    }
}
