// What somebody who looks at a world is told: blocks of it, what changes in them, summaries
// of whole regions, and what moves. The protocol is docs/architecture/open-world-view.md.
//
// All of it stands beside the world. A viewer reads the state and never changes it, so a
// world runs tick for tick the same with one or without, and no record knows of it.
mod ground;
mod notes;
mod patch;
mod traffic;
mod wire;

use super::{
    flow::linked, player::Picking, Block, Carrier, Id, Machine, Pos, Round, Sim, Terrain, Which,
    BLOCK,
};
use ground::{Soil, Survey, Unloaded};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap as Map, BTreeSet as Set, VecDeque};
use traffic::{Traffic, WINDOW};
use wire::{Kind, Part, Row};

pub use notes::Notes;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Lod {
    Near,
    Far,
}
#[derive(Deserialize)]
struct Watch {
    gen: u32,
    lod: Lod,
    // West, north, east and south, in blocks, the last ones included.
    rect: [i32; 4],
    z: [u32; 2],
}
// Level, x and y of a summary.
type Tile = [i32; 3];
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Command {
    Watch(Watch),
    Fetch {
        gen: u32,
        list: Vec<(i32, i32, u32)>,
    },
    Drop {
        list: Vec<(i32, i32)>,
    },
    Tiles {
        gen: u32,
        list: Vec<(i32, i32, i32, u32)>,
    },
    Loose {
        list: Vec<Tile>,
    },
    Detail {
        which: Value,
    },
    Close,
}
fn which(v: &Value) -> Result<Option<Which>, &'static str> {
    #[derive(Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum Named {
        Id(Id),
        At(Pos),
    }
    let named: Option<Named> = Deserialize::deserialize(v).map_err(|_| "format")?;
    Ok(named.map(|n| match n {
        Named::Id(id) => id.into(),
        Named::At(at) => at.into(),
    }))
}
// Blocks with any cell that has coordinates.
const BLOCKS: std::ops::RangeInclusive<i32> = i32::MIN / BLOCK..=i32::MAX / BLOCK;
// More blocks than this nobody looks at from near.
const WIDEST: i64 = 1 << 12;

// A question that has not been answered.
struct Ask<K> {
    gen: u32,
    req: u32,
    key: K,
}
// A block the client has.
struct Held {
    hold: u32,
    // The last version it was told of, and when, if that was a change.
    rev: u32,
    at: f64,
}
struct Sheet {
    hold: u32,
    worn: bool,
}
// A summary in the making. What changes under it meanwhile makes it worn from the start.
struct Draft {
    ask: Ask<Tile>,
    rev: u32,
    worn: bool,
    survey: Survey,
}
// When something may be said again.
#[derive(Default)]
struct Pace(f64);
impl Pace {
    fn ready(&mut self, now: f64, gap: f64) -> bool {
        let ready = now >= self.0;
        if ready {
            self.0 = now + gap
        }
        ready
    }
}
#[derive(Default)]
struct Paces {
    patch: Pace,
    check: Pace,
    worn: Pace,
    run: Pace,
    player: Pace,
    detail: Pace,
}
// Milliseconds.
const PATCH: f64 = 50.;
const OFTEN: f64 = 200.;
const SECOND: f64 = 1000.;
// For how long a change is named again, in case it got lost.
const RECENT: f64 = 3000.;
// Ticks between two looks at a gathering that goes on.
const PICK: u64 = 10;

// What there is to send.
pub enum Next {
    Packet(Vec<u8>),
    // Something was done that gave nothing yet. There is more to do.
    Worked,
    Nothing,
}

