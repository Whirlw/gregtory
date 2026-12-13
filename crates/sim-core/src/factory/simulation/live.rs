use super::*;
use crate::{Command, Edit, Update, World};
use serde_json::{json, Value};
use std::collections::VecDeque;

const OPP: [usize; 6] = [2, 3, 0, 1, 5, 4];
#[derive(Clone, Copy, Default)]
struct End {
    resource: usize,
    slot: usize,
    mode: u8,
    rate: u32,
    credit: u64,
}
impl End {
    fn compatible(self, other: Self) -> bool {
        self.resource == other.resource
            && (self.mode & 1 != 0 && other.mode & 2 != 0
                || self.mode & 2 != 0 && other.mode & 1 != 0)
    }
}
struct Unit {
    recipe: Option<String>,
    slots: Vec<Slot>,
    job: Option<Job>,
    faces: [End; 6],
    mask: u8,
    pipe: bool,
    // 0 for machines, 1 item pipe, 2 fluid pipe.
    carrier: u8,
    rate: u32,
    credit: u64,
    flow: u32,
    stopped: bool,
}
struct Path {
    to: usize,
    face: usize,
    tail: usize,
}
// Store common prefixes once per source tree, even with many destinations.
#[derive(Default)]
struct Routes {
    branches: Vec<(usize, usize)>,
    paths: Vec<Path>,
}
impl Routes {
    fn segments(&self, mut tail: usize) -> impl Iterator<Item = usize> + '_ {
        std::iter::from_fn(move || {
            let &(cell, parent) = self.branches.get(tail)?;
            tail = parent;
            Some(cell)
        })
    }
}
type Source = (usize, usize);
pub struct Live {
    world: World,
    content: String,
    reg: Registry,
    keys: Vec<String>,
    recipes: Map<String, String>,
    resources: Vec<String>,
    fluid: Vec<bool>,
    cells: Vec<Option<Box<Unit>>>,
    active: Set<usize>,
    pipes: Set<usize>,
    paths: Map<Source, Routes>,
    removed: VecDeque<Vec<(usize, Box<Unit>)>>,
    tick: u64,
    visited: usize,
}
fn neighbor([w, h, n]: [u32; 3], i: usize, d: usize) -> Option<usize> {
    let (w, h, n) = (w as usize, h as usize, n as usize);
    let z = w * h;
    match d {
        0 if i % w + 1 < w => Some(i + 1),
        1 if i / z == (i + w) / z => Some(i + w),
        2 if i % w > 0 => Some(i - 1),
        3 if i % z >= w => Some(i - w),
        4 if i / z + 1 < n => Some(i + z),
        5 if i >= z => Some(i - z),
        _ => None,
    }
}
fn mode(s: &str) -> u8 {
    match s {
        "in" => 1,
        "out" => 2,
        "both" => 3,
        _ => 0,
    }
}
impl Live {
    pub fn new(reg: Registry, scenario: Scenario, saved: Option<Value>) -> Result<Self> {
        let mut keys = vec![String::new()];
        keys.extend(reg.machines.keys().cloned());
        let resources = reg.resources.keys().cloned().collect();
        let fluid = reg.resources.values().map(|r| r.unit == "ml").collect();
        let mut recipes = Map::new();
        for r in reg.recipes.values() {
            recipes
                .entry(r.machine.clone())
                .or_insert_with(|| r.id.clone());
        }
        for n in &scenario.nodes {
            if let Some(r) = &n.recipe {
                if !reg
                    .recipes
                    .get(r)
                    .is_some_and(|recipe| recipe.machine == n.machine)
                {
                    return Err("recipe".into());
                }
            }
        }
        // Stable registry fingerprint guards in-progress batches against incompatible recipes.
        let hash = serde_json::to_vec(&reg)
            .unwrap()
            .iter()
            .fold(0xcbf29ce484222325u64, |h, b| {
                (h ^ (*b as u64)).wrapping_mul(0x100000001b3)
            });
        let content = format!("{hash:016x}");
        let backup: Option<Save> = saved
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| "save")?;
        let mut edits = vec![];
        let mut add = |i: u32, k: &String, links: u8| -> Result<()> {
            if links != 0 && reg.machines.get(k).is_none_or(|m| m.pipe.is_none()) {
                return Err("links".into());
            }
            edits.push((
                i,
                keys.binary_search(k).map_err(|_| "unknown")? as u16,
                links,
            ));
            Ok(())
        };
        if let Some(save) = &backup {
            if save.content != content
                || save.format != 1
                || save.size != scenario.size
                || save.tick >= (1u64 << 52)
            {
                return Err("save".into());
            }
            for entry in &save.entries {
                add(entry.cell, &entry.id, entry.links)?
            }
        } else {
            for (i, k, links) in &scenario.fixtures {
                add(*i, k, *links)?
            }
            for n in &scenario.nodes {
                add(n.cell, &n.machine, 0)?
            }
        }
        let mut world = World::default();
        let update = world.execute(Command::Init {
            size: scenario.size,
            kinds: (keys.len() - 1) as u16,
            edits,
        })?;
        let cells = (0..world.cells.len()).map(|_| None).collect();
        let mut sim = Self {
            content,
            world,
            reg,
            keys,
            recipes,
            resources,
            fluid,
            cells,
            active: Set::new(),
            pipes: Set::new(),
            paths: Map::new(),
            removed: VecDeque::new(),
            tick: 0,
            visited: 0,
        };
        for &(i, k, _) in &update.edits {
            sim.install(i as usize, k, None)
        }
        if let Some(save) = backup {
            sim.tick = save.tick;
            for entry in save.entries {
                sim.restore_entry(entry)?
            }
        } else {
            for n in scenario.nodes {
                if let Some(recipe) = n.recipe {
                    sim.install(
                        n.cell as usize,
                        sim.world.cells[n.cell as usize],
                        Some(&recipe),
                    )
                }
                let u = sim.cells[n.cell as usize].as_mut().unwrap();
                for (id, v) in n.initial {
                    u.slots
                        .iter_mut()
                        .find(|s| s.resource == id && s.cap >= v)
                        .ok_or("initial")?
                        .stock = v;
                }
            }
        }
        sim.repair(&update.edits);
        Ok(sim)
    }
    fn unit(&self, i: usize) -> &Unit {
        self.cells[i].as_deref().unwrap()
    }
    fn install(&mut self, i: usize, k: u16, recipe: Option<&str>) {
        self.active.remove(&i);
        self.pipes.remove(&i);
        for d in 0..6 {
            self.paths.remove(&(i, d));
        }
        if k == 0 {
            self.cells[i] = None;
            return;
        }
        let key = &self.keys[k as usize];
        let m = &self.reg.machines[key];
        let slots: Vec<_> = m
            .slots
            .iter()
            .map(|(id, &cap)| Slot {
                resource: id.clone(),
                cap,
                ..Default::default()
            })
            .collect();
        let slot = |r: &str| slots.iter().position(|s| s.resource == r).unwrap();
        let bind = |a: &Amounts| a.iter().map(|(k, &v)| (slot(k), v)).collect();
        let recipe = recipe.or_else(|| self.recipes.get(key).map(String::as_str));
        let job = recipe.map(|id| {
            let r = &self.reg.recipes[id];
            Job {
                inputs: bind(&r.inputs),
                outputs: bind(&r.outputs),
                duration: r.duration_ticks,
                power: r.energy_per_tick,
                remaining: 0,
                batches: 0,
                energy: 0,
            }
        });
        let mut faces = [End::default(); 6];
        let (mut carrier, mut rate) = (0, 0);
        if let Some(p) = &m.pipe {
            carrier = if p.carries == "fluid" { 2 } else { 1 };
            rate = p.rate;
            self.pipes.insert(i);
        } else {
            if !slots.is_empty() {
                self.active.insert(i);
            }
            for p in &m.ports {
                let d = FACES.iter().position(|&f| f == p.face).unwrap();
                faces[d] = End {
                    resource: self.resources.binary_search(&p.resource).unwrap(),
                    slot: slot(&p.resource),
                    mode: mode(&p.mode),
                    rate: p.rate,
                    credit: 0,
                };
            }
        }
        self.cells[i] = Some(Box::new(Unit {
            recipe: recipe.map(str::to_owned),
            slots,
            job,
            faces,
            pipe: m.pipe.is_some(),
            carrier,
            rate,
            mask: 0,
            credit: 0,
            flow: 0,
            stopped: false,
        }));
    }
    pub fn edit(&mut self, cmd: Command) -> Result<Value> {
        let edits = match &cmd {
            Command::Edit { edits, .. } => edits,
            Command::Undo { .. } => self.world.history.back().ok_or("history")?,
            Command::Snapshot => return self.snapshot(),
            _ => return Err("command".into()),
        };
        for &(i, k, links) in edits {
            // Only pipes carry links; machines connect through their ports.
            if links != 0
                && self
                    .keys
                    .get(k as usize)
                    .and_then(|key| self.reg.machines.get(key))
                    .is_none_or(|m| m.pipe.is_none())
            {
                return Err("links".into());
            }
            if k == 0 {
                if let Some(Some(u)) = self.cells.get(i as usize) {
                    if u.job.as_ref().is_some_and(|j| j.remaining != 0) {
                        return Err("running".into());
                    }
                    if u.slots.iter().any(|s| s.stock != 0) {
                        return Err("stock".into());
                    }
                }
            }
        }
        let undo = matches!(cmd, Command::Undo { .. });
        let update = self.world.execute(cmd)?;
        if undo {
            for (i, u) in self.removed.pop_back().unwrap() {
                if u.pipe {
                    self.pipes.insert(i);
                } else if !u.slots.is_empty() {
                    self.active.insert(i);
                }
                self.cells[i] = Some(u);
            }
        } else {
            let mut removed = vec![];
            for &(i, k, _) in &update.edits {
                if k == 0 {
                    removed.push((i as usize, self.cells[i as usize].take().unwrap()))
                }
            }
            self.removed.push_back(removed);
            if self.removed.len() > 64 {
                self.removed.pop_front();
            }
        }
        for &(i, k, _) in &update.edits {
            if !undo || k == 0 {
                self.install(i as usize, k, None)
            }
        }
        let changed = self.repair(&update.edits);
        Ok(self.patch(update, changed))
    }
    pub fn snapshot(&mut self) -> Result<Value> {
        let u = self.world.execute(Command::Snapshot)?;
        let changed = u.edits.iter().map(|&(i, ..)| i as usize).collect();
        Ok(self.patch(u, changed))
    }
    fn patch(&self, update: Update, changed: Set<usize>) -> Value {
        let masks: Vec<_> = changed
            .iter()
            .map(|&i| (i, self.cells[i].as_ref().map_or(0, |u| u.mask)))
            .collect();
        let mut v = json!(update);
        v["masks"] = json!(masks);
        let ports: Vec<_> = changed
            .iter()
            .filter(|i| self.active.contains(i))
            .map(|&i| (i, self.ports(self.unit(i))))
            .collect();
        v["ports"] = json!(ports);
        v["visited"] = json!(self.visited);
        v
    }
    // Pipes never connect by adjacency alone. Two pipes join when both carry the same
    // kind and each has its link towards the other; a pipe reaches a machine face when
    // its link points there and the port moves a resource the pipe can carry.
    // Machines side by side still connect through compatible ports.
    fn linked(&self, i: usize, d: usize, j: usize) -> bool {
        let (u, v) = (self.unit(i), self.unit(j));
        let has = |c: usize, d: usize| self.world.links[c] & (1 << d) != 0;
        let class = |e: End| match e.mode {
            0 => 0,
            _ if self.fluid[e.resource] => 2,
            _ => 1,
        };
        match (u.pipe, v.pipe) {
            (true, true) => u.carrier == v.carrier && has(i, d) && has(j, OPP[d]),
            (true, false) => has(i, d) && class(v.faces[OPP[d]]) == u.carrier,
            (false, true) => has(j, OPP[d]) && class(u.faces[d]) == v.carrier,
            (false, false) => u.faces[d].compatible(v.faces[OPP[d]]),
        }
    }
    // Only recalculate contact masks on the changed cells and their six neighbors.
    // Start on both sides of a cut so caches in both resulting components expire.
    fn repair(&mut self, edits: &[Edit]) -> Set<usize> {
        let size = self.world.size;
        let mut touched = Set::new();
        for &(i, ..) in edits {
            touched.insert(i as usize);
            for d in 0..6 {
                if let Some(n) = neighbor(size, i as usize, d) {
                    touched.insert(n);
                }
            }
        }
        for &i in &touched {
            if self.cells[i].is_some() {
                let mut mask = 0;
                for d in 0..6 {
                    if let Some(j) = neighbor(size, i, d).filter(|&j| self.cells[j].is_some()) {
                        if self.linked(i, d, j) {
                            mask |= 1 << d
                        }
                    }
                }
                self.cells[i].as_mut().unwrap().mask = mask;
            }
        }
        let mut seen = touched.clone();
        let mut todo: Vec<_> = seen.iter().copied().collect();
        while let Some(i) = todo.pop() {
            if let Some(u) = &self.cells[i] {
                if u.pipe {
                    for d in 0..6 {
                        if u.mask & (1 << d) != 0 {
                            let n = neighbor(size, i, d).unwrap();
                            if seen.insert(n) {
                                todo.push(n)
                            }
                        }
                    }
                } else {
                    for d in 0..6 {
                        self.paths.remove(&(i, d));
                    }
                }
            }
        }
        self.visited = seen.len();
        for &i in &seen {
            if let Some(u) = &self.cells[i] {
                if !u.pipe {
                    for d in 0..6 {
                        if u.mask & (1 << d) != 0 && u.faces[d].mode & 2 != 0 {
                            let routes = self.search(i, d);
                            if !routes.paths.is_empty() {
                                self.paths.insert((i, d), routes);
                            }
                        }
                    }
                }
            }
        }
        touched
    }
    fn search(&self, start: usize, face: usize) -> Routes {
        let mut routes = Routes::default();
        let cyclic = self.walk(start, face, &mut routes, &Set::new());
        if cyclic && !routes.paths.is_empty() {
            // One extra traversal for a bypass. Keep shared junctions and terminal
            // stubs, skip straight runs between branch points on the primary paths.
            let mut skip = Set::new();
            for path in &routes.paths {
                let chain: Vec<_> = routes.segments(path.tail).collect();
                let mut junctions = chain
                    .iter()
                    .enumerate()
                    .filter(|(_, i)| self.unit(**i).mask.count_ones() >= 3);
                if let (Some((first, _)), Some((last, _))) = (junctions.next(), junctions.last()) {
                    skip.extend(chain[first + 1..last].iter().copied());
                }
            }
            if !skip.is_empty() {
                self.walk(start, face, &mut routes, &skip);
            }
        }
        routes
    }
    fn walk(&self, start: usize, face: usize, routes: &mut Routes, skip: &Set<usize>) -> bool {
        let resource = self.unit(start).faces[face].resource;
        let mut queue = VecDeque::from([(start, face, usize::MAX)]);
        let mut seen = Set::new();
        let mut cycle = false;
        while let Some((i, d, tail)) = queue.pop_front() {
            let n = neighbor(self.world.size, i, d).unwrap();
            if n == start || skip.contains(&n) {
                continue;
            }
            let v = self.unit(n);
            if v.pipe {
                if !seen.insert(n) {
                    cycle = true;
                    continue;
                }
                let next = routes.branches.len();
                routes.branches.push((n, tail));
                for j in 0..6 {
                    if v.mask & (1 << j) != 0 && j != OPP[d] {
                        queue.push_back((n, j, next))
                    }
                }
            } else if v.faces[OPP[d]].mode & 1 != 0 && v.faces[OPP[d]].resource == resource {
                routes.paths.push(Path {
                    to: n,
                    face: OPP[d],
                    tail,
                });
            }
        }
        cycle
    }
}

