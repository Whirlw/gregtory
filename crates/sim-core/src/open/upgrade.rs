// A release carries the old rules as well as the instructions to reach the next release.
// Only the installed archive is trusted. A save never supplies definitions or instructions.
use super::{content::Amounts, *};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap as Map, BTreeSet as Set},
    sync::Arc,
};

pub const RELEASES: &str = include_str!("releases.json");
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Release {
    pub packs: Vec<Value>,
    // section/id -> replacement, same id for a rebuild, null for removal.
    pub changes: Map<String, Option<String>>,
    // Old machine -> its selected recipe -> new machine.
    #[serde(default)]
    pub split: Map<String, Map<String, String>>,
}
impl Release {
    // Check adjacent releases before shipping, even for things no sample has built.
    // At load time only references actually used in the world are checked.
    pub fn undeclared(&self, old: &Content, new: &Content) -> Vec<String> {
        old.definitions
            .iter()
            .filter_map(|(key, was)| {
                let (section, id) = key.split_once('/')?;
                if self.changes.contains_key(key)
                    || section == "machines" && self.split.contains_key(id)
                {
                    return None;
                }
                let missing = new.definitions.get(key).is_none_or(|now| match section {
                    "machines" => changed(was, now),
                    "hatches" => was["mode"] != now["mode"] || was["carries"] != now["carries"],
                    _ => false,
                });
                missing.then(|| key.clone())
            })
            .collect()
    }
}
#[derive(Debug, Default, Serialize)]
pub struct Report {
    pub steps: usize,
    pub changes: Set<String>,
    pub lost: Map<String, String>,
    pub batches: u64,
    pub orders: u64,
    pub gathering: bool,
    pub rebuilt: u64,
    pub removed: u64,
    pub worn: u64,
}
impl Report {
    fn lose(&mut self, id: &str, n: u128) {
        if n != 0 {
            let total = self.lost.entry(id.into()).or_insert_with(|| "0".into());
            *total = (total.parse::<u128>().unwrap() + n).to_string();
        }
    }
}
#[derive(Debug)]
pub enum UpgradeError {
    Damage(Damage),
    Unknown,
    Blocked(Map<String, u64>),
}
impl From<Damage> for UpgradeError {
    fn from(d: Damage) -> Self {
        Self::Damage(d)
    }
}
type Result<T> = std::result::Result<T, UpgradeError>;
fn blocked(id: &str) -> UpgradeError {
    UpgradeError::Blocked(Map::from([(id.into(), 1)]))
}
impl Sim {
    // The caller supplies the same terrain factory as for an ordinary load. Numeric
    // terrain ids can change at every step, including when just one item is added.
    pub fn upgrade(
        target: Arc<Content>,
        scenario: &str,
        slots: u64,
        records: &[(&str, &[u8])],
        releases: &[Release],
        terrain: impl Fn(&Content) -> std::result::Result<Box<dyn Terrain>, &'static str>,
    ) -> Result<(Self, Report)> {
        let world = records
            .iter()
            .find(|(k, _)| *k == "world")
            .ok_or(UpgradeError::Unknown)?;
        let header: Value = serde_json::from_slice(world.1).map_err(|_| UpgradeError::Unknown)?;
        let source = &header["packs"];
        let mut chain = vec![];
        let mut start = None;
        for (i, r) in releases.iter().enumerate() {
            let c = Content::load(r.packs.clone()).map_err(|_| UpgradeError::Unknown)?;
            if &json!(c.packs) == source {
                start = Some(i)
            }
            let last = c.packs == target.packs;
            chain.push(c);
            if last {
                break;
            }
        }
        let start = start.ok_or(UpgradeError::Unknown)?;
        if chain.last().is_none_or(|c| c.packs != target.packs) {
            chain.push(target)
        }
        let ground = |c: &Content| {
            terrain(c).map_err(|why| {
                UpgradeError::Damage(Damage {
                    key: "world".into(),
                    why,
                    missing: vec![],
                })
            })
        };
        let mut sim = Self::load(
            chain[start].clone(),
            scenario,
            slots,
            &*ground(&chain[start])?,
            records.iter().copied(),
        )?;
        let mut report = Report::default();
        for i in start..chain.len() - 1 {
            let next = chain[i + 1].clone();
            let land = ground(&next)?;
            let step = Step::new(&sim.state, &next, &releases[i]);
            step.check()?;
            let state = step.convert(slots, &mut report)?;
            let written = state.records();
            drop(state);
            drop(sim);
            sim = Self::load(
                next,
                scenario,
                slots,
                &*land,
                written.into_iter().map(|(k, v)| (k.to_string(), v)),
            )
            .map_err(|d| blocked(&format!("{} ({})", d.key, d.why)))?;
            report.steps += 1;
        }
        Ok((sim, report))
    }
}

