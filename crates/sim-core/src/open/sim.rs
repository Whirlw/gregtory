use super::{
    content::Price, footprint, grounded, land::Now, player::Bill, record, Ack, Block, Boundary,
    Chunk, Config, Content, Damage, Generator, Head, Id, Identity, Key, Kind, Machine, Mode, Node,
    Owner, Player, Pos, Res, Round, State, Status, Terrain, Tube, World,
};

use std::{
    collections::{BTreeMap as Map, BTreeSet as Set, VecDeque},
    sync::Arc,
};

// What a new world starts as.
#[derive(Clone)]
pub struct Setup {
    // The id of the world itself, which storage hands out.
    pub id: String,
    pub scenario: String,
    pub mode: Mode,
    // Layers, from the bottom up.
    pub height: u32,
    // How many slots the factory stock has, and what it holds. Only a sandbox can do
    // without one.
    pub slots: u64,
    pub stock: Option<Map<String, u64>>,
    pub generator: Generator,
}
// One change of a batch. Without an id it takes away what stands at `at`, which has to be
// the anchor of a machine. With the id of the pipe that is already there it changes only
// its links.
#[derive(Clone, Debug, Default)]
pub struct Edit {
    pub at: Pos,
    pub id: Option<String>,
    pub rot: u8,
    pub links: u8,
}
// A machine, by its id or by any cell it covers.
#[derive(Clone, Copy, Debug)]
pub enum Which {
    Id(Id),
    At(Pos),
}
impl From<Id> for Which {
    fn from(id: Id) -> Self {
        Self::Id(id)
    }
}
impl From<Pos> for Which {
    fn from(at: Pos) -> Self {
        Self::At(at)
    }
}
// Why a command was refused. A refused command changed nothing at all.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused {
    pub why: &'static str,
    // The blocks to load before trying again, when that is the reason: "unloaded".
    pub missing: Vec<Block>,
}
impl From<&'static str> for Refused {
    fn from(why: &'static str) -> Self {
        Self {
            why,
            missing: vec![],
        }
    }
}
pub(super) type Done<T = ()> = Result<T, Refused>;

// One thing to do to the world, and also how to undo another.
#[derive(Clone)]
enum Act {
    Build(Pos, Kind, u8),
    Restore(Id, Box<Machine>),
    Lay(Pos, Tube),
    Link(Pos, u8),
    Demolish(Pos),
    Lift(Pos),
}
impl Act {
    fn at(&self) -> Pos {
        match self {
            Act::Restore(_, m) => m.anchor,
            Act::Build(at, ..)
            | Act::Lay(at, _)
            | Act::Link(at, _)
            | Act::Demolish(at)
            | Act::Lift(at) => *at,
        }
    }
}
// Batches that can be undone.
const HISTORY: usize = 64;
// More ids than one command can ever hand out.
const SPARE: u64 = 1 << 32;

// How a gathering ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Harvest {
    pub tick: u64,
    pub spot: String,
    pub origin: Pos,
    // The tool was the wrong one, so there was nothing to get.
    pub waste: bool,
    // Why it was lost: "tool" where the tool is gone, "full" where there is no room.
    pub error: Option<&'static str>,
    // The tool that broke over it.
    pub broke: Option<String>,
    // Whether that was the last of the spot.
    pub gone: bool,
}

