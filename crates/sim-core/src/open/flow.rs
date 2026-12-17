// Logistics of the open world, written to be read and compared against: every faster
// version has to match it tick for tick. Rules: docs/architecture/open-world-flow.md.
//
// Two halves that share only `Group`. `survey` turns occupancy and connections into
// domains and their routes; `settle` runs one round of one domain. Stock and credit stay
// with the slots, ports and pipes that own them, behind `Goods`. `net` keeps the domains
// of a running world: the same topology, brought up to date a change at a time.
mod net;
pub use net::{Changes, Flow};

use super::{Id, Port, Pos, OPP};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap as Map, BTreeSet as Set, VecDeque};

// Ticks between two rounds of a domain.
pub const PERIOD: u32 = 4;
// Credit one unit pays on every port and pipe it passes.
pub const COST: u64 = 5;
// A port or pipe keeps at most this many rounds of credit.
pub const BURST: u64 = 5;
// Ticks after a round that left a domain idle by which all its credit is full: the round
// itself is one of the rounds it takes.
pub const DOZE: u64 = PERIOD as u64 * (BURST - 1);
// A resource, by any numbering that is fixed for the run. Only ever compared for equality.
pub type Res = u32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Carrier {
    Item,
    Fluid,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cell {
    Empty,
    // Bit `d` of `links` is the pipe's opening towards face `d`.
    Pipe { carrier: Carrier, links: u8 },
    Machine(Id),
}
// A configured face of a machine. Bit 1 of `mode` takes in, bit 2 sends out. A face
// without a resource of its own carries items.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Face {
    pub mode: u8,
    pub carrier: Carrier,
}
// What is built where. Read only while topology is worked out.
pub trait Layout {
    fn cell(&self, at: Pos) -> Cell;
    // The port on face `face` of the machine cell `at`, if one is configured.
    fn face(&self, at: Pos, face: u8) -> Option<Face>;
    // The slots that face moves in one direction, each with its resource, in slot order.
    // `moved` below is the rule; the layout supplies what the machine holds.
    fn moved(&self, at: Pos, face: u8, out: bool) -> Vec<(u16, Res)>;
    // Every configured face of a machine, in any order. Empty for an unknown id.
    fn faces(&self, id: Id) -> Vec<(Pos, u8)>;
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Meter {
    pub rate: u32,
    pub credit: u64,
}
// Stock and credit, owned by the machines and pipes. A round only reads them.
pub trait Goods {
    // What a slot holds, and how much more it takes: capacity less stock less whatever
    // a running batch has reserved.
    fn stock(&self, id: Id, slot: u16) -> u32;
    fn space(&self, id: Id, slot: u16) -> u32;
    fn port(&self, port: Port) -> Meter;
    fn pipe(&self, at: Pos) -> Meter;
    // The destination an output face delivered to last. It belongs to the face like its
    // credit does, and starts empty on a face that is newly configured.
    fn served(&self, port: Port) -> Option<Port>;
}
// Where the outcome of a round is written. Every call names a value that differs from
// what the round read.
pub trait Store: Goods {
    fn take(&mut self, id: Id, slot: u16, qty: u32);
    fn give(&mut self, id: Id, slot: u16, qty: u32);
    fn set_port(&mut self, port: Port, credit: u64);
    fn set_pipe(&mut self, at: Pos, credit: u64);
    fn set_served(&mut self, port: Port, to: Port);
}

// The slots a face moves. A face of one resource moves that slot. A face open to any item
// moves, coming in, what the machine's recipes take, and going out, what they give and
// never take; a machine without recipes only stores, and moves every item both ways.
// `slots` lists each slot's resource and whether it is a fluid; `fixed` is the slot of
// the face's own resource.
pub fn moved(
    slots: &[(Res, bool)],
    fixed: Option<u16>,
    mode: u8,
    out: bool,
    takes: Option<&Set<Res>>,
    gives: Option<&Set<Res>>,
) -> Vec<(u16, Res)> {
    if mode & if out { 2 } else { 1 } == 0 {
        return vec![];
    }
    if let Some(k) = fixed {
        return vec![(k, slots[k as usize].0)];
    }
    slots
        .iter()
        .enumerate()
        .filter(|(_, (r, fluid))| {
            !fluid
                && match (takes, gives) {
                    (None, None) => true,
                    _ if out => {
                        gives.is_some_and(|g| g.contains(r))
                            && !takes.is_some_and(|t| t.contains(r))
                    }
                    _ => takes.is_some_and(|t| t.contains(r)),
                }
        })
        .map(|(k, (r, _))| (k as u16, *r))
        .collect()
}

// One way from a source face to a destination face.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Route {
    pub to: Port,
    // The pipes passed, from the destination back to the source. Empty when the two
    // machines touch.
    pub cells: Vec<Pos>,
    // Source slot and destination slot of everything the route can move, in the order of
    // the source's slots.
    pub pairs: Vec<(u16, u16)>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Source {
    pub port: Port,
    // Ordered by destination. A destination with a bypass has two, the direct one first.
    pub routes: Vec<Route>,
}
// The topology of one domain: everything that may compete for the same stock, room or
// credit. Derived from the layout alone and never saved.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Group {
    pub machines: Vec<Id>,
    pub pipes: Vec<Pos>,
    // Every configured face of the machines, connected or not.
    pub ports: Vec<Port>,
    // The output faces that reach at least one destination.
    pub sources: Vec<Source>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Node {
    Machine(Id),
    Pipe(Pos),
}
impl Group {
    // The first cell among its pipes and ports. No two groups share one.
    pub fn key(&self) -> Pos {
        let port = self.ports.first().map(|p| p.pos);
        let pipe = self.pipes.first().copied();
        port.into_iter().chain(pipe).min().unwrap_or_default()
    }
    pub fn nodes(&self) -> impl Iterator<Item = Node> + '_ {
        let machines = self.machines.iter().map(|&id| Node::Machine(id));
        machines.chain(self.pipes.iter().map(|&p| Node::Pipe(p)))
    }
}

