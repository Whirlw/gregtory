use super::{
    footprint, land::Land, moved, player::Bill, record::Generator, sight::Notes, Cell, Content,
    End, Face, Flow, Goods, Id, Key, Kind, Layout, Log, Machine, Meter, Node, Owner, Page, Player,
    Port, Pos, Res, Round, Space, Store, Tube,
};
use std::{
    collections::{BTreeMap as Map, BTreeSet as Set},
    sync::Arc,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Normal,
    Creative,
    // Building is free and can be undone.
    Sandbox,
}
// What the record of the world says, apart from the packs.
#[derive(Clone)]
pub(super) struct World {
    pub id: String,
    pub scenario: String,
    pub mode: Mode,
    pub height: u32,
    pub generator: Generator,
    // The last tick that was completed.
    pub tick: u64,
    pub next_id: u64,
}
// Everything a world's records are made of, and the one place it changes. Every method
// that changes something a record says calls `touch` with that record's key first, while
// the old value is still readable. The fields are private to keep it that way.
pub(super) struct State {
    pub content: Arc<Content>,
    // Upgraded buildings whose refundable cost is below today’s price. Face 6 is the building itself.
    pub paid: Map<(Pos, u8), super::content::Amounts>,
    world: World,
    player: Player,
    land: Land,
    space: Space,
    machines: Map<Id, Machine>,
    // How many of each kind stand in the world, pipes included.
    census: Vec<u64>,
    flow: Flow,
    pub log: Log,
    // What changed its looks, for whoever looks at the world. No rule reads it.
    pub notes: Notes,
    // Whether anything quests ask for may have changed since they were last looked at.
    // Looking once more than needed changes nothing, so a loaded world starts with it set.
    pub stale: bool,
    // Machines changed in any way since they were last asked whether they would switch
    // recipe or start a batch. Nothing else can make one that would not do either do it,
    // so these are all there is to ask. Every machine of a loaded world is among them.
    stirred: Set<Id>,
    // Batches in progress by the tick they end in and the machine, worked out again from
    // the machines when a world is loaded. A batch is never given up, so nothing ever
    // leaves but the first.
    batches: Set<(u64, Id)>,
    // Every tick asks every machine and walks every domain, with none of the above: the
    // rules as they are written down, for comparing against.
    pub plain: bool,
    // Nothing sleeps and the clock never stops, as it was before either could.
    pub restless: bool,
}
impl State {
    // Nothing here is marked changed: a new or loaded world is what its records say.
    pub fn new(content: Arc<Content>, world: World, player: Player) -> Self {
        Self {
            paid: Map::new(),
            census: vec![0; content.machines.len()],
            content,
            world,
            player,
            land: Land::default(),
            space: Space::default(),
            machines: Map::new(),
            flow: Flow::new(),
            log: Log::default(),
            notes: Notes::default(),
            stale: true,
            stirred: Set::new(),
            batches: Set::new(),
            plain: false,
            restless: false,
        }
    }
    pub fn set_plain(&mut self) {
        self.plain = true;
        self.flow.plain()
    }
    pub fn set_restless(&mut self) {
        self.restless = true;
        self.flow.restless();
        let all = self.flow.domains().filter(|d| d.1.asleep());
        for id in all.map(|d| d.0).collect::<Vec<_>>() {
            self.wake(id)
        }
    }
    pub fn refund<'a>(
        &'a self,
        at: (Pos, u8),
        price: &'a super::content::Amounts,
    ) -> &'a super::content::Amounts {
        self.paid.get(&at).unwrap_or(price)
    }
    pub fn world(&self) -> &World {
        &self.world
    }
    pub fn player(&self) -> &Player {
        &self.player
    }
    pub fn land(&self) -> &Land {
        &self.land
    }
    pub fn census(&self) -> &[u64] {
        &self.census
    }
    pub fn space(&self) -> &Space {
        &self.space
    }
    pub fn machines(&self) -> &Map<Id, Machine> {
        &self.machines
    }
    pub fn flow(&self) -> &Flow {
        &self.flow
    }
    pub fn nodes(&self) -> Vec<Node> {
        let pipes = self.space.pages().flat_map(|page| {
            let cells = self.space.tubes(page);
            cells.map(move |(i, _)| Node::Pipe(page.cell(i).unwrap()))
        });
        let machines = self.machines.keys().map(|&id| Node::Machine(id));
        machines.chain(pipes).collect()
    }
    // Every cell a machine covers.
    pub fn cells(&self, m: &Machine) -> Vec<Pos> {
        let size = self.content.machines[m.kind as usize].size;
        footprint(m.anchor, size, m.rot, u32::MAX).unwrap()
    }

    // Announce that a record is about to change, appear or go. The key may be touched
    // again before the next collection, and a touch may turn out to change nothing.
    pub fn touch(&mut self, key: Key) {
        if !self.log.add(key, self.world.tick) {
            return;
        }
        if self.log.watch {
            let was = self.record(&key);
            self.log.was.insert(key, was);
        }
        if let Some((at, rev)) = self.log.session.needs(key) {
            let was = self.line(key, rev, &mut vec![]);
            self.log.session.save(at, was);
        }
    }
    pub fn set_tick(&mut self, tick: u64) {
        self.touch(Key::World);
        self.world.tick = tick
    }
    pub fn player_mut(&mut self) -> &mut Player {
        self.touch(Key::Player);
        &mut self.player
    }
    // Pay a bill the player can afford.
    pub fn settle(&mut self, bill: &Bill) {
        if bill.0.values().any(|&n| n != 0) {
            let (c, mode) = (self.content.clone(), self.world.mode);
            self.player_mut().settle(&c, bill, mode);
            self.stale = true
        }
    }
    // One use off a tool, if there is one like it. The result names it when it broke.
    pub fn wear(&mut self, tool: Option<Res>) -> Option<Res> {
        tool.filter(|r| self.player.tools.contains_key(r))?;
        let broke = self.player_mut().wear(tool);
        self.stale |= broke.is_some();
        broke
    }
    pub fn complete(&mut self, quests: Vec<u16>) {
        self.player_mut().quests.extend(quests);
        self.stale = true
    }
    pub fn set_feature(&mut self, origin: Pos, kind: u16, left: Option<u32>) {
        self.touch(Key::Terrain(origin.block()));
        self.notes.feature(origin, kind, left);
        self.land.set_feature(origin, kind, left)
    }
    pub fn set_floor(&mut self, at: Pos, floor: Option<u16>) {
        self.touch(Key::Terrain(at.block()));
        self.notes.floor(at);
        self.land.set_floor(at, floor)
    }
    fn count(&mut self, kind: Kind, n: i64) {
        self.stale = true;
        let count = &mut self.census[kind as usize];
        *count = count.wrapping_add_signed(n)
    }
    pub fn machine_mut(&mut self, id: Id) -> &mut Machine {
        self.touch(Key::Machine(id));
        self.stirred.insert(id);
        self.machines.get_mut(&id).unwrap()
    }
    // Its cells have to be free.
    pub fn build(&mut self, kind: Kind, anchor: Pos, rot: u8) -> Id {
        self.touch(Key::World);
        let id = Id(self.world.next_id);
        self.world.next_id += 1;
        self.restore(id, Machine::new(&self.content, kind, anchor, rot));
        id
    }
    // Put a machine back under the id it had.
    pub fn restore(&mut self, id: Id, m: Machine) {
        self.touch(Key::Machine(id));
        for at in self.cells(&m) {
            self.space.claim(at, id)
        }
        self.count(m.kind, 1);
        self.stirred.insert(id);
        self.batches.extend(m.done.map(|tick| (tick, id)));
        self.machines.insert(id, m);
    }
    pub fn demolish(&mut self, id: Id) -> Machine {
        self.touch(Key::Machine(id));
        let m = self.machines.remove(&id).unwrap();
        self.stirred.remove(&id);
        self.count(m.kind, -1);
        self.paid.remove(&(m.anchor, 6));
        for key in m.mounts.keys() {
            self.paid.remove(key);
        }
        for at in self.cells(&m) {
            self.space.free(at)
        }
        m
    }
    // Lay, change or take up the pipe of a cell.
    pub fn set_tube(&mut self, at: Pos, tube: Option<Tube>) {
        self.touch(Key::Pipes(Page::of(at).0));
        let was = self.space.tube(at).map(|t| t.kind);
        let now = tube.map(|t| t.kind);
        if was != now {
            self.paid.remove(&(at, 6));
            was.into_iter().for_each(|k| self.count(k, -1));
            now.into_iter().for_each(|k| self.count(k, 1))
        }
        self.space.put(at, tube)
    }
    // Change what is built or how it is connected, and bring the domains in line. `cells`
    // are all the cells that change hands or have a face or pipe on them that changes.
    // `change` makes the change and names every machine and pipe it built, removed or
    // set up differently.
    pub fn rewire<T>(
        &mut self,
        cells: &[Pos],
        change: impl FnOnce(&mut Self) -> (T, Vec<Node>),
    ) -> T {
        self.notes.cells(cells, |at| self.space.owner(at));
        // Only a domain with a member on or next to a changed cell can end or get other
        // members or another cursor.
        let touched: Set<Id> = cells
            .iter()
            .flat_map(|&at| (0..6).filter_map(move |d| at.step(d)).chain([at]))
            .filter_map(|at| match self.space.owner(at) {
                Owner::Nobody => None,
                Owner::Pipe => self.flow.home(Node::Pipe(at)),
                Owner::Machine(id) => self.flow.home(Node::Machine(id)),
            })
            .collect();
        for id in touched {
            self.touch(Key::Network(id))
        }
        // A change wakes the domains of whatever stands on the changed cells, while that
        // still has what it gained asleep coming, and the domains it connects them to.
        let on = cells.iter().filter_map(|&at| match self.space.owner(at) {
            Owner::Nobody => None,
            Owner::Pipe => self.flow.home(Node::Pipe(at)),
            Owner::Machine(id) => self.flow.home(Node::Machine(id)),
        });
        for id in on.collect::<Set<Id>>() {
            self.wake(id)
        }
        // Domains are numbered by the same counter as machines.
        self.touch(Key::World);
        let (result, seeds) = change(self);
        for id in self.flow.reached(&*self, cells) {
            self.wake(id)
        }
        let mut flow = std::mem::take(&mut self.flow);
        let mut next = self.world.next_id;
        let changes = flow.refresh(&*self, seeds, self.world.tick, || {
            next += 1;
            Id(next - 1)
        });
        self.world.next_id = next;
        for id in changes.begun {
            self.touch(Key::Network(id))
        }
        self.flow = flow;
        // A world under test compares what was brought up to date with a survey of
        // everything.
        if self.log.watch {
            self.audit()
        }
        result
    }
    // Compare the domains with a survey of everything, for a world under test.
    pub fn audit(&mut self) {
        self.settle_faces();
        let audit = self.flow.audit(&*self, self.nodes());
        audit.unwrap_or_else(|why| panic!("domains: {why}"))
    }
    // Wake a domain that sleeps: its next round is a whole period after the last tick
    // that was completed, or after the one in progress once its logistics are done.
    fn wake(&mut self, id: Id) {
        if !self.flow.asleep(id) {
            return;
        }
        self.touch(Key::Network(id));
        let mut flow = std::mem::take(&mut self.flow);
        flow.wake(id, self.world.tick, self);
        self.flow = flow
    }
    // What a machine holds changed by something else than a round: the domain it is in
    // wakes.
    pub fn rouse(&mut self, id: Id) {
        if let Some(home) = self.flow.home(Node::Machine(id)) {
            self.wake(home)
        }
    }
    // Tell the domains which machines hold something else than when they last looked.
    fn settle_faces(&mut self) {
        if self.plain {
            return;
        }
        let mut flow = std::mem::take(&mut self.flow);
        for &id in &self.stirred {
            flow.stir(id, &*self)
        }
        self.flow = flow
    }
    // The machines that would switch recipe or start a batch as things stand, by id. The
    // ones looked at that would do neither are not asked again until they change.
    pub fn eager(&mut self) -> Vec<Id> {
        let c = self.content.clone();
        let acts = |m: &Machine| m.done.is_none() && (m.choice(&c).is_some() || m.works(&c));
        if self.plain {
            let all = self.machines.iter().filter(|(_, m)| acts(m));
            return all.map(|(&id, _)| id).collect();
        }
        self.settle_faces();
        let stirred = std::mem::take(&mut self.stirred);
        let all = stirred.into_iter();
        all.filter(|id| self.machines.get(id).is_some_and(acts))
            .collect()
    }
    // The same without forgetting anything, for whoever only asks.
    pub fn restful(&self) -> bool {
        let c = &self.content;
        let acts = |m: &Machine| m.done.is_none() && (m.choice(c).is_some() || m.works(c));
        match self.plain {
            true => !self.machines.values().any(acts),
            false => !self
                .stirred
                .iter()
                .any(|id| self.machines.get(id).is_some_and(acts)),
        }
    }
    // The next tick in which a batch ends or a domain does something by itself.
    pub fn ahead(&self) -> Option<u64> {
        let batch = match self.plain {
            true => self.machines.values().filter_map(|m| m.done).min(),
            false => self.batches.first().map(|e| e.0),
        };
        let round = match self.plain {
            true => self.flow.domains().filter_map(|d| d.1.event()).min(),
            false => self.flow.next(),
        };
        batch.into_iter().chain(round).min()
    }
    // The machines to look at in the machine phase of the tick in progress, by id: the
    // ones that were about to do something, the ones changed since, and the ones whose
    // batch ends now.
    pub fn workers(&mut self, eager: Vec<Id>) -> Vec<Id> {
        if self.plain {
            return self.machines.keys().copied().collect();
        }
        let mut all: Set<Id> = eager.into_iter().collect();
        all.extend(self.stirred.iter().copied());
        while let Some(&(tick, id)) = self.batches.first() {
            if tick > self.world.tick {
                break;
            }
            self.batches.pop_first();
            all.insert(id);
        }
        all.into_iter().collect()
    }
    // The machine phase for one machine: its batch ends, or it starts one, or nothing.
    pub fn work(&mut self, c: &Content, id: Id) {
        let tick = self.world.tick;
        let Some(m) = self.machines.get(&id) else {
            return;
        };
        if m.done == Some(tick) {
            self.machine_mut(id).finish(c)
        } else if m.works(c) {
            let m = self.machine_mut(id);
            m.start(c, tick);
            let ends = m.done;
            if !self.plain {
                self.batches.extend(ends.map(|tick| (tick, id)))
            }
        } else {
            return;
        }
        self.rouse(id)
    }
    // The logistics of the current tick. A domain is settled against the state as it
    // stands, and what that changed is written, and marked, only once it is settled, one
    // domain after another in the order of their ids.
    pub fn transport(&mut self) -> Vec<(Id, Round)> {
        let tick = self.world.tick;
        for id in self.flow.due(tick) {
            self.touch(Key::Network(id))
        }
        let mut flow = std::mem::take(&mut self.flow);
        let rounds = flow.step(tick, self);
        self.flow = flow;
        rounds
    }
    // The domains of a world being loaded.
    pub fn connect(&mut self, flow: Flow) {
        self.flow = flow
    }
    fn end(&self, port: Port) -> &End {
        &self.machines[&port.id].ends[&(port.pos, port.face)]
    }
    fn end_mut(&mut self, port: Port) -> &mut End {
        let ends = &mut self.machine_mut(port.id).ends;
        ends.get_mut(&(port.pos, port.face)).unwrap()
    }
    fn at(&self, at: Pos) -> Option<&Machine> {
        match self.space.owner(at) {
            Owner::Machine(id) => self.machines.get(&id),
            _ => None,
        }
    }
}

