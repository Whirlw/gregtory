mod simulation;
pub use simulation::live;
pub const FACES: [&str; 6] = ["east", "south", "west", "north", "up", "down"];
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Port {
    face: String,
    resource: String,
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
    machines: Vec<Machine>,
    recipes: Vec<Recipe>,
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
}
/// Atlas names are short lowercase identifiers; the client decides whether one exists.
fn art(name: &Option<String>) -> bool {
    name.as_ref().is_none_or(|s| {
        (1..=32).contains(&s.len())
            && s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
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
    #[serde(default)]
    ports: Vec<Port>,
    #[serde(default)]
    pipe: Option<Pipe>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tint: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parts: Option<Vec<Part>>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Part {
    shape: String,
    center: [f64; 3],
    size: [f64; 3],
    color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    texture: Option<String>,
}
impl Part {
    fn valid(&self) -> bool {
        (self.shape == "box" || self.shape == "drum" && self.size[0] == self.size[1])
            && art(&self.texture)
            && self.color.len() == 7
            && self.color.starts_with('#')
            && self.color[1..].bytes().all(|b| b.is_ascii_hexdigit())
            && (0..3).all(|i| {
                self.size[i] > 0.
                    && (self.center[i] - if i == 2 { 0.5 } else { 0. }).abs() + self.size[i] / 2.
                        <= 0.500001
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
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Scenario {
    pub monitor: Option<String>,
    pub size: [u32; 3],
    /// Cell, machine id, link mask (pipes only).
    pub fixtures: Vec<(u32, String, u8)>,
    pub nodes: Vec<Node>,
    pub links: Vec<Link>,
    pub cases: Vec<Case>,
}
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Node {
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
    pub machines: Map<String, Machine>,
    pub recipes: Map<String, Recipe>,
}
fn token(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"_-".contains(&c))
}
impl Registry {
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
                {
                    return Err(format!("{} unit/name", r.id));
                }
                reg.resources.insert(r.id.clone(), r);
            }
            for m in p.machines {
                check(&m.id)?;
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
                        (1..=32).contains(&parts.len()) && parts.iter().all(Part::valid)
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
                for port in &m.ports {
                    if !FACES.contains(&port.face.as_str())
                        || !faces.insert(&port.face)
                        || !m.slots.contains_key(&port.resource)
                        || port.rate == 0
                        || !matches!(port.mode.as_str(), "in" | "out" | "both")
                    {
                        return Err(format!("{} invalid port {}", m.id, port.face));
                    }
                }
                if let Some(pipe) = &m.pipe {
                    if !m.slots.is_empty()
                        || !m.ports.is_empty()
                        || pipe.rate == 0
                        || !matches!(pipe.carries.as_str(), "fluid" | "item")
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
        }
        if reg.machines.len() > u16::MAX as usize {
            return Err("too many machines".into());
        }
        Ok(reg)
    }
}
