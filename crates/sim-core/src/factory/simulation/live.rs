use super::*;
use crate::{flat, offsets, rotated, Command, Placement, Update, World};
use serde_json::{json, Value};
use std::collections::VecDeque;

const OPP: [usize; 6] = [2, 3, 0, 1, 5, 4];
// The resource of a face that moves any item its machine has a slot for.
const ANY: usize = usize::MAX;
#[derive(Clone, Copy, Default)]
struct End {
    resource: usize,
    slot: usize,
    mode: u8,
    rate: u32,
    credit: u64,
}
fn rotate([w, h, _]: Size, [x, y, z]: Size, face: &str, r: i64) -> (Size, usize) {
    let c = match r {
        1 => [h - 1 - y, x, z],
        2 => [w - 1 - x, h - 1 - y, z],
        3 => [y, w - 1 - x, z],
        _ => [x, y, z],
    };
    let d = direction(face);
    (c, if d < 4 { (d + r as usize) % 4 } else { d })
}
// What moved through a pipe cell during one window: the total, the sides it entered and
// left by. Presentation only; never saved or read by rules.
#[derive(Clone, Copy, Default)]
struct Flow {
    qty: u32,
    ins: u8,
    outs: u8,
}
// Transfers per window: five transfers of four ticks is one second. Reports cover the
// last SPAN finished windows, because machines hand over whole batches and a pipe that
// is in use can sit idle for seconds between them. One more slot holds the open window.
const WINDOW: u64 = 5;
const SPAN: usize = 4;
struct Mount {
    socket: usize,
    hatch: Option<String>,
}
struct Unit {
    recipe: Option<String>,
    slots: Vec<Slot>,
    job: Option<Job>,
    // Only configured exterior faces have an endpoint. Keys are world coordinates.
    faces: Map<Source, End>,
    mounts: Map<Source, Mount>,
    pipe: bool,
    // 0 for machines, 1 item pipe, 2 fluid pipe.
    carrier: u8,
    rate: u32,
    credit: u64,
    flow: u32,
    windows: [Flow; SPAN + 1],
    stopped: bool,
}
struct Path {
    to: usize,
    face: usize,
    tail: usize,
    // The source slot and the destination slot of everything this path can move: one
    // pair between two faces of one resource, more when a face takes any item.
    pairs: Vec<(usize, usize)>,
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
// Signed item counts for one operation: positive is paid from the factory stock,
// negative is returned to it.
type Bill = Map<String, i64>;
fn tally(bill: &mut Bill, cost: &Amounts, sign: i64) {
    for (id, &n) in cost {
        *bill.entry(id.clone()).or_default() += sign * n as i64
    }
}
pub struct Live {
    world: World,
    content: String,
    reg: Registry,
    keys: Vec<String>,
    recipes: Map<String, String>,
    resources: Vec<String>,
    fluid: Vec<bool>,
    cells: Vec<Option<Box<Unit>>>,
    masks: Vec<u8>,
    active: Set<usize>,
    pipes: Set<usize>,
    paths: Map<Source, Routes>,
    removed: VecDeque<Vec<(usize, Box<Unit>)>>,
    tick: u64,
    visited: usize,
    fresh: bool,
    // The factory's own items: what building costs and what the player carries by hand.
    // None is the sandbox, where building is free and nothing can be carried.
    // It is counted per item but held in slots: every started stack of an item takes one.
    stock: Option<Map<String, u64>>,
    slots: u64,
    // Items may be conjured and nothing is locked.
    creative: bool,
    // Uses left on every tool in the stock, most worn first. The stock counts them too.
    tools: Map<String, Vec<u32>>,
    // Hand crafting: orders are made one item at a time from the front. An order's
    // inputs are paid when it is queued and returned for what is left when cancelled.
    queue: VecDeque<Order>,
    // Why the front order is not moving, if it is not.
    wait: Option<&'static str>,
    // How many of each machine stand in the world, by registry number.
    census: Vec<u32>,
    // Resource spots by their own cell. They are world data and go into the save.
    spots: Map<usize, String>,
    // Every cell a spot covers, to the spot's own cell.
    ground: Map<usize, usize>,
    seed: u64,
    // The one spot being gathered, if any, and how the last gathering ended, kept until
    // the runtime reports it.
    picking: Option<Picking>,
    harvest: Option<Value>,
    // Every item that has ever been in the factory stock. A machine, hatch or hand
    // recipe shows up once any one of its materials has, and all its gates have.
    seen: Set<String>,
    // Recipes of machines that have more than one, by machine id. Such a machine picks
    // whichever its loaded materials allow whenever it is between batches.
    choices: Map<String, Vec<String>>,
    // What the recipes of each machine take in and give out, by machine id. A face open
    // to any item goes by these.
    takes: Map<String, Set<String>>,
    gives: Map<String, Set<String>>,
    // Quests of the quest tree that are done. They can be gates too.
    done: Set<String>,
}
#[derive(Serialize)]
struct Picking {
    cell: usize,
    tool: Option<String>,
    time: u32,
    left: u32,
    // The tool is wrong for the spot, so nothing will come of it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    waste: bool,
}
#[derive(Clone, Deserialize, Serialize)]
struct Order {
    craft: String,
    count: u32,
    // Ticks left on the item being made.
    left: u32,
    // Inputs not paid yet, because orders ahead in the queue are still to make them.
    // They leave the stock when this order reaches the front.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    owed: Bill,
}
// A hand craft being planned: what is left of the stock, what the orders planned so far
// will have made, the orders themselves with what each pays now and what it owes, and
// the crafts being expanded, to stop at a loop.
struct Plan {
    real: Map<String, u64>,
    made: Map<String, u64>,
    steps: Vec<(String, u32, Bill, Bill)>,
    path: Vec<String>,
}
// Whether a job could start its next batch: room for every output, every input there.
fn startable(j: &Job, slots: &[Slot]) -> bool {
    j.outputs
        .iter()
        .all(|&(i, n)| slots[i].cap - slots[i].stock - slots[i].reserved >= n)
        && j.inputs.iter().all(|&(i, n)| slots[i].stock >= n)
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
    pub fn new(mut reg: Registry, scenario: Scenario, saved: Option<Value>) -> Result<Self> {
        let size = reg.world(scenario.size);
        let mut keys = vec![String::new()];
        keys.extend(reg.machines.keys().cloned());
        let resources = reg.resources.keys().cloned().collect();
        let fluid = reg.resources.values().map(|r| r.unit == "ml").collect();
        let mut recipes = Map::new();
        let mut choices: Map<String, Vec<String>> = Map::new();
        let (mut takes, mut gives): (Map<String, Set<String>>, Map<String, Set<String>>) =
            Default::default();
        for r in reg.recipes.values() {
            takes
                .entry(r.machine.clone())
                .or_default()
                .extend(r.inputs.keys().cloned());
            gives
                .entry(r.machine.clone())
                .or_default()
                .extend(r.outputs.keys().cloned());
            recipes
                .entry(r.machine.clone())
                .or_insert_with(|| r.id.clone());
            choices
                .entry(r.machine.clone())
                .or_default()
                .push(r.id.clone());
        }
        choices.retain(|_, list| list.len() > 1);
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
        // The height the packs ask for stays out of it: a pack may raise the world at any
        // time and a save from the lower world still loads.
        let layers = std::mem::take(&mut reg.layers);
        let hash = serde_json::to_vec(&reg)
            .unwrap()
            .iter()
            .fold(0xcbf29ce484222325u64, |h, b| {
                (h ^ (*b as u64)).wrapping_mul(0x100000001b3)
            });
        reg.layers = layers;
        let content = format!("{hash:016x}");
        let backup: Option<Save> = saved
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| "save")?;
        let item = |id: &String| reg.resources.get(id).is_some_and(|r| r.unit == "item");
        if !scenario.stock.iter().flatten().all(|(id, _)| item(id)) {
            return Err("inventory".into());
        }
        let stock: Option<Map<String, u64>> = match &backup {
            Some(save) => save.stock.clone(),
            None => scenario
                .stock
                .as_ref()
                .map(|a| a.iter().map(|(k, &v)| (k.clone(), v as u64)).collect()),
        };
        let mut edits = vec![];
        let mut add = |i: u32, k: &String, links: u8, r: i64| -> Result<()> {
            if links != 0 && reg.machines.get(k).is_none_or(|m| m.pipe.is_none()) {
                return Err("links".into());
            }
            if !reg.machines.contains_key(k) {
                return Err("unknown".into());
            }
            edits.push(Placement(
                i,
                keys.binary_search(k).map_err(|_| "unknown")? as u16,
                links,
                r,
            ));
            Ok(())
        };
        if let Some(save) = &backup {
            if save.content != content
                || save.format != 1
                // Cells are numbered layer by layer from the bottom, so a save keeps its
                // meaning in a world of another height. What it built above a lower
                // world's top is refused below as out of bounds.
                || save.size[..2] != size[..2]
                || save.tick >= (1u64 << 52)
                || save.stock.is_some() != scenario.stock.is_some()
                || !save.stock.iter().flatten().all(|(id, _)| item(id))
            {
                return Err("save".into());
            }
            for entry in &save.entries {
                add(entry.cell, &entry.id, entry.links, entry.rot).map_err(|_| "save")?
            }
        } else {
            for (i, k, links) in &scenario.fixtures {
                add(*i, k, *links, 0)?
            }
            for n in &scenario.nodes {
                add(n.cell, &n.machine, 0, n.rot)?
            }
        }
        let mut spots = match &backup {
            Some(save) => save.spots.clone(),
            None => scenario.spots.clone(),
        };
        // A new world gets its mountains from the relief; a save lists the rocks that
        // are still there with its other spots.
        if let (Some(r), None) = (&scenario.relief, &backup) {
            let [w, h, n] = size;
            let mut legend = Map::new();
            for (c, column) in &r.legend {
                let mut it = c.chars();
                let rocks = column
                    .iter()
                    .all(|id| reg.spots.get(id).is_some_and(|s| s.rock));
                match (it.next(), it.next()) {
                    (Some(c), None) if rocks && column.len() <= n as usize => {
                        legend.insert(c, column)
                    }
                    _ => return Err("relief".into()),
                };
            }
            let mut cell = 0;
            for row in &r.rows {
                let before = cell;
                for c in row.chars() {
                    for (z, id) in legend.get(&c).ok_or("relief")?.iter().enumerate() {
                        spots.push((cell + w * h * z as u32, id.clone()))
                    }
                    cell += 1
                }
                if cell - before != w {
                    return Err("relief".into());
                }
            }
            if cell != w * h {
                return Err("relief".into());
            }
        }
        let seed = backup.as_ref().map_or(scenario.seed, |save| save.seed);
        let mut world = World::default();
        let update = world
            .execute(Command::Init {
                size,
                kinds: (keys.len() - 1) as u16,
                sizes: reg.machines.values().map(|m| m.size).collect(),
                pipes: reg
                    .machines
                    .values()
                    .enumerate()
                    .filter(|(_, m)| m.pipe.is_some())
                    .map(|(i, _)| (i + 1) as u16)
                    .collect(),
                edits,
            })
            .map_err(|err| if backup.is_some() { "save" } else { err })?;
        // A spot keeps every cell it covers free of anything built, up to the top of the
        // world when it stands taller than that.
        let mut ground = Map::new();
        for (i, id) in &spots {
            let bad = || if backup.is_some() { "save" } else { "spot" };
            let [w, h, n] = size;
            let [x, y, z] = [i % w, i / w % h, i / (w * h)];
            let [sw, sd, sh] = reg.spots.get(id).ok_or_else(bad)?.size;
            if x + sw > w || y + sd > h || z >= n {
                return Err(bad().into());
            }
            for o in crate::offsets([sw, sd, sh.min(n - z)]) {
                let c = i + crate::flat(size, o);
                world.block(c).map_err(|_| bad())?;
                ground.insert(c as usize, *i as usize);
            }
        }
        // The ground comes with the scenario and never changes, so a save does not keep
        // it: what a save built has to fit the ground it is loaded onto.
        if let Some(g) = &scenario.floor {
            let bad = || if backup.is_some() { "save" } else { "floor" };
            let [w, h, _] = size;
            let number = |id: &String| reg.floors.keys().position(|k| k == id).map(|n| n as u8 + 1);
            let mut legend = Map::new();
            for (c, id) in &g.legend {
                let mut it = c.chars();
                match (it.next(), it.next(), number(id)) {
                    (Some(c), None, Some(n)) => legend.insert(c, n),
                    _ => return Err(bad().into()),
                };
            }
            let mut floors = Vec::with_capacity((w * h) as usize);
            for row in &g.rows {
                let before = floors.len();
                for c in row.chars() {
                    floors.push(*legend.get(&c).ok_or_else(bad)?)
                }
                if floors.len() - before != w as usize {
                    return Err(bad().into());
                }
            }
            let soft = reg
                .floors
                .values()
                .enumerate()
                .filter(|(_, f)| !f.solid)
                .map(|(n, _)| n as u8 + 1)
                .collect();
            let needs = reg
                .machines
                .values()
                .enumerate()
                .filter_map(|(k, m)| Some(((k + 1) as u16, number(m.floor.as_ref()?)?)))
                .collect();
            world
                .pave(floors, soft, needs)
                .map_err(|e| if backup.is_some() { "save" } else { e })?
        }
        let cells = (0..world.cells.len()).map(|_| None).collect();
        let mut sim = Self {
            content,
            masks: vec![0; world.cells.len()],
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
            fresh: false,
            stock,
            slots: scenario.slots.unwrap_or(SLOTS) as u64,
            creative: scenario.creative,
            queue: VecDeque::new(),
            wait: None,
            census: vec![],
            spots: spots.into_iter().map(|(i, id)| (i as usize, id)).collect(),
            ground,
            seed,
            picking: None,
            harvest: None,
            seen: backup
                .as_ref()
                .map(|save| save.seen.clone())
                .unwrap_or_default(),
            choices,
            takes,
            gives,
            done: backup
                .as_ref()
                .map(|save| save.quests.clone())
                .unwrap_or_default(),
            tools: backup
                .as_ref()
                .map(|save| save.tools.clone())
                .unwrap_or_default(),
        };
        // A save lists its tools exactly; a new world starts with unworn ones.
        if backup.is_some() && !sim.sound() {
            return Err("save".into());
        }
        let items = |id: &String| sim.reg.resources.get(id).is_some_and(|r| r.unit == "item");
        if !sim
            .seen
            .iter()
            .all(|id| items(id) || sim.reg.tools.contains_key(id))
            || sim.stock.is_none() && !(sim.seen.is_empty() && sim.done.is_empty())
            || !sim.done.iter().all(|id| sim.reg.quests.contains_key(id))
        {
            return Err("save".into());
        }
        sim.fit();
        if let Some(save) = &backup {
            let fine = |o: &Order| {
                o.count >= 1
                    && o.count <= BATCH
                    && sim.reg.crafts.get(&o.craft).is_some_and(|c| {
                        o.left <= c.time
                            && o.owed.iter().all(|(id, &n)| {
                                n > 0
                                    && c.inputs
                                        .get(id)
                                        .is_some_and(|&a| n <= a as i64 * o.count as i64)
                            })
                    })
            };
            if save.queue.len() > ORDERS
                || !save.queue.iter().all(fine)
                || !save.queue.is_empty() && sim.stock.is_none()
            {
                return Err("save".into());
            }
            sim.queue = save.queue.iter().cloned().collect();
        }
        if sim.stock.as_ref().is_some_and(|s| sim.used(s) > sim.slots) {
            return Err(if backup.is_some() {
                "save"
            } else {
                "inventory"
            }
            .into());
        }
        for &Placement(i, k, ..) in &update.edits {
            sim.install(i as usize, k, None)
        }
        if let Some(save) = backup {
            sim.tick = save.tick;
            for entry in save.entries {
                sim.restore_entry(entry).map_err(|_| "save")?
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
        sim.repair(sim.expanded(&update));
        sim.count();
        Ok(sim)
    }
    fn unit(&self, i: usize) -> &Unit {
        self.cells[self.world.owners[i] as usize]
            .as_deref()
            .unwrap()
    }
    pub fn anchor(&self, i: usize) -> Option<usize> {
        self.world.anchor(i)
    }
    fn face(&self, i: usize, d: usize) -> End {
        self.unit(i).faces.get(&(i, d)).copied().unwrap_or_default()
    }
    fn set_face(&mut self, i: usize, d: usize, e: End) {
        let faces = &mut self.cells[self.world.owners[i] as usize]
            .as_mut()
            .unwrap()
            .faces;
        if e.mode == 0 {
            faces.remove(&(i, d));
        } else {
            faces.insert((i, d), e);
        }
    }
    fn machine(&self, i: usize) -> &Machine {
        &self.reg.machines[&self.keys[self.world.cells[i] as usize]]
    }
    fn expanded(&self, u: &Update) -> Set<usize> {
        u.edits
            .iter()
            .flat_map(|e| self.world.footprint(e.0 as usize))
            .collect()
    }
    fn install(&mut self, i: usize, k: u16, recipe: Option<&str>) {
        self.active.remove(&i);
        self.pipes.remove(&i);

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
        let recipe = recipe.or_else(|| self.recipes.get(key).map(String::as_str));
        let job = recipe.map(|id| self.job(m, id));
        let r = self.world.rotations[i] as i64;
        let mut faces = Map::new();
        let mut mounts = Map::new();
        let mut builtins = vec![];
        let (mut carrier, mut rate) = (0, 0);
        if let Some(p) = &m.pipe {
            carrier = if p.carries == "fluid" { 2 } else { 1 };
            rate = p.rate;
            self.pipes.insert(i);
        } else {
            if !slots.is_empty() {
                self.active.insert(i);
            }
            for (socket, s) in m.sockets.iter().flatten().enumerate() {
                let (c, d) = rotate(m.size, s.cell, &s.face, r);
                let j = i + flat(self.world.size, c) as usize;
                if let Some(id) = &s.hatch {
                    builtins.push((j, d, socket, id.clone()))
                }
                mounts.insert(
                    (j, d),
                    Mount {
                        socket,
                        hatch: s.hatch.clone(),
                    },
                );
            }
            for p in m.ports.iter().flatten() {
                let (c, d) = rotate(m.size, p.cell, &p.face, r);
                faces.insert(
                    (i + flat(self.world.size, c) as usize, d),
                    End {
                        resource: p
                            .resource
                            .as_ref()
                            .map_or(ANY, |r| self.resources.binary_search(r).unwrap()),
                        slot: p.resource.as_deref().map_or(0, &slot),
                        mode: mode(&p.mode),
                        rate: p.rate,
                        credit: 0,
                    },
                );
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
            mounts,
            credit: 0,
            flow: 0,
            windows: Default::default(),
            stopped: false,
        }));
        for (j, d, pos, id) in builtins {
            self.set_face(j, d, self.default_end(i, pos, &id));
        }
    }
    // A fresh job for one of the machine's recipes. Slots follow the machine's slot
    // order, as `install` lays them out.
    fn job(&self, m: &Machine, recipe: &str) -> Job {
        let slot = |r: &str| m.slots.keys().position(|s| s == r).unwrap();
        let bind = |a: &Amounts| a.iter().map(|(k, &v)| (slot(k), v)).collect();
        let r = &self.reg.recipes[recipe];
        Job {
            inputs: bind(&r.inputs),
            outputs: bind(&r.outputs),
            duration: r.duration_ticks,
            power: r.energy_per_tick,
            remaining: 0,
            batches: 0,
            energy: 0,
        }
    }
    // Machines with several recipes switch, between batches, to the first one their
    // slots can start when the current one cannot.
    fn choose(&mut self) {
        let mut swaps = vec![];
        for &i in &self.active {
            let key = &self.keys[self.world.cells[i] as usize];
            let Some(list) = self.choices.get(key) else {
                continue;
            };
            let u = self.unit(i);
            let Some(j) = &u.job else { continue };
            if j.remaining != 0 || u.stopped || startable(j, &u.slots) {
                continue;
            }
            let m = self.machine(i);
            if let Some(r) = list
                .iter()
                .find(|r| u.recipe.as_ref() != Some(*r) && startable(&self.job(m, r), &u.slots))
            {
                swaps.push((i, r.clone()))
            }
        }
        for (i, r) in swaps {
            let job = self.job(self.machine(i), &r);
            let u = self.cells[i].as_mut().unwrap();
            u.recipe = Some(r);
            u.job = Some(job)
        }
    }
    fn default_end(&self, a: usize, pos: usize, id: &str) -> End {
        let u = self.unit(a);
        let socket = &self.machine(a).sockets.as_ref().unwrap()[pos];
        let h = &self.reg.hatches[id];
        let resource = socket.resource.as_ref().or_else(|| {
            let recipe = &self.reg.recipes[u.recipe.as_ref()?];
            let amounts = if h.mode == "in" {
                &recipe.inputs
            } else {
                &recipe.outputs
            };
            amounts.keys().find(|k| self.accepts_resource(h, k))
        });
        resource.map_or_else(End::default, |resource| End {
            resource: self.resources.binary_search(resource).unwrap(),
            slot: u
                .slots
                .iter()
                .position(|s| &s.resource == resource)
                .unwrap(),
            mode: mode(&h.mode),
            rate: h.rate,
            credit: 0,
        })
    }
    fn accepts_resource(&self, h: &Hatch, r: &str) -> bool {
        self.reg
            .resources
            .get(r)
            .is_some_and(|res| unit_for(&h.carries) == Some(res.unit.as_str()))
    }
    pub fn edit(&mut self, cmd: Command) -> Result<Value> {
        self.edit_with(cmd, None)
    }
    // The same with a tool in hand, named by its resource id. Where building costs,
    // removal needs a tool that works on everything removed and takes one use off it
    // for the batch; there is no undo, a mistake is taken apart and built again.
    pub fn edit_with(&mut self, cmd: Command, tool: Option<&str>) -> Result<Value> {
        let cmd = cmd.normalize();
        if self.stock.is_some() && matches!(cmd, Command::Undo { .. }) {
            return Err("history".into());
        }
        let mut worn = false;
        let edits = match &cmd {
            Command::Place { edits, .. } => edits,
            Command::Undo { .. } => self.world.history.back().ok_or("history")?,
            Command::Snapshot => return self.snapshot(),
            _ => return Err("command".into()),
        };
        let undo = matches!(cmd, Command::Undo { .. });
        let mut affected = Set::new();
        let mut bill = Bill::new();
        for &Placement(i, k, links, _) in edits {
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
                    affected.extend(self.world.footprint(i as usize));
                    if u.job.as_ref().is_some_and(|j| j.remaining != 0) {
                        return Err("running".into());
                    }
                    if u.slots.iter().any(|s| s.stock != 0) {
                        return Err("stock".into());
                    }
                    self.fits(tool, self.machine(i as usize).class())?;
                    worn = true;
                    self.worth(self.world.cells[i as usize], u, &mut bill, -1);
                }
            } else if self
                .world
                .cells
                .get(i as usize)
                .is_some_and(|&old| old != k)
            {
                // Relinking a pipe in place keeps its id and costs nothing. Undo only
                // exists where nothing is billed.
                if let Some(m) = self
                    .keys
                    .get(k as usize)
                    .and_then(|key| self.reg.machines.get(key))
                {
                    if !self.known(m.cost.keys(), &m.unlock) {
                        return Err("locked".into());
                    }
                    tally(&mut bill, &m.cost, 1)
                }
            }
        }
        self.afford(&bill)?;
        let update = self.world.execute(cmd)?;
        self.settle(bill);
        let broke = if worn { self.wear(tool) } else { None };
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
            for &Placement(i, k, ..) in &update.edits {
                if k == 0 {
                    removed.push((i as usize, self.cells[i as usize].take().unwrap()))
                }
            }
            // Removed units are kept only for undo.
            if self.stock.is_none() {
                self.removed.push_back(removed);
            }
            if self.removed.len() > 64 {
                self.removed.pop_front();
            }
        }
        for &Placement(i, k, ..) in &update.edits {
            if !undo || k == 0 {
                self.install(i as usize, k, None)
            }
        }
        affected.extend(self.expanded(&update));
        let changed = self.repair(affected);
        self.count();
        let mut v = self.patch(update, changed);
        if let Some(id) = broke {
            v["broke"] = json!(id)
        }
        Ok(v)
    }
    pub fn snapshot(&mut self) -> Result<Value> {
        let u = self.world.execute(Command::Snapshot)?;
        let changed = self.expanded(&u);
        let mut v = self.patch(u, changed);
        v["spots"] = json!(self.spots.iter().collect::<Vec<_>>());
        if self.stock.is_some() {
            v["seen"] = json!(self.seen);
            v["quests"] = json!(self.done)
        }
        Ok(v)
    }
    // Start gathering a resource spot. It takes the spot's time divided by the tool's
    // speed, bare hands counting as speed 1; what it yields reaches the stock, and the
    // tool loses its use, only when it is done. A tool that does not work on the spot's
    // class or is not up to its level, and empty hands where the spot does not allow
    // them, take ten times as long and get nothing. One spot is gathered at a time: the
    // same one again changes nothing, another one starts over there. Any cell the spot
    // covers will do.
    pub fn gather(&mut self, i: usize, tool: Option<&str>) -> Result<Value> {
        let i = *self.ground.get(&i).ok_or("spot")?;
        let id = &self.spots[&i];
        if self.stock.is_none() {
            return Err("gather".into());
        }
        let s = &self.reg.spots[id];
        if s.rock && !self.bare(i) {
            return Err("buried".into());
        }
        let (time, waste) = self.effort(s, tool)?;
        if !waste {
            self.afford(&Self::scaled(&s.yields, 1, -1))?;
        }
        let tool = tool.map(str::to_owned);
        if !self
            .picking
            .as_ref()
            .is_some_and(|p| p.cell == i && p.tool == tool)
        {
            self.picking = Some(Picking {
                cell: i,
                tool,
                time,
                left: time,
                waste,
            })
        }
        Ok(json!({"gathering":self.picking}))
    }
    // Whether a rock has a face open to the air: a neighbour that is not rock, or the
    // sky above the top layer. The edge of the map and the ground are not air.
    fn bare(&self, i: usize) -> bool {
        let [w, h, n] = self.world.size.map(|d| d as usize);
        let [x, y, z] = [i % w, i / w % h, i / (w * h)];
        let rock = |j: usize| {
            self.ground
                .get(&j)
                .is_some_and(|a| self.reg.spots[&self.spots[a]].rock)
        };
        z + 1 == n
            || !rock(i + w * h)
            || z > 0 && !rock(i - w * h)
            || x > 0 && !rock(i - 1)
            || x + 1 < w && !rock(i + 1)
            || y > 0 && !rock(i - w)
            || y + 1 < h && !rock(i + w)
    }
    // How many ticks gathering a spot takes with this in hand, and whether it is wasted.
    // The tool only has to be held; a kind that works on the class brings its speed even
    // when its level is too low.
    fn effort(&self, s: &Spot, tool: Option<&str>) -> Result<(u32, bool)> {
        let (speed, right) = match tool {
            None => (1, s.hand),
            Some(id) if self.tools.contains_key(id) => {
                let t = self.reg.resources[id].tool.as_ref().unwrap();
                if t.works.contains(&s.class) {
                    (t.speed, t.level >= s.level)
                } else {
                    (1, false)
                }
            }
            _ => return Err("tool".into()),
        };
        let time = s.time.div_ceil(speed);
        Ok(if right {
            (time, false)
        } else {
            (time.saturating_mul(WASTE), true)
        })
    }
    // One tick of gathering. When it is done the yield goes into the stock if there is
    // room and the tool is still there; otherwise this gathering is lost. With the wrong
    // tool there is no yield, but the tool wears and a rock is gone all the same.
    fn pick(&mut self) {
        let Some(p) = &mut self.picking else { return };
        if p.left > 1 {
            p.left -= 1;
            return;
        }
        let p = self.picking.take().unwrap();
        let id = self.spots[&p.cell].clone();
        let tool = p.tool.as_deref();
        let s = &self.reg.spots[&id];
        let rock = s.rock;
        let mut event = json!({"spot":id,"cell":p.cell});
        let bill = if p.waste {
            event["waste"] = json!(true);
            Bill::new()
        } else {
            Self::scaled(&s.yields, 1, -1)
        };
        match self.effort(s, tool).and_then(|_| self.afford(&bill)) {
            Err(e) => event["error"] = json!(e),
            Ok(()) => {
                self.settle(bill);
                if let Some(id) = self.wear(tool) {
                    event["broke"] = json!(id)
                }
                // A rock is gone once it is taken, and its cell is free to build on.
                if rock {
                    self.spots.remove(&p.cell);
                    self.ground.remove(&p.cell);
                    self.world.unblock(p.cell as u32);
                    event["gone"] = json!(true)
                }
            }
        }
        self.harvest = Some(event)
    }
    // How the last gathering ended, once.
    pub fn harvest(&mut self) -> Option<Value> {
        self.harvest.take()
    }
    fn patch(&self, update: Update, changed: Set<usize>) -> Value {
        let mut v = json!(update);
        v["masks"] = json!(changed
            .iter()
            .map(|&i| (i, self.masks[i]))
            .collect::<Vec<_>>());
        let mut ports = vec![];
        let mut hatches = vec![];
        for i in changed {
            if self.world.cells[i] == 0 || self.unit(i).pipe {
                continue;
            }
            ports.push((i, self.ports(i)));
            if self.machine(i).sockets.is_some() {
                let ids: [Option<&str>; 6] =
                    std::array::from_fn(|d| self.unit(i).mounts.get(&(i, d))?.hatch.as_deref());
                hatches.push((i, ids));
            }
        }
        v["ports"] = json!(ports);
        v["hatches"] = json!(hatches);
        v["visited"] = json!(self.visited);
        if let Some(stock) = &self.stock {
            v["stock"] = json!(stock);
            v["tools"] = json!(self.tools)
        }
        v
    }
    // What a built unit is worth: the machine, plus the hatches the player mounted on it.
    fn worth(&self, k: u16, u: &Unit, bill: &mut Bill, sign: i64) {
        let m = &self.reg.machines[&self.keys[k as usize]];
        tally(bill, &m.cost, sign);
        for mount in u.mounts.values() {
            if let Some(id) = &mount.hatch {
                if m.sockets.as_ref().unwrap()[mount.socket].hatch.is_none() {
                    tally(bill, &self.reg.hatches[id].cost, sign)
                }
            }
        }
    }
    fn stack(&self, id: &str) -> u64 {
        let r = &self.reg.resources[id];
        if r.tool.is_some() {
            1
        } else {
            r.stack.unwrap_or(STACK) as u64
        }
    }
    // Whether the tool list matches the stock: one entry per tool held, none worn out
    // or over its limit, nothing listed that is not a tool.
    fn sound(&self) -> bool {
        let held = |id: &str| self.stock.as_ref().and_then(|s| s.get(id)).copied();
        self.tools.iter().all(|(id, list)| {
            self.reg
                .resources
                .get(id)
                .and_then(|r| r.tool.as_ref())
                .is_some_and(|t| {
                    held(id) == Some(list.len() as u64)
                        && list.iter().all(|&n| (1..=t.uses).contains(&n))
                        && list.is_sorted()
                })
        }) && self.reg.resources.values().all(|r| {
            r.tool.is_none()
                || held(&r.id).unwrap_or(0) == self.tools.get(&r.id).map_or(0, Vec::len) as u64
        })
    }
    // Bring the tool list in line with the stock after it changed: tools gained are
    // unworn, tools given up are the most worn ones.
    fn fit(&mut self) {
        let Some(stock) = &self.stock else { return };
        for r in self.reg.resources.values() {
            let Some(t) = &r.tool else { continue };
            let n = stock.get(&r.id).copied().unwrap_or(0) as usize;
            let list = self.tools.entry(r.id.clone()).or_default();
            if list.len() > n {
                list.drain(..list.len() - n);
            }
            list.resize(n, t.uses);
        }
        self.tools.retain(|_, list| !list.is_empty());
        self.note()
    }
    // Remember what the stock holds now as seen, tools under their kind as well.
    fn note(&mut self) {
        if let Some(stock) = &self.stock {
            for id in stock.keys() {
                if !self.seen.contains(id) {
                    self.seen.insert(id.clone());
                    if let Some(kind) = self.reg.resources[id].kind() {
                        self.seen.insert(kind.to_owned());
                    }
                }
            }
        }
    }
    // The tool hand crafting takes when it asks for a kind: the one of the lowest level,
    // so that better ones are kept for gathering.
    fn spare(&self, kind: &str) -> Option<&String> {
        let level = |id: &&String| self.reg.resources[*id].tool.as_ref().unwrap().level;
        self.tools
            .keys()
            .filter(|id| self.reg.resources[*id].kind() == Some(kind))
            .min_by_key(level)
    }
    // Whether something with these materials and gates shows up yet. Nothing is hidden
    // in the sandbox or a creative world, nor anything without materials.
    fn known<'a>(&self, mut materials: impl Iterator<Item = &'a String>, gates: &[String]) -> bool {
        let mut any = None;
        let open = self.stock.is_none()
            || self.creative
            || gates
                .iter()
                .all(|id| self.seen.contains(id) || self.done.contains(id))
                && materials.all(|id| {
                    let s = self.seen.contains(id);
                    any = Some(any.unwrap_or(false) || s);
                    true
                })
                && any.unwrap_or(true);
        open
    }
    // Taking something apart needs a tool in hand that works on its class. The sandbox
    // needs none.
    fn fits(&self, tool: Option<&str>, class: &str) -> Result<()> {
        if self.stock.is_none() {
            return Ok(());
        }
        let works = tool
            .filter(|id| self.tools.contains_key(*id))
            .and_then(|id| self.reg.resources[id].tool.as_ref())
            .is_some_and(|t| t.works.iter().any(|c| c == class));
        if works {
            Ok(())
        } else {
            Err("tool".into())
        }
    }
    // One use off the most worn tool of this kind. A tool at zero breaks and leaves
    // the stock; the result names it then.
    fn wear(&mut self, tool: Option<&str>) -> Option<String> {
        let id = tool?;
        let list = self.tools.get_mut(id)?;
        list[0] -= 1;
        if list[0] != 0 {
            return None;
        }
        list.remove(0);
        let stock = self.stock.as_mut().unwrap();
        *stock.get_mut(id).unwrap() -= 1;
        stock.retain(|_, v| *v != 0);
        self.tools.retain(|_, list| !list.is_empty());
        Some(id.to_owned())
    }
    fn used(&self, stock: &Map<String, u64>) -> u64 {
        stock
            .iter()
            .map(|(id, &n)| n.div_ceil(self.stack(id)))
            .sum()
    }
    // The stock must cover what the bill takes and have slots for what it returns.
    fn afford(&self, bill: &Bill) -> Result<()> {
        let Some(stock) = &self.stock else {
            return Ok(());
        };
        let mut next = stock.clone();
        for (id, &n) in bill {
            let held = next.entry(id.clone()).or_default();
            if (*held as i64) < n {
                return Err("cost".into());
            }
            *held = (*held as i64 - n) as u64;
        }
        if self.used(&next) > self.slots {
            return Err("full".into());
        }
        Ok(())
    }
    fn settle(&mut self, bill: Bill) {
        if let Some(stock) = &mut self.stock {
            for (id, n) in bill {
                let v = stock.entry(id).or_default();
                *v = (*v as i64 - n) as u64;
            }
            stock.retain(|_, v| *v != 0)
        }
        self.fit()
    }
    fn count(&mut self) {
        self.census = vec![0; self.keys.len()];
        for (i, c) in self.cells.iter().enumerate() {
            if c.is_some() {
                self.census[self.world.cells[i] as usize] += 1
            }
        }
    }
    // What keeps a craft from being made right now: its station is not built, or a
    // tool it needs is not in the stock.
    fn missing(&self, c: &Craft) -> Option<&'static str> {
        let built = |id: &String| {
            self.keys
                .binary_search(id)
                .is_ok_and(|k| self.census[k] != 0)
        };
        if c.station.as_ref().is_some_and(|id| !built(id)) {
            Some("station")
        } else if c.tools.iter().any(|id| self.spare(id).is_none()) {
            Some("tool")
        } else {
            None
        }
    }
    fn scaled(amounts: &Amounts, n: u32, sign: i64) -> Bill {
        amounts
            .iter()
            .map(|(id, &a)| (id.clone(), sign * a as i64 * n as i64))
            .collect()
    }
    fn crafting(&self) -> Value {
        json!({"stock":self.stock,"tools":self.tools,"queue":self.queue,"wait":self.wait,"crafting":true})
    }
    // The first hand craft that makes `id` and could be made right now.
    fn maker(&self, id: &str) -> Option<(&str, u64)> {
        self.reg.crafts.iter().find_map(|(key, c)| {
            let n = *c.outputs.get(id)? as u64;
            (self.known(c.inputs.keys().chain(&c.tools), &c.unlock) && self.missing(c).is_none())
                .then_some((key.as_str(), n))
        })
    }
    // Plan `count` of a craft. Each input comes from the stock first, then from what the
    // orders planned so far leave over, and what is still short is planned as an order of
    // its own ahead of this one.
    fn plan(&self, craft: &str, count: u32, p: &mut Plan) -> Result<()> {
        let c = &self.reg.crafts[craft];
        if let Some(why) = self.missing(c) {
            return Err(why.into());
        }
        if count > BATCH {
            return Err("queue".into());
        }
        if p.path.iter().any(|x| x == craft) {
            return Err("cost".into());
        }
        p.path.push(craft.to_owned());
        let (mut paid, mut owed) = (Bill::new(), Bill::new());
        for (id, &a) in &c.inputs {
            let mut need = a as u64 * count as u64;
            let real = p.real.entry(id.clone()).or_default();
            let now = need.min(*real);
            *real -= now;
            need -= now;
            if now != 0 {
                paid.insert(id.clone(), now as i64);
            }
            if need == 0 {
                continue;
            }
            owed.insert(id.clone(), need as i64);
            let made = p.made.entry(id.clone()).or_default();
            let spare = need.min(*made);
            *made -= spare;
            need -= spare;
            if need != 0 {
                let (sub, per) = self.maker(id).ok_or("cost")?;
                let n = need.div_ceil(per);
                if n > BATCH as u64 {
                    return Err("queue".into());
                }
                let sub = sub.to_owned();
                self.plan(&sub, n as u32, p)?;
                *p.made.get_mut(id).unwrap() -= need;
            }
        }
        for (id, &a) in &c.outputs {
            *p.made.entry(id.clone()).or_default() += a as u64 * count as u64
        }
        p.path.pop();
        p.steps.push((craft.to_owned(), count, paid, owed));
        Ok(())
    }
    // Queue `count` of a craft. What the stock holds of the inputs leaves it now. Inputs
    // that are short and can be made by hand are queued ahead as orders of their own, and
    // this order takes them when its turn comes. An order that owes nothing joins the
    // last order when that is the same craft.
    pub fn order(&mut self, craft: &str, count: u32) -> Result<Value> {
        let Some(stock) = &self.stock else {
            return Err("craft".into());
        };
        let c = self.reg.crafts.get(craft).ok_or("craft")?;
        if !self.known(c.inputs.keys().chain(&c.tools), &c.unlock) {
            return Err("locked".into());
        }
        let last = self.queue.back().filter(|o| o.craft == craft);
        if count == 0 || count as u64 + last.map_or(0, |o| o.count as u64) > BATCH as u64 {
            return Err("queue".into());
        }
        let mut p = Plan {
            real: stock.clone(),
            made: Map::new(),
            steps: vec![],
            path: vec![],
        };
        self.plan(craft, count, &mut p)?;
        let mut queue = self.queue.clone();
        let mut bill = Bill::new();
        for (craft, count, paid, owed) in p.steps {
            for (id, n) in paid {
                *bill.entry(id).or_default() += n
            }
            match queue.back_mut() {
                Some(o) if o.craft == craft && owed.is_empty() => o.count += count,
                _ => queue.push_back(Order {
                    left: self.reg.crafts[&craft].time,
                    craft,
                    count,
                    owed,
                }),
            }
        }
        if queue.len() > ORDERS || queue.iter().any(|o| o.count > BATCH) {
            return Err("queue".into());
        }
        self.afford(&bill)?;
        self.settle(bill);
        self.queue = queue;
        Ok(self.crafting())
    }
    // Drop an order and take back the inputs it has paid for everything not made yet, the
    // item in progress included.
    pub fn cancel(&mut self, at: usize) -> Result<Value> {
        let o = self.queue.get(at).ok_or("queue")?;
        let mut bill = Self::scaled(&self.reg.crafts[&o.craft].inputs, o.count, -1);
        for (id, &n) in &o.owed {
            *bill.get_mut(id).unwrap() += n
        }
        self.afford(&bill)?;
        self.settle(bill);
        self.queue.remove(at);
        if at == 0 {
            self.wait = None
        }
        Ok(self.crafting())
    }
    // One tick of hand crafting. A finished item needs room in the stock; until there
    // is room the order stays at the front, done but not delivered.
    fn handwork(&mut self) {
        let Some(o) = self.queue.front() else { return };
        let c = &self.reg.crafts[&o.craft];
        self.wait = self.missing(c);
        if self.wait.is_some() {
            return;
        }
        // Take what this order still owes; it waits while the stock does not hold it.
        if !o.owed.is_empty() {
            let owed = o.owed.clone();
            if self.afford(&owed).is_err() {
                self.wait = Some("lack");
                return;
            }
            self.settle(owed);
            self.queue[0].owed.clear();
            return;
        }
        if o.left > 1 {
            self.queue[0].left -= 1;
            return;
        }
        let bill = Self::scaled(&c.outputs, 1, -1);
        if self.afford(&bill).is_err() {
            self.queue[0].left = 0;
            self.wait = Some("full");
            return;
        }
        let (tools, time) = (c.tools.clone(), c.time);
        self.settle(bill);
        for kind in tools {
            let id = self.spare(&kind).cloned();
            self.wear(id.as_deref());
        }
        let o = &mut self.queue[0];
        o.count -= 1;
        o.left = time;
        if o.count == 0 {
            self.queue.pop_front();
        }
    }
    // Hand transfers between a machine and the factory stock. Only whole items move;
    // the result says how many did, which may be fewer than asked for or none.
    pub fn carry(&mut self, i: usize, resource: &str, amount: u32, take: bool) -> Result<Value> {
        let a = self.anchor(i).ok_or("carry")?;
        if self
            .reg
            .resources
            .get(resource)
            .is_none_or(|r| r.unit != "item" || r.tool.is_some())
        {
            return Err("carry".into());
        }
        let stack = self.stack(resource);
        let free = self.slots - self.used(self.stock.as_ref().ok_or("carry")?);
        let stock = self.stock.as_mut().unwrap();
        let slots = &mut self.cells[a].as_mut().unwrap().slots;
        let s = slots
            .iter_mut()
            .find(|s| s.resource == resource)
            .ok_or("carry")?;
        let held = stock.entry(resource.to_owned()).or_default();
        let moved = if take {
            // Room is what tops up this item's last stack plus every empty slot.
            let room = free * stack + (stack - *held % stack) % stack;
            amount.min(s.stock).min(room.min(u32::MAX as u64) as u32)
        } else {
            amount
                .min(s.cap - s.stock - s.reserved)
                .min((*held).min(u32::MAX as u64) as u32)
        };
        if take {
            s.stock -= moved;
            *held += moved as u64
        } else {
            s.stock += moved;
            *held -= moved as u64
        }
        stock.retain(|_, v| *v != 0);
        let v = json!({"moved":moved,"anchor":a,"stock":stock});
        self.note();
        Ok(v)
    }
    // Creative worlds only: put items into the factory stock out of nowhere, as many as
    // fit, or make what is held of them vanish. Tools come unworn.
    pub fn conjure(&mut self, resource: &str, amount: u32, vanish: bool) -> Result<Value> {
        let item = self.reg.resources.get(resource);
        if !self.creative || item.is_none_or(|r| r.unit != "item") {
            return Err("creative".into());
        }
        let stack = self.stack(resource);
        let free = self.slots - self.used(self.stock.as_ref().ok_or("creative")?);
        let stock = self.stock.as_mut().unwrap();
        let held = stock.entry(resource.to_owned()).or_default();
        if vanish {
            *held = held.saturating_sub(amount as u64)
        } else {
            let room = free * stack + (stack - *held % stack) % stack;
            if room == 0 {
                return Err("full".into());
            }
            *held += room.min(amount as u64)
        }
        stock.retain(|_, v| *v != 0);
        self.fit();
        Ok(self.crafting())
    }
    // The slots a face moves, with the resource of each. A face of one resource moves
    // that slot. A face open to any item moves, coming in, what the machine's recipes
    // take, and going out, what they give and never take; a machine without recipes
    // only stores, and moves every item it holds both ways.
    fn moved(&self, i: usize, d: usize, out: bool) -> Vec<(usize, &str)> {
        let (e, u) = (self.face(i, d), self.unit(i));
        if e.mode & if out { 2 } else { 1 } == 0 {
            return vec![];
        }
        if e.resource != ANY {
            return vec![(e.slot, u.slots[e.slot].resource.as_str())];
        }
        let id = &self.machine(i).id;
        let (takes, gives) = (self.takes.get(id), self.gives.get(id));
        u.slots
            .iter()
            .enumerate()
            .filter(|(_, s)| {
                let r = &s.resource;
                !self.fluid[self.resources.binary_search(r).unwrap()]
                    && match (takes, gives) {
                        (None, None) => true,
                        _ if out => {
                            gives.is_some_and(|g| g.contains(r))
                                && !takes.is_some_and(|t| t.contains(r))
                        }
                        _ => takes.is_some_and(|t| t.contains(r)),
                    }
            })
            .map(|(k, s)| (k, s.resource.as_str()))
            .collect()
    }
    // What can go out of face `d` of cell `i` into face `e` of cell `j`: for every
    // resource both sides move, the slot it leaves and the slot it enters.
    fn pairs(&self, i: usize, d: usize, j: usize, e: usize) -> Vec<(usize, usize)> {
        let into = self.moved(j, e, false);
        self.moved(i, d, true)
            .into_iter()
            .filter_map(|(a, r)| Some((a, into.iter().find(|(_, q)| *q == r)?.0)))
            .collect()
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
            _ if e.resource != ANY && self.fluid[e.resource] => 2,
            _ => 1,
        };
        match (u.pipe, v.pipe) {
            (true, true) => u.carrier == v.carrier && has(i, d) && has(j, OPP[d]),
            (true, false) => has(i, d) && class(self.face(j, OPP[d])) == u.carrier,
            (false, true) => has(j, OPP[d]) && class(self.face(i, d)) == v.carrier,
            (false, false) => {
                self.world.owners[i] != self.world.owners[j]
                    && (!self.pairs(i, d, j, OPP[d]).is_empty()
                        || !self.pairs(j, OPP[d], i, d).is_empty())
            }
        }
    }
    // Only recalculate contact masks on the changed cells and their six neighbors.
    // Start on both sides of a cut so caches in both resulting components expire.
    fn repair(&mut self, edits: Set<usize>) -> Set<usize> {
        let size = self.world.size;
        let mut touched = Set::new();
        for i in edits {
            touched.insert(i);
            for d in 0..6 {
                if let Some(n) = neighbor(size, i, d) {
                    touched.insert(n);
                }
            }
        }
        for &i in &touched {
            self.masks[i] = 0;
            if self.world.cells[i] != 0 {
                let mut mask = 0;
                for d in 0..6 {
                    if let Some(j) = neighbor(size, i, d).filter(|&j| self.world.cells[j] != 0) {
                        if self.linked(i, d, j) {
                            mask |= 1 << d
                        }
                    }
                }
                self.masks[i] = mask;
            }
        }
        let mut seen = touched.clone();
        let mut todo: Vec<_> = seen.iter().copied().collect();
        while let Some(i) = todo.pop() {
            if self.world.cells[i] != 0 && self.unit(i).pipe {
                for d in 0..6 {
                    if self.masks[i] & (1 << d) != 0 {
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
        self.visited = seen.len();
        for &i in &seen {
            if self.world.cells[i] != 0 && !self.unit(i).pipe {
                for d in 0..6 {
                    if self.masks[i] & (1 << d) != 0 && self.face(i, d).mode & 2 != 0 {
                        let routes = self.search(i, d);
                        if !routes.paths.is_empty() {
                            self.paths.insert((i, d), routes);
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
                    .filter(|(_, i)| self.masks[**i].count_ones() >= 3);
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
        let mut queue = VecDeque::from([(start, face, usize::MAX)]);
        let mut seen = Set::new();
        let mut cycle = false;
        while let Some((i, d, tail)) = queue.pop_front() {
            let n = neighbor(self.world.size, i, d).unwrap();
            if self.world.owners[n] == self.world.owners[start] || skip.contains(&n) {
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
                    if self.masks[n] & (1 << j) != 0 && j != OPP[d] {
                        queue.push_back((n, j, next))
                    }
                }
            } else {
                let pairs = self.pairs(start, face, n, OPP[d]);
                if !pairs.is_empty() {
                    routes.paths.push(Path {
                        to: n,
                        face: OPP[d],
                        tail,
                        pairs,
                    });
                }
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
            for p in u.faces.values_mut() {
                p.credit = (p.credit + p.rate as u64).min(p.rate as u64 * 5)
            }
        }
        let roll = (self.tick / 4) % WINDOW == 0;
        let slot = (self.tick / 4 / WINDOW) as usize % (SPAN + 1);
        self.fresh |= roll;
        for &i in &self.pipes {
            let u = self.cells[i].as_mut().unwrap();
            let rate = u.rate as u64;
            u.credit = (u.credit + rate).min(rate * 5);
            u.flow = 0;
            if roll {
                u.windows[slot] = Flow::default();
            }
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
            'paths: for j in 0..paths.len() {
                let path = &paths[(j + round) % paths.len()];
                for &(from, to) in &path.pairs {
                    let a = self.face(i, d);
                    let b = self.face(path.to, path.face);
                    let mut qty = self.unit(i).slots[from]
                        .available
                        .min((a.credit / 5) as u32);
                    if qty == 0 {
                        // A face of one resource has nothing more to send on any path, and
                        // neither has any face that has spent its rate. A face open to any
                        // item goes on to the next thing it holds.
                        if a.resource != ANY || a.credit < 5 {
                            break 'paths;
                        }
                        continue;
                    }
                    qty = qty
                        .min(self.unit(path.to).slots[to].space)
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
                    // Segments run from the destination back to the source.
                    let size = self.world.size;
                    let mut ahead = path.to;
                    for p in routes.segments(path.tail) {
                        let exit = (0..6)
                            .find(|&e| neighbor(size, p, e) == Some(ahead))
                            .unwrap();
                        if ahead != path.to {
                            self.cells[ahead].as_mut().unwrap().windows[slot].ins |= 1 << OPP[exit];
                        }
                        let pipe = self.cells[p].as_mut().unwrap();
                        pipe.credit -= cost;
                        pipe.flow += qty;
                        let w = &mut pipe.windows[slot];
                        w.qty += qty;
                        w.outs |= 1 << exit;
                        ahead = p;
                    }
                    if ahead != path.to {
                        self.cells[ahead].as_mut().unwrap().windows[slot].ins |= 1 << OPP[d];
                    }
                    let src = self.cells[self.world.owners[i] as usize].as_mut().unwrap();
                    src.faces.get_mut(&(i, d)).unwrap().credit -= cost;
                    src.slots[from].stock -= qty;
                    src.slots[from].available -= qty;
                    let dest = self.cells[self.world.owners[path.to] as usize]
                        .as_mut()
                        .unwrap();
                    dest.faces.get_mut(&(path.to, path.face)).unwrap().credit -= cost;
                    dest.slots[to].stock += qty;
                    dest.slots[to].space -= qty;
                }
            }
        }
    }
    pub fn step(&mut self) {
        self.tick += 1;
        if !self.choices.is_empty() {
            self.choose()
        }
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
        self.handwork();
        self.pick();
        if self.stock.is_some() && !self.reg.quests.is_empty() {
            self.check_quests()
        }
    }
    fn open(&self, q: &Quest) -> bool {
        !self.done.contains(&q.id) && q.after.iter().all(|id| self.done.contains(id))
    }
    fn held(&self, have: &Amounts) -> bool {
        let Some(stock) = &self.stock else {
            return false;
        };
        have.iter().all(|(id, &n)| {
            // A kind of tool counts every tool of that kind.
            let held: u64 = if self.reg.tools.contains_key(id) {
                let of = |r: &&String| self.reg.resources[*r].kind() == Some(id);
                self.tools
                    .iter()
                    .filter(|(r, _)| of(r))
                    .map(|(_, l)| l.len() as u64)
                    .sum()
            } else {
                stock.get(id).copied().unwrap_or(0)
            };
            held >= n as u64
        })
    }
    // Quests that do not deliver are done by themselves once their goals are met.
    fn check_quests(&mut self) {
        let built = |(id, &n): (&String, &u32)| {
            self.keys
                .binary_search(id)
                .is_ok_and(|k| self.census.get(k).copied().unwrap_or(0) >= n)
        };
        let met: Vec<String> = self
            .reg
            .quests
            .values()
            .filter(|q| {
                !q.deliver && self.open(q) && self.held(&q.have) && q.build.iter().all(built)
            })
            .map(|q| q.id.clone())
            .collect();
        self.done.extend(met)
    }
    // Hand in the items of a delivering quest that is open.
    pub fn deliver(&mut self, quest: &str) -> Result<Value> {
        let q = self.reg.quests.get(quest).ok_or("quest")?;
        if self.stock.is_none() || !q.deliver || !self.open(q) {
            return Err("quest".into());
        }
        if !self.held(&q.have) {
            return Err("cost".into());
        }
        let bill = Self::scaled(&q.have, 1, 1);
        self.settle(bill);
        self.done.insert(quest.to_owned());
        let mut v = self.crafting();
        v["quests"] = json!(self.done);
        Ok(v)
    }
    // Once per window: a flat list of cell and code for every pipe that moved
    // something in the last SPAN finished windows. The code packs the entry sides, the exit sides shifted by 6, a level
    // (1 below capacity, 2 at capacity) shifted by 12, and bit 14 for fluids.
    pub fn flows(&mut self) -> Option<Value> {
        if !std::mem::take(&mut self.fresh) {
            return None;
        }
        let mut list = vec![];
        for &i in &self.pipes {
            let u = self.cells[i].as_ref().unwrap();
            let mut f = Flow::default();
            let open = (self.tick / 4 / WINDOW) as usize % (SPAN + 1);
            for (_, w) in u
                .windows
                .iter()
                .enumerate()
                .filter(|(k, w)| *k != open && w.qty != 0)
            {
                f.qty += w.qty;
                f.ins |= w.ins;
                f.outs |= w.outs;
            }
            if f.qty == 0 {
                continue;
            }
            let full = u.rate as u64 * WINDOW * SPAN as u64;
            // Level 2 is a pipe at capacity, give or take one transfer of rounding.
            let level = 1 + (f.qty as u64 * 5 + u.rate as u64 >= full) as u64;
            let code =
                f.ins as u64 | (f.outs as u64) << 6 | level << 12 | ((u.carrier == 2) as u64) << 14;
            list.extend([i as u64, code]);
        }
        Some(json!(list))
    }
    // Anchors of the machines at work: in a batch, or able to start one on the next tick,
    // so a machine running back to back never drops out between two batches.
    pub fn busy(&self) -> Vec<usize> {
        let works = |u: &Unit| {
            u.job
                .as_ref()
                .is_some_and(|j| j.remaining > 0 || !u.stopped && startable(j, &u.slots))
        };
        self.active
            .iter()
            .copied()
            .filter(|&i| works(self.unit(i)))
            .collect()
    }
    pub fn inventory(&self, i: usize) -> Value {
        if let Some(a) = self.anchor(i) {
            let u = self.unit(a);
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
        if let Some(stock) = &self.stock {
            v["stock"] = json!(stock);
            v["tools"] = json!(self.tools);
            v["queue"] = json!(self.queue);
            v["wait"] = json!(self.wait);
            v["gathering"] = json!(self.picking);
            v["seen"] = json!(self.seen);
            v["quests"] = json!(self.done)
        }
        if let Some(i) = index.and_then(|i| self.anchor(i)) {
            v["anchor"] = json!(i);
            v["rot"] = json!(self.world.rotations[i]);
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
            v["sockets"]=json!(u.mounts.iter().map(|(&(cell,face),mount)|{
                let s=&self.machine(i).sockets.as_ref().unwrap()[mount.socket];
                json!({"cell":cell,"face":face,"accepts":s.accepts,"hatch":mount.hatch,"builtin":s.hatch.is_some()})
            }).collect::<Vec<_>>());
            v["mask"] = json!(self.masks[i]);
            if self.machine(i).size == [1; 3] {
                v["ports"] = json!(self.ports(i));
            } else {
                v["ports"] = json!(self
                    .world
                    .footprint(i)
                    .map(|j| (j, self.ports(j)))
                    .collect::<Vec<_>>());
                v["masks"] = json!(self
                    .world
                    .footprint(i)
                    .map(|j| (j, self.masks[j]))
                    .collect::<Vec<_>>());
            }
            v["links"] = json!(self.world.links[i]);
            v["flow"] = json!(u.flow);
            v["stopped"] = json!(u.stopped);
        }
        v
    }
    fn ports(&self, i: usize) -> Vec<Option<Config>> {
        (0..6)
            .map(|d| {
                let e = self.face(i, d);
                if e.mode == 0 {
                    None
                } else {
                    Some(Config {
                        resource: self.resources.get(e.resource).cloned(),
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
        // Without a resource the face moves any item, so the machine has to hold one.
        let (resource, slot) = match &c.resource {
            Some(r) => (
                self.resources.binary_search(r).map_err(|_| "port")?,
                u.slots
                    .iter()
                    .position(|s| &s.resource == r)
                    .ok_or("port")?,
            ),
            None => (
                ANY,
                u.slots
                    .iter()
                    .position(|s| !self.fluid[self.resources.binary_search(&s.resource).unwrap()])
                    .ok_or("port")?,
            ),
        };
        Ok(End {
            resource,
            mode: c.mode,
            rate: c.rate,
            credit: c.credit,
            slot,
        })
    }
    fn checked_port(&self, i: usize, d: usize, c: Option<&Config>) -> Result<End> {
        let a = self.anchor(i).ok_or("port")?;
        let u = self.unit(i);
        if d >= 6
            || u.pipe
            || neighbor(self.world.size, i, d).is_some_and(|j| self.anchor(j) == Some(a))
        {
            return Err("port".into());
        }
        if self.machine(i).sockets.is_some() {
            let id = u
                .mounts
                .get(&(i, d))
                .and_then(|m| m.hatch.as_ref())
                .ok_or("port")?;
            let h = &self.reg.hatches[id];
            if c.is_some_and(|c| {
                c.mode != mode(&h.mode)
                    || c.rate > h.rate
                    || !c
                        .resource
                        .as_ref()
                        .map_or(h.carries == "item", |r| self.accepts_resource(h, r))
            }) {
                return Err("port".into());
            }
        }
        c.map_or_else(|| Ok(End::default()), |c| self.endpoint(u, c))
    }
    pub fn configure(&mut self, i: usize, d: usize, c: Option<Config>) -> Result<Value> {
        let mut e = self.checked_port(i, d, c.as_ref())?;
        e.credit = 0;
        self.set_face(i, d, e);
        Ok(self.refresh(i))
    }
    fn mount(&mut self, i: usize, d: usize, id: Option<&str>) -> Result<()> {
        let a = self.anchor(i).ok_or("socket")?;
        let pos = self.unit(i).mounts.get(&(i, d)).ok_or("socket")?.socket;
        let socket = &self.machine(i).sockets.as_ref().unwrap()[pos];
        if socket.hatch.is_some() {
            return Err("socket".into());
        }
        let end = if let Some(id) = id {
            let h = self.reg.hatches.get(id).ok_or("socket")?;
            if !socket.allows(id)
                || socket
                    .resource
                    .as_ref()
                    .is_some_and(|r| !self.accepts_resource(h, r))
            {
                return Err("socket".into());
            }
            self.default_end(a, pos, id)
        } else {
            End::default()
        };
        self.cells[a]
            .as_mut()
            .unwrap()
            .mounts
            .get_mut(&(i, d))
            .unwrap()
            .hatch = id.map(str::to_owned);
        self.set_face(i, d, end);
        Ok(())
    }
    pub fn hatch(&mut self, i: usize, d: usize, id: Option<&str>) -> Result<Value> {
        self.hatch_with(i, d, id, None)
    }
    // Taking a mounted hatch off, or swapping it, is a removal like any other.
    pub fn hatch_with(
        &mut self,
        i: usize,
        d: usize,
        id: Option<&str>,
        tool: Option<&str>,
    ) -> Result<Value> {
        let mut bill = Bill::new();
        let old = self
            .anchor(i)
            .and_then(|_| self.unit(i).mounts.get(&(i, d))?.hatch.as_ref());
        let worn = old.is_some();
        if let Some(old) = old {
            self.fits(tool, CLASS)?;
            tally(&mut bill, &self.reg.hatches[old].cost, -1)
        }
        if let Some(h) = id.and_then(|id| self.reg.hatches.get(id)) {
            if !self.known(h.cost.keys(), &h.unlock) {
                return Err("locked".into());
            }
            tally(&mut bill, &h.cost, 1)
        }
        self.afford(&bill)?;
        self.mount(i, d, id)?;
        self.settle(bill);
        let broke = if worn { self.wear(tool) } else { None };
        let mut v = self.refresh(i);
        if let Some(id) = broke {
            v["broke"] = json!(id)
        }
        Ok(v)
    }
    fn refresh(&mut self, i: usize) -> Value {
        let a = self.anchor(i).unwrap();
        let changed = self.repair(self.world.footprint(a).collect());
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
        v["anchor"] = json!(a);
        v
    }
    pub fn stop(&mut self, i: usize) -> Result<()> {
        let a = self.anchor(i).ok_or("empty")?;
        let u = self.cells[a].as_mut().unwrap();
        u.stopped = !u.stopped;
        Ok(())
    }
}
#[derive(Deserialize, Serialize)]
pub struct Config {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resource: Option<String>,
    mode: u8,
    rate: u32,
    #[serde(default)]
    credit: u64,
}
#[derive(Deserialize, Serialize)]
struct Entry {
    #[serde(default, skip_serializing_if = "crate::zero")]
    rot: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    extra_ports: Vec<(Size, usize, Config)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hatches: Vec<(Size, usize, String)>,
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
fn unseeded(seed: &u64) -> bool {
    *seed == 0
}
#[derive(Deserialize, Serialize)]
struct Save {
    content: String,
    format: u32,
    size: [u32; 3],
    tick: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stock: Option<Map<String, u64>>,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    tools: Map<String, Vec<u32>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    queue: Vec<Order>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    spots: Vec<(u32, String)>,
    #[serde(default, skip_serializing_if = "unseeded")]
    seed: u64,
    #[serde(default, skip_serializing_if = "Set::is_empty")]
    seen: Set<String>,
    #[serde(default, skip_serializing_if = "Set::is_empty")]
    quests: Set<String>,
    entries: Vec<Entry>,
}
impl Live {
    pub fn save(&self) -> Value {
        let mut entries = vec![];
        for (i, c) in self.cells.iter().enumerate() {
            if let Some(u) = c {
                let j = u.job.as_ref();
                let mut extra_ports = vec![];
                let mut hatches = vec![];
                let rot = self.world.rotations[i] as i64;
                let machine = self.machine(i);
                for o in offsets(rotated(machine.size, rot)) {
                    let j = i + flat(self.world.size, o) as usize;
                    if j != i {
                        for (d, c) in self.ports(j).into_iter().enumerate() {
                            if let Some(c) = c {
                                extra_ports.push((o, d, c))
                            }
                        }
                    }
                    for (&(_, d), m) in u.mounts.range((j, 0)..=(j, 5)) {
                        if let Some(id) = &m.hatch {
                            if machine.sockets.as_ref().unwrap()[m.socket].hatch.is_none() {
                                hatches.push((o, d, id.clone()))
                            }
                        }
                    }
                }
                entries.push(Entry {
                    rot,
                    extra_ports,
                    hatches,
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
                    ports: if u.pipe { vec![] } else { self.ports(i) },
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
            stock: self.stock.clone(),
            tools: self.tools.clone(),
            queue: self.queue.iter().cloned().collect(),
            spots: self
                .spots
                .iter()
                .map(|(&i, id)| (i as u32, id.clone()))
                .collect(),
            seed: self.seed,
            seen: self.seen.clone(),
            quests: self.done.clone(),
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
        if e.ports.len() != if u.pipe { 0 } else { 6 } {
            return Err("save".into());
        }
        let extent = rotated(self.machine(i).size, e.rot);
        let size = self.world.size;
        let resolve = |o: Size, d: usize| -> Result<usize> {
            if !exterior(extent, o, d) {
                return Err("save".into());
            }
            Ok(i + flat(size, o) as usize)
        };
        let mut mounted = Set::new();
        for (o, d, id) in e.hatches {
            let j = resolve(o, d)?;
            if !mounted.insert((j, d)) {
                return Err("save".into());
            }
            self.mount(j, d, Some(&id))?;
        }
        // Nulls and absent offset entries must clear even built-in defaults.
        self.cells[i].as_mut().unwrap().faces.clear();
        for (d, c) in e.ports.iter().enumerate() {
            if let Some(c) = c {
                self.set_face(i, d, self.checked_port(i, d, Some(c))?)
            }
        }
        for (o, d, c) in e.extra_ports {
            let j = resolve(o, d)?;
            if j == i || self.face(j, d).mode != 0 {
                return Err("save".into());
            }
            self.set_face(j, d, self.checked_port(j, d, Some(&c))?);
        }
        let u = self.cells[i].as_mut().unwrap();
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