// One client looking at one world.
pub struct Viewer {
    session: u32,
    open: bool,
    greeted: bool,
    // Counts the changes that show.
    rev: u32,
    watch: Option<Watch>,
    held: Map<Block, Held>,
    sheets: Map<Tile, Sheet>,
    fetches: VecDeque<Ask<Block>>,
    surveys: VecDeque<Ask<Tile>>,
    draft: Option<Draft>,
    // Summaries to call worn.
    worn: Set<Tile>,
    // Machines in sight and, as far as the client knows, which of them run. None when it
    // has to be told all of them.
    machines: Vec<Id>,
    running: Option<Set<Id>>,
    traffic: Traffic,
    // Whether the machines and the domains in sight are the ones that are there.
    mapped: bool,
    // The window the last table of traffic came after, and whether there was any in it.
    // None before the first one.
    window: Option<u64>,
    flowing: bool,
    player: Option<Value>,
    picking: Option<Picking>,
    picked: u64,
    harvest: Option<u64>,
    // What the client wants to know all about, in its own words.
    detail: Option<(Value, Which)>,
    told: Option<Value>,
    paces: Paces,
}
impl Viewer {
    // Start looking. One at a time may look at a world: when another one starts, the one
    // before hears of no more changes. The number tells its packets from those of others.
    pub fn new(sim: &mut Sim, session: u32) -> Self {
        sim.state.notes = Notes::default();
        sim.state.notes.on = true;
        Self::blank(session, true)
    }
    fn blank(session: u32, open: bool) -> Self {
        Self {
            session,
            open,
            greeted: false,
            rev: 1,
            watch: None,
            held: Map::new(),
            sheets: Map::new(),
            fetches: VecDeque::new(),
            surveys: VecDeque::new(),
            draft: None,
            worn: Set::new(),
            machines: vec![],
            running: None,
            traffic: Traffic::default(),
            mapped: false,
            window: None,
            flowing: false,
            player: None,
            picking: None,
            picked: 0,
            harvest: None,
            detail: None,
            told: None,
            paces: Paces::default(),
        }
    }
    // A list of commands as JSON. Either all of them can be read or none is carried out.
    pub fn call(&mut self, sim: &mut Sim, commands: &[u8]) -> Result<(), &'static str> {
        let list: Vec<Command> = serde_json::from_slice(commands).map_err(|_| "format")?;
        for c in &list {
            if let Command::Detail { which: w } = c {
                which(w)?;
            }
        }
        for c in list {
            if self.open {
                self.carry_out(sim, c)
            }
        }
        Ok(())
    }
    fn gen(&self) -> u32 {
        self.watch.as_ref().map_or(0, |w| w.gen)
    }
    fn near(&self) -> bool {
        self.watch.as_ref().is_some_and(|w| w.lod == Lod::Near)
    }
    fn carry_out(&mut self, sim: &mut Sim, command: Command) {
        match command {
            Command::Watch(w) => {
                if w.gen < self.gen() {
                    return;
                }
                self.fetches.retain(|a| a.gen >= w.gen);
                self.surveys.retain(|a| a.gen >= w.gen);
                self.draft.take_if(|d| d.ask.gen < w.gen);
                let [x0, y0, x1, y1] = w.rect;
                let side = |a: i32, b: i32| (b as i64 - a as i64 + 1).clamp(0, WIDEST + 1);
                if w.lod == Lod::Near && side(x0, x1) * side(y0, y1) <= WIDEST {
                    let blocks = (y0..=y1).flat_map(|y| (x0..=x1).map(move |x| Block { x, y }));
                    self.traffic.watch(blocks, sim.tick())
                } else {
                    self.traffic.clear()
                }
                self.mapped = false;
                self.running = None;
                self.window = None;
                self.paces.run = Pace::default();
                self.watch = Some(w)
            }
            Command::Fetch { gen, list } => {
                for (x, y, req) in list {
                    let key = Block { x, y };
                    self.fetches.retain(|a| a.key != key);
                    if gen >= self.gen() && BLOCKS.contains(&x) && BLOCKS.contains(&y) {
                        self.fetches.push_back(Ask { gen, req, key })
                    }
                }
            }
            Command::Drop { list } => {
                for (x, y) in list {
                    let key = Block { x, y };
                    self.fetches.retain(|a| a.key != key);
                    self.held.remove(&key);
                }
            }
            Command::Tiles { gen, list } => {
                for (level, x, y, req) in list {
                    let key = [level, x, y];
                    self.forget(key);
                    if gen >= self.gen() && (0..=2).contains(&level) {
                        self.surveys.push_back(Ask { gen, req, key })
                    }
                }
            }
            Command::Loose { list } => {
                for key in list {
                    self.forget(key);
                    self.sheets.remove(&key);
                    self.worn.remove(&key);
                }
            }
            Command::Detail { which: w } => {
                self.detail = which(&w).unwrap().map(|at| (w, at));
                self.told = None;
                self.paces.detail = Pace::default()
            }
            Command::Close => {
                *self = Self::blank(self.session, false);
                sim.state.notes = Notes::default()
            }
        }
    }
    fn forget(&mut self, key: Tile) {
        self.surveys.retain(|a| a.key != key);
        self.draft.take_if(|d| d.ask.key == key);
    }
    // To be told of every tick, right after it and before anything else is done to the
    // world: what moves can only be seen while it does.
    pub fn stepped(&mut self, sim: &Sim, rounds: &[(Id, Round)]) {
        if self.near() && !rounds.is_empty() {
            self.map(sim);
            self.traffic.count(sim, rounds)
        }
    }
    // Find out what is in sight, if that may have changed.
    fn map(&mut self, sim: &Sim) {
        if self.mapped && sim.state.notes.is_empty() {
            return;
        }
        self.mapped = true;
        let state = &sim.state;
        let [low, high] = self.watch.as_ref().unwrap().z;
        let mut machines = Set::new();
        let mut pipes = vec![];
        for b in self.traffic.blocks() {
            let (ids, tubes) = state.space().standing(b);
            machines.extend(ids);
            pipes.extend(tubes.into_iter().map(|t| t.0))
        }
        machines.retain(|id| {
            let m = &state.machines()[id];
            let tall = state.content.machines[m.kind as usize].size[2];
            m.anchor.z <= high && m.anchor.z + tall > low
        });
        self.machines = machines.into_iter().collect();
        self.traffic.join(sim, pipes.into_iter())
    }
    fn part(&self, kind: Kind, bytes: Vec<u8>) -> Part {
        Part {
            kind,
            gen: self.gen(),
            req: 0,
            bytes,
        }
    }
    fn say(&self, v: Value) -> Part {
        self.part(Kind::Json, serde_json::to_vec(&v).unwrap())
    }
    // The next thing to send, or a piece of the work on one. `now` is in milliseconds, of
    // any clock that does not go back. A call takes a bounded time, so whoever asks goes on
    // until there is nothing left or it has something better to do. Asked again later there
    // may be something even if nobody did anything: some of it waits for its turn.
    pub fn next<T: Terrain + ?Sized>(&mut self, sim: &mut Sim, land: &T, now: f64) -> Next {
        if !self.open {
            return Next::Nothing;
        }
        let mut parts = vec![];
        if !self.greeted {
            self.greeted = true;
            parts.push(self.hello(sim))
        } else {
            if !sim.state.notes.is_empty() && self.paces.patch.ready(now, PATCH) {
                self.mapped = false;
                let notes = sim.state.notes.take();
                self.patch(sim, land, now, notes, &mut parts)
            }
            if self.watch.is_some() {
                self.news(sim, now, &mut parts)
            }
        }
        if parts.is_empty() {
            if let Some(ask) = self.fetches.pop_front() {
                parts.push(self.answer(sim, land, ask))
            } else if self.draft.is_some() || !self.surveys.is_empty() {
                match self.survey(sim, land) {
                    Some(part) => parts.push(part),
                    None => return Next::Worked,
                }
            } else {
                return Next::Nothing;
            }
        }
        Next::Packet(wire::packet(self.session, parts))
    }
    fn hello(&self, sim: &Sim) -> Part {
        let c = &sim.state.content;
        self.say(json!({
            "type":"hello","layers":sim.state.world().height,
            "machines":c.machines.iter().map(|d| &d.id).collect::<Vec<_>>(),
            "hatches":c.hatches.iter().map(|d| &d.id).collect::<Vec<_>>(),
            "resources":c.resources.iter().map(|d| &d.id).collect::<Vec<_>>(),
            "spots":c.spots.iter().map(|d| &d.id).collect::<Vec<_>>(),
            "floors":(0..c.floors()).map(|k| c.floor_id(k)).collect::<Vec<_>>()
        }))
    }
    fn answer<T: Terrain + ?Sized>(&mut self, sim: &Sim, land: &T, ask: Ask<Block>) -> Part {
        let Ask { gen, req, key } = ask;
        let Ok((bytes, rows)) = block(sim, land, key, self.rev) else {
            let part = self.say(json!({"type":"wait","list":[[key.x,key.y,req]]}));
            return Part { gen, ..part };
        };
        self.told_of(&rows);
        let held = Held {
            hold: req,
            rev: self.rev,
            at: f64::NEG_INFINITY,
        };
        self.held.insert(key, held);
        Part {
            kind: Kind::Block,
            gen,
            req,
            bytes,
        }
    }
    // A machine that is shown anew comes with whether it runs.
    fn told_of(&mut self, rows: &[Row]) {
        let Some(running) = &mut self.running else {
            return;
        };
        for r in rows {
            if self.machines.binary_search(&r.id).is_ok() {
                match r.flags & 1 != 0 {
                    true => running.insert(r.id),
                    false => running.remove(&r.id),
                };
            }
        }
    }
    // Work on the summaries asked for. One whose ground is not loaded is given up: there
    // is no telling the client to wait for it, and it asks again when none comes.
    fn survey<T: Terrain + ?Sized>(&mut self, sim: &Sim, land: &T) -> Option<Part> {
        if self.draft.is_none() {
            let ask = self.surveys.pop_front()?;
            self.draft = Some(Draft {
                survey: Survey::new(ask.key),
                rev: self.rev,
                worn: false,
                ask,
            })
        }
        match self.draft.as_mut().unwrap().survey.step(sim, land) {
            Ok(false) => None,
            Err(Unloaded) => {
                self.draft = None;
                None
            }
            Ok(true) => {
                let Draft {
                    ask: Ask { gen, req, key },
                    rev,
                    worn,
                    survey,
                } = self.draft.take().unwrap();
                match worn {
                    true => self.worn.insert(key),
                    false => self.worn.remove(&key),
                };
                self.sheets.insert(key, Sheet { hold: req, worn });
                Some(Part {
                    kind: Kind::Tile,
                    gen,
                    req,
                    bytes: wire::tile(key, rev, survey.samples),
                })
            }
        }
    }
    // Everything that is said by the clock, as far as it is due and there is any.
    fn news(&mut self, sim: &Sim, now: f64, parts: &mut Vec<Part>) {
        if self.paces.check.ready(now, SECOND) {
            let recent = self.held.iter().filter(|(_, h)| now - h.at < RECENT);
            let list = recent.map(|(b, h)| json!([b.x, b.y, h.hold, h.rev]));
            let list: Vec<Value> = list.collect();
            if !list.is_empty() {
                parts.push(self.say(json!({"type":"check","list":list})))
            }
        }
        if !self.worn.is_empty() && self.paces.worn.ready(now, SECOND) {
            let worn = std::mem::take(&mut self.worn);
            let name = |key: &Tile| json!([key[0], key[1], key[2], self.sheets[key].hold]);
            let list: Vec<Value> = worn.iter().map(name).collect();
            parts.push(self.say(json!({"type":"worn","list":list})))
        }
        if self.near() {
            if self.paces.run.ready(now, OFTEN) {
                parts.extend(self.run(sim))
            }
            parts.extend(self.flows(sim))
        }
        if self.paces.player.ready(now, OFTEN) {
            let value = sim.player();
            // Without what `gather` tells and how far the first order is.
            let mut gist = value.clone();
            gist["gathering"] = Value::Null;
            gist["harvest"] = Value::Null;
            if let Some(first) = gist["queue"].get_mut(0) {
                first["left"] = Value::Null
            }
            if self.player.as_ref() != Some(&gist) {
                self.player = Some(gist);
                parts.push(self.say(json!({"type":"player","value":value})))
            }
        }
        parts.extend(self.gather(sim));
        if self.detail.is_some() && self.paces.detail.ready(now, OFTEN) {
            let (name, at) = self.detail.as_ref().unwrap();
            let value = sim.inspect(*at);
            if self.told.as_ref() != Some(&value) {
                parts.push(self.say(json!({"type":"detail","which":name,"value":value})));
                self.told = Some(value)
            }
        }
    }
    fn run(&mut self, sim: &Sim) -> Option<Part> {
        self.map(sim);
        let machines = sim.state.machines();
        let all = self.machines.iter().copied();
        let new: Set<Id> = all.filter(|id| busy(sim, &machines[id])).collect();
        let old = self.running.replace(new.clone());
        let Some(old) = old else {
            return Some(self.say(json!({"type":"run","all":true,"on":new,"off":[]})));
        };
        let on: Vec<_> = new.difference(&old).collect();
        let off: Vec<_> = old.difference(&new).collect();
        let none = on.is_empty() && off.is_empty();
        (!none).then(|| self.say(json!({"type":"run","all":false,"on":on,"off":off})))
    }
    // A table at the end of every window. A world at rest has no ticks for one to end in,
    // and nothing moves in it.
    fn flows(&mut self, sim: &Sim) -> Option<Part> {
        let window = sim.tick() / WINDOW;
        let rest = (self.flowing || self.window.is_none()) && sim.pending().is_none();
        if !rest && self.window == Some(window) {
            return None;
        }
        if rest {
            self.traffic.still()
        }
        let Watch { rect, z, .. } = self.watch.as_ref().unwrap();
        let [x0, y0, x1, y1] = rect.map(|v| v as i64 * BLOCK as i64);
        let center = [x0 + x1, y0 + y1].map(|v| (v + BLOCK as i64) / 2);
        let (list, cut) = self.traffic.table(sim, *z, center);
        // An empty table after an empty one tells nothing.
        let same = list.is_empty() && !self.flowing && self.window.is_some();
        self.window = Some(window);
        self.flowing = !list.is_empty();
        (!same).then(|| self.part(Kind::Flows, wire::flows(&list, cut)))
    }
    fn gather(&mut self, sim: &Sim) -> Option<Part> {
        let now = sim.state.player().picking.as_ref();
        let harvest = sim.harvest().map(|h| h.tick);
        let known = |p: &Picking| (p.spot, p.origin, p.tool);
        let left = |p: &Picking| p.left;
        let old = self.picking.as_ref();
        let same = now.map(known) == old.map(known)
            // More left than before: it was begun again.
            && now.map(left) <= old.map(left)
            && harvest == self.harvest;
        if same && (now.is_none() || sim.tick() < self.picked + PICK) {
            return None;
        }
        self.picking = now.cloned();
        self.picked = sim.tick();
        self.harvest = harvest;
        let mut p = sim.player();
        let (value, harvest) = (p["gathering"].take(), p["harvest"].take());
        Some(self.say(json!({"type":"gather","value":value,"harvest":harvest})))
    }
}