impl Live {
    fn transfer(&mut self) {
        for &i in &self.active {
            let u = self.cells[i].as_mut().unwrap();
            for s in &mut u.slots {
                s.available = s.stock;
                s.space = s.cap - s.stock - s.reserved;
            }
            for p in &mut u.faces {
                p.credit = (p.credit + p.rate as u64).min(p.rate as u64 * 5)
            }
        }
        for &i in &self.pipes {
            let u = self.cells[i].as_mut().unwrap();
            let rate = u.rate as u64;
            u.credit = (u.credit + rate).min(rate * 5);
            u.flow = 0;
        }
        let round = (self.tick / 4 - 1) as usize;
        let len = self.paths.len();
        if len == 0 {
            return;
        }
        // Rotate source and sink start positions. Each visited segment pays once,
        // across all sources, directions and destinations.
        for (&(i, d), routes) in self.paths.iter().cycle().skip(round % len).take(len) {
            let paths = &routes.paths;
            for j in 0..paths.len() {
                let path = &paths[(j + round) % paths.len()];
                let a = self.unit(i).faces[d];
                let b = self.unit(path.to).faces[path.face];
                let mut qty = self.unit(i).slots[a.slot]
                    .available
                    .min((a.credit / 5) as u32);
                if qty == 0 {
                    break;
                }
                qty = qty
                    .min(self.unit(path.to).slots[b.slot].space)
                    .min((b.credit / 5) as u32);
                if qty == 0 {
                    continue;
                }
                for p in routes.segments(path.tail) {
                    qty = qty.min((self.unit(p).credit / 5) as u32);
                    if qty == 0 {
                        break;
                    }
                }
                if qty == 0 {
                    continue;
                }
                let cost = qty as u64 * 5;
                for p in routes.segments(path.tail) {
                    let pipe = self.cells[p].as_mut().unwrap();
                    pipe.credit -= cost;
                    pipe.flow += qty
                }
                let src = self.cells[i].as_mut().unwrap();
                src.faces[d].credit -= cost;
                src.slots[a.slot].stock -= qty;
                src.slots[a.slot].available -= qty;
                let dest = self.cells[path.to].as_mut().unwrap();
                dest.faces[path.face].credit -= cost;
                dest.slots[b.slot].stock += qty;
                dest.slots[b.slot].space -= qty;
            }
        }
    }
    pub fn step(&mut self) {
        self.tick += 1;
        if self.tick % 4 == 0 {
            self.transfer()
        }
        for &i in &self.active {
            let u = self.cells[i].as_mut().unwrap();
            if let Some(j) = &mut u.job {
                if !u.stopped || j.remaining > 0 {
                    advance(j, &mut u.slots)
                }
            }
        }
    }
    pub fn inventory(&self, i: usize) -> Value {
        if let Some(Some(u)) = self.cells.get(i) {
            return json!(u
                .slots
                .iter()
                .map(|s| (&s.resource, s.stock))
                .collect::<Map<_, _>>());
        }
        Value::Null
    }
    pub fn status(&self, index: Option<usize>) -> Value {
        let mut v = json!({"tick":self.tick,"index":index,"sources":self.paths.len(),"visited":self.visited});
        if let Some(i) = index.filter(|&i| self.cells.get(i).is_some_and(Option::is_some)) {
            let u = self.unit(i);
            let mut slots = Map::new();
            for s in &u.slots {
                slots.insert(&s.resource,json!({"stock":s.stock,"reserved":s.reserved,"produced":s.produced,"cap":s.cap}));
            }
            let mut reason = json!(null);
            if let Some(j) = &u.job {
                if j.remaining == 0 && !u.stopped {
                    if let Some(&(s, n)) = j
                        .outputs
                        .iter()
                        .find(|&&(s, n)| u.slots[s].cap - u.slots[s].stock < n)
                    {
                        reason = json!([
                            "blocked",
                            u.slots[s].resource,
                            n - (u.slots[s].cap - u.slots[s].stock)
                        ])
                    } else if let Some(&(s, n)) =
                        j.inputs.iter().find(|&&(s, n)| u.slots[s].stock < n)
                    {
                        reason = json!(["missing", u.slots[s].resource, n - u.slots[s].stock])
                    }
                }
                v["job"] = json!({"recipe":u.recipe,"remaining":j.remaining,"duration":j.duration,"batches":j.batches,"reason":reason});
            }
            v["slots"] = json!(slots);
            v["ports"] = json!(self.ports(u));
            v["mask"] = json!(u.mask);
            v["links"] = json!(self.world.links[i]);
            v["flow"] = json!(u.flow);
            v["stopped"] = json!(u.stopped);
        }
        v
    }
    fn ports(&self, u: &Unit) -> Vec<Option<Config>> {
        u.faces
            .iter()
            .map(|e| {
                if e.mode == 0 {
                    None
                } else {
                    Some(Config {
                        resource: self.resources[e.resource].clone(),
                        mode: e.mode,
                        rate: e.rate,
                        credit: e.credit,
                    })
                }
            })
            .collect()
    }
    fn endpoint(&self, u: &Unit, c: &Config) -> Result<End> {
        if c.mode == 0 || c.mode > 3 || c.rate == 0 || c.credit > c.rate as u64 * 5 {
            return Err("port".into());
        }
        let slot = u
            .slots
            .iter()
            .position(|s| s.resource == c.resource)
            .ok_or("port")?;
        Ok(End {
            resource: self
                .resources
                .binary_search(&c.resource)
                .map_err(|_| "port")?,
            mode: c.mode,
            rate: c.rate,
            credit: c.credit,
            slot,
        })
    }
    pub fn configure(&mut self, i: usize, d: usize, c: Option<Config>) -> Result<Value> {
        if d >= 6 || !self.active.contains(&i) {
            return Err("port".into());
        }
        let mut e = match c {
            Some(c) => self.endpoint(self.unit(i), &c)?,
            None => End::default(),
        };
        e.credit = 0;
        self.cells[i].as_mut().unwrap().faces[d] = e;
        let changed = self.repair(&[(i as u32, 0, 0)]);
        let mut v = self.patch(
            Update {
                size: self.world.size,
                base: Some(self.world.version),
                version: self.world.version,
                edits: vec![],
                undo: !self.world.history.is_empty(),
            },
            changed,
        );
        v["configured"] = json!(true);
        Ok(v)
    }
    pub fn stop(&mut self, i: usize) -> Result<()> {
        let u = self
            .cells
            .get_mut(i)
            .and_then(Option::as_mut)
            .ok_or("empty")?;
        u.stopped = !u.stopped;
        Ok(())
    }
}
#[derive(Deserialize, Serialize)]
pub struct Config {
    resource: String,
    mode: u8,
    rate: u32,
    #[serde(default)]
    credit: u64,
}
#[derive(Deserialize, Serialize)]
struct Entry {
    cell: u32,
    id: String,
    #[serde(default)]
    links: u8,
    recipe: Option<String>,
    stock: Amounts,
    produced: Map<String, u64>,
    remaining: u32,
    batches: u64,
    energy: u64,
    ports: Vec<Option<Config>>,
    credit: u64,
    stopped: bool,
}
#[derive(Deserialize, Serialize)]
struct Save {
    content: String,
    format: u32,
    size: [u32; 3],
    tick: u64,
    entries: Vec<Entry>,
}
impl Live {
    pub fn save(&self) -> Value {
        let mut entries = vec![];
        for (i, c) in self.cells.iter().enumerate() {
            if let Some(u) = c {
                let j = u.job.as_ref();
                entries.push(Entry {
                    cell: i as u32,
                    id: self.keys[self.world.cells[i] as usize].clone(),
                    links: self.world.links[i],
                    recipe: u.recipe.clone(),
                    stock: u
                        .slots
                        .iter()
                        .map(|s| (s.resource.clone(), s.stock))
                        .collect(),
                    produced: u
                        .slots
                        .iter()
                        .map(|s| (s.resource.clone(), s.produced))
                        .collect(),
                    remaining: j.map_or(0, |j| j.remaining),
                    batches: j.map_or(0, |j| j.batches),
                    energy: j.map_or(0, |j| j.energy),
                    ports: if u.pipe { vec![] } else { self.ports(u) },
                    credit: u.credit,
                    stopped: u.stopped,
                });
            }
        }
        json!(Save {
            content: self.content.clone(),
            format: 1,
            size: self.world.size,
            tick: self.tick,
            entries
        })
    }
    fn restore_entry(&mut self, e: Entry) -> Result<()> {
        let i = e.cell as usize;
        if let Some(id) = &e.recipe {
            if !self.reg.recipes.get(id).is_some_and(|r| r.machine == e.id) {
                return Err("save".into());
            }
            self.install(i, self.world.cells[i], Some(id))
        }
        let u = self.unit(i);
        if u.recipe != e.recipe || u.slots.len() != e.stock.len() || e.credit > u.rate as u64 * 5 {
            return Err("save".into());
        }
        let mut faces = u.faces;
        if !u.pipe {
            if e.ports.len() != 6 {
                return Err("save".into());
            }
            for (d, c) in e.ports.iter().enumerate() {
                faces[d] = match c {
                    Some(c) => self.endpoint(u, c)?,
                    None => End::default(),
                }
            }
        }
        let u = self.cells[i].as_mut().unwrap();
        u.faces = faces;
        u.credit = e.credit;
        u.stopped = e.stopped;
        if let Some(j) = &mut u.job {
            if e.remaining >= j.duration {
                return Err("save".into());
            }
            j.remaining = e.remaining;
            j.energy = e.energy;
            j.batches = e.batches;
            if j.remaining > 0 {
                for &(s, n) in &j.outputs {
                    u.slots[s].reserved = n
                }
            }
        }
        for s in &mut u.slots {
            s.stock = *e.stock.get(&s.resource).ok_or("save")?;
            s.produced = *e.produced.get(&s.resource).ok_or("save")?;
            if s.stock > s.cap - s.reserved {
                return Err("save".into());
            }
        }
        Ok(())
    }
}
