// The domains of a running world, kept in step with the layout a change at a time.
// `survey` says what they have to be; this reaches the same answer without walking
// more than the change can reach. Rules: docs/architecture/open-world-flow.md.
//
// Pipes joined to each other form a patch. The routes of an output face depend only on
// the patch it opens onto and on the faces around that patch, so a change redoes the
// patches it touches and nothing else. Domains are the connected parts of a coarser graph
// whose knots are patches and machines, and whether a change splits or joins domains is
// settled there, without looking at single cells.
use super::*;
use crate::open::hash;
use std::cell::{OnceCell, RefCell};
use std::fmt::Write;
use std::ops::Bound;
use std::sync::Arc;

const NONE: u32 = u32::MAX;

// A machine with ports, or a patch of pipes. Knots are numbered by where they happen to
// sit in memory, so nothing that leaves this file may depend on the numbers.
#[derive(Default)]
struct Knot {
    machine: Option<Id>,
    // The domain it is in, by its place in `doms`.
    dom: u32,
    // The knots it is connected to. One may be named more than once.
    adj: Vec<u32>,
    // Of a machine, its configured faces. Of a patch, the faces its pipes open onto.
    ports: Vec<Port>,
    graph: Option<Box<Graph>>,
    // Of a machine, its output faces that reach something.
    routes: Map<Port, Ways>,
    // Made or redone by the change in progress.
    fresh: bool,
    // Marks of the search for what the change left connected.
    seen: u64,
    group: u32,
}

struct Ways {
    outs: Vec<(u16, Res)>,
    target: Target,
}
enum Target {
    Direct(Arc<Plan>),
    Pipe { patch: u32, root: u32 },
}

struct Pipe {
    at: Pos,
    junction: bool,
    // Packed in face order. Machine faces count towards junctions, never as edges.
    adjacent: [u32; 6],
}
struct Sink {
    port: Port,
    end: u32,
    slots: Vec<(u16, Res)>,
}
struct Graph {
    pipes: Vec<Pipe>,
    sinks: Vec<Sink>,
    // Some(id) if only this machine takes the resource, None if several do.
    receivers: Map<Res, Option<Id>>,
    cyclic: bool,
    // Of a patch without loops, the way from every pipe to the first one. There is only
    // one way between any two pipes, so the tree of any other root is this one with the
    // way between the two turned round, and no source needs a tree of its own.
    tree: OnceCell<Vec<u32>>,
    // Of a patch without loops, where the goods of a source can go, by what it sends.
    lists: RefCell<VecDeque<Listed>>,
    cache: RefCell<VecDeque<(Port, Arc<Plan>)>>,
}
type Listed = (Vec<(u16, Res)>, Arc<List>);
const CACHE: usize = 16;
// Credit a round has not read yet. No pipe holds that much.
const UNREAD: (u64, u64) = (u64::MAX, u64::MAX);

#[derive(Default, Debug, PartialEq, Eq)]
struct List {
    legs: Vec<Leg>,
    pairs: Vec<(u16, u16)>,
}
impl List {
    // The places of the faces of a machine, which sends nothing to itself. In order.
    fn own(&self, ports: &[Port]) -> Vec<usize> {
        let find = |p: &Port| self.legs.binary_search_by_key(p, |l| l.to).ok();
        let mut own: Vec<_> = ports.iter().filter_map(find).collect();
        own.sort_unstable();
        own
    }
}
#[derive(Default, Debug, PartialEq, Eq)]
struct Plan {
    back: Vec<u32>,
    bypass: Vec<u32>,
    list: List,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Leg {
    to: Port,
    end: u32,
    alt: bool,
    pairs: std::ops::Range<usize>,
}
// The way back to the source from every pipe of its patch: the trees of its plan, or the
// one tree of the patch, turned round along the pipes `turned` says in this turn.
enum Trees<'a> {
    Own(&'a Plan),
    Shared {
        tree: &'a [u32],
        turned: &'a [(u32, u32)],
        turn: u32,
    },
}
impl Trees<'_> {
    fn back(&self, alt: bool, i: u32) -> u32 {
        match *self {
            Trees::Own(plan) if alt => plan.bypass[i as usize],
            Trees::Own(plan) => plan.back[i as usize],
            Trees::Shared { tree, turned, turn } => match turned[i as usize] {
                (t, next) if t == turn => next,
                _ => tree[i as usize],
            },
        }
    }
    fn path(&self, leg: &Leg) -> impl Iterator<Item = u32> + '_ {
        let alt = leg.alt;
        std::iter::successors((leg.end != NONE).then_some(leg.end), move |&i| {
            let parent = self.back(alt, i);
            (parent != i).then_some(parent)
        })
    }
    // Credit only decreases during a turn. The cells from a destination to a
    // blockage share that blockage in this tree, but not necessarily in the other.
    fn limit(
        &self,
        leg: &Leg,
        dead: &mut [bool],
        mut qty: u32,
        mut available: impl FnMut(usize) -> u32,
    ) -> u32 {
        for i in self.path(leg) {
            let left = match dead[i as usize] {
                true => 0,
                false => available(i as usize),
            };
            qty = qty.min(left);
            if qty == 0 {
                for j in self.path(leg) {
                    dead[j as usize] = true;
                    if j == i {
                        break;
                    }
                }
                return 0;
            }
        }
        qty
    }
}
fn direct<L: Layout>(l: &L, port: Port, pos: Pos, id: Id) -> Option<Ways> {
    let face = OPP[port.face as usize];
    let pairs = pairs(l, port.pos, port.face, pos, face);
    if pairs.is_empty() {
        return None;
    }
    let outs = l
        .moved(port.pos, port.face, true)
        .into_iter()
        .filter(|(k, _)| pairs.iter().any(|p| p.0 == *k))
        .collect();
    let leg = Leg {
        to: Port { pos, face, id },
        end: NONE,
        alt: false,
        pairs: 0..pairs.len(),
    };
    let plan = Plan {
        list: List {
            legs: vec![leg],
            pairs,
        },
        ..Default::default()
    };
    Some(Ways {
        outs,
        target: Target::Direct(Arc::new(plan)),
    })
}

