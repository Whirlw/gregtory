use super::*;

#[derive(Default)]
struct Slot {
    resource: String,
    cap: u32,
    stock: u32,
    reserved: u32,
    available: u32,
    space: u32,
    produced: u64,
    consumed: u64,
    blocked: u64,
    missing: u64,
}
struct Job {
    inputs: Vec<(usize, u32)>,
    outputs: Vec<(usize, u32)>,
    duration: u32,
    power: u32,
    remaining: u32,
    batches: u64,
    energy: u64,
}
struct Route {
    from: usize,
    to: usize,
    rate: u64,
    credit: u64,
    moved: u64,
}
pub struct Factory {
    tick: u64,
    slots: Vec<Slot>,
    jobs: Vec<Job>,
    routes: Vec<Route>,
    devices: Vec<(String, std::ops::Range<usize>, Option<usize>)>,
}
#[derive(Serialize, Debug, PartialEq)]
pub struct Report {
    pub name: String,
    pub ticks: u32,
    pub devices: Map<String, DeviceReport>,
    pub moved: Vec<u64>,
}
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct DeviceReport {
    pub batches: u64,
    pub energy: u64,
    pub remaining: u32,
    pub slots: Map<String, SlotReport>,
}
#[derive(Serialize, Debug, PartialEq)]
pub struct SlotReport {
    pub start: u32,
    pub stock: u32,
    pub produced: u64,
    pub consumed: u64,
    pub blocked: u64,
    pub missing: u64,
}
impl Factory {
    pub fn compile(reg: &Registry, s: &Scenario, case: &Case) -> Result<Self> {
        let mut f = Self {
            tick: 0,
            slots: vec![],
            jobs: vec![],
            routes: vec![],
            devices: vec![],
        };
        let mut occupied = Set::new();
        let count = s
            .size
            .iter()
            .try_fold(1u32, |n, x| n.checked_mul(*x))
            .filter(|n| (1..=16777216).contains(n))
            .ok_or("size")?;
        for (i, m, _) in &s.fixtures {
            if *i >= count || !occupied.insert(*i) || !reg.machines.contains_key(m) {
                return Err(format!("fixture {i}: {m}"));
            }
        }
        let mut addresses = Map::new();
        for node in &s.nodes {
            if node.cell >= count
                || !occupied.insert(node.cell)
                || addresses.contains_key(&node.key)
            {
                return Err(format!("duplicate or invalid node {}", node.key));
            }
            let m = reg
                .machines
                .get(&node.machine)
                .ok_or_else(|| format!("unknown {}", node.machine))?;
            let mut slots = Map::new();
            let start = f.slots.len();
            for (id, &cap) in &m.slots {
                slots.insert(id.clone(), f.slots.len());
                f.slots.push(Slot {
                    resource: id.clone(),
                    cap,
                    ..Default::default()
                });
            }
            for (id, &stock) in &node.initial {
                if !m.slots.get(id).is_some_and(|&cap| stock <= cap) {
                    return Err(format!("{}.initial.{id}", node.key));
                }
                f.slots[slots[id]].stock = stock;
            }
            let mut job = None;
            if let Some(id) = &node.recipe {
                let recipe = reg
                    .recipes
                    .get(id)
                    .filter(|r| r.machine == node.machine)
                    .ok_or_else(|| format!("{}.recipe {id}", node.key))?;
                let bind = |a: &Amounts| a.iter().map(|(k, &v)| (slots[k], v)).collect();
                job = Some(f.jobs.len());
                f.jobs.push(Job {
                    inputs: bind(&recipe.inputs),
                    outputs: bind(&recipe.outputs),
                    duration: recipe.duration_ticks,
                    power: recipe.energy_per_tick,
                    remaining: 0,
                    batches: 0,
                    energy: 0,
                });
            }
            f.devices
                .push((node.key.clone(), start..f.slots.len(), job));
            addresses.insert(node.key.clone(), slots);
        }
        let mut controls = Set::new();
        for link in &s.links {
            let slot = |k: &String| {
                addresses
                    .get(k)
                    .and_then(|m| m.get(&link.resource))
                    .copied()
                    .ok_or_else(|| format!("link {k}.{}", link.resource))
            };
            let from = slot(&link.from)?;
            let to = slot(&link.to)?;
            if from == to {
                return Err(format!("self link {}", link.from));
            }
            let rate = if let Some(k) = &link.control {
                controls.insert(k);
                case.rates.get(k).copied().unwrap_or(link.rate)
            } else {
                link.rate
            };
            {
                f.routes.push(Route {
                    from,
                    to,
                    rate: rate as u64,
                    credit: 0,
                    moved: 0,
                })
            }
        }
        if let Some(k) = case.rates.keys().find(|k| !controls.contains(k)) {
            return Err(format!("unknown control {k}"));
        }
        Ok(f)
    }
    // Credits in fifths of a unit. Link order defines priority. A delivery
    // cannot be forwarded, nor can newly freed space be used in the same pass.
    fn transfer(&mut self) {
        for s in &mut self.slots {
            s.available = s.stock;
            s.space = s.cap - s.stock - s.reserved
        }
        for r in &mut self.routes {
            r.credit = (r.credit + r.rate).min(r.rate * 5);
            let n = (r.credit / 5) as u32;
            let n = n
                .min(self.slots[r.from].available)
                .min(self.slots[r.to].space);
            let a = &mut self.slots[r.from];
            a.stock -= n;
            a.available -= n;
            let b = &mut self.slots[r.to];
            b.stock += n;
            b.space -= n;
            r.credit -= n as u64 * 5;
            r.moved += n as u64;
        }
    }
    pub fn step(&mut self) {
        self.tick += 1;
        if self.tick % 4 == 0 {
            self.transfer()
        }
        for j in &mut self.jobs {
            advance(j, &mut self.slots)
        }
    }
    pub fn measure(&mut self, name: String, warm: u32, ticks: u32) -> Report {
        for _ in 0..warm {
            self.step()
        }
        let initial: Vec<_> = self.slots.iter().map(|s| s.stock).collect();
        for s in &mut self.slots {
            s.produced = 0;
            s.consumed = 0;
            s.blocked = 0;
            s.missing = 0
        }
        for j in &mut self.jobs {
            j.batches = 0;
            j.energy = 0
        }
        for r in &mut self.routes {
            r.moved = 0
        }
        for _ in 0..ticks {
            self.step()
        }
        let mut devices = Map::new();
        for (key, range, job) in &self.devices {
            let mut d = DeviceReport::default();
            if let Some(i) = job {
                let j = &self.jobs[*i];
                d.batches = j.batches;
                d.energy = j.energy;
                d.remaining = j.remaining;
            }
            for i in range.clone() {
                let s = &self.slots[i];
                d.slots.insert(
                    s.resource.clone(),
                    SlotReport {
                        start: initial[i],
                        stock: s.stock,
                        produced: s.produced,
                        consumed: s.consumed,
                        blocked: s.blocked,
                        missing: s.missing,
                    },
                );
            }
            devices.insert(key.clone(), d);
        }
        Report {
            name,
            ticks,
            devices,
            moved: self.routes.iter().map(|r| r.moved).collect(),
        }
    }
}
pub fn run(reg: &Registry, scenario: &Scenario, warm: u32, ticks: u32) -> Result<Vec<Report>> {
    if scenario.cases.is_empty() || ticks == 0 || warm as u64 + ticks as u64 > 1_000_000 {
        return Err("invalid cases/ticks".into());
    }
    scenario
        .cases
        .iter()
        .map(|c| Ok(Factory::compile(reg, scenario, c)?.measure(c.name.clone(), warm, ticks)))
        .collect()
}

fn advance(j: &mut Job, slots: &mut [Slot]) {
    if j.remaining == 0 {
        if let Some(&(i, _)) = j
            .outputs
            .iter()
            .find(|&&(i, n)| slots[i].cap - slots[i].stock < n)
        {
            slots[i].blocked += 1;
            return;
        }
        if let Some(&(i, _)) = j.inputs.iter().find(|&&(i, n)| slots[i].stock < n) {
            slots[i].missing += 1;
            return;
        }
        for &(i, n) in &j.inputs {
            let s = &mut slots[i];
            s.stock -= n;
            s.consumed += n as u64
        }
        for &(i, n) in &j.outputs {
            slots[i].reserved = n
        }
        j.remaining = j.duration;
    }
    j.remaining -= 1;
    j.energy += j.power as u64;
    if j.remaining == 0 {
        j.batches += 1;
        for &(i, n) in &j.outputs {
            let s = &mut slots[i];
            s.stock += n;
            s.reserved = 0;
            s.produced += n as u64
        }
    }
}

pub mod live;