fn pairs<L: Layout>(l: &L, a: Pos, d: u8, b: Pos, e: u8) -> Vec<(u16, u16)> {
    let into = l.moved(b, e, false);
    l.moved(a, d, true)
        .into_iter()
        .filter_map(|(k, r)| Some((k, into.iter().find(|(_, q)| *q == r)?.0)))
        .collect()
}
// The neighbour behind face `d` of `a`, when the two are connected. Pipes never connect
// by standing side by side: two pipes of one kind join when each opens towards the other,
// a pipe reaches a machine face when it opens towards a port of its kind, and two
// machines connect directly when a port of one can hand something to a port of the other.
pub(super) fn linked<L: Layout>(l: &L, a: Pos, d: u8) -> Option<Pos> {
    let b = a.step(d)?;
    let e = OPP[d as usize];
    let open = |links: u8, d: u8| links & (1 << d) != 0;
    let port = |at: Pos, d: u8, carrier: Carrier| {
        l.face(at, d)
            .is_some_and(|f| f.mode != 0 && f.carrier == carrier)
    };
    let yes = match (l.cell(a), l.cell(b)) {
        (
            Cell::Pipe { carrier, links },
            Cell::Pipe {
                carrier: other,
                links: back,
            },
        ) => carrier == other && open(links, d) && open(back, e),
        (Cell::Pipe { carrier, links }, Cell::Machine(_)) => open(links, d) && port(b, e, carrier),
        (Cell::Machine(_), Cell::Pipe { carrier, links }) => open(links, e) && port(a, d, carrier),
        (Cell::Machine(x), Cell::Machine(y)) => {
            x != y && (!pairs(l, a, d, b, e).is_empty() || !pairs(l, b, e, a, d).is_empty())
        }
        _ => false,
    };
    yes.then_some(b)
}
fn node<L: Layout>(l: &L, at: Pos) -> Option<Node> {
    match l.cell(at) {
        Cell::Empty => None,
        Cell::Pipe { .. } => Some(Node::Pipe(at)),
        Cell::Machine(id) => Some(Node::Machine(id)),
    }
}
fn around<L: Layout>(l: &L, n: Node) -> Vec<Node> {
    let sides: Vec<(Pos, u8)> = match n {
        Node::Machine(id) => l.faces(id),
        Node::Pipe(at) => (0..6).map(|d| (at, d)).collect(),
    };
    sides
        .into_iter()
        .filter_map(|(at, d)| node(l, linked(l, at, d)?))
        .collect()
}
// One breadth first pass from a source face along the pipes. Every destination face is
// found once, by the first pipe run that reaches it. Returns whether a pipe was reached
// twice, which means the network has a loop.
fn walk<L: Layout>(
    l: &L,
    masks: &Map<Pos, u8>,
    start: Port,
    skip: &Set<Pos>,
    routes: &mut Vec<Route>,
) -> bool {
    // Each pipe remembers the pipe it was reached from.
    let mut back: Map<Pos, Option<Pos>> = Map::new();
    let mut queue = VecDeque::from([(start.pos, start.face, None)]);
    let mut cycle = false;
    while let Some((at, d, tail)) = queue.pop_front() {
        let Some(n) = at.step(d) else { continue };
        if skip.contains(&n) {
            continue;
        }
        match l.cell(n) {
            Cell::Pipe { .. } => {
                if back.contains_key(&n) {
                    cycle = true;
                    continue;
                }
                back.insert(n, tail);
                let mask = masks.get(&n).copied().unwrap_or(0);
                for j in 0..6 {
                    if mask & (1 << j) != 0 && j != OPP[d as usize] {
                        queue.push_back((n, j, Some(n)))
                    }
                }
            }
            // A machine never delivers to itself.
            Cell::Machine(id) if id != start.id => {
                let e = OPP[d as usize];
                let pairs = pairs(l, start.pos, start.face, n, e);
                if !pairs.is_empty() {
                    let mut cells = vec![];
                    let mut at = tail;
                    while let Some(c) = at {
                        cells.push(c);
                        at = back[&c];
                    }
                    routes.push(Route {
                        to: Port {
                            pos: n,
                            face: e,
                            id,
                        },
                        cells,
                        pairs,
                    });
                }
            }
            _ => {}
        }
    }
    cycle
}
fn search<L: Layout>(l: &L, masks: &Map<Pos, u8>, start: Port) -> Vec<Route> {
    let mut routes = vec![];
    let cyclic = walk(l, masks, start, &Set::new(), &mut routes);
    if cyclic && !routes.is_empty() {
        // One more pass for a bypass. Shared junctions and the stubs at both ends stay,
        // the runs between the first and the last junction of every route are closed.
        let junction = |c: &Pos| masks.get(c).is_some_and(|m| m.count_ones() >= 3);
        let mut skip = Set::new();
        for r in &routes {
            let mut at = r.cells.iter().enumerate().filter(|(_, c)| junction(c));
            if let (Some((first, _)), Some((last, _))) = (at.next(), at.last()) {
                skip.extend(r.cells[first + 1..last].iter().copied());
            }
        }
        if !skip.is_empty() {
            let mut more = vec![];
            walk(l, masks, start, &skip, &mut more);
            // The second pass finds again whatever did not run through a closed pipe.
            for r in more {
                if !routes.iter().any(|o| o.to == r.to && o.cells == r.cells) {
                    routes.push(r)
                }
            }
        }
    }
    // Stable, so the direct route stays ahead of its bypass.
    routes.sort_by_key(|r| r.to);
    routes
}