impl Graph {
    fn new<L: Layout>(l: &L, masks: Map<Pos, u8>, ports: &[Port]) -> Self {
        let mut pipes: Vec<_> = masks
            .iter()
            .map(|(&at, mask)| Pipe {
                at,
                junction: mask.count_ones() >= 3,
                adjacent: [NONE; 6],
            })
            .collect();
        let mut edges = 0;
        for (i, (at, mask)) in masks.into_iter().enumerate() {
            let mut n = 0;
            for d in 0..6 {
                if mask & (1 << d) == 0 {
                    continue;
                }
                let next = at.step(d).unwrap();
                if let Ok(j) = pipes.binary_search_by_key(&next, |p| p.at) {
                    pipes[i].adjacent[n] = j as u32;
                    n += 1;
                }
            }
            edges += n;
        }
        let mut graph = Graph {
            cyclic: edges / 2 >= pipes.len(),
            pipes,
            sinks: vec![],
            receivers: Map::new(),
            tree: OnceCell::new(),
            lists: RefCell::default(),
            cache: RefCell::default(),
        };
        for &port in ports {
            let slots = l.moved(port.pos, port.face, false);
            if slots.is_empty() {
                continue;
            }
            for &(_, r) in &slots {
                let owner = graph.receivers.entry(r).or_insert(Some(port.id));
                if *owner != Some(port.id) {
                    *owner = None
                }
            }
            let end = graph.index(port.pos.step(port.face).unwrap());
            graph.sinks.push(Sink { port, end, slots });
        }
        graph
    }
    fn index(&self, at: Pos) -> u32 {
        self.pipes.binary_search_by_key(&at, |p| p.at).unwrap() as u32
    }
    fn source<L: Layout>(&self, l: &L, patch: u32, at: Pos, port: Port) -> Option<Ways> {
        // All pipes in the patch communicate. Reachability needs no search.
        let mut outs = l.moved(port.pos, port.face, true);
        outs.retain(|&(_, r)| {
            self.receivers
                .get(&r)
                .is_some_and(|&id| id != Some(port.id))
        });
        (!outs.is_empty()).then(|| Ways {
            outs,
            target: Target::Pipe {
                patch,
                root: self.index(at),
            },
        })
    }
    fn plan(&self, port: Port, root: u32, outs: &[(u16, Res)]) -> Arc<Plan> {
        if let Some((_, plan)) = self.cache.borrow().iter().find(|(p, _)| *p == port) {
            return plan.clone();
        }
        let mut order = Vec::with_capacity(self.pipes.len());
        let mut plan = Plan {
            back: self.walk(root, &[], &mut order),
            bypass: vec![],
            list: self.list(outs, Some(port.id)),
        };
        if self.cyclic {
            self.bypasses(root, &mut plan, &mut order);
        }
        let plan = Arc::new(plan);
        let mut cache = self.cache.borrow_mut();
        if cache.len() == CACHE {
            cache.pop_front();
        }
        cache.push_back((port, plan.clone()));
        plan
    }
    // The faces that take any of these goods, but for those of one machine.
    fn list(&self, outs: &[(u16, Res)], but: Option<Id>) -> List {
        let mut list = List::default();
        for sink in &self.sinks {
            if Some(sink.port.id) == but {
                continue;
            }
            let start = list.pairs.len();
            for &(k, r) in outs {
                if let Some(&(into, _)) = sink.slots.iter().find(|s| s.1 == r) {
                    list.pairs.push((k, into))
                }
            }
            if list.pairs.len() > start {
                list.legs.push(Leg {
                    to: sink.port,
                    end: sink.end,
                    alt: false,
                    pairs: start..list.pairs.len(),
                });
            }
        }
        list
    }
    // The same for every source that sends these goods, with its own faces left in.
    fn listed(&self, outs: &[(u16, Res)]) -> Arc<List> {
        let mut lists = self.lists.borrow_mut();
        if let Some((_, list)) = lists.iter().find(|(o, _)| o == outs) {
            return list.clone();
        }
        let list = Arc::new(self.list(outs, None));
        if lists.len() == CACHE {
            lists.pop_front();
        }
        lists.push_back((outs.to_vec(), list.clone()));
        list
    }
    fn tree(&self) -> &[u32] {
        self.tree.get_or_init(|| self.walk(0, &[], &mut vec![]))
    }
    // Turn the tree of the patch round to this root, for one turn.
    fn turn(&self, root: u32, turned: &mut Vec<(u32, u32)>, turn: u32) {
        let tree = self.tree();
        turned.resize(tree.len(), (0, 0));
        let (mut at, mut from) = (root, root);
        loop {
            turned[at as usize] = (turn, from);
            let next = tree[at as usize];
            if next == at {
                break;
            }
            (from, at) = (at, next)
        }
    }
    // Mark on enqueue. Omitting terminal machine faces cannot change the FIFO order
    // of the pipes, and a destination face has exactly one neighbouring pipe.
    fn walk(&self, root: u32, skip: &[bool], order: &mut Vec<u32>) -> Vec<u32> {
        let mut back = vec![NONE; self.pipes.len()];
        order.clear();
        order.push(root);
        back[root as usize] = root;
        let mut i = 0;
        while i < order.len() {
            let at = order[i];
            i += 1;
            for next in self.pipes[at as usize].adjacent {
                if next == NONE {
                    break;
                }
                let j = next as usize;
                if back[j] == NONE && (skip.is_empty() || !skip[j]) {
                    back[j] = at;
                    order.push(next)
                }
            }
        }
        back
    }
    fn bypasses(&self, root: u32, plan: &mut Plan, order: &mut Vec<u32>) {
        // The union of the open intervals between the outermost junctions:
        // a strict junction ancestor and a strict junction descendant on a route.
        let n = self.pipes.len();
        let mut used = vec![false; n];
        let mut below = vec![false; n];
        for leg in &plan.list.legs {
            used[leg.end as usize] = true
        }
        for &i in order[1..].iter().rev() {
            let i = i as usize;
            if used[i] {
                let p = plan.back[i] as usize;
                used[p] = true;
                below[p] |= below[i] || self.pipes[i].junction;
            }
        }
        let mut above = vec![false; n];
        let mut skip = vec![false; n];
        let mut crossed = vec![false; n];
        for &i in &order[1..] {
            let i = i as usize;
            let p = plan.back[i] as usize;
            above[i] = above[p] || self.pipes[p].junction;
            skip[i] = above[i] && below[i];
            crossed[i] = crossed[p] || skip[i];
        }
        if !skip.contains(&true) {
            return;
        }
        plan.bypass = self.walk(root, &skip, order);
        // Removing vertices preserves the first shortest path whenever it survives.
        for leg in std::mem::take(&mut plan.list.legs) {
            let end = leg.end as usize;
            let alt = crossed[end] && plan.bypass[end] != NONE;
            plan.list.legs.push(leg);
            if alt {
                plan.list.legs.push(Leg {
                    alt: true,
                    ..plan.list.legs.last().unwrap().clone()
                })
            }
        }
    }
}
#[test]
fn evicted_tree_is_rebuilt_identically() {
    let port = |i: usize| Port {
        pos: Pos::new(i as i32, 0, 0),
        face: 1,
        id: Id(i as u64 + 1),
    };
    let pipes = (0..=CACHE)
        .map(|i| {
            let mut adjacent = [NONE; 6];
            if i < CACHE {
                adjacent[0] = i as u32 + 1;
            }
            if i > 0 {
                adjacent[usize::from(i < CACHE)] = i as u32 - 1;
            }
            Pipe {
                at: Pos::new(i as i32, 1, 0),
                junction: true,
                adjacent,
            }
        })
        .collect();
    let graph = Graph {
        pipes,
        sinks: vec![Sink {
            port: Port {
                pos: Pos::new(CACHE as i32, 2, 0),
                face: 3,
                id: Id(1000),
            },
            end: CACHE as u32,
            slots: vec![(7, 1)],
        }],
        receivers: Map::new(),
        cyclic: false,
        tree: OnceCell::new(),
        lists: RefCell::default(),
        cache: RefCell::default(),
    };
    let get = |i| graph.plan(port(i), i as u32, &[(2, 1)]);
    let first = get(0);
    assert!(Arc::ptr_eq(&first, &get(0)));
    for i in 1..=CACHE {
        get(i);
        assert!(graph.cache.borrow().len() <= CACHE);
    }
    let again = get(0);
    assert!(!Arc::ptr_eq(&again, &first));
    assert_eq!(again, first);
    assert_eq!(graph.cache.borrow().len(), CACHE);
}