// In a batch, or about to start one: a machine that runs back to back never drops out
// between two of them.
fn busy(sim: &Sim, m: &Machine) -> bool {
    m.done.is_some() || m.works(&sim.state.content)
}
// Whether it shows which of its sides are connected.
fn lone(sim: &Sim, m: &Machine) -> bool {
    let def = &sim.state.content.machines[m.kind as usize];
    def.size == [1; 3] && def.sockets.is_none()
}
fn row(sim: &Sim, id: Id) -> Row {
    let m = &sim.state.machines()[&id];
    let def = &sim.state.content.machines[m.kind as usize];
    let place = |&(at, face): &(Pos, u8)| {
        let a = m.anchor;
        let [x, y] = [at.x as i64 - a.x as i64, at.y as i64 - a.y as i64];
        [x as u8, y as u8, (at.z - a.z) as u8, face]
    };
    let resource = |key: &(Pos, u8)| {
        let slot = m.ends.get(key).and_then(|e| e.slot);
        slot.map_or(0, |k| def.slots[k as usize].0 as u16 + 1)
    };
    let mut mask = 0;
    let mut faces = vec![];
    if lone(sim, m) {
        for d in (0..6).filter(|&d| linked(&sim.state, m.anchor, d).is_some()) {
            let key = (m.anchor, d);
            mask |= 1 << d;
            faces.push((place(&key), [0, resource(&key)]))
        }
    }
    for (key, mount) in &m.mounts {
        if let Some(h) = mount.hatch {
            faces.push((place(key), [h + 1, resource(key)]))
        }
    }
    // As many as the count has room for.
    faces.truncate(u8::MAX as usize);
    Row {
        id,
        at: m.anchor,
        kind: m.kind,
        rot: m.rot,
        mask,
        flags: busy(sim, m) as u8 | (m.stopped as u8) << 1,
        faces,
    }
}
// A block as it stands, whole.
fn block<T: Terrain + ?Sized>(
    sim: &Sim,
    land: &T,
    b: Block,
    rev: u32,
) -> Result<(Vec<u8>, Vec<Row>), Unloaded> {
    let soil = Soil::of(sim, land, b)?;
    let (ids, pipes) = sim.state.space().standing(b);
    let rows: Vec<Row> = ids.into_iter().map(|id| row(sim, id)).collect();
    Ok((wire::block(b, rev, &soil, &rows, &pipes), rows))
}