// The domains reachable from the seeds, ordered by `Group::key`. A domain is a connected
// set of pipes and of machines with ports: pipes join pipes and ports, machines join
// machines they touch through matching ports, and all the ports of a machine belong
// together. A lone pipe or a machine whose ports reach nothing is a domain too, so every
// pipe and port is in exactly one; a machine without ports is in none. Seeds that no
// longer exist are ignored. Passing every machine and pipe surveys the whole world.
pub fn survey<L: Layout>(l: &L, seeds: impl IntoIterator<Item = Node>) -> Vec<Group> {
    let mut seen = Set::new();
    let mut groups = vec![];
    for seed in seeds {
        let gone = matches!(seed, Node::Pipe(at) if node(l, at) != Some(seed));
        if gone || !seen.insert(seed) {
            continue;
        }
        let mut members = Set::from([seed]);
        let mut todo = vec![seed];
        while let Some(n) = todo.pop() {
            for m in around(l, n) {
                if seen.insert(m) {
                    members.insert(m);
                    todo.push(m)
                }
            }
        }
        let mut g = Group::default();
        for &n in &members {
            match n {
                Node::Machine(id) => g.machines.push(id),
                Node::Pipe(at) => g.pipes.push(at),
            }
        }
        let ports: Set<Port> = g
            .machines
            .iter()
            .flat_map(|&id| {
                let faces = l.faces(id).into_iter();
                faces.map(move |(pos, face)| Port { pos, face, id })
            })
            .collect();
        g.ports = ports.into_iter().collect();
        if g.ports.is_empty() && g.pipes.is_empty() {
            continue;
        }
        let masks: Map<Pos, u8> = g
            .pipes
            .iter()
            .map(|&at| {
                let open = (0..6).filter(|&d| linked(l, at, d).is_some());
                (at, open.fold(0, |m, d| m | 1 << d))
            })
            .collect();
        for &port in &g.ports {
            let Some(face) = l.face(port.pos, port.face) else {
                continue;
            };
            if face.mode & 2 != 0 && linked(l, port.pos, port.face).is_some() {
                let routes = search(l, &masks, port);
                if !routes.is_empty() {
                    g.sources.push(Source { port, routes })
                }
            }
        }
        groups.push(g);
    }
    groups.sort_by_key(Group::key);
    groups
}