// What a round of a domain has to look at: the ports and pipes short of full credit, and
// the source faces with something to send. Everything else comes out of a round as it
// went in. Worked out from the goods when a round first needs it, kept in step by the
// rounds and by `stir`, and dropped when the members of the domain change.
struct Hot {
    ports: Set<Port>,
    pipes: Set<Pos>,
    ready: Set<Port>,
}
struct Dom {
    id: Id,
    state: Domain,
    // Every configured face of its machines, its source faces among them, and its
    // patches by their first pipe.
    ports: Set<Port>,
    sources: Set<Port>,
    patches: Set<Pos>,
    // The digest of its members, worked out when first asked for and kept until the
    // members change.
    members: OnceCell<String>,
    hot: Option<Hot>,
}
impl Dom {
    fn size(&self) -> usize {
        self.ports.len() + self.patches.len()
    }
    fn first(&self) -> Option<Pos> {
        let port = self.ports.first().map(|p| p.pos);
        port.into_iter().chain(self.patches.first().copied()).min()
    }
}
// Which domains a change of topology ended and which it began, so their records can be
// deleted and written with the change.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Changes {
    pub ended: Vec<Id>,
    pub begun: Vec<Id>,
}
// The source face a round starts from: the one the cursor names while it is there. Once
// it is gone, the first past its cell and side, or the first of all past the end; a
// machine built where the named one stood does not take its turn.
fn resolve(sources: &Set<Port>, next: Option<Port>) -> Option<Port> {
    let first = sources.first().copied();
    let Some(next) = next else { return first };
    if sources.contains(&next) {
        return Some(next);
    }
    let past = Port {
        id: Id(u64::MAX),
        ..next
    };
    let after = sources.range((Bound::Excluded(past), Bound::Unbounded));
    after.copied().next().or(first)
}

// The digest of the members of a domain: the hash of the array of `[z,y,x,0]` for every
// pipe and `[z,y,x,1,face,"id"]` for every port, in the order of the numbers. A cell
// holds either a pipe or faces of one machine, so merging the two sorted lists by cell
// sorts the whole.
fn digest<'a>(ports: impl Iterator<Item = &'a Port>, pipes: &[Pos]) -> String {
    let mut all = String::from("[");
    let mut pipes = pipes.iter().peekable();
    let mut ports = ports.peekable();
    while pipes.peek().is_some() || ports.peek().is_some() {
        let pipe = pipes.next_if(|&at| ports.peek().is_none_or(|p| *at < p.pos));
        if all.len() > 1 {
            all.push(',')
        }
        match pipe {
            Some(at) => write!(all, "[{},{},{},0]", at.z, at.y, at.x),
            None => {
                let Port { pos, face, id } = ports.next().unwrap();
                let Pos { x, y, z } = pos;
                write!(all, "[{z},{y},{x},1,{face},\"{}\"]", id.0)
            }
        }
        .unwrap()
    }
    all.push(']');
    hash(all.as_bytes())
}