impl Layout for State {
    fn cell(&self, at: Pos) -> Cell {
        match self.space.owner(at) {
            Owner::Nobody => Cell::Empty,
            Owner::Machine(id) => Cell::Machine(id),
            Owner::Pipe => {
                let t = self.space.tube(at).unwrap();
                let (carrier, _) = self.content.machines[t.kind as usize].pipe.unwrap();
                Cell::Pipe {
                    carrier,
                    links: t.links,
                }
            }
        }
    }
    fn face(&self, at: Pos, face: u8) -> Option<Face> {
        self.at(at)?.face(&self.content, (at, face))
    }
    fn moved(&self, at: Pos, face: u8, out: bool) -> Vec<(u16, Res)> {
        let Some(m) = self.at(at) else { return vec![] };
        let Some(end) = m.ends.get(&(at, face)) else {
            return vec![];
        };
        let def = &self.content.machines[m.kind as usize];
        let (takes, gives) = (def.takes.as_ref(), def.gives.as_ref());
        moved(&def.goods, end.slot, end.mode, out, takes, gives)
    }
    fn faces(&self, id: Id) -> Vec<(Pos, u8)> {
        let m = self.machines.get(&id);
        m.map_or(vec![], |m| m.ends.keys().copied().collect())
    }
}
impl Goods for State {
    fn stock(&self, id: Id, slot: u16) -> u32 {
        self.machines[&id].slots[slot as usize].stock
    }
    fn space(&self, id: Id, slot: u16) -> u32 {
        self.machines[&id].space(&self.content, slot)
    }
    fn port(&self, port: Port) -> Meter {
        let e = self.end(port);
        Meter {
            rate: e.rate,
            credit: e.credit,
        }
    }
    fn pipe(&self, at: Pos) -> Meter {
        let t = self.space.tube(at).unwrap();
        Meter {
            rate: self.content.machines[t.kind as usize].pipe.unwrap().1,
            credit: t.credit,
        }
    }
    fn served(&self, port: Port) -> Option<Port> {
        self.end(port).served
    }
}
impl Store for State {
    fn take(&mut self, id: Id, slot: u16, qty: u32) {
        self.machine_mut(id).slots[slot as usize].stock -= qty
    }
    fn give(&mut self, id: Id, slot: u16, qty: u32) {
        self.machine_mut(id).slots[slot as usize].stock += qty
    }
    fn set_port(&mut self, port: Port, credit: u64) {
        self.end_mut(port).credit = credit
    }
    fn set_pipe(&mut self, at: Pos, credit: u64) {
        let tube = self.space.tube(at).unwrap();
        self.set_tube(at, Some(Tube { credit, ..tube }))
    }
    fn set_served(&mut self, port: Port, to: Port) {
        self.end_mut(port).served = Some(to)
    }
}