// Everything a domain keeps for itself, and everything of it that is saved.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Domain {
    // The source face the next round starts from; none while there is no source.
    pub next: Option<Port>,
    pub pace: Pace,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Pace {
    // Awake: the tick whose logistics phase runs the next round, 1 to PERIOD ticks ahead.
    Due(u64),
    // Asleep after a round that found nothing to move and nothing waiting for credit. Its
    // cursor stays and no round runs until something wakes it; the first one is a whole
    // period after that. `since` is the tick of that last round while some port or pipe is
    // short of full credit. Those keep gaining as if the rounds went on, which is worked
    // out when the domain wakes, or DOZE ticks on, when all of it is full and `since` goes.
    Asleep { since: Option<u64> },
}
impl Domain {
    // The tick in which the domain does something by itself, if it will: its round, or
    // the last of the credit it gains asleep.
    pub fn event(&self) -> Option<u64> {
        match self.pace {
            Pace::Due(tick) => Some(tick),
            Pace::Asleep { since } => since.map(|tick| tick + DOZE),
        }
    }
    pub fn asleep(&self) -> bool {
        matches!(self.pace, Pace::Asleep { .. })
    }
}
// What a port or pipe holds after so many rounds that moved nothing through it.
pub(super) fn topped(m: Meter, rounds: u64) -> u64 {
    let cap = m.rate as u64 * BURST;
    (m.credit + m.rate as u64 * rounds.min(BURST)).min(cap)
}
pub(super) fn short(m: Meter) -> bool {
    m.credit < m.rate as u64 * BURST
}
// Where a round starts among the sources: at the face the cursor names while it is
// there. Once it is gone, at the first face past its cell and side, or the first of all
// past the end; a machine built where the named one stood does not take its turn.
fn start(group: &Group, next: Option<Port>) -> usize {
    let Some(next) = next else { return 0 };
    let sources = &group.sources;
    let before = |s: &Source| (s.port.pos, s.port.face) < (next.pos, next.face);
    let at = sources.partition_point(before);
    if sources.get(at).is_some_and(|s| s.port == next) {
        return at;
    }
    let past = |s: &Source| (s.port.pos, s.port.face) <= (next.pos, next.face);
    sources.partition_point(past) % sources.len().max(1)
}
// One delivery of a round, for whoever shows or counts them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Move {
    pub from: Port,
    pub to: Port,
    // Number of the route it took among those of the source.
    pub way: u32,
    pub out: u16,
    pub into: u16,
    pub qty: u32,
}
// Everything one round changed outside its own domain record: the write set of the
// round. It names only ports, pipes and slots of the domain that was settled.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Round {
    // New credit of every port and pipe whose credit changed.
    pub ports: Vec<(Port, u64)>,
    pub pipes: Vec<(Pos, u64)>,
    // Machine, slot, units that left and units that arrived.
    pub slots: Vec<(Id, u16, u32, u32)>,
    // Output faces whose last destination changed.
    pub served: Vec<(Port, Port)>,
    pub moves: Vec<Move>,
    // Nothing moved and nothing would with all the credit there can be: wherever a source
    // slot held something, the slot it goes to had no room. Nothing changes that but a
    // change to what the machines of the domain hold, or to the domain itself.
    pub idle: bool,
}
impl Round {
    pub fn commit<S: Store>(&self, store: &mut S) {
        for &(p, credit) in &self.ports {
            store.set_port(p, credit)
        }
        for &(p, credit) in &self.pipes {
            store.set_pipe(p, credit)
        }
        for &(id, slot, out, into) in &self.slots {
            if out != 0 {
                store.take(id, slot, out)
            }
            if into != 0 {
                store.give(id, slot, into)
            }
        }
        for &(from, to) in &self.served {
            store.set_served(from, to)
        }
    }
}
struct Tally {
    // Of the stock at the start of the round, what has not left yet.
    left: u32,
    // Of the room at the start of the round, what has not been filled yet.
    room: u32,
    out: u32,
    into: u32,
}
fn tally<'a, G: Goods>(
    slots: &'a mut Map<(Id, u16), Tally>,
    goods: &G,
    id: Id,
    slot: u16,
) -> &'a mut Tally {
    slots.entry((id, slot)).or_insert_with(|| Tally {
        left: goods.stock(id, slot),
        room: goods.space(id, slot),
        out: 0,
        into: 0,
    })
}
fn units(credit: u64) -> u32 {
    (credit / COST).min(u32::MAX as u64) as u32
}
// One round of one domain. Every port of its machines and every pipe gains its rate in
// credit first. Then each source face, starting from the domain's cursor, offers what its
// slots held when the round began to its destinations, starting after the one it served
// last. Nothing received in the round can leave in it, and room freed in the round is not
// filled in it. The round touches nothing but the domain's own record: what it changes
// elsewhere comes back as its write set, for the caller to commit.
pub fn settle<G: Goods>(group: &Group, domain: &mut Domain, goods: &G) -> Round {
    let n = group.sources.len();
    let start = start(group, domain.next);
    let turns = (0..n).map(|k| &group.sources[(start + k) % n]);
    let sources = turns.map(|s| (s.port, &s.routes[..]));
    let (ports, pipes) = (group.ports.iter().copied(), group.pipes.iter().copied());
    let round = round(ports, pipes, sources, goods);
    if n != 0 {
        domain.next = Some(group.sources[(start + 1) % n].port)
    }
    round
}
// The same for any way of keeping a domain: its ports, its pipes, and its source faces
// with their routes, in the order they take their turns this round.
fn round<'a, G: Goods>(
    all: impl Iterator<Item = Port>,
    cells: impl Iterator<Item = Pos>,
    sources: impl Iterator<Item = (Port, &'a [Route])>,
    goods: &G,
) -> Round {
    let fill = |m: Meter| (m.credit, topped(m, 1));
    let mut ports: Map<Port, (u64, u64)> = Map::new();
    for p in all {
        ports.insert(p, fill(goods.port(p)));
    }
    let mut pipes: Map<Pos, (u64, u64)> = Map::new();
    for p in cells {
        pipes.insert(p, fill(goods.pipe(p)));
    }
    let mut slots: Map<(Id, u16), Tally> = Map::new();
    let mut round = Round::default();
    let mut wet = false;
    for (from, routes) in sources {
        let before = goods.served(from);
        let m = routes.len();
        let first = routes.partition_point(|r| Some(r.to) <= before) % m;
        let mut last = None;
        for j in 0..m {
            let way = (first + j) % m;
            let route = &routes[way];
            for &(out, into) in &route.pairs {
                let mut qty = tally(&mut slots, goods, from.id, out).left;
                qty = qty.min(tally(&mut slots, goods, route.to.id, into).room);
                wet |= qty != 0;
                qty = qty
                    .min(units(ports[&from].1))
                    .min(units(ports[&route.to].1));
                for c in &route.cells {
                    qty = qty.min(units(pipes[c].1))
                }
                if qty == 0 {
                    continue;
                }
                let cost = qty as u64 * COST;
                // A pipe shared by many routes pays once for each unit that passes.
                for c in &route.cells {
                    pipes.get_mut(c).unwrap().1 -= cost
                }
                ports.get_mut(&from).unwrap().1 -= cost;
                ports.get_mut(&route.to).unwrap().1 -= cost;
                let t = tally(&mut slots, goods, from.id, out);
                t.left -= qty;
                t.out += qty;
                let t = tally(&mut slots, goods, route.to.id, into);
                t.room -= qty;
                t.into += qty;
                last = Some(route.to);
                round.moves.push(Move {
                    from,
                    to: route.to,
                    way: way as u32,
                    out,
                    into,
                    qty,
                });
            }
        }
        if let Some(to) = last.filter(|&to| Some(to) != before) {
            round.served.push((from, to))
        }
    }
    round.idle = !wet;
    let changed = |(was, now): (u64, u64)| (was != now).then_some(now);
    round.ports = ports
        .into_iter()
        .filter_map(|(p, c)| Some((p, changed(c)?)))
        .collect();
    round.pipes = pipes
        .into_iter()
        .filter_map(|(p, c)| Some((p, changed(c)?)))
        .collect();
    round.slots = slots
        .into_iter()
        .filter(|(_, t)| t.out != 0 || t.into != 0)
        .map(|((id, slot), t)| (id, slot, t.out, t.into))
        .collect();
    round
}