// All domains of a world.
#[derive(Default)]
pub struct Flow {
    knots: Vec<Knot>,
    spare: Vec<u32>,
    doms: Vec<Option<Dom>>,
    free: Vec<u32>,
    // Where the knot of a machine, the patch of a pipe and a domain are.
    machines: Map<Id, u32>,
    pipes: Map<Pos, u32>,
    ids: Map<Id, u32>,
    // Every domain that does something by itself, by the tick it does it in: its next
    // round, or the last of the credit it gains asleep.
    due: Set<(u64, Id)>,
    epoch: u64,
    // Rounds walk the whole domain, the way `settle` is written down.
    plain: bool,
    // No domain goes to sleep.
    restless: bool,
}
impl Flow {
    pub fn new() -> Self {
        Self::default()
    }
    fn dom(&self, id: Id) -> Option<&Dom> {
        self.doms[*self.ids.get(&id)? as usize].as_ref()
    }
    // Every domain with its state, by id.
    pub fn domains(&self) -> impl Iterator<Item = (Id, Domain)> + '_ {
        self.ids.keys().map(|&id| (id, self.dom(id).unwrap().state))
    }
    pub fn len(&self) -> usize {
        self.ids.len()
    }
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }
    pub fn domain(&self, id: Id) -> Option<Domain> {
        Some(self.dom(id)?.state)
    }
    // The domain a pipe or a machine with ports is in.
    pub fn home(&self, node: Node) -> Option<Id> {
        let knot = match node {
            Node::Machine(id) => self.machines.get(&id),
            Node::Pipe(at) => self.pipes.get(&at),
        };
        let dom = self.knots[*knot? as usize].dom;
        Some(self.doms[dom as usize].as_ref()?.id)
    }
    pub fn asleep(&self, id: Id) -> bool {
        self.dom(id).is_some_and(|d| d.state.asleep())
    }
    // The next tick in which a domain does something by itself. None while all of them
    // sleep with nothing left to gain.
    pub fn next(&self) -> Option<u64> {
        self.due.first().map(|e| e.0)
    }
    // Settle every round the way the reference does, for comparing against.
    pub fn plain(&mut self) {
        self.plain = true;
        for dom in self.doms.iter_mut().flatten() {
            dom.hot = None
        }
    }
    // Keep every domain awake, as the rules were before domains slept.
    pub fn restless(&mut self) {
        self.restless = true
    }
    // The domains that do something in the logistics phase of `tick`, by id.
    pub fn due(&self, tick: u64) -> Vec<Id> {
        let all = self.due.range((tick, Id(0))..=(tick, Id(u64::MAX)));
        all.map(|&(_, id)| id).collect()
    }
    // The first cell among a domain's pipes and ports: `Group::key`.
    pub fn first(&self, id: Id) -> Option<Pos> {
        self.dom(id)?.first()
    }
    fn patch_pipes<'a>(&'a self, dom: &'a Dom) -> impl Iterator<Item = Pos> + 'a {
        let patches = dom
            .patches
            .iter()
            .map(|at| &self.knots[self.pipes[at] as usize]);
        patches.flat_map(|k| k.graph.as_ref().unwrap().pipes.iter().map(|p| p.at))
    }
    // The digest of a domain's members as its record carries it, worked out when first
    // asked for and kept until the members change.
    pub fn members(&self, id: Id) -> Option<&str> {
        let dom = self.dom(id)?;
        let text = dom.members.get_or_init(|| {
            let mut pipes: Vec<Pos> = self.patch_pipes(dom).collect();
            pipes.sort_unstable();
            digest(dom.ports.iter(), &pipes)
        });
        Some(text)
    }
    // A domain's topology in the form `survey` gives it, for comparing and inspecting.
    pub fn group(&self, id: Id) -> Option<Group> {
        let dom = self.dom(id)?;
        let mut g = Group {
            ports: dom.ports.iter().copied().collect(),
            pipes: self.patch_pipes(dom).collect(),
            ..Default::default()
        };
        g.pipes.sort_unstable();
        g.machines = g.ports.iter().map(|p| p.id).collect();
        g.machines.sort_unstable();
        g.machines.dedup();
        for &port in &dom.sources {
            let (pipes, plan) = self.plan(port);
            let trees = Trees::Own(&plan);
            let routes = plan
                .list
                .legs
                .iter()
                .map(|leg| Route {
                    to: leg.to,
                    cells: trees.path(leg).map(|i| pipes[i as usize].at).collect(),
                    pairs: plan.list.pairs[leg.pairs.clone()].to_vec(),
                })
                .collect();
            g.sources.push(Source { port, routes })
        }
        Some(g)
    }
    fn ways(&self, port: Port) -> &Ways {
        &self.knots[self.machines[&port.id] as usize].routes[&port]
    }
    fn plan(&self, port: Port) -> (&[Pipe], Arc<Plan>) {
        let ways = self.ways(port);
        match &ways.target {
            Target::Direct(plan) => (&[], plan.clone()),
            Target::Pipe { patch, root } => {
                let graph = self.knots[*patch as usize].graph.as_ref().unwrap();
                (&graph.pipes, graph.plan(port, *root, &ways.outs))
            }
        }
    }
    // The pipes a move of the last tick took, from its destination back to its source.
    pub fn way(&self, m: &Move) -> Vec<Pos> {
        let ways = self.ways(m.from);
        if let Target::Pipe { patch, root } = ways.target {
            let graph = self.knots[patch as usize].graph.as_ref().unwrap();
            if !graph.cyclic {
                let list = graph.listed(&ways.outs);
                let mut way = m.way as usize;
                for own in list.own(&self.knots[self.machines[&m.from.id] as usize].ports) {
                    way += usize::from(own <= way)
                }
                let mut turned = vec![];
                graph.turn(root, &mut turned, 1);
                let trees = Trees::Shared {
                    tree: graph.tree(),
                    turned: &turned,
                    turn: 1,
                };
                let path = trees.path(&list.legs[way]);
                return path.map(|i| graph.pipes[i as usize].at).collect();
            }
        }
        let (pipes, plan) = self.plan(m.from);
        let path = Trees::Own(&plan);
        let path = path.path(&plan.list.legs[m.way as usize]);
        path.map(|i| pipes[i as usize].at).collect()
    }
    // The domains of whatever the given cells are connected to, side by side.
    pub fn reached<L: Layout>(&self, l: &L, cells: &[Pos]) -> Set<Id> {
        let sides = cells.iter().flat_map(|&at| (0..6).map(move |d| (at, d)));
        sides
            .filter_map(|(at, d)| self.home(node(l, linked(l, at, d)?)?))
            .collect()
    }
    fn set_pace(&mut self, slot: u32, pace: Pace) {
        let dom = self.doms[slot as usize].as_mut().unwrap();
        if let Some(tick) = dom.state.event() {
            self.due.remove(&(tick, dom.id));
        }
        dom.state.pace = pace;
        if let Some(tick) = dom.state.event() {
            self.due.insert((tick, dom.id));
        }
    }
    fn heat<G: Goods>(&mut self, slot: u32, goods: &G) {
        let dom = self.doms[slot as usize].as_ref().unwrap();
        if dom.hot.is_some() {
            return;
        }
        let ports = dom.ports.iter().copied();
        let ready = dom.sources.iter().copied();
        let hot = Hot {
            ports: ports.filter(|&p| short(goods.port(p))).collect(),
            pipes: self
                .patch_pipes(dom)
                .filter(|&at| short(goods.pipe(at)))
                .collect(),
            ready: ready.filter(|&p| self.stocked(p, goods)).collect(),
        };
        self.doms[slot as usize].as_mut().unwrap().hot = Some(hot)
    }
    fn stocked<G: Goods>(&self, port: Port, goods: &G) -> bool {
        let outs = &self.ways(port).outs;
        outs.iter().any(|&(k, _)| goods.stock(port.id, k) != 0)
    }
    // A machine holds something else than it did, by anything but a round of its domain:
    // which of its faces have something to send is looked at again.
    pub fn stir<G: Goods>(&mut self, id: Id, goods: &G) {
        let Some(&k) = self.machines.get(&id) else {
            return;
        };
        let knot = &self.knots[k as usize];
        let dom = self.doms.get_mut(knot.dom as usize);
        let Some(hot) = dom.and_then(|d| d.as_mut()?.hot.as_mut()) else {
            return;
        };
        for (&port, ways) in &knot.routes {
            if ways.outs.iter().any(|&(k, _)| goods.stock(id, k) != 0) {
                hot.ready.insert(port);
            } else {
                hot.ready.remove(&port);
            }
        }
    }
    // Give every port and pipe of a domain the credit of so many rounds that moved
    // nothing.
    fn top_up<S: Store>(&mut self, slot: u32, rounds: u64, store: &mut S) {
        if rounds == 0 {
            return;
        }
        if !self.plain {
            self.heat(slot, &*store)
        }
        let dom = self.doms[slot as usize].as_ref().unwrap();
        let (ports, pipes): (Vec<Port>, Vec<Pos>) = match &dom.hot {
            Some(hot) => (
                hot.ports.iter().copied().collect(),
                hot.pipes.iter().copied().collect(),
            ),
            None => (
                dom.ports.iter().copied().collect(),
                self.patch_pipes(dom).collect(),
            ),
        };
        let (mut full_ports, mut full_pipes) = (vec![], vec![]);
        for p in ports {
            let m = store.port(p);
            let now = topped(m, rounds);
            if now != m.credit {
                store.set_port(p, now)
            }
            if now == m.rate as u64 * BURST {
                full_ports.push(p)
            }
        }
        for at in pipes {
            let m = store.pipe(at);
            let now = topped(m, rounds);
            if now != m.credit {
                store.set_pipe(at, now)
            }
            if now == m.rate as u64 * BURST {
                full_pipes.push(at)
            }
        }
        if let Some(hot) = self.doms[slot as usize].as_mut().unwrap().hot.as_mut() {
            for p in full_ports {
                hot.ports.remove(&p);
            }
            for at in full_pipes {
                hot.pipes.remove(&at);
            }
        }
    }
    // Wake a domain at the end of tick `tick`, or within it once its logistics are done:
    // what it gained asleep is written out, and its next round is a whole period away.
    // Returns whether it slept. Everything that changes what the machines of a sleeping
    // domain hold, or the domain itself, has to wake it.
    pub fn wake<S: Store>(&mut self, id: Id, tick: u64, store: &mut S) -> bool {
        let Some(&slot) = self.ids.get(&id) else {
            return false;
        };
        let dom = self.doms[slot as usize].as_ref().unwrap();
        let Pace::Asleep { since } = dom.state.pace else {
            return false;
        };
        if let Some(since) = since {
            self.top_up(slot, (tick - since) / PERIOD as u64, store)
        }
        self.set_pace(slot, Pace::Due(tick + PERIOD as u64));
        true
    }

    fn knot(&mut self) -> u32 {
        let new = Knot {
            dom: NONE,
            fresh: true,
            ..Default::default()
        };
        match self.spare.pop() {
            Some(k) => {
                self.knots[k as usize] = new;
                k
            }
            None => {
                self.knots.push(new);
                self.knots.len() as u32 - 1
            }
        }
    }
    fn slot(&mut self, dom: Dom) -> u32 {
        match self.free.pop() {
            Some(s) => {
                self.doms[s as usize] = Some(dom);
                s
            }
            None => {
                self.doms.push(Some(dom));
                self.doms.len() as u32 - 1
            }
        }
    }
    // Take a knot out of its domain, or put one that is in none into a domain.
    fn detach(&mut self, k: u32) {
        let knot = &mut self.knots[k as usize];
        let dom = self.doms[knot.dom as usize].as_mut().unwrap();
        knot.dom = NONE;
        if knot.machine.is_some() {
            for p in &knot.ports {
                dom.ports.remove(p);
            }
            for p in knot.routes.keys() {
                dom.sources.remove(p);
            }
        } else {
            dom.patches
                .remove(&knot.graph.as_ref().unwrap().pipes[0].at);
        }
    }
    fn attach(&mut self, k: u32, slot: u32) {
        let knot = &mut self.knots[k as usize];
        let dom = self.doms[slot as usize].as_mut().unwrap();
        knot.dom = slot;
        if knot.machine.is_some() {
            dom.ports.extend(knot.ports.iter().copied());
            dom.sources.extend(knot.routes.keys().copied());
        } else {
            dom.patches.insert(knot.graph.as_ref().unwrap().pipes[0].at);
        }
    }

    // Bring the domains in line with the layout after it changed. `seeds` names every
    // machine and pipe that was built, removed or set up differently, removed ones
    // included; naming more, up to the whole world, changes nothing. A pipe or machine
    // that was there before and is there now counts as the same member. `tick` is the
    // last tick that was completed and `id` hands out new ids. This belongs to the
    // command phase.
    //
    // A domain whose remaining members stay one domain, joined by nothing that was in
    // another, keeps its id, cursor and phase whatever it gained or lost. Every other
    // resulting domain gets a new id, in the order of `Group::key`, the earliest round
    // among the domains it has members of, and the cursor of the one of them with the
    // smallest id. A domain made only of new members has its first round a full period
    // after `tick`.
    pub fn refresh<L: Layout>(
        &mut self,
        l: &L,
        seeds: impl IntoIterator<Item = Node>,
        tick: u64,
        mut id: impl FnMut() -> Id,
    ) -> Changes {
        let mut job = Job::default();
        let mut dissolve = Set::new();
        let mut touched = Set::new();
        for seed in seeds {
            match seed {
                Node::Pipe(at) => {
                    // What it was joined to goes with its patch, and what it is joined
                    // to now is found when its patch is put together again.
                    dissolve.extend(self.pipes.get(&at).copied());
                    if matches!(l.cell(at), Cell::Pipe { .. }) {
                        job.pending.push(at)
                    }
                }
                Node::Machine(i) => {
                    touched.insert(i);
                    // What it was connected to, and what it is connected to now.
                    if let Some(&k) = self.machines.get(&i) {
                        for &a in &self.knots[k as usize].adj {
                            match self.knots[a as usize].machine {
                                Some(o) => drop(touched.insert(o)),
                                None => drop(dissolve.insert(a)),
                            }
                        }
                    }
                    for (at, d) in l.faces(i) {
                        let Some(n) = linked(l, at, d) else { continue };
                        match l.cell(n) {
                            Cell::Machine(o) => drop(touched.insert(o)),
                            _ => dissolve.extend(self.pipes.get(&n).copied()),
                        }
                    }
                }
            }
        }
        job.machines = touched;
        for k in dissolve {
            self.dissolve(l, k, &mut job)
        }
        // Join the loose pipes into patches again.
        let mut patches = vec![];
        while let Some(at) = job.pending.pop() {
            if !self.pipes.contains_key(&at) {
                patches.push(self.patch(l, at, &mut job))
            }
        }
        // Machines: forget the ones without ports, take the others out of their domains
        // and note which faces they have now.
        let mut knots = patches.clone();
        for i in std::mem::take(&mut job.machines) {
            let old = self.machines.get(&i).copied();
            if let Some(k) = old {
                let slot = self.knots[k as usize].dom;
                self.note(slot, &mut job);
                self.detach(k);
                job.parents.insert(k, Set::from([slot]));
            }
            let mut faces = l.faces(i);
            faces.sort_unstable();
            if faces.is_empty() {
                if let Some(k) = old {
                    self.machines.remove(&i);
                    job.parents.remove(&k);
                    job.freed.push(k)
                }
                continue;
            }
            let k = old.unwrap_or_else(|| self.knot());
            self.machines.insert(i, k);
            let knot = &mut self.knots[k as usize];
            knot.machine = Some(i);
            let ports = faces
                .into_iter()
                .map(|(pos, face)| Port { pos, face, id: i });
            knot.ports = ports.collect();
            knots.push(k)
        }
        // Connections and routes of everything the change reached.
        for &k in &knots {
            let ports = std::mem::take(&mut self.knots[k as usize].ports);
            if self.knots[k as usize].machine.is_none() {
                let adj = ports.iter().map(|p| self.machines[&p.id]).collect();
                self.knots[k as usize].adj = adj;
                self.knots[k as usize].ports = ports;
                continue;
            }
            let mut old = std::mem::take(&mut self.knots[k as usize].routes);
            let (mut adj, mut routes) = (vec![], Map::new());
            for &port in &ports {
                let Some(n) = linked(l, port.pos, port.face) else {
                    continue;
                };
                let sends = l.face(port.pos, port.face).is_some_and(|f| f.mode & 2 != 0);
                let found = match l.cell(n) {
                    Cell::Machine(o) => {
                        adj.push(self.machines[&o]);
                        if sends {
                            direct(l, port, n, o)
                        } else {
                            None
                        }
                    }
                    _ => {
                        let p = self.pipes[&n];
                        adj.push(p);
                        let patch = &self.knots[p as usize];
                        // A patch the change did not reach leaves the routes into it as
                        // they were.
                        if !sends {
                            None
                        } else if patch.fresh {
                            patch.graph.as_ref().unwrap().source(l, p, n, port)
                        } else {
                            old.remove(&port)
                        }
                    }
                };
                if let Some(found) = found {
                    routes.insert(port, found);
                }
            }
            let knot = &mut self.knots[k as usize];
            (knot.adj, knot.routes, knot.ports) = (adj, routes, ports);
        }
        let groups = self.sort(&knots);
        let changes = self.assign(&knots, groups, &mut job, tick, &mut id);
        for &k in &knots {
            self.knots[k as usize].fresh = false
        }
        for k in job.freed {
            self.knots[k as usize] = Knot {
                dom: NONE,
                ..Default::default()
            };
            self.spare.push(k)
        }
        changes
    }
    // Remember what a domain was before the change reached it. It is awake: the caller
    // wakes whatever a change reaches before it gets here.
    fn note(&mut self, slot: u32, job: &mut Job) {
        let dom = self.doms[slot as usize].as_mut().unwrap();
        debug_assert!(!dom.state.asleep());
        dom.hot = None;
        job.olds.entry(slot).or_insert((dom.id, dom.state));
    }
    // Take a patch apart. Its pipes that are still there wait to be joined again.
    fn dissolve<L: Layout>(&mut self, l: &L, k: u32, job: &mut Job) {
        let slot = self.knots[k as usize].dom;
        self.note(slot, job);
        self.detach(k);
        let knot = &self.knots[k as usize];
        for pipe in &knot.graph.as_ref().unwrap().pipes {
            let at = pipe.at;
            self.pipes.remove(&at);
            if matches!(l.cell(at), Cell::Pipe { .. }) {
                job.was.insert(at, slot);
                job.pending.push(at)
            }
        }
        for &a in &knot.adj {
            job.machines.extend(self.knots[a as usize].machine)
        }
        job.freed.push(k)
    }
    // The patch of a loose pipe: everything joined to it, pipe by pipe.
    fn patch<L: Layout>(&mut self, l: &L, at: Pos, job: &mut Job) -> u32 {
        let k = self.knot();
        let (mut masks, mut ports, mut parents) = (Map::new(), Set::new(), Set::new());
        let mut todo = vec![at];
        self.pipes.insert(at, k);
        while let Some(a) = todo.pop() {
            parents.extend(job.was.get(&a).copied());
            let mut mask = 0;
            for d in 0..6u8 {
                let Some(n) = linked(l, a, d) else { continue };
                mask |= 1 << d;
                if let Cell::Machine(id) = l.cell(n) {
                    let face = OPP[d as usize];
                    ports.insert(Port { pos: n, face, id });
                    continue;
                }
                match self.pipes.get(&n) {
                    Some(&j) if j == k => continue,
                    // A patch nobody named, joined by a pipe that changed.
                    Some(&j) => self.dissolve(l, j, job),
                    None => {}
                }
                self.pipes.insert(n, k);
                todo.push(n)
            }
            masks.insert(a, mask);
        }
        job.machines.extend(ports.iter().map(|p| p.id));
        job.parents.insert(k, parents);
        let knot = &mut self.knots[k as usize];
        knot.ports = ports.into_iter().collect();
        knot.graph = Some(Box::new(Graph::new(l, masks, &knot.ports)));
        k
    }
    // Which of the knots the change reached are still connected to each other, by way
    // of anything. Every one of them searches outwards a step at a time, and searches
    // that meet become one. It ends when at most one search is still going: the others
    // have seen all there is of their part. Returns, for each part, the knots among
    // `knots` by their index, the other knots it found, and whether it saw all of itself.
    fn sort(&mut self, knots: &[u32]) -> Vec<(Vec<usize>, Vec<u32>, bool)> {
        self.epoch += 1;
        let n = knots.len();
        let mut up: Vec<usize> = (0..n).collect();
        fn find(up: &mut [usize], mut i: usize) -> usize {
            while up[i] != i {
                up[i] = up[up[i]];
                i = up[i]
            }
            i
        }
        let mut queues: Vec<Vec<u32>> = knots.iter().map(|&k| vec![k]).collect();
        let mut found: Vec<Vec<u32>> = vec![vec![]; n];
        for (i, &k) in knots.iter().enumerate() {
            let knot = &mut self.knots[k as usize];
            (knot.seen, knot.group) = (self.epoch, i as u32)
        }
        let mut open = n;
        let mut turn: VecDeque<usize> = (0..n).collect();
        while open > 1 {
            let i = turn.pop_front().unwrap();
            if up[i] != i {
                continue;
            }
            let Some(k) = queues[i].pop() else {
                open -= 1;
                continue;
            };
            let adj = std::mem::take(&mut self.knots[k as usize].adj);
            let mut root = i;
            for &a in &adj {
                let other = &mut self.knots[a as usize];
                if other.seen != self.epoch {
                    (other.seen, other.group) = (self.epoch, root as u32);
                    queues[root].push(a);
                    found[root].push(a);
                    continue;
                }
                let j = find(&mut up, other.group as usize);
                if j == root {
                    continue;
                }
                // A search that has ended saw its whole part, so one that is met is
                // still going. The smaller joins the larger.
                let size = |i: usize| queues[i].len() + found[i].len();
                let (big, small) = if size(j) > size(root) {
                    (j, root)
                } else {
                    (root, j)
                };
                up[small] = big;
                let (queue, seen) = (
                    std::mem::take(&mut queues[small]),
                    std::mem::take(&mut found[small]),
                );
                queues[big].extend(queue);
                found[big].extend(seen);
                open -= 1;
                root = big
            }
            self.knots[k as usize].adj = adj;
            if up[i] == i {
                turn.push_back(i)
            }
        }
        let mut parts: Map<usize, (Vec<usize>, Vec<u32>, bool)> = Map::new();
        for i in 0..n {
            let root = find(&mut up, i);
            let part = parts.entry(root).or_insert_with(|| {
                let whole = queues[root].is_empty();
                (vec![], std::mem::take(&mut found[root]), whole)
            });
            part.0.push(i)
        }
        parts.into_values().collect()
    }
    // Give every part a domain.
    fn assign(
        &mut self,
        knots: &[u32],
        groups: Vec<(Vec<usize>, Vec<u32>, bool)>,
        job: &mut Job,
        tick: u64,
        id: &mut impl FnMut() -> Id,
    ) -> Changes {
        // The domains each part has remaining members of, and in how many parts each
        // of those domains ended up.
        let parents: Vec<Set<u32>> = groups
            .iter()
            .map(|(own, ..)| {
                let of = |i: &usize| job.parents.get(&knots[*i]).into_iter().flatten();
                own.iter().flat_map(of).copied().collect()
            })
            .collect();
        let mut children: Map<u32, u32> = Map::new();
        for &p in parents.iter().flatten() {
            *children.entry(p).or_default() += 1
        }
        let blank = |state: Domain| Dom {
            id: Id(0),
            state,
            ports: Set::new(),
            sources: Set::new(),
            patches: Set::new(),
            members: OnceCell::new(),
            hot: None,
        };
        let mut begun = vec![];
        let (mut used, mut lasting) = (Set::new(), Set::new());
        for (g, (own, found, whole)) in groups.iter().enumerate() {
            let first = parents[g].first().copied();
            let kept = first.filter(|p| parents[g].len() == 1 && children[p] == 1);
            let oldest = parents[g].iter().min_by_key(|p| job.olds[p].0);
            let fresh = tick + PERIOD as u64;
            let rounds = parents[g].iter().map(|p| match job.olds[p].1.pace {
                Pace::Due(due) => due,
                Pace::Asleep { .. } => fresh,
            });
            let state = Domain {
                next: oldest.and_then(|p| job.olds[p].1.next),
                pace: Pace::Due(rounds.min().unwrap_or(fresh)),
            };
            let slot = if let Some(p) = kept {
                p
            } else if *whole || first.is_none() {
                let slot = self.slot(blank(state));
                for &k in found {
                    self.detach(k);
                    self.attach(k, slot)
                }
                slot
            } else {
                // Whatever else is in the domains this part has members of is its own, or
                // is taken out by a part that saw all of itself. The largest takes in
                // the others.
                let size = |&p: &u32| (self.doms[p as usize].as_ref().unwrap().size(), p);
                let base = parents[g].iter().map(size).max().unwrap().1;
                for &p in parents[g].iter().filter(|&&p| p != base) {
                    let dom = self.doms[p as usize].take().unwrap();
                    let machines = dom.ports.iter().map(|port| self.machines[&port.id]);
                    let patches = dom.patches.iter().map(|at| self.pipes[at]);
                    for k in machines.chain(patches).collect::<Vec<_>>() {
                        self.knots[k as usize].dom = base
                    }
                    let into = self.doms[base as usize].as_mut().unwrap();
                    into.ports.extend(dom.ports);
                    into.sources.extend(dom.sources);
                    into.patches.extend(dom.patches);
                    self.free.push(p);
                    used.insert(p);
                }
                self.doms[base as usize].as_mut().unwrap().state = state;
                base
            };
            used.insert(slot);
            for &i in own {
                self.attach(knots[i], slot)
            }
            let dom = self.doms[slot as usize].as_mut().unwrap();
            dom.members = OnceCell::new();
            dom.hot = None;
            // The cursor always names a source that is there.
            dom.state.next = resolve(&dom.sources, dom.state.next);
            // Pipes that lead to no port have nothing to do and no use for credit: they
            // sleep from the start, until a change gives them a port.
            if dom.ports.is_empty() && !self.restless && !dom.state.asleep() {
                if let (Some(_), Some(tick)) = (kept, dom.state.event()) {
                    self.due.remove(&(tick, dom.id));
                }
                dom.state.pace = Pace::Asleep { since: None }
            }
            match kept {
                Some(p) => drop(lasting.insert(p)),
                None => begun.push((dom.first().unwrap(), slot)),
            }
        }
        let mut changes = Changes::default();
        for (&slot, &(old, state)) in &job.olds {
            if lasting.contains(&slot) {
                continue;
            }
            changes.ended.push(old);
            self.ids.remove(&old);
            if let Some(tick) = state.event() {
                self.due.remove(&(tick, old));
            }
            // A domain nothing is left of.
            if !used.contains(&slot) {
                let gone = self.doms[slot as usize].take();
                debug_assert!(gone.is_some_and(|d| d.size() == 0));
                self.free.push(slot)
            }
        }
        changes.ended.sort_unstable();
        begun.sort_unstable();
        for (_, slot) in begun {
            let new = id();
            let dom = self.doms[slot as usize].as_mut().unwrap();
            dom.id = new;
            self.ids.insert(new, slot);
            if let Some(tick) = dom.state.event() {
                self.due.insert((tick, new));
            }
            changes.begun.push(new)
        }
        changes
    }

    // The domains of a world loaded at the end of `tick`. `seeds` names every machine
    // and pipe; `saved` lists each domain's id, state and first cell. Fails unless the
    // saved domains are exactly the ones the layout has, each with a cursor and a pace
    // it could have: a round within a period, or a sleep nothing in it speaks against.
    pub fn load<L: Layout + Goods>(
        l: &L,
        seeds: impl IntoIterator<Item = Node>,
        tick: u64,
        saved: impl IntoIterator<Item = (Id, Domain, Pos)>,
    ) -> Result<Self, &'static str> {
        let mut flow = Self::new();
        let mut n = 0;
        flow.refresh(l, seeds, tick, || {
            n += 1;
            Id(n)
        });
        let mut slots: Map<Pos, u32> = Map::new();
        for (&id, &slot) in &flow.ids {
            slots.insert(flow.first(id).unwrap(), slot);
        }
        flow.ids.clear();
        flow.due.clear();
        for (id, state, first) in saved {
            let slot = slots.remove(&first).ok_or("network")?;
            let dom = flow.doms[slot as usize].as_mut().unwrap();
            let fits = resolve(&dom.sources, state.next) == state.next;
            let timed = match state.pace {
                Pace::Due(due) => (1..=PERIOD as u64).contains(&due.saturating_sub(tick)),
                Pace::Asleep { since } => since.is_none_or(|s| s <= tick && tick - s < DOZE),
            };
            if id == Id(0) || !timed || !fits {
                return Err("network");
            }
            (dom.id, dom.state) = (id, state);
            if flow.ids.insert(id, slot).is_some() {
                return Err("network");
            }
            if let Some(tick) = state.event() {
                flow.due.insert((tick, id));
            }
        }
        if !slots.is_empty() {
            return Err("network");
        }
        for (id, state) in flow.domains() {
            if let Pace::Asleep { since } = state.pace {
                let dom = flow.dom(id).unwrap();
                let gains = !dom.ports.is_empty()
                    && (dom.ports.iter().any(|&p| short(l.port(p)))
                        || flow.patch_pipes(dom).any(|at| short(l.pipe(at))));
                let wet = dom.sources.iter().any(|&from| {
                    if !flow.stocked(from, l) {
                        return false;
                    }
                    let (_, plan) = flow.plan(from);
                    plan.list.legs.iter().any(|leg| {
                        plan.list.pairs[leg.pairs.clone()]
                            .iter()
                            .any(|&(out, into)| {
                                l.stock(from.id, out) != 0 && l.space(leg.to.id, into) != 0
                            })
                    })
                });
                if wet || gains != since.is_some() {
                    return Err("network");
                }
            }
        }
        Ok(flow)
    }
    // One round the way the reference settles it, on the domain laid out as a survey
    // would. Returns the round, the cursor after it and whether any credit is short of
    // full once it is committed.
    fn slow<S: Store>(&mut self, slot: u32, store: &mut S) -> (Round, Option<Port>, bool) {
        let dom = self.doms[slot as usize].as_ref().unwrap();
        let group = self.group(dom.id).unwrap();
        let mut state = dom.state;
        let round = settle(&group, &mut state, &*store);
        round.commit(store);
        (round, state.next, gains(&group, &*store))
    }
    // The same round, looking only at what can make a difference: the ports and pipes
    // short of full credit, and the source faces that hold something. A face without
    // credit for a single unit is left as soon as it is known to be waiting for it.
    fn quick<S: Store>(&mut self, slot: u32, store: &mut S) -> (Round, Option<Port>, bool) {
        self.heat(slot, &*store);
        let goods = &*store;
        let dom = self.doms[slot as usize].as_ref().unwrap();
        let hot = dom.hot.as_ref().unwrap();
        let fill = |m: Meter| (m.credit, topped(m, 1));
        let same = |m: Meter| (m.credit, m.credit);
        // The hot sets already supply the ledgers in key order.
        let mut ports: Map<_, _> = hot
            .ports
            .iter()
            .map(|&p| (p, fill(goods.port(p))))
            .collect();
        // Of the patches that were looked at, the credit of their pipes by their place, read
        // when first asked for.
        let mut banks: Map<u32, Vec<(u64, u64)>> = Map::new();
        let mut turned: Map<u32, Vec<(u32, u32)>> = Map::new();
        let mut slots: Map<(Id, u16), Tally> = Map::new();
        let mut round = Round::default();
        let mut wet = false;
        let first = resolve(&dom.sources, dom.state.next);
        let mut next = None;
        if let Some(first) = first {
            let after = (Bound::Excluded(first), Bound::Unbounded);
            let after = dom.sources.range(after).next();
            next = after.or(dom.sources.first()).copied();
        }
        let turns = first.into_iter().flat_map(|first| {
            let rest = hot.ready.range(..first);
            hot.ready.range(first..).chain(rest).copied()
        });
        for (turn, from) in (1..).zip(turns) {
            let machine = &self.knots[self.machines[&from.id] as usize];
            let ways = &machine.routes[&from];
            let patch = match ways.target {
                Target::Pipe { patch, root } => {
                    let graph = self.knots[patch as usize].graph.as_ref().unwrap();
                    Some((patch, graph, root))
                }
                Target::Direct(_) => None,
            };
            let cells = patch.map_or(&[][..], |p| &p.1.pipes[..]);
            let root = patch.map(|p| p.2 as usize);
            let mut none = vec![];
            let bank = match patch {
                Some((patch, ..)) => banks
                    .entry(patch)
                    .or_insert_with(|| vec![UNREAD; cells.len()]),
                None => &mut none,
            };
            let read = |bank: &mut [(u64, u64)], i: usize| {
                if bank[i] == UNREAD {
                    bank[i] = fill(goods.pipe(cells[i].at))
                }
                bank[i].1
            };
            // A dry first pipe rules out every path, but even a dry source
            // must still check for room until the domain is known to be busy.
            let mut own = units(
                ports
                    .entry(from)
                    .or_insert_with(|| same(goods.port(from)))
                    .1,
            );
            let dry = own == 0 || root.is_some_and(|i| units(read(bank, i)) == 0);
            if dry && wet {
                continue;
            }
            let (plan, shared);
            let (list, trees, mine) = match patch {
                Some((patch, graph, root)) if !graph.cyclic => {
                    shared = graph.listed(&ways.outs);
                    let turned = turned.entry(patch).or_default();
                    graph.turn(root, turned, turn);
                    let trees = Trees::Shared {
                        tree: graph.tree(),
                        turned,
                        turn,
                    };
                    (&*shared, trees, shared.own(&machine.ports))
                }
                _ => {
                    plan = self.plan(from).1;
                    (&plan.list, Trees::Own(&plan), vec![])
                }
            };
            let mut blocked = [vec![], vec![]];
            let routes = &list.legs;
            let before = goods.served(from);
            let m = routes.len();
            let start = routes.partition_point(|r| Some(r.to) <= before) % m;
            let mut last = None;
            'ways: for j in 0..m {
                let way = (start + j) % m;
                let route = &routes[way];
                let dead = &mut blocked[route.alt as usize];
                if dead.is_empty() {
                    dead.resize(cells.len(), false)
                }
                if wet && dead.get(route.end as usize) == Some(&true) || mine.contains(&way) {
                    continue;
                }
                for &(out, into) in &list.pairs[route.pairs.clone()] {
                    let held = tally(&mut slots, goods, from.id, out).left;
                    if held == 0 {
                        continue;
                    }
                    let room = tally(&mut slots, goods, route.to.id, into).room;
                    if room == 0 {
                        continue;
                    }
                    wet = true;
                    if dry {
                        break 'ways;
                    }
                    let to = ports
                        .entry(route.to)
                        .or_insert_with(|| same(goods.port(route.to)));
                    let qty = held.min(room).min(own).min(units(to.1));
                    if qty == 0 {
                        continue;
                    }
                    let qty = trees.limit(route, dead, qty, |i| units(read(bank, i)));
                    if qty == 0 {
                        continue;
                    }
                    let cost = qty as u64 * COST;
                    for i in trees.path(route) {
                        bank[i as usize].1 -= cost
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
                        way: (way - mine.iter().filter(|&&o| o < way).count()) as u32,
                        out,
                        into,
                        qty,
                    });
                    own -= qty;
                    if own == 0
                        || root.is_some_and(|i| bank[i].1 < COST)
                        || (qty == held
                            && ways
                                .outs
                                .iter()
                                .all(|&(k, _)| tally(&mut slots, goods, from.id, k).left == 0))
                    {
                        break 'ways;
                    }
                }
            }
            if let Some(to) = last.filter(|&to| Some(to) != before) {
                round.served.push((from, to))
            }
        }
        round.idle = !wet;
        // The pipes nothing passed gained their credit all the same.
        let mut pipes: Map<_, _> = hot
            .pipes
            .iter()
            .map(|&at| (at, fill(goods.pipe(at))))
            .collect();
        for (patch, bank) in banks {
            let cells = &self.knots[patch as usize].graph.as_ref().unwrap().pipes;
            let read = cells.iter().zip(bank).filter(|(_, c)| *c != UNREAD);
            pipes.extend(read.map(|(p, c)| (p.at, c)))
        }
        let changed = |(was, now): (u64, u64)| (was != now).then_some(now);
        let hot = self.doms[slot as usize].as_mut().unwrap();
        let hot = hot.hot.as_mut().unwrap();
        for (&p, &credit) in &ports {
            if credit.1 < goods.port(p).rate as u64 * BURST {
                hot.ports.insert(p);
            } else {
                hot.ports.remove(&p);
            }
            round.ports.extend(changed(credit).map(|now| (p, now)))
        }
        for (&at, &credit) in &pipes {
            if credit.1 < goods.pipe(at).rate as u64 * BURST {
                hot.pipes.insert(at);
            } else {
                hot.pipes.remove(&at);
            }
            round.pipes.extend(changed(credit).map(|now| (at, now)))
        }
        let low = !hot.ports.is_empty() || !hot.pipes.is_empty();
        round.slots = slots
            .into_iter()
            .filter(|(_, t)| t.out != 0 || t.into != 0)
            .map(|((id, slot), t)| (id, slot, t.out, t.into))
            .collect();
        round.commit(store);
        let mut last = None;
        for &(id, ..) in &round.slots {
            if last.replace(id) != Some(id) {
                self.stir(id, &*store)
            }
        }
        (round, next, low)
    }
    // The logistics phase of tick `tick`: every domain that is due runs its round, in the
    // order of the ids, and its write set is committed before the next one starts.
    // Domains share nothing, so the order decides nothing. A round that finds the domain
    // idle puts it to sleep; one that sleeps and has gained all it can stops counting.
    // Returns the rounds that ran. The records of the domains `due` names for the tick
    // are the ones that changed.
    pub fn step<S: Store>(&mut self, tick: u64, store: &mut S) -> Vec<(Id, Round)> {
        let mut rounds = vec![];
        for id in self.due(tick) {
            let slot = self.ids[&id];
            if self.doms[slot as usize].as_ref().unwrap().state.asleep() {
                self.top_up(slot, BURST, store);
                self.set_pace(slot, Pace::Asleep { since: None });
                continue;
            }
            let (round, next, low) = match self.plain {
                true => self.slow(slot, store),
                false => self.quick(slot, store),
            };
            let dom = self.doms[slot as usize].as_mut().unwrap();
            dom.state.next = next;
            let gains = low && !dom.ports.is_empty();
            let pace = match round.idle && !self.restless {
                true => Pace::Asleep {
                    since: gains.then_some(tick),
                },
                false => Pace::Due(tick + PERIOD as u64),
            };
            self.set_pace(slot, pace);
            rounds.push((id, round))
        }
        rounds
    }
    // Whether the domains are exactly what `survey` makes of the whole layout, with
    // every member in one domain and every index in line. `nodes` names every machine
    // and pipe. For tests: it walks the world.
    pub fn audit<L: Layout + Goods>(
        &self,
        l: &L,
        nodes: impl IntoIterator<Item = Node>,
    ) -> Result<(), String> {
        let groups = survey(l, nodes);
        if groups.len() != self.ids.len() {
            return Err(format!(
                "{} domains, {} surveyed",
                self.ids.len(),
                groups.len()
            ));
        }
        let (mut pipes, mut machines) = (0, 0);
        for g in &groups {
            let node = g.nodes().next().unwrap();
            let id = self.home(node).ok_or(format!("{node:?} is in no domain"))?;
            if let Some(stray) = g.nodes().find(|&n| self.home(n) != Some(id)) {
                return Err(format!("{stray:?} is not in domain {id:?}"));
            }
            let mine = self.group(id).unwrap();
            if mine != *g {
                return Err(format!("domain {id:?} is {mine:?}, surveyed {g:?}"));
            }
            let dom = self.dom(id).unwrap();
            if resolve(&dom.sources, dom.state.next) != dom.state.next {
                return Err(format!("domain {id:?} has a stale cursor"));
            }
            let filed = dom
                .state
                .event()
                .is_none_or(|t| self.due.contains(&(t, id)));
            if !filed || self.first(id) != Some(g.key()) {
                return Err(format!("domain {id:?} is filed wrong"));
            }
            if let Pace::Asleep { since } = dom.state.pace {
                if wet(g, l) {
                    return Err(format!("domain {id:?} sleeps on something to move"));
                }
                if gains(g, l) != since.is_some() {
                    return Err(format!("domain {id:?} sleeps with {since:?} to gain"));
                }
            }
            if let Some(hot) = &dom.hot {
                let ports = g.ports.iter().copied().filter(|&p| short(l.port(p)));
                let pipes = g.pipes.iter().copied().filter(|&at| short(l.pipe(at)));
                let ready = g
                    .sources
                    .iter()
                    .filter(|s| {
                        s.routes
                            .iter()
                            .any(|r| r.pairs.iter().any(|&(k, _)| l.stock(s.port.id, k) != 0))
                    })
                    .map(|s| s.port);
                if !hot.ports.iter().copied().eq(ports)
                    || !hot.pipes.iter().copied().eq(pipes)
                    || !hot.ready.iter().copied().eq(ready)
                {
                    return Err(format!("domain {id:?} kept a stale round"));
                }
            }
            if self.members(id) != Some(&digest(g.ports.iter(), &g.pipes)[..]) {
                return Err(format!("domain {id:?} kept a stale digest"));
            }
            pipes += g.pipes.len();
            machines += g.machines.len();
        }
        if pipes != self.pipes.len()
            || machines != self.machines.len()
            || self.due.len() != self.domains().filter(|d| d.1.event().is_some()).count()
        {
            return Err("stale entries".into());
        }
        Ok(())
    }
}
// Whether a round of the domain could move anything if it had all the credit there is.
fn wet<G: Goods>(g: &Group, goods: &G) -> bool {
    g.sources.iter().any(|s| {
        let pairs = s
            .routes
            .iter()
            .flat_map(|r| r.pairs.iter().map(|p| (r.to, p)));
        pairs.into_iter().any(|(to, &(out, into))| {
            goods.stock(s.port.id, out) != 0 && goods.space(to.id, into) != 0
        })
    })
}
// Whether a domain asleep still gains credit: one with a port, and a port or a pipe
// short of all it can have.
fn gains<G: Goods>(g: &Group, goods: &G) -> bool {
    let low = g.ports.iter().any(|&p| short(goods.port(p)))
        || g.pipes.iter().any(|&at| short(goods.pipe(at)));
    low && !g.ports.is_empty()
}
// What one change of topology has learned so far.
#[derive(Default)]
struct Job {
    // Loose pipes: of patches taken apart, or newly laid.
    pending: Vec<Pos>,
    // The domain every pipe of a patch taken apart was in.
    was: Map<Pos, u32>,
    // Machines whose connections or routes have to be worked out again.
    machines: Set<Id>,
    // Every domain the change reached, with the id and state it had.
    olds: Map<u32, (Id, Domain)>,
    // The domains each new or redone knot has remaining members of.
    parents: Map<u32, Set<u32>>,
    // Knots no longer in use, free again once the change is done.
    freed: Vec<u32>,
}