struct Step<'a> {
    old: &'a State,
    new: &'a Arc<Content>,
    rule: &'a Release,
    changed: Set<Kind>,
}
// Fields which decide whether the old physical configuration can be used as-is.
// Capacities and rates are handled separately.
fn shape(def: &Value) -> Value {
    let mut ports = def["ports"].clone();
    if let Some(list) = ports.as_array_mut() {
        for p in list {
            p.as_object_mut().unwrap().remove("rate");
        }
    }
    json!([
        def["size"],
        def["floor"],
        def["pipe"]["carries"],
        ports,
        def["sockets"]
    ])
}
fn changed(old: &Value, new: &Value) -> bool {
    shape(old) != shape(new)
        || old["slots"]
            .as_object()
            .into_iter()
            .flat_map(|m| m.keys())
            .any(|k| new["slots"].get(k).is_none())
}
impl<'a> Step<'a> {
    fn new(old: &'a State, new: &'a Arc<Content>, rule: &'a Release) -> Self {
        let changed = old
            .content
            .machines
            .iter()
            .enumerate()
            .filter_map(|(i, m)| {
                let key = format!("machines/{}", m.id);
                let next = new.definitions.get(&key)?;
                changed(&old.content.definitions[&key], next).then_some(i as Kind)
            })
            .collect();
        Self {
            old,
            new,
            rule,
            changed,
        }
    }
}
impl Step<'_> {
    fn dest<'a>(&'a self, section: &str, id: &'a str) -> Option<&'a str> {
        match self.rule.changes.get(&format!("{section}/{id}")) {
            Some(v) => v.as_deref(),
            None => Some(id),
        }
    }
    fn machine<'a>(&'a self, m: &Machine, id: &'a str) -> Option<&'a str> {
        let recipe = m
            .recipe
            .map(|r| self.old.content.recipes[r as usize].id.as_str())
            .unwrap_or("");
        self.rule
            .split
            .get(id)
            .and_then(|s| s.get(recipe))
            .map(String::as_str)
            .or_else(|| self.dest("machines", id))
    }
    fn rebuild(&self, kind: Kind, to: &str) -> bool {
        let id = &self.old.content.machines[kind as usize].id;
        if id == to {
            return self.changed.contains(&kind);
        }
        changed(
            &self.old.content.definitions[&format!("machines/{id}")],
            &self.new.definitions[&format!("machines/{to}")],
        )
    }
    fn resource(&self, r: Res) -> Option<Res> {
        self.new
            .resource(self.dest("resources", &self.old.content.resources[r as usize].id)?)
    }
    fn check(&self) -> Result<()> {
        let c = &self.old.content;
        let mut bad = Map::new();
        let mut need = |key: String| *bad.entry(key).or_insert(0) += 1;
        let mut used = Map::<String, u64>::new();
        let mut mark =
            |section: &str, id: &str| *used.entry(format!("{section}/{id}")).or_default() += 1;
        let p = self.old.player();
        for &n in &p.seen {
            let id = &c.names[n as usize];
            mark(
                if c.resource(id).is_some() {
                    "resources"
                } else {
                    "tools"
                },
                id,
            );
        }
        for &r in p.stock.iter().flatten().map(|(r, _)| r) {
            mark("resources", &c.resources[r as usize].id)
        }
        for &q in &p.quests {
            mark("quests", &c.quests[q as usize].id)
        }
        for o in &p.queue {
            let craft = &c.crafts[o.craft as usize];
            mark("crafts", &craft.id);
            for &(r, _) in &craft.price.cost {
                mark("resources", &c.resources[r as usize].id)
            }
        }
        if let Some(g) = &p.picking {
            mark("spots", &c.spots[g.spot as usize].id);
            if let Some(r) = g.tool {
                mark("resources", &c.resources[r as usize].id)
            }
        }
        let cost = |key, price: &Amounts, mark: &mut dyn FnMut(&str, &str)| {
            if self.old.world().mode != Mode::Sandbox {
                for &(r, _) in self.old.refund(key, price) {
                    mark("resources", &c.resources[r as usize].id)
                }
            }
        };
        for m in self.old.machines().values() {
            let d = &c.machines[m.kind as usize];
            cost((m.anchor, 6), &d.price.cost, &mut mark);
            for (face, h) in m.mounted(c) {
                cost(face, &c.hatches[h as usize].price.cost, &mut mark)
            }
            let key = format!("machines/{}", d.id);
            if let Some(to) = self.machine(m, &d.id) {
                let declared = self.rule.changes.contains_key(&key) || to != d.id;
                if self
                    .new
                    .machine(to)
                    .is_none_or(|k| self.new.machines[k as usize].pipe.is_some())
                    || !declared && self.rebuild(m.kind, to)
                {
                    need(key)
                }
            }
            if let Some(r) = m.recipe {
                mark("recipes", &c.recipes[r as usize].id)
            }
            for &(r, _) in &d.slots {
                mark("resources", &c.resources[r as usize].id)
            }
            for h in m.mounts.values().filter_map(|s| s.hatch) {
                mark("hatches", &c.hatches[h as usize].id)
            }
        }
        for page in self.old.space().pages() {
            for (i, t) in self.old.space().tubes(page) {
                let d = &c.machines[t.kind as usize];
                mark("machines", &d.id);
                cost((page.cell(i).unwrap(), 6), &d.price.cost, &mut mark)
            }
        }
        for b in self.old.land().blocks() {
            let change = self.old.land().change(b).unwrap();
            for &(_, _, _, k) in change.features.keys() {
                mark("spots", &c.spots[k as usize].id)
            }
            for &f in change.floors.values() {
                mark("floors", c.floor_id(f))
            }
        }
        for (key, n) in used {
            let (section, id) = key.split_once('/').unwrap();
            let Some(to) = self.dest(section, id) else {
                continue;
            };
            let dest = format!("{section}/{to}");
            let Some(old) = c.definitions.get(&key) else {
                *bad.entry(key).or_default() += n;
                continue;
            };
            let invalid = self
                .new
                .definitions
                .get(&dest)
                .is_none_or(|new| match section {
                    "machines" => {
                        self.new
                            .machine(to)
                            .is_none_or(|k| self.new.machines[k as usize].pipe.is_none())
                            || !self.rule.changes.contains_key(&key) && changed(old, new)
                    }
                    "hatches" => {
                        !self.rule.changes.contains_key(&key)
                            && (old["mode"] != new["mode"] || old["carries"] != new["carries"])
                    }
                    "resources" => {
                        old["unit"] != new["unit"]
                            || old["tool"].is_object() != new["tool"].is_object()
                    }
                    _ => false,
                });
            if invalid {
                *bad.entry(key).or_default() += n;
            }
        }
        if !bad.is_empty() {
            return Err(UpgradeError::Blocked(bad));
        }
        Ok(())
    }

    // Orders are prepaid only in part. Give back the paid portion once, never
    // the ingredients future orders were meant to provide.
    fn player(&self, slots: u64, report: &mut Report) -> Result<Player> {
        let c = &self.old.content;
        let was = self.old.player();
        let mut p = Player {
            stock: was.stock.as_ref().map(|_| Map::new()),
            ..Player::default()
        };
        for &n in &was.seen {
            let id = &c.names[n as usize];
            if let Some(r) = c.resource(id).and_then(|r| self.resource(r)) {
                let def = &self.new.resources[r as usize];
                p.seen.extend(def.name);
                p.seen.extend(def.tool.as_ref().map(|t| t.kind));
            }
        }
        for &q in &was.quests {
            if let Some(id) = self.dest("quests", &c.quests[q as usize].id) {
                p.quests
                    .insert(self.new.quest(id).ok_or_else(|| blocked(id))?);
            }
        }
        report.gathering |= was.picking.is_some();
        let mut stock = Map::<Res, u128>::new();
        for (&r, &n) in was.stock.iter().flatten() {
            stock.insert(r, n.into());
        }
        for o in &was.queue {
            report.orders += 1;
            let craft = &c.crafts[o.craft as usize];
            for &(r, n) in &craft.price.cost {
                *stock.entry(r).or_default() +=
                    n as u128 * o.count as u128 - o.owed.get(&r).copied().unwrap_or(0) as u128;
            }
        }
        // Stable order, existing items and refunds together. Never manufacture durability.
        for (r, n) in stock {
            let id = &c.resources[r as usize].id;
            let Some(k) = self.resource(r) else {
                report.lose(id, n);
                continue;
            };
            let kept = n
                .min(p.room(self.new, slots, k))
                .min((u64::MAX - p.held(k)) as u128);
            report.lose(id, n - kept);
            if kept == 0 {
                continue;
            }
            *p.stock
                .as_mut()
                .ok_or_else(|| blocked(id))?
                .entry(k)
                .or_default() += kept as u64;
            if let Some(tool) = &self.new.resources[k as usize].tool {
                let uses = was.tools.get(&r).ok_or_else(|| blocked(id))?;
                if kept > uses.len() as u128 {
                    return Err(blocked(id));
                }
                let list = p.tools.entry(k).or_default();
                for &n in uses.iter().take(kept as usize) {
                    report.worn += (n > tool.uses) as u64;
                    list.push(n.min(tool.uses))
                }
                list.sort_unstable();
            }
        }
        Ok(p)
    }
    // Refunds can fall, but never rise with the price, even after several upgrades.
    fn price(
        &self,
        state: &mut State,
        key: (Pos, u8),
        was: &Amounts,
        now: &Amounts,
        report: &mut Report,
    ) {
        if state.world().mode == Mode::Sandbox {
            return;
        }
        let mut keep = Map::new();
        for &(r, n) in self.old.refund(key, was) {
            let mut left = n;
            if let Some(k) = self.resource(r) {
                if let Some(&(_, max)) = now.iter().find(|s| s.0 == k) {
                    let paid = keep.entry(k).or_insert(0);
                    let add = n.min(max - *paid);
                    *paid += add;
                    left -= add;
                }
            }
            report.lose(&self.old.content.resources[r as usize].id, left.into());
        }
        let keep: Amounts = keep.into_iter().collect();
        if keep != *now {
            state.paid.insert(key, keep);
        }
    }
    fn convert(&self, slots: u64, report: &mut Report) -> Result<State> {
        let c = &self.old.content;
        let new = self.new;
        for (k, v) in &c.definitions {
            if new.definitions.get(k) != Some(v) {
                report.changes.insert(k.clone());
            }
        }
        report.changes.extend(
            new.definitions
                .keys()
                .filter(|k| !c.definitions.contains_key(*k))
                .cloned(),
        );
        let mut state = State::new(
            new.clone(),
            self.old.world().clone(),
            self.player(slots, report)?,
        );
        for b in self.old.land().blocks() {
            let change = self.old.land().change(b).unwrap();
            let pos = |x: u8, y: u8, z| Pos::new(b.x * BLOCK + x as i32, b.y * BLOCK + y as i32, z);
            for (&(z, y, x, k), &left) in &change.features {
                let id = &c.spots[k as usize].id;
                let kind = self
                    .dest("spots", id)
                    .and_then(|id| new.spot(id))
                    .ok_or_else(|| blocked(id))?;
                state.set_feature(pos(x, y, z), kind, Some(left));
            }
            for (&(z, y, x), &f) in &change.floors {
                let id = c.floor_id(f);
                let floor = self
                    .dest("floors", id)
                    .and_then(|id| new.floor(id))
                    .ok_or_else(|| blocked(id))?;
                state.set_floor(pos(x, y, z), Some(floor));
            }
        }
        let none = vec![];
        for (&id, m) in self.old.machines() {
            let d = &c.machines[m.kind as usize];
            let target = self.machine(m, &d.id).and_then(|id| new.machine(id));
            let def = target.map(|k| &new.machines[k as usize]);
            self.price(
                &mut state,
                (m.anchor, 6),
                &d.price.cost,
                def.map_or(&none, |d| &d.price.cost),
                report,
            );
            let mut next = None;
            let mut reset = false;
            if let Some(kind) = target {
                let dest = &new.machines[kind as usize];
                let cells = footprint(m.anchor, dest.size, m.rot, state.world().height)
                    .ok_or_else(|| blocked(&d.id))?;
                if cells
                    .iter()
                    .any(|&p| state.space().owner(p) != Owner::Nobody)
                {
                    return Err(blocked(&d.id));
                }
                reset = self.rebuild(m.kind, &dest.id)
                    || m.mounts.values().filter_map(|s| s.hatch).any(|h| {
                        self.rule
                            .changes
                            .contains_key(&format!("hatches/{}", c.hatches[h as usize].id))
                    });
                let mut n = Machine::new(new, kind, m.anchor, m.rot);
                n.stopped = m.stopped;
                if let Some(r) = m.recipe {
                    let old = &c.recipes[r as usize].id;
                    if let Some(name) = self.dest("recipes", old) {
                        let k = new
                            .recipe(name)
                            .filter(|k| dest.recipes.contains(k))
                            .ok_or_else(|| blocked(old))?;
                        n.recipe = Some(k);
                    }
                }
                if reset {
                    report.rebuilt += 1;
                }
                next = Some(n);
            } else {
                report.removed += 1;
            }
            for (face, h) in m.mounted(c) {
                let old = &c.hatches[h as usize];
                let hatch = self.dest("hatches", &old.id).and_then(|id| new.hatch(id));
                let mut price = &none;
                if let (Some(n), Some(k)) = (&mut next, hatch) {
                    if n.allows(new, face, k) {
                        n.mounts.get_mut(&face).unwrap().hatch = Some(k);
                        price = &new.hatches[k as usize].price.cost;
                    } else if !reset {
                        return Err(blocked(&old.id));
                    }
                }
                self.price(&mut state, face, &old.price.cost, price, report);
            }
            if let Some(n) = &mut next {
                if !reset {
                    // Keep user-configured caps. A port still at its factory rate follows the new default.
                    let defaults = Machine::new(c, m.kind, m.anchor, m.rot);
                    let opened = std::mem::take(&mut n.ends);
                    for (&face, e) in &m.ends {
                        let mut end = *e;
                        end.credit = 0;
                        end.served = None;
                        if let Some(slot) = e.slot {
                            let r = self
                                .resource(d.slots[slot as usize].0)
                                .ok_or_else(|| blocked(&d.id))?;
                            end.slot = Some(
                                new.machines[n.kind as usize]
                                    .slots
                                    .binary_search_by_key(&r, |s| s.0)
                                    .map_err(|_| blocked(&d.id))?
                                    as u16,
                            );
                        }
                        if let Some(h) = n.mounts.get(&face).and_then(|s| s.hatch) {
                            let cap = new.hatches[h as usize].rate;
                            let was = m.mounts[&face].hatch.unwrap();
                            end.rate = if e.rate == c.hatches[was as usize].rate {
                                cap
                            } else {
                                e.rate.min(cap)
                            };
                        } else if defaults.ends.get(&face).is_some_and(|p| p.rate == e.rate) {
                            if let Some(p) = opened.get(&face) {
                                end.rate = p.rate
                            }
                        }
                        n.ends.insert(face, end);
                    }
                }
            }
            // A batch paid its old inputs at start. Cancel it before applying new yields,
            // then fill the new slots up to capacity. No new output is booked.
            let inputs = m
                .recipe
                .filter(|_| m.done.is_some())
                .map(|r| &c.recipes[r as usize].inputs);
            report.batches += inputs.is_some() as u64;
            for (i, (&(r, _), s)) in d.slots.iter().zip(&m.slots).enumerate() {
                let refund = inputs
                    .and_then(|a| a.iter().find(|x| x.0 as usize == i))
                    .map_or(0, |x| x.1);
                let mut left = s.stock as u64 + refund as u64;
                if let (Some(n), Some(k)) = (&mut next, self.resource(r)) {
                    let slots = &new.machines[n.kind as usize].slots;
                    if let Ok(j) = slots.binary_search_by_key(&k, |s| s.0) {
                        let slot = &mut n.slots[j];
                        let add = left.min((slots[j].1 - slot.stock) as u64);
                        slot.stock += add as u32;
                        slot.produced = slot.produced.saturating_add(s.produced);
                        left -= add;
                    }
                }
                report.lose(&c.resources[r as usize].id, left.into());
            }
            if let Some(n) = next {
                state.restore(id, n)
            }
        }
        for page in self.old.space().pages() {
            for (i, t) in self.old.space().tubes(page) {
                let at = page.cell(i).unwrap();
                let d = &c.machines[t.kind as usize];
                let to = self.dest("machines", &d.id).and_then(|id| new.machine(id));
                if let Some(kind) = to {
                    if state.space().owner(at) != Owner::Nobody {
                        return Err(blocked(&d.id));
                    }
                    let changed = self.rebuild(t.kind, &new.machines[kind as usize].id);
                    report.rebuilt += changed as u64;
                    state.set_tube(
                        at,
                        Some(Tube {
                            kind,
                            credit: 0,
                            links: if changed { 0 } else { t.links },
                        }),
                    );
                } else {
                    report.removed += 1;
                }
                self.price(
                    &mut state,
                    (at, 6),
                    &d.price.cost,
                    to.map_or(&none, |k| &new.machines[k as usize].price.cost),
                    report,
                );
            }
        }
        state.rewire(&[], |s| ((), s.nodes()));
        Ok(state)
    }
}