#[cfg(test)]
mod tests {
    use super::super::{Bare, Content, Generator, Mode, Setup};
    use super::*;

    // Nothing changes a floor yet. When something does, every block that has the cell in
    // the rim of its floors has to be fetched again.
    #[test]
    fn a_floor_that_changes() {
        let pack = include_str!("../../../../../public/mods/base.json");
        let content = Content::load(vec![serde_json::from_str(pack).unwrap()]).unwrap();
        let water = content.floor("base:floor_water").unwrap();
        let setup = Setup {
            id: "w".into(),
            scenario: "s".into(),
            mode: Mode::Sandbox,
            height: 2,
            slots: 9,
            stock: None,
            generator: Generator::new("bare", 1, 0, json!({})).unwrap(),
        };
        let mut sim = Sim::new(content, setup).unwrap();
        let mut view = Viewer::new(&mut sim, 1);
        let list: Vec<Value> = (0..9).map(|i| json!([i % 3 - 1, i / 3 - 1, i])).collect();
        let fetch = json!([{"op":"fetch","gen":0,"list":list}]).to_string();
        view.call(&mut sim, fetch.as_bytes()).unwrap();
        while !matches!(view.next(&mut sim, &Bare, 0.), Next::Nothing) {}
        sim.state.set_floor(Pos::new(2, 31, 0), Some(water));
        let Next::Packet(bytes) = view.next(&mut sim, &Bare, 100.) else {
            panic!("nothing to tell")
        };
        let text = String::from_utf8_lossy(&bytes[32..]).into_owned();
        let v: Value = serde_json::from_str(text.trim_end_matches('\0')).unwrap();
        let want = json!([[-1, 0, 3], [0, 0, 4], [-1, 1, 6], [0, 1, 7]]);
        assert_eq!(v, json!({"type":"stale","list":want}));
    }
}