// A world that runs. Between two calls it always stands at a boundary where it can be
// saved: after a whole command or a whole tick.
pub struct Sim {
    pub(super) state: State,
    pub(super) slots: u64,
    // How to undo each of the last batches, oldest first. Only kept in a sandbox, and
    // never saved.
    history: VecDeque<Vec<Act>>,
    // How the last gathering of this session ended. Only told, never saved.
    pub(super) harvest: Option<Harvest>,
}
impl Sim {
    pub fn new(content: Arc<Content>, setup: Setup) -> Result<Self, &'static str> {
        let stock = setup.stock.as_ref().map(|stock| {
            let items = stock.iter().map(|(id, &n)| (id.as_str(), n));
            content.stocked(items, setup.slots, setup.mode)
        });
        let stock = stock.transpose()?;
        let lacking = stock.is_none() && setup.mode != Mode::Sandbox;
        if setup.id.is_empty() || setup.height == 0 || lacking {
            return Err("setup");
        }
        let world = World {
            id: setup.id,
            scenario: setup.scenario,
            mode: setup.mode,
            height: setup.height,
            generator: setup.generator,
            tick: 0,
            next_id: 1,
        };
        // The tools of a new world are unworn, and it has seen what it starts with.
        let mut player = Player::default();
        if let Some(stock) = stock {
            player.stock = Some(Map::new());
            let bill = stock.into_iter().map(|(r, n)| (r, -(n as i128)));
            player.settle(&content, &Bill(bill.collect()), world.mode)
        }
        Ok(Self {
            state: State::new(content, world, player),
            slots: setup.slots,
            history: VecDeque::new(),
            harvest: None,
        })
    }
    // A world from all of its records, in any order. It runs on exactly as the one that
    // wrote them would have; only what can be undone is forgotten. `scenario` and `slots`
    // are what the caller knows the scenario by. Nothing is repaired: records that do not
    // add up to one world in every detail are refused.
    pub fn load<T, I, K, V>(
        content: Arc<Content>,
        scenario: &str,
        slots: u64,
        terrain: &T,
        records: I,
    ) -> Result<Self, Damage>
    where
        T: Terrain + ?Sized,
        I: IntoIterator<Item = (K, V)>,
        K: AsRef<str>,
        V: AsRef<[u8]>,
    {
        Ok(Self {
            state: record::load(content, scenario, slots, terrain, records)?,
            slots,
            history: VecDeque::new(),
            harvest: None,
        })
    }
    pub fn tick(&self) -> u64 {
        self.state.world().tick
    }
    pub fn mode(&self) -> Mode {
        self.state.world().mode
    }
    pub fn owner(&self, at: Pos) -> Owner {
        self.state.space().owner(at)
    }
    // How many layers of blocks take up memory.
    pub fn layers(&self) -> usize {
        self.state.space().layers()
    }
    // Every record of the world as it stands: its canonical state.
    pub fn records(&self) -> Map<Key, String> {
        self.state.records()
    }
    pub fn record(&self, key: &Key) -> Option<String> {
        self.state.record(key)
    }
    pub fn dirty(&self) -> &Set<Key> {
        self.state.log.dirty()
    }
    // Drain the test log, or inspect pending changes without draining a save session.
    pub fn collect(&mut self) -> Set<Key> {
        self.state.log.take()
    }
    // For tests: keep what every record said when it was marked as changed, until the
    // next `collect`.
    pub fn watch(&mut self) {
        self.state.log.watch = true
    }
    pub fn was(&self) -> &Map<Key, Option<String>> {
        &self.state.log.was
    }

    // Start with a new root, or attach the head that was used to load this world.
    pub fn initial(&mut self, epoch: u64, request: u64) -> Result<Boundary, &'static str> {
        self.state.initial(epoch, request)
    }
    pub fn resume(&mut self, epoch: u64, head: Head) -> Result<(), &'static str> {
        self.state.log.session.start(epoch, Some(head))
    }
    pub fn freeze(&mut self, epoch: u64, request: u64) -> Result<Option<Boundary>, &'static str> {
        self.state.freeze(epoch, request)
    }
    pub fn encode(&mut self, budget: usize) -> Result<Chunk, &'static str> {
        self.state.encode(budget)
    }
    pub fn bind(&mut self, epoch: u64, request: u64, batch: u64) -> Result<(), &'static str> {
        self.state.log.session.bind(epoch, request, batch)
    }
    pub fn seal(&mut self, id: &Identity) -> Result<(), &'static str> {
        self.state.log.session.seal(id)
    }
    pub fn ack(&mut self, id: &Identity) -> Ack {
        self.state.log.session.ack(id)
    }
    pub fn unknown(&mut self) -> Result<(), &'static str> {
        self.state.log.session.unknown()
    }
    pub fn fail(&mut self) -> Result<(), &'static str> {
        self.state.log.session.fail()
    }
    pub fn rebind(&mut self) -> Result<(), &'static str> {
        self.state.log.session.rebind()
    }
    pub fn status(&self) -> Status {
        self.state.log.status(self.tick())
    }
    pub fn reset(&mut self, epoch: u64) -> Result<(), &'static str> {
        self.state.log.session.reset(epoch)
    }

    pub(super) fn writable(&self) -> Done {
        if self.state.log.session.lost {
            return Err("lost".into());
        }
        if self.state.log.change > u64::MAX - SPARE {
            return Err("change".into());
        }
        Ok(())
    }

    pub fn place<T: Terrain + ?Sized>(&mut self, edits: &[Edit], terrain: &T) -> Done {
        self.place_with(edits, None, terrain).map(|_| ())
    }
    // Build, take away and relink as one: every edit holds or none does. Edits do not see
    // each other, so no two of them may touch the same cell.
    //
    // Outside a sandbox building is paid from the factory stock and removal pays it back.
    // Removal takes a tool that works on everything removed and one use off it for the
    // batch; the result names it when it broke.
    pub fn place_with<T: Terrain + ?Sized>(
        &mut self,
        edits: &[Edit],
        tool: Option<&str>,
        terrain: &T,
    ) -> Done<Option<String>> {
        if edits.is_empty() {
            return Err("empty".into());
        }
        let acts = edits.iter().map(|e| self.plan(e));
        let acts = acts.collect::<Result<Vec<_>, _>>()?;
        let tool = tool.and_then(|id| self.tool(id));
        let (bill, worn) = self.price(&acts, tool)?;
        self.afford(&bill)?;
        self.check(&acts, terrain)?;
        let back = self.commit(acts);
        if self.mode() == Mode::Sandbox {
            self.history.push_back(back);
            if self.history.len() > HISTORY {
                self.history.pop_front();
            }
        }
        Ok(self.pay(&bill, tool.filter(|_| worn)))
    }
    fn pay(&mut self, bill: &Bill, tool: Option<Res>) -> Option<String> {
        self.state.settle(bill);
        let broke = self.state.wear(tool)?;
        Some(self.state.content.resources[broke as usize].id.clone())
    }
    fn known(&self, price: &Price) -> Result<(), &'static str> {
        match self.state.player().known(price, self.mode()) {
            true => Ok(()),
            false => Err("locked"),
        }
    }
    // What a batch costs and whether it takes a tool. What is taken away has to be empty,
    // whoever pays.
    fn price(&self, acts: &[Act], tool: Option<Res>) -> Result<(Bill, bool), &'static str> {
        let c = &self.state.content;
        let free = self.mode() == Mode::Sandbox;
        let (mut bill, mut worn) = (Bill::default(), false);
        for act in acts {
            let at = act.at();
            let (built, stands) = match act {
                Act::Build(_, kind, _) => (Some(*kind), None),
                Act::Lay(_, tube) => (Some(tube.kind), None),
                Act::Lift(_) => (None, self.state.space().tube(at).map(|t| t.kind)),
                Act::Demolish(_) => match self.find(at.into()) {
                    Some((_, m)) if m.anchor == at => {
                        if m.done.is_some() {
                            return Err("running");
                        }
                        if m.slots.iter().any(|s| s.stock != 0) {
                            return Err("stock");
                        }
                        (None, Some(m.kind))
                    }
                    _ => (None, None),
                },
                Act::Restore(..) | Act::Link(..) => (None, None),
            };
            if free {
                continue;
            }
            if let Some(kind) = stands {
                let def = &c.machines[kind as usize];
                self.state.player().fits(c, tool, def.class)?;
                worn = true;
                bill.add(self.state.refund((at, 6), &def.price.cost), -1);
                for (face, hatch) in self.find(at.into()).iter().flat_map(|(_, m)| m.mounted(c)) {
                    bill.add(
                        self.state
                            .refund(face, &c.hatches[hatch as usize].price.cost),
                        -1,
                    )
                }
            }
            // Building over the same thing is refused for being in the way, not for its price.
            if let Some(kind) = built.filter(|&k| self.kind(at) != Some(k)) {
                let price = &c.machines[kind as usize].price;
                self.known(price)?;
                bill.add(&price.cost, 1)
            }
        }
        Ok((bill, worn))
    }
    fn kind(&self, at: Pos) -> Option<Kind> {
        match self.owner(at) {
            Owner::Nobody => None,
            Owner::Pipe => self.state.space().tube(at).map(|t| t.kind),
            Owner::Machine(id) => Some(self.state.machines()[&id].kind),
        }
    }
    pub fn has_undo(&self) -> bool {
        !self.history.is_empty()
    }
    // Take back the last batch. What it took away returns as it was, under the same id.
    pub fn undo<T: Terrain + ?Sized>(&mut self, terrain: &T) -> Done {
        let acts = self.history.back().ok_or("history")?.clone();
        self.price(&acts, None)?;
        self.check(&acts, terrain)?;
        self.history.pop_back();
        self.commit(acts);
        Ok(())
    }
    fn plan(&self, e: &Edit) -> Result<Act, &'static str> {
        let c = &self.state.content;
        let Some(id) = &e.id else {
            if e.links != 0 {
                return Err("links");
            }
            if e.rot != 0 {
                return Err("rot");
            }
            return match self.owner(e.at) {
                Owner::Pipe => Ok(Act::Lift(e.at)),
                _ => Ok(Act::Demolish(e.at)),
            };
        };
        let kind = c.machine(id).ok_or("unknown")?;
        let pipe = c.machines[kind as usize].pipe.is_some();
        if e.links > 63 || e.links != 0 && !pipe {
            return Err("links");
        }
        if e.rot > 3 || e.rot != 0 && pipe {
            return Err("rot");
        }
        if !pipe {
            return Ok(Act::Build(e.at, kind, e.rot));
        }
        Ok(match self.state.space().tube(e.at) {
            Some(t) if t.kind == kind && t.links != e.links => Act::Link(e.at, e.links),
            _ => Act::Lay(
                e.at,
                Tube {
                    kind,
                    links: e.links,
                    credit: 0,
                },
            ),
        })
    }
    fn check<T: Terrain + ?Sized>(&self, acts: &[Act], terrain: &T) -> Done {
        let (state, c) = (&self.state, &self.state.content);
        let mut seen = Set::new();
        let mut missing = Set::new();
        let land = Now(terrain, state.land());
        let single = [1; 3];
        for act in acts {
            let at = act.at();
            let (kind, rot, size) = match act {
                Act::Build(_, kind, rot) => (Some(*kind), *rot, c.machines[*kind as usize].size),
                Act::Restore(_, m) => (Some(m.kind), m.rot, c.machines[m.kind as usize].size),
                Act::Lay(_, t) => (Some(t.kind), 0, single),
                Act::Link(..) | Act::Lift(_) => (None, 0, single),
                Act::Demolish(_) => {
                    if at.z >= state.world().height {
                        return Err("bounds".into());
                    }
                    let Owner::Machine(id) = state.space().owner(at) else {
                        return Err("empty".into());
                    };
                    let m = &state.machines()[&id];
                    if m.anchor != at {
                        return Err("anchor".into());
                    }
                    (None, m.rot, c.machines[m.kind as usize].size)
                }
            };
            let cells = footprint(at, size, rot, state.world().height).ok_or("bounds")?;
            let free = |&at: &Pos| kind.is_none() || state.space().owner(at) == Owner::Nobody;
            if !cells.iter().all(|at| seen.insert(*at) && free(at)) {
                return Err("occupied".into());
            }
            if let Some(kind) = kind {
                grounded(c, &land, kind, &cells, &mut missing)?
            }
        }
        if !missing.is_empty() {
            return Err(Refused {
                why: "unloaded",
                missing: missing.into_iter().collect(),
            });
        }
        self.spare()
    }
    // A command is refused before it could run out of ids halfway.
    fn spare(&self) -> Done {
        self.writable()?;
        if self.state.world().next_id > u64::MAX - SPARE {
            return Err("ids".into());
        }
        Ok(())
    }
    // Carry out acts that passed `check`, and return the ones that undo them.
    fn commit(&mut self, acts: Vec<Act>) -> Vec<Act> {
        let mut cells = vec![];
        for act in &acts {
            match act {
                Act::Build(at, kind, rot) => {
                    let size = self.state.content.machines[*kind as usize].size;
                    cells.extend(footprint(*at, size, *rot, u32::MAX).unwrap())
                }
                Act::Restore(_, m) => cells.extend(self.state.cells(m)),
                Act::Demolish(at) => {
                    let (_, m) = self.find((*at).into()).unwrap();
                    cells.extend(self.state.cells(m))
                }
                _ => cells.push(act.at()),
            }
        }
        self.state.rewire(&cells, |state| {
            acts.into_iter().map(|act| carry_out(state, act)).unzip()
        })
    }
    pub(super) fn find(&self, which: Which) -> Option<(Id, &Machine)> {
        let id = match which {
            Which::Id(id) => id,
            Which::At(at) => match self.owner(at) {
                Owner::Machine(id) => id,
                _ => return None,
            },
        };
        Some((id, self.state.machines().get(&id)?))
    }
    // Set up the port on one face of a machine, or close it. The face starts without
    // credit, whatever it was before.
    pub fn port(&mut self, at: Pos, face: u8, config: Option<&Config>) -> Done {
        let (id, m) = self.find(at.into()).ok_or("port")?;
        let c = &self.state.content;
        let outer = face < 6
            && at
                .step(face)
                .is_none_or(|n| self.owner(n) != Owner::Machine(id));
        let hatched = || m.mounts.get(&(at, face)).is_some_and(|m| m.hatch.is_some());
        if !outer || c.machines[m.kind as usize].sockets.is_some() && !hatched() {
            return Err("port".into());
        }
        let end = config.map(|config| m.port(c, (at, face), config));
        let end = end.transpose()?;
        if end.is_none() && !m.ends.contains_key(&(at, face)) {
            return Ok(());
        }
        self.spare()?;
        self.set_up(id, |m| {
            match end {
                Some(end) => m.ends.insert((at, face), end),
                None => m.ends.remove(&(at, face)),
            };
        });
        Ok(())
    }
    pub fn hatch(&mut self, at: Pos, face: u8, hatch: Option<&str>) -> Done {
        self.hatch_with(at, face, hatch, None).map(|_| ())
    }
    // Mount a hatch in a socket, in place of whatever was mounted there, or take it off.
    // The hatch opens its port by itself. Taking one off, or swapping it, is a removal like
    // any other and takes a tool that works on machines.
    pub fn hatch_with(
        &mut self,
        at: Pos,
        face: u8,
        hatch: Option<&str>,
        tool: Option<&str>,
    ) -> Done<Option<String>> {
        let found = self.find(at.into());
        let c = &self.state.content;
        let key = (at, face);
        let tool = tool.and_then(|id| self.tool(id));
        let mut bill = Bill::default();
        let old = found.and_then(|(_, m)| m.mounts.get(&key)?.hatch);
        if self.mode() != Mode::Sandbox {
            if let Some(old) = old {
                self.state.player().fits(c, tool, c.mounting)?;
                bill.add(
                    self.state.refund(key, &c.hatches[old as usize].price.cost),
                    -1,
                )
            }
            if let Some(h) = hatch.and_then(|h| c.hatch(h)) {
                let price = &c.hatches[h as usize].price;
                self.known(price)?;
                bill.add(&price.cost, 1)
            }
            self.afford(&bill)?
        }
        let (id, m) = found.ok_or("socket")?;
        let mount = m.mounts.get(&key).ok_or("socket")?;
        let socket = &c.machines[m.kind as usize].sockets.as_ref().unwrap()[mount.socket as usize];
        if socket.hatch.is_some() {
            return Err("socket".into());
        }
        let hatch = hatch.map(|h| c.hatch(h).ok_or("socket")).transpose()?;
        if hatch.is_some_and(|h| !m.allows(c, key, h)) {
            return Err("socket".into());
        }
        if hatch.is_none() && mount.hatch.is_none() {
            return Ok(None);
        }
        let end = hatch.and_then(|h| m.opened(c, socket, h));
        self.spare()?;
        self.set_up(id, |m| {
            m.mounts.get_mut(&key).unwrap().hatch = hatch;
            match end {
                Some(end) => m.ends.insert(key, end),
                None => m.ends.remove(&key),
            };
        });
        self.state.paid.remove(&key);
        Ok(self.pay(&bill, tool.filter(|_| old.is_some())))
    }
    fn set_up(&mut self, id: Id, change: impl FnOnce(&mut Machine)) {
        let cells = self.state.cells(&self.state.machines()[&id]);
        self.state.rewire(&cells, |state| {
            change(state.machine_mut(id));
            ((), vec![Node::Machine(id)])
        })
    }
    // Keep a machine from starting another batch, or let it again. The batch it is in is
    // finished either way.
    pub fn stop(&mut self, which: impl Into<Which>, stopped: bool) -> Done {
        self.writable()?;
        let (id, m) = self.find(which.into()).ok_or("empty")?;
        if m.stopped != stopped {
            self.state.machine_mut(id).stopped = stopped;
            self.state.notes.machine(id)
        }
        Ok(())
    }
    // Carry items by hand between the factory stock and a machine. As many move as there
    // are and as fit, which may be fewer than asked for or none; the result says.
    pub fn take(&mut self, from: impl Into<Which>, resource: &str, amount: u32) -> Done<u32> {
        self.carry(from.into(), resource, amount, true)
    }
    pub fn put(&mut self, into: impl Into<Which>, resource: &str, amount: u32) -> Done<u32> {
        self.carry(into.into(), resource, amount, false)
    }
    fn carry(&mut self, which: Which, resource: &str, amount: u32, take: bool) -> Done<u32> {
        self.writable()?;
        let (id, m) = self.find(which).ok_or("carry")?;
        let c = &self.state.content;
        let r = c.resource(resource).ok_or("carry")?;
        let def = &c.resources[r as usize];
        if def.fluid || def.tool.is_some() {
            return Err("carry".into());
        }
        let slots = &c.machines[m.kind as usize].slots;
        let k = slots.binary_search_by_key(&r, |s| s.0);
        let k = k.map_err(|_| "carry")?;
        let player = self.state.player();
        if player.stock.is_none() {
            return Err("carry".into());
        }
        let moved = if take {
            let room = player.room(c, self.slots, r);
            (amount.min(m.slots[k].stock) as u128).min(room) as u32
        } else {
            (amount.min(m.space(c, k as u16)) as u64).min(player.held(r)) as u32
        };
        if moved == 0 {
            return Ok(0);
        }
        let mut bill = Bill::default();
        bill.take(
            r,
            if take {
                -(moved as i128)
            } else {
                moved as i128
            },
        );
        self.state.settle(&bill);
        let slot = &mut self.state.machine_mut(id).slots[k];
        if take {
            slot.stock -= moved
        } else {
            slot.stock += moved
        }
        self.state.rouse(id);
        Ok(moved)
    }

    // One tick, in the order docs/architecture/open-world.md gives. Returns the rounds of
    // logistics that ran, for whoever shows or counts what moved.
    //
    // A world at rest stays as it is, clock and all: no batch is in progress or about to
    // start, no domain is awake or still gaining credit, the player makes and gathers
    // nothing and no quest is met. Only a command ends that, and time goes on from the
    // tick it stopped at.
    pub fn step(&mut self) -> Vec<(Id, Round)> {
        if self.writable().is_err() {
            return vec![];
        }
        let eager = self.state.eager();
        let quests = !self.met().is_empty();
        // Nothing quests ask for changes while nothing happens.
        self.state.stale &= quests;
        let rest = eager.is_empty() && self.state.ahead().is_none() && !self.hands();
        if rest && !self.state.restless {
            return vec![];
        }
        let state = &mut self.state;
        let c = state.content.clone();
        state.set_tick(state.world().tick + 1);
        for &id in &eager {
            if let Some(recipe) = state.machines()[&id].choice(&c) {
                state.machine_mut(id).switch(recipe)
            }
        }
        let rounds = state.transport();
        // Whether one machine works has nothing to do with another, so their order
        // decides nothing.
        for id in state.workers(eager) {
            state.work(&c, id)
        }
        self.handwork();
        self.pick();
        self.check_quests();
        rounds
    }
    // The next tick in which something happens by itself, which is the next one while
    // anything goes on tick by tick. None while the world is at rest: `step` does nothing
    // then, and whoever calls it may as well stop until the next command.
    pub fn pending(&self) -> Option<u64> {
        if self.state.restless || !self.state.restful() || self.hands() {
            return Some(self.tick() + 1);
        }
        self.state.ahead()
    }
    // Run every tick the plain way from here on: every machine is asked and every domain
    // is walked whole, as the rules are written down. The outcome is the same in every
    // record; tests compare the two.
    pub fn plain(&mut self) {
        self.state.set_plain()
    }
    // Keep the timing of the old core from here on, for comparing with it: no domain goes
    // to sleep and the clock runs whether anything happens or not.
    pub fn restless(&mut self) {
        self.state.set_restless()
    }
    // For tests: compare the domains with a survey of everything.
    pub fn audit(&mut self) {
        self.state.audit()
    }
}
// Do one act, and return the one that undoes it and what changed.
fn carry_out(state: &mut State, act: Act) -> (Act, Node) {
    let tube = |state: &State, at| state.space().tube(at).unwrap();
    match act {
        Act::Build(at, kind, rot) => {
            let id = state.build(kind, at, rot);
            (Act::Demolish(at), Node::Machine(id))
        }
        Act::Restore(id, m) => {
            let at = m.anchor;
            state.restore(id, *m);
            (Act::Demolish(at), Node::Machine(id))
        }
        Act::Demolish(at) => {
            let Owner::Machine(id) = state.space().owner(at) else {
                unreachable!()
            };
            let m = state.demolish(id);
            (Act::Restore(id, Box::new(m)), Node::Machine(id))
        }
        Act::Lay(at, tube) => {
            state.set_tube(at, Some(tube));
            (Act::Lift(at), Node::Pipe(at))
        }
        Act::Lift(at) => {
            let old = tube(state, at);
            state.set_tube(at, None);
            (Act::Lay(at, old), Node::Pipe(at))
        }
        Act::Link(at, links) => {
            let old = tube(state, at);
            state.set_tube(at, Some(Tube { links, ..old }));
            (Act::Link(at, old.links), Node::Pipe(at))
        }
    }
}
