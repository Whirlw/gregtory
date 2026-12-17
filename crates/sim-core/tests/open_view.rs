// Looking at a world, the way docs/architecture/open-world-view.md puts it: a client that
// knows nothing but the packets has to end up with what is there.
mod open_kit;
use open_kit::*;
use serde_json::{json, Value};
use sim_core::open::*;
use std::{
    collections::{BTreeMap as Map, BTreeSet as Set},
    sync::Arc,
    time::{Duration, Instant},
};

const MINER: &str = "base:miner";
const CHEST: &str = "base:chest";
const BELT: &str = "base:item_pipe";
const PICK: &str = "base:steel_pickaxe";
const WRENCH: &str = "base:steel_wrench";
const FLOOR: i32 = 38;
const WIDE: i32 = 34;

// The base pack with nothing to pay and no patience needed.
fn easy_pack() -> Value {
    let mut pack = base_pack();
    for list in ["machines", "hatches"] {
        for m in pack[list].as_array_mut().unwrap() {
            let m = m.as_object_mut().unwrap();
            for key in ["cost", "unlock", "floor"] {
                m.remove(key);
            }
        }
    }
    for s in pack["spots"].as_array_mut().unwrap() {
        s["time"] = json!(1);
    }
    for m in pack["materials"].as_array_mut().unwrap() {
        m["uses"] = json!(1_000_000);
    }
    pack
}
fn easy() -> Arc<Content> {
    Content::load(vec![easy_pack()]).unwrap()
}
fn sizes(pack: &Value) -> Map<String, [i32; 3]> {
    let size = |v: &Value| serde_json::from_value(v["size"].clone()).unwrap_or([1, 1, 1]);
    let lists = [&pack["machines"], &pack["spots"]];
    let all = lists.into_iter().flat_map(|l| l.as_array().unwrap());
    all.map(|m| (m["id"].as_str().unwrap().to_owned(), size(m)))
        .collect()
}
fn generated(content: &Content, seed: u64) -> Grown {
    let params = Wild::params();
    let g = Generator::new(GENERATOR, GENERATOR_VERSION, seed, params).unwrap();
    Grown::new(content, &g).unwrap()
}
fn open(content: &Arc<Content>, land: &dyn Terrain, mode: Mode, height: u32) -> Sim {
    let setup = Setup {
        id: "w".into(),
        scenario: "s".into(),
        mode,
        height,
        slots: 1 << 40,
        stock: Some([].into()),
        generator: land.generator().unwrap().clone(),
    };
    let mut sim = Sim::new(content.clone(), setup).unwrap();
    if mode == Mode::Creative {
        for tool in [PICK, WRENCH] {
            sim.give(tool, 1).unwrap();
        }
        sim.collect();
    }
    sim
}

fn u16_at(b: &[u8], a: usize) -> u16 {
    u16::from_le_bytes(b[a..a + 2].try_into().unwrap())
}
fn u32_at(b: &[u8], a: usize) -> u32 {
    u32::from_le_bytes(b[a..a + 4].try_into().unwrap())
}
fn i32_at(b: &[u8], a: usize) -> i32 {
    u32_at(b, a) as i32
}
struct Part {
    kind: u32,
    gen: u32,
    req: u32,
    bytes: Vec<u8>,
}
fn unpack(packet: &[u8]) -> (u32, Vec<Part>) {
    assert_eq!(&packet[..4], b"GVP1");
    assert_eq!(u32_at(packet, 8) as usize, packet.len());
    let (mut at, mut parts) = (16, vec![]);
    for _ in 0..u32_at(packet, 12) {
        let [kind, len, gen, req] = [0, 4, 8, 12].map(|k| u32_at(packet, at + k));
        let end = at + 16 + len as usize;
        let bytes = packet[at + 16..end].to_vec();
        parts.push(Part {
            kind,
            gen,
            req,
            bytes,
        });
        at = end.next_multiple_of(4);
        assert!(packet[end..at].iter().all(|&b| b == 0));
    }
    assert_eq!(at, packet.len());
    (u32_at(packet, 4), parts)
}

// A block as a client has it. Only what the packets said is in here.
#[derive(Clone, Debug, PartialEq)]
struct Shown {
    floors: Vec<u8>,
    // What is in the way, by the cell in the grid of the rock and layer.
    rocks: Map<(u16, u32), u8>,
    spots: Map<(Pos, u64), bool>,
    // As the patches have them, whether they run left out.
    machines: Map<String, Value>,
    pipes: Map<Pos, (u64, u64)>,
}
fn cell(b: Block, i: i32, side: i32, rim: i32) -> [i64; 2] {
    let at = |b: i32, v: i32| b as i64 * BLOCK as i64 + (v - rim) as i64;
    [at(b.x, i % side), at(b.y, i / side)]
}
fn idle(mut m: Value) -> Value {
    m[7] = json!(m[7].as_u64().unwrap() & 2);
    m
}
// Every part where it belongs, with nothing between them, and which of the machines run.
fn read(bytes: &[u8]) -> (Block, u32, Shown, Set<String>) {
    let b = Block {
        x: i32_at(bytes, 0),
        y: i32_at(bytes, 4),
    };
    let mut end = 64;
    let mut part = |at: usize, len: usize| {
        assert_eq!(at, end);
        end = (at + len).next_multiple_of(4);
        at
    };
    let floors = part(u32_at(bytes, 12) as usize, (FLOOR * FLOOR) as usize);
    let floors = bytes[floors..][..(FLOOR * FLOOR) as usize].to_vec();
    let mut rocks = Map::new();
    let n = (WIDE * WIDE) as usize;
    if u32_at(bytes, 16) != 0 {
        let a = part(u32_at(bytes, 16) as usize, 2 * n);
        for i in 0..n {
            assert_eq!(bytes[a + i] == 0, bytes[a + n + i] == 0);
            for z in 0..bytes[a + n + i] {
                rocks.insert((i as u16, z as u32), bytes[a + i]);
            }
        }
    }
    let list = |k: usize| [0, 4].map(|d| u32_at(bytes, k + d) as usize);
    let [a, len] = list(20);
    part(a, 4 * len);
    for a in (0..len).map(|k| a + 4 * k) {
        let key = (u16_at(bytes, a), bytes[a + 2] as u32);
        let was = match bytes[a + 3] {
            0 => rocks.remove(&key).is_some(),
            what => rocks.insert(key, what) != Some(what),
        };
        assert!(was, "an exception for nothing at {key:?}");
    }
    let [a, len] = list(28);
    part(a, 16 * len);
    let spots = (0..len).map(|k| a + 16 * k).map(|a| {
        let at = Pos::new(
            i32_at(bytes, a),
            i32_at(bytes, a + 4),
            u16_at(bytes, a + 8) as u32,
        );
        ((at, u16_at(bytes, a + 10) as u64), bytes[a + 12] == 1)
    });
    let spots: Map<_, _> = spots.collect();
    assert_eq!(spots.len(), len);
    let ([start, len], mut machines, mut running) = (list(36), Map::new(), Set::new());
    let mut a = start;
    for _ in 0..len {
        let id = u32_at(bytes, a) as u64 | (u32_at(bytes, a + 4) as u64) << 32;
        let faces = (0..bytes[a + 23] as usize).map(|k| {
            let a = a + 24 + 8 * k;
            let [x, y, z, face] = [0, 1, 2, 3].map(|k| bytes[a + k]);
            json!([x, y, z, face, u16_at(bytes, a + 4), u16_at(bytes, a + 6)])
        });
        let faces: Vec<Value> = faces.collect();
        let size = 24 + 8 * faces.len();
        let [rot, mask, flags] = [20, 21, 22].map(|k| bytes[a + k]);
        let [x, y] = [8, 12].map(|k| i32_at(bytes, a + k));
        let [z, kind] = [16, 18].map(|k| u16_at(bytes, a + k));
        let id = id.to_string();
        if flags & 1 != 0 {
            running.insert(id.clone());
        }
        let m = idle(json!([id, x, y, z, kind, rot, mask, flags, faces]));
        assert_eq!(machines.insert(id, m), None);
        a += size
    }
    part(start, a - start);
    let [a, len] = list(44);
    part(a, 8 * len);
    let pipes = (0..len).map(|k| a + 8 * k).map(|a| {
        let [x, y] = cell(b, u16_at(bytes, a) as i32, BLOCK, 0);
        let at = Pos::new(x as i32, y as i32, u16_at(bytes, a + 2) as u32);
        (at, (u16_at(bytes, a + 4) as u64, bytes[a + 6] as u64))
    });
    let pipes = pipes.collect();
    assert_eq!(end, bytes.len());
    let shown = Shown {
        floors,
        rocks,
        spots,
        machines,
        pipes,
    };
    (b, u32_at(bytes, 8), shown, running)
}

struct Have {
    hold: u32,
    rev: u32,
    stale: bool,
    shown: Shown,
}
// A client without a picture. Like the real one it only believes what fits its holds and
// versions.
struct Client {
    // Patches that did not follow on what a block had.
    gaps: usize,
    view: Viewer,
    now: f64,
    hello: Value,
    sizes: Map<String, [i32; 3]>,
    gen: u32,
    req: u32,
    have: Map<Block, Have>,
    asked: Map<Block, u32>,
    tiles: Map<[i32; 3], (u32, Vec<u8>, bool)>,
    running: Set<String>,
    flows: Option<Map<Pos, u32>>,
    // Every message but the ones about blocks, in order, with when it came.
    heard: Vec<(f64, Value)>,
    bytes: usize,
}
impl Client {
    fn new(sim: &mut Sim, pack: &Value) -> Self {
        Self {
            view: Viewer::new(sim, 7),
            now: 0.,
            hello: Value::Null,
            sizes: sizes(pack),
            gen: 0,
            req: 0,
            have: Map::new(),
            asked: Map::new(),
            tiles: Map::new(),
            running: Set::new(),
            flows: None,
            heard: vec![],
            bytes: 0,
            gaps: 0,
        }
    }
    fn call(&mut self, sim: &mut Sim, commands: Value) {
        self.view
            .call(sim, commands.to_string().as_bytes())
            .unwrap()
    }
    fn watch(&mut self, sim: &mut Sim, lod: &str, rect: [i32; 4], z: [u32; 2]) {
        self.gen += 1;
        let watch = json!([{"op":"watch","gen":self.gen,"lod":lod,"rect":rect,"z":z}]);
        self.call(sim, watch)
    }
    fn fetch(&mut self, sim: &mut Sim, blocks: &[Block]) {
        let list = blocks.iter().map(|b| {
            self.req += 1;
            self.asked.insert(*b, self.req);
            json!([b.x, b.y, self.req])
        });
        let list: Vec<Value> = list.collect();
        self.call(sim, json!([{"op":"fetch","gen":self.gen,"list":list}]))
    }
    fn tile(&mut self, sim: &mut Sim, land: &dyn Terrain, key @ [l, x, y]: [i32; 3]) -> Vec<u8> {
        self.req += 1;
        let list = [[l as i64, x as i64, y as i64, self.req as i64]];
        self.call(sim, json!([{"op":"tiles","gen":self.gen,"list":list}]));
        self.settle(sim, land);
        self.tiles[&key].1.clone()
    }
    // Take all there is to take at this moment. Returns how many packets that were.
    fn settle(&mut self, sim: &mut Sim, land: &dyn Terrain) -> usize {
        for n in 0.. {
            match self.view.next(sim, land, self.now) {
                Next::Nothing => return n,
                Next::Worked => {}
                Next::Packet(bytes) => self.packet(&bytes),
            }
        }
        unreachable!()
    }
    fn packet(&mut self, bytes: &[u8]) {
        let (session, parts) = unpack(bytes);
        assert_eq!(session, 7);
        self.bytes += bytes.len();
        for p in parts {
            match p.kind {
                1 => {
                    let v: Value = serde_json::from_slice(&p.bytes).unwrap();
                    self.message(v)
                }
                2 => {
                    let (b, rev, shown, running) = read(&p.bytes);
                    if p.gen != self.gen || self.asked.get(&b) != Some(&p.req) {
                        continue;
                    }
                    self.asked.remove(&b);
                    for id in shown.machines.keys() {
                        match running.contains(id) {
                            true => self.running.insert(id.clone()),
                            false => self.running.remove(id),
                        };
                    }
                    let have = Have {
                        hold: p.req,
                        rev,
                        stale: false,
                        shown,
                    };
                    self.have.insert(b, have);
                }
                3 => {
                    assert_eq!(p.bytes.len(), 16 + 4 * 64 * 64);
                    let [x, y, _, l] = [0, 4, 8, 12].map(|k| i32_at(&p.bytes, k));
                    let samples = p.bytes[16..].to_vec();
                    self.tiles.insert([l, x, y], (p.req, samples, false));
                }
                4 => {
                    let n = u32_at(&p.bytes, 0) as usize;
                    assert_eq!(p.bytes.len(), 8 + 16 * n);
                    let list = (0..n).map(|k| 8 + 16 * k).map(|a| {
                        let at = [0, 4, 8].map(|k| i32_at(&p.bytes, a + k));
                        let at = Pos::new(at[0], at[1], at[2] as u32);
                        (at, u32_at(&p.bytes, a + 12))
                    });
                    self.flows = Some(list.collect());
                    self.heard.push((self.now, json!({"type":"flows"})))
                }
                kind => panic!("{kind}"),
            }
        }
    }
    fn message(&mut self, v: Value) {
        let list = |v: &Value| -> Vec<Vec<i64>> {
            v.as_array().map_or(vec![], |l| {
                l.iter()
                    .map(|v| serde_json::from_value(v.clone()).unwrap())
                    .collect()
            })
        };
        let block = |v: &[i64]| Block {
            x: v[0] as i32,
            y: v[1] as i32,
        };
        match v["type"].as_str().unwrap() {
            "hello" => self.hello = v.clone(),
            "patch" => self.patch(&v),
            "stale" => {
                for h in list(&v["list"]) {
                    if let Some(b) = self.have.get_mut(&block(&h)) {
                        b.stale |= b.hold as i64 == h[2]
                    }
                }
            }
            "check" => {
                for h in list(&v["list"]) {
                    if let Some(b) = self.have.get_mut(&block(&h)) {
                        b.stale |= b.hold as i64 == h[2] && (b.rev as i64) < h[3]
                    }
                }
            }
            "worn" => {
                for h in list(&v["list"]) {
                    let key = [h[0], h[1], h[2]].map(|v| v as i32);
                    if let Some(t) = self.tiles.get_mut(&key) {
                        assert!(t.0 as i64 != h[3] || !t.2, "told twice");
                        t.2 |= t.0 as i64 == h[3]
                    }
                }
            }
            "run" => {
                if v["all"] == true {
                    self.running.clear()
                }
                let ids = |v: &Value| -> Vec<String> { serde_json::from_value(v.clone()).unwrap() };
                self.running.extend(ids(&v["on"]));
                for id in ids(&v["off"]) {
                    assert!(self.running.remove(&id), "{id} was not running")
                }
            }
            "wait" | "player" | "gather" | "detail" => {}
            other => panic!("{other}"),
        }
        self.heard.push((self.now, v))
    }
    fn patch(&mut self, v: &Value) {
        let to = v["to"].as_u64().unwrap() as u32;
        let list = |name: &str| v[name].as_array().cloned().unwrap_or_default();
        let pos = |v: &Value| {
            let [x, y, z]: [i64; 3] = [0, 1, 2].map(|k| v[k].as_i64().unwrap());
            Pos::new(x as i32, y as i32, z as u32)
        };
        let blocks = list("blocks");
        assert!(!blocks.is_empty());
        for at in blocks {
            let [x, y, hold, from]: [i64; 4] = serde_json::from_value(at).unwrap();
            let b = Block {
                x: x as i32,
                y: y as i32,
            };
            let Some(have) = self.have.get_mut(&b) else {
                continue;
            };
            if have.hold as i64 != hold || have.stale || have.rev >= to {
                continue;
            }
            if have.rev as i64 != from {
                have.stale = true;
                self.gaps += 1;
                continue;
            }
            have.rev = to;
            let shown = &mut have.shown;
            for id in list("gone") {
                shown.machines.remove(id.as_str().unwrap());
            }
            for m in list("set") {
                let name = self.hello["machines"][m[4].as_u64().unwrap() as usize].clone();
                let [w, d, _] = self.sizes[name.as_str().unwrap()];
                let [w, d] = if m[5].as_u64().unwrap() % 2 == 1 {
                    [d, w]
                } else {
                    [w, d]
                };
                let Pos { x, y, .. } = pos(&json!([m[1], m[2], m[3]]));
                let on = |v: i32, size: i32, b: i32| {
                    let from = b as i64 * BLOCK as i64;
                    (v as i64) < from + BLOCK as i64 && v as i64 + size as i64 > from
                };
                if on(x, w, b.x) && on(y, d, b.y) {
                    let id = m[0].as_str().unwrap().to_owned();
                    shown.machines.insert(id, idle(m));
                }
            }
            for p in list("pipes").iter().filter(|p| pos(p).block() == b) {
                match p[3].as_u64() {
                    Some(kind) => shown.pipes.insert(pos(p), (kind, p[4].as_u64().unwrap())),
                    None => shown.pipes.remove(&pos(p)),
                };
            }
            for a in list("air") {
                let Pos { x, y, z } = pos(&a);
                let in_ring = |v: i32, b: i32| v as i64 - b as i64 * BLOCK as i64 + 1;
                let [u, v] = [in_ring(x, b.x), in_ring(y, b.y)];
                if (0..WIDE as i64).contains(&u) && (0..WIDE as i64).contains(&v) {
                    shown.rocks.remove(&((u + v * WIDE as i64) as u16, z));
                }
            }
            for a in list("bare") {
                let of = shown.spots.iter_mut().filter(|(k, _)| k.0 == pos(&a));
                of.for_each(|(_, bare)| *bare = true)
            }
        }
        for m in list("set") {
            let id = m[0].as_str().unwrap().to_owned();
            match m[7].as_u64().unwrap() & 1 != 0 {
                true => self.running.insert(id),
                false => self.running.remove(&id),
            };
        }
        for id in list("gone") {
            self.running.remove(id.as_str().unwrap());
        }
    }
    // Every block at hand has to be what a fresh copy of it is.
    #[track_caller]
    fn compare(&mut self, sim: &mut Sim, land: &dyn Terrain) {
        self.now += 60.;
        self.settle(sim, land);
        let have = std::mem::take(&mut self.have);
        let blocks: Vec<Block> = have.keys().copied().collect();
        self.fetch(sim, &blocks);
        self.settle(sim, land);
        for (b, old) in have {
            let new = &self.have[&b];
            if old.stale {
                continue;
            }
            assert!(new.rev >= old.rev);
            for (i, (a, b_)) in old.shown.rocks.iter().zip(&new.shown.rocks).enumerate() {
                assert_eq!(a, b_, "rock {i} of {b:?}");
            }
            assert_eq!(old.shown, new.shown, "{b:?}");
        }
    }
    fn said(&self, name: &str) -> Vec<&(f64, Value)> {
        let all = self.heard.iter();
        all.filter(|(_, v)| v["type"] == name).collect()
    }
}
fn span(x: i32, y: i32, n: i32) -> Vec<Block> {
    let row = |j| (0..n).map(move |i| Block { x: x + i, y: y + j });
    (0..n).flat_map(row).collect()
}

// What a patch leaves behind is what fetching anew gives, whatever changed and wherever the
// edges of the blocks are.
fn churn(seed: u64, mode: Mode, center: [i32; 2], ops: usize) -> [usize; 4] {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, seed % 5 + 1);
    let mut sim = open(&content, &land, mode, 8);
    let mut rng = Rng(seed);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    let home = Pos::new(center[0], center[1], 0).block();
    let blocks = span(home.x - 2, home.y - 2, 4);
    client.watch(
        &mut sim,
        "near",
        [home.x - 2, home.y - 2, home.x + 1, home.y + 1],
        [0, 7],
    );
    client.fetch(&mut sim, &blocks);
    client.settle(&mut sim, &land);
    let machines = [
        MINER,
        CHEST,
        CHEST,
        CHEST,
        "base:assembler",
        "base:washer",
        "base:blast_furnace",
        "base:tank",
        "base:coke_oven",
        "base:forge_hammer",
    ];
    let hatches = [
        "base:item_in",
        "base:item_out",
        "base:fluid_in",
        "base:fluid_out",
    ];
    let mut done = [0; 4];
    let mut built: Vec<Pos> = vec![];
    for op in 0..ops {
        // Close to the corner four blocks meet in, most of the time.
        let reach = rng.pick(&[3, 6, 40]);
        let near = |rng: &mut Rng, z: usize| {
            // Past the end of the coordinates is the last cell there is.
            let [x, y] = center.map(|v| {
                let v = v as i64 + rng.below(2 * reach + 1) as i64 - reach as i64;
                v.clamp(i32::MIN as i64, i32::MAX as i64) as i32
            });
            at(x, y, rng.below(z) as u32)
        };
        let p = near(&mut rng, 3);
        let some = (!built.is_empty()).then(|| built[op % built.len()]);
        let wrench = Some(WRENCH).filter(|_| mode != Mode::Sandbox);
        match rng.below(16) {
            0..=3 => {
                let id = rng.pick(&machines);
                let edit = build(p, id, rng.below(4) as u8);
                if sim.place(&[edit], &land).is_ok() {
                    built.push(p);
                    done[0] += 1
                }
            }
            4..=6 => {
                let id = rng.pick(&[BELT, BELT, "base:fluid_pipe"]);
                let row = (0..4)
                    .map(|i| pipe(at(p.x.saturating_add(i), p.y, p.z), id, rng.below(64) as u8));
                let row: Vec<Edit> = row.collect();
                if sim.place(&row, &land).is_ok() {
                    done[0] += 1
                }
            }
            7 => {
                let at = match rng.below(3) {
                    0 => some.unwrap_or(p),
                    _ => p,
                };
                if sim.place_with(&[clear(at)], wrench, &land).is_ok() {
                    built.retain(|b| *b != at);
                    done[1] += 1
                }
            }
            8 => {
                if sim.undo(&land).is_ok() {
                    done[1] += 1;
                    built.retain(|&b| matches!(sim.owner(b), Owner::Machine(_)))
                }
            }
            9 | 10 => {
                let Some(b) = some else { continue };
                let [x, y] = [b.x, b.y].map(|v| v.saturating_add(rng.below(3) as i32));
                let on = at(x, y, b.z);
                let hatch = Some(rng.pick(&hatches)).filter(|_| rng.below(4) != 0);
                if let Ok(_) = sim.hatch_with(on, rng.below(6) as u8, hatch, wrench) {
                    done[2] += 1
                }
            }
            11 => {
                let Some(b) = some else { continue };
                let config = Config {
                    resource: None,
                    mode: rng.below(4) as u8,
                    rate: 4,
                };
                let config = Some(&config).filter(|c| c.mode != 0);
                if sim.port(b, rng.below(6) as u8, config).is_ok() {
                    done[2] += 1
                }
            }
            12 => {
                let Some(b) = some else { continue };
                sim.stop(b, rng.below(2) == 0).ok();
            }
            _ if mode == Mode::Sandbox => {}
            // Dig in from wherever there is a way in.
            _ => {
                for _ in 0..30 {
                    let p = near(&mut rng, 3);
                    if sim.gather(p, Some(PICK), &land).is_err() {
                        continue;
                    }
                    for _ in 0..9 {
                        sim.step();
                        if sim.player()["gathering"].is_null() {
                            break;
                        }
                    }
                    done[3] += sim.harvest().is_some_and(|h| h.gone) as usize;
                    if rng.below(2) == 0 {
                        break;
                    }
                }
            }
        }
        client.now += rng.pick(&[0., 5., 20., 60.]);
        match rng.below(8) {
            // Take a while over it, so that several changes come as one.
            0..=3 => {}
            4 => {
                let b = rng.pick(&blocks);
                client.fetch(&mut sim, &[b]);
                client.settle(&mut sim, &land);
            }
            5 => {
                let b = rng.pick(&blocks);
                client.call(&mut sim, json!([{"op":"drop","list":[[b.x, b.y]]}]));
                client.have.remove(&b);
                client.asked.remove(&b);
            }
            _ => {
                client.settle(&mut sim, &land);
            }
        }
        if op % 40 == 39 {
            client.compare(&mut sim, &land);
            client.fetch(&mut sim, &blocks);
            client.settle(&mut sim, &land);
        }
    }
    client.compare(&mut sim, &land);
    // Nothing got lost, so every patch followed on what the block had.
    assert!(client.said("stale").is_empty());
    assert_eq!(client.gaps, 0);
    let bare = client.said("patch");
    let bare = bare.iter().filter(|(_, v)| !v["bare"].is_null()).count();
    [done[0], done[1], done[2], done[3].min(bare * 1000)]
}
#[test]
fn what_changed_is_what_is_there() {
    let mut all = [0; 4];
    // At the foot of a mountain of the start, where blocks meet and at both ends.
    for (seed, center) in [
        (1, [0, 0]),
        (2, [-32, -32]),
        (3, [32, 0]),
        (4, [-160, 96]),
        (5, [i32::MIN + 20, i32::MAX - 20]),
        (6, [0, 32]),
    ] {
        for mode in [Mode::Sandbox, Mode::Creative] {
            let done = churn(seed, mode, center, 400);
            println!("{center:?} {mode:?} {done:?}");
            (0..4).for_each(|k| all[k] += done[k])
        }
    }
    println!("{all:?}");
    assert!(all[0] > 500 && all[1] > 60 && all[2] > 60, "{all:?}");
}

// Dig through a mountain with ores in it until nothing of them is hidden any more, with
// every block around at hand.
#[test]
fn what_comes_to_light() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Creative, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.watch(&mut sim, "near", [0, 0, 0, 0], [0, 63]);
    // Ores with a mountain on top of them.
    let home = span(-12, -12, 24).into_iter().max_by_key(|b| {
        let cells = (0..BLOCK * BLOCK).map(|i| cell(*b, i, BLOCK, 0).map(|v| v as i32));
        let found = |c: [i32; 2], z| land.found(at(c[0], c[1], z)).map(|f| f.origin.z == z);
        cells
            .filter(|&c| {
                found(c, 0) == Some(true) && found(c, 1) == Some(true) && {
                    let f = land.found(at(c[0], c[1], 0)).unwrap();
                    f.origin != at(c[0], c[1], 0)
                }
            })
            .count()
    });
    let home = home.unwrap();
    let blocks = span(home.x - 2, home.y - 2, 5);
    client.fetch(&mut sim, &blocks);
    client.settle(&mut sim, &land);
    let rock = |id: &str| id == "base:hill" || id == "base:cliff";
    let spots = client.hello["spots"].as_array().unwrap().clone();
    let buried = |client: &Client| -> Vec<Pos> {
        let all = client.have.values().flat_map(|h| &h.shown.spots);
        let all: Set<Pos> = all.filter(|(_, &bare)| !bare).map(|(k, _)| k.0).collect();
        all.into_iter().collect()
    };
    let hidden = buried(&client);
    assert!(hidden.len() > 2, "{}", hidden.len());
    let mut dug = 0;
    for &ore in &hidden {
        // Straight in from the west, a layer above the ore's neighbours and then down.
        let west = (1..40).find(|d| land.at(at(ore.x - d, ore.y, 0)) != Ground::Blocked);
        let Some(west) = west else { continue };
        for d in (1..west).rev() {
            let p = at(ore.x - d, ore.y, 0);
            match sim.gather(p, Some(PICK), &land) {
                Ok(()) => {}
                // Another ore is in the way.
                Err(r) => {
                    assert!(["buried", "spot"].contains(&r.why), "{}", r.why);
                    continue;
                }
            }
            while !sim.player()["gathering"].is_null() {
                sim.step();
            }
            dug += 1;
            client.now += 60.;
            client.settle(&mut sim, &land);
            if dug % 3 == 0 {
                client.compare(&mut sim, &land)
            }
        }
    }
    client.compare(&mut sim, &land);
    let left = buried(&client);
    println!("{} hidden, {dug} dug, {} left", hidden.len(), left.len());
    assert!(left.len() < hidden.len());
    let edges = client.said("patch");
    let edges = edges
        .iter()
        .filter(|(_, v)| !v["bare"].is_null() && v["blocks"].as_array().unwrap().len() > 1);
    assert!(edges.count() > 0);
    // What can be seen is what can be reached: every cell of every block, asked by hand.
    let mut asked = [0; 2];
    for (b, have) in &client.have {
        let solid = |x: i64, y: i64, z: i64| {
            z < 0 || {
                let i = (x + 1) + WIDE as i64 * (y + 1);
                have.shown.rocks.contains_key(&(i as u16, z as u32))
            }
        };
        let mut check = |p: Pos, seen: bool| {
            let reached = match sim.gather(p, Some(PICK), &land) {
                Ok(()) => true,
                Err(r) => {
                    assert_eq!(r.why, "buried", "{p:?}");
                    false
                }
            };
            assert_eq!(reached, seen, "{p:?}");
            asked[seen as usize] += 1
        };
        for (&(i, z), &what) in &have.shown.rocks {
            let [x, y] = cell(*b, i as i32, WIDE, 1).map(|v| v as i32);
            let p = Pos::new(x, y, z);
            if p.block() != *b || what == 255 {
                continue;
            }
            assert!(rock(spots[what as usize - 1].as_str().unwrap()));
            let [u, v] = p.local().map(|v| v as i64);
            let z = z as i64;
            let sides = [
                [1, 0, 0],
                [-1, 0, 0],
                [0, 1, 0],
                [0, -1, 0],
                [0, 0, 1],
                [0, 0, -1],
            ];
            let seen = sides.iter().any(|s| !solid(u + s[0], v + s[1], z + s[2]));
            check(p, seen)
        }
        for (&(p, kind), &bare) in &have.shown.spots {
            assert!(!rock(spots[kind as usize].as_str().unwrap()));
            if p.block() == *b {
                check(p, bare)
            }
        }
    }
    println!("{asked:?}");
    assert!(asked[0] > 50 && asked[1] > 500);
}

// Everything else about the ground of a block, against the land itself.
#[test]
fn a_block_shows_the_land() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 3);
    let mut sim = open(&content, &land, Mode::Sandbox, 5);
    let mut client = Client::new(&mut sim, &pack);
    client.watch(&mut sim, "near", [0; 4], [0, 4]);
    let ends = [i32::MIN / BLOCK, i32::MAX / BLOCK];
    let corners = ends.map(|x| ends.map(|y| Block { x, y })).concat();
    let mut blocks = span(-2, -2, 4);
    blocks.extend(span(400, -900, 4));
    blocks.extend(corners);
    client.fetch(&mut sim, &blocks);
    client.settle(&mut sim, &land);
    assert_eq!(client.have.len(), blocks.len());
    let spots = &client.hello["spots"];
    let floors = &client.hello["floors"];
    let mut rocks = 0;
    for (b, have) in &client.have {
        for (i, &f) in (0..).zip(&have.shown.floors) {
            let at = cell(*b, i, FLOOR, 3).map(i32::try_from);
            let want = match at {
                [Ok(x), Ok(y)] => {
                    let p = Pos::new(x, y, 0);
                    let ground = land.found(p).map_or_else(|| land.at(p), |f| f.under);
                    let Ground::Floor(f) = ground else { panic!() };
                    f as u8
                }
                _ => 255,
            };
            assert_eq!(f, want, "{b:?} {i}");
            let ids = floors.as_array().unwrap();
            assert!(f == 255 || content.floor(ids[f as usize].as_str().unwrap()) == Some(f as u16));
        }
        for i in 0..WIDE * WIDE {
            for z in 0..5 {
                let told = have.shown.rocks.get(&(i as u16, z)).copied();
                let [Ok(x), Ok(y)] = cell(*b, i, WIDE, 1).map(i32::try_from) else {
                    assert!(z > 0 || told == Some(255));
                    continue;
                };
                let p = Pos::new(x, y, z);
                let found = land.found(p);
                let name = found.map(|f| spots[f.kind as usize].as_str().unwrap());
                match name {
                    None => assert_eq!(told, None),
                    Some("base:hill" | "base:cliff") => {
                        rocks += 1;
                        assert_eq!(told, found.map(|f| f.kind as u8 + 1))
                    }
                    // In the way where it is hidden.
                    Some(_) => {
                        let f = found.unwrap();
                        let own = have.shown.spots.get(&(f.origin, f.kind as u64));
                        assert!(own.is_some() || p.block() != *b);
                        assert!(told.is_none() || told == Some(255));
                        if let Some(bare) = own {
                            assert_eq!(told.is_none(), *bare)
                        }
                    }
                }
            }
        }
    }
    assert!(rocks > 500);
    assert_eq!(client.hello["layers"], 5);
}

// A sample at a time, from the blocks themselves.
fn summary(client: &Client, sizes: &Map<String, [i32; 3]>, [l, tx, ty]: [i32; 3]) -> Vec<u8> {
    let (step, names) = (1i64 << l, &client.hello);
    let mut samples = vec![0; 4 * 64 * 64];
    let mut best: Map<usize, (u8, i64, u32, u8)> = Map::new();
    let name = |list: &str, k: u64| names[list][k as usize].as_str().unwrap().to_owned();
    for (b, have) in &client.have {
        let shown = &have.shown;
        let sample = |x: i64, y: i64| {
            let [u, v] = [(x, tx), (y, ty)].map(|(v, t)| v.div_euclid(step) - t as i64 * 64);
            let inside = (0..64).contains(&u) && (0..64).contains(&v);
            inside.then(|| (u + 64 * v) as usize)
        };
        let top = |x: i64, y: i64| {
            let [u, v] = [x - b.x as i64 * 32 + 1, y - b.y as i64 * 32 + 1];
            let i = (u + v * WIDE as i64) as u16;
            let all = shown.rocks.range((i, 0)..(i + 1, 0));
            let rocks = all.filter(|(_, &what)| what != 255);
            rocks.last().map(|(k, &what)| (k.1 as i64, what))
        };
        for i in 0..BLOCK * BLOCK {
            let [x, y] = cell(*b, i, BLOCK, 0);
            let Some(k) = sample(x, y).filter(|_| x % step == 0 && y % step == 0) else {
                continue;
            };
            let [u, v] = [i % BLOCK, i / BLOCK];
            samples[4 * k] = shown.floors[(u + 3 + FLOOR * (v + 3)) as usize];
            if let Some((z, what)) = top(x, y) {
                samples[4 * k + 1] = what;
                samples[4 * k + 2] = z as u8
            }
        }
        let mut put = |at: Pos, size: [i32; 3], rank: u8, what: u8| {
            for i in 0..size[0] * size[1] {
                let x = at.x as i64 + (i % size[0]) as i64;
                let y = at.y as i64 + (i / size[0]) as i64;
                let own = x.div_euclid(32) == b.x as i64 && y.div_euclid(32) == b.y as i64;
                let Some(k) = sample(x, y).filter(|_| own) else {
                    continue;
                };
                let high = (at.z as i64 + size[2] as i64).min(8) - 1;
                if top(x, y).is_none_or(|t| t.0 < high) {
                    let one = (rank, high, at.z, what);
                    let old = best.entry(k).or_insert(one);
                    *old = one.max(*old)
                }
            }
        };
        for (&(at, kind), _) in shown.spots.iter().filter(|(_, &bare)| bare) {
            put(at, sizes[&name("spots", kind)], 0, 16 + kind as u8)
        }
        for (&at, &(kind, _)) in &shown.pipes {
            let fluid = name("machines", kind) == "base:fluid_pipe";
            put(at, [1; 3], 1, 2 + fluid as u8)
        }
        for m in shown.machines.values() {
            let n = |k: usize| m[k].as_i64().unwrap() as i32;
            let [w, d, h] = sizes[&name("machines", n(4) as u64)];
            let size = if n(5) % 2 == 1 { [d, w, h] } else { [w, d, h] };
            put(Pos::new(n(1), n(2), n(3) as u32), size, 2, 1)
        }
    }
    for (k, (_, _, z, what)) in best {
        samples[4 * k + 2] = z as u8;
        samples[4 * k + 3] = what
    }
    samples
}
#[test]
fn summaries_say_what_the_blocks_do() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 2);
    let mut sim = open(&content, &land, Mode::Creative, 8);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    client.watch(&mut sim, "far", [0; 4], [0, 7]);
    // Enough built and dug in one corner, all of the rest as it was generated.
    let mut rng = Rng(5);
    let mut built = 0;
    for _ in 0..400 {
        let [x, y] = [0, 1].map(|_| rng.below(90) as i32 - 45);
        let z = rng.below(6) as u32;
        let id = rng.pick(&[MINER, CHEST, "base:blast_furnace"]);
        let edit = match rng.below(2) {
            0 => build(at(x, y, z), id, rng.below(4) as u8),
            _ => pipe(at(x, y, z), rng.pick(&[BELT, "base:fluid_pipe"]), 3),
        };
        built += sim.place(&[edit], &land).is_ok() as usize;
        if sim.gather(at(x, y, z / 2), Some(PICK), &land).is_ok() {
            (0..4).for_each(|_| drop(sim.step()))
        }
    }
    assert!(built > 100);
    let sizes = sizes(&pack);
    let last = i32::MAX / BLOCK;
    let mut tops = [0; 4];
    for key @ [l, x, y] in [
        [0, 0, 0],
        [0, -1, -1],
        [0, -1, 0],
        [1, 0, -1],
        [1, -1, 0],
        [2, 0, 0],
        [2, -1, -1],
        [2, 3, -4],
        [1, 20, 11],
        [2, -70, 31],
        [2, last / 8, -1 - last / 8],
        [0, last / 2, last / 2],
    ] {
        let n = 2 << l;
        client.have.clear();
        let blocks = span(x * n, y * n, n);
        client.fetch(&mut sim, &blocks);
        client.settle(&mut sim, &land);
        assert_eq!(client.have.len(), blocks.len());
        let want = summary(&client, &sizes, key);
        let got = client.tile(&mut sim, &land, key);
        for (i, (a, b)) in got.chunks(4).zip(want.chunks(4)).enumerate() {
            assert_eq!(a, b, "{key:?} at {} {}", i % 64, i / 64);
            tops[a[3].min(4) as usize % 4] += 1
        }
        let drop: Vec<Value> = blocks.iter().map(|b| json!([b.x, b.y])).collect();
        client.call(&mut sim, json!([{"op":"drop","list":drop}]))
    }
    println!("{tops:?}");
    // Changes wear the summaries they are in, each of them told of once.
    let keys: Vec<[i32; 3]> = client.tiles.keys().copied().collect();
    client.now += 5000.;
    client.settle(&mut sim, &land);
    let spot = (0..500).map(|i| at(i % 60, i / 60, 7));
    let spot = spot.map(|p| (p, sim.place(&[build(p, CHEST, 0)], &land)));
    let (p, _) = spot.into_iter().find(|s| s.1.is_ok()).unwrap();
    for _ in 0..20 {
        client.now += 100.;
        client.settle(&mut sim, &land);
    }
    for key @ [l, x, y] in keys {
        let on = p.x >> (6 + l) == x && p.y >> (6 + l) == y;
        assert_eq!(client.tiles[&key].2, on, "{key:?}");
    }
}
// Changes while a summary is being made.
#[test]
fn a_summary_that_is_old_when_it_comes() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 2);
    let mut sim = open(&content, &land, Mode::Sandbox, 8);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    client.watch(&mut sim, "far", [0; 4], [0, 7]);
    client.settle(&mut sim, &land);
    client.call(
        &mut sim,
        json!([{"op":"tiles","gen":1,"list":[[2,0,0,1],[2,5,5,2]]}]),
    );
    client.now += 1000.;
    assert!(matches!(
        client.view.next(&mut sim, &land, 1000.),
        Next::Worked
    ));
    let free = (0..99).find(|&x| sim.place(&[build(at(x, 1, 7), CHEST, 0)], &land).is_ok());
    assert!(free.is_some());
    client.now += 60.;
    client.settle(&mut sim, &land);
    client.now += 1000.;
    client.settle(&mut sim, &land);
    assert!(client.tiles[&[2, 0, 0]].2 && !client.tiles[&[2, 5, 5]].2);
    // An older generation is not waited for.
    client.call(&mut sim, json!([{"op":"tiles","gen":1,"list":[[2,1,0,3]]}]));
    assert!(matches!(
        client.view.next(&mut sim, &land, 2060.),
        Next::Worked
    ));
    client.watch(&mut sim, "far", [0; 4], [0, 7]);
    client.settle(&mut sim, &land);
    assert!(!client.tiles.contains_key(&[2, 1, 0]));
}

// A world somebody looks at goes on exactly as one nobody looks at.
#[test]
fn looking_changes_nothing() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut worlds = [0, 1].map(|_| open(&content, &land, Mode::Creative, 8));
    let mut client = Client::new(&mut worlds[0], &pack);
    client.watch(&mut worlds[0], "near", [-2, -2, 1, 1], [0, 7]);
    let mut rng = Rng(11);
    let (mut moved, mut spots) = (0, vec![]);
    for n in 0..1500 {
        let seed = rng.next();
        let both = worlds.each_mut().map(|sim| {
            let mut rng = Rng(seed);
            let p = at(rng.below(50) as i32 - 25, rng.below(50) as i32 - 25, 0);
            let row: Vec<Edit> = (1..5)
                .map(|i| pipe(at(p.x + i, p.y, 0), BELT, E | W))
                .collect();
            let ends = [0, 5].map(|i| build(at(p.x + i, p.y, 0), CHEST, 0));
            match rng.below(5) {
                0 => {
                    let done = sim.place(&[&row[..], &ends].concat(), &land);
                    sim.give("base:ore", 64).unwrap();
                    sim.put(p, "base:ore", 64).ok();
                    done.map(|_| p).map_err(|r| r.why)
                }
                1 => {
                    let tool = Some(WRENCH);
                    sim.place_with(&[clear(p)], tool, &land)
                        .map(|_| p)
                        .map_err(|r| r.why)
                }
                2 => sim
                    .gather(p, Some(PICK), &land)
                    .map(|_| p)
                    .map_err(|r| r.why),
                _ => Err("none"),
            }
        });
        assert_eq!(both[0], both[1]);
        if n % 7 == 0 {
            let b = rng.pick(&span(-3, -3, 6));
            client.fetch(&mut worlds[0], &[b]);
            let key = [rng.below(3) as i32, 0, -1];
            client.tile(&mut worlds[0], &land, key);
            client.call(
                &mut worlds[0],
                json!([{"op":"detail","which":{"at":{"x":b.x,"y":b.y,"z":0}}}]),
            );
        }
        spots.extend(both[0].ok());
        let rounds = worlds.each_mut().map(|sim| sim.step());
        assert_eq!(rounds[0], rounds[1]);
        moved += rounds[0].iter().map(|r| r.1.moves.len()).sum::<usize>();
        client.view.stepped(&worlds[0], &rounds[0]);
        client.now += 13.;
        client.settle(&mut worlds[0], &land);
        assert_eq!(worlds[0].dirty(), worlds[1].dirty());
        assert_eq!(worlds[0].status(), worlds[1].status());
        assert_eq!(worlds[0].tick(), worlds[1].tick());
        if n % 50 == 0 {
            assert_eq!(worlds[0].records(), worlds[1].records());
            assert_eq!(worlds.each_mut().map(|sim| sim.collect().len()).len(), 2);
        }
    }
    assert!(moved > 100 && spots.len() > 100, "{moved} {}", spots.len());
    assert!(client.heard.len() > 100);
    let digest = |sim: &Sim| digest_of(&sim.records());
    assert_eq!(digest(&worlds[0]), digest(&worlds[1]));
}

// What passes by pipe, in numbers a player could check.
#[test]
fn what_moves() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Creative, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    client.watch(&mut sim, "near", [-1, 0, 0, 0], [60, 63]);
    client.settle(&mut sim, &land);
    // An empty table to start with, and no other after it.
    assert_eq!(client.flows, Some(Map::new()));
    assert_eq!(client.said("flows").len(), 1);
    let z = 62;
    let mut edits: Vec<Edit> = (-40..40).map(|x| pipe(at(x, 5, z), BELT, E | W)).collect();
    edits.push(build(at(-41, 5, z), CHEST, 0));
    edits.push(build(at(40, 5, z), CHEST, 0));
    sim.place(&edits, &land).unwrap();
    sim.give("base:ore", 4096).unwrap();
    let mut tables = vec![];
    for n in 0..900 {
        if n % 300 < 200 {
            sim.put(at(-41, 5, z), "base:ore", 99).unwrap();
            sim.take(at(40, 5, z), "base:ore", 99).unwrap();
        }
        let rounds = sim.step();
        client.view.stepped(&sim, &rounds);
        client.now += 50.;
        client.settle(&mut sim, &land);
        tables.push(client.flows.clone().unwrap())
    }
    // In from the west, out to the east, and only what is in sight.
    let full = &tables[150];
    assert_eq!(full.len(), 64);
    assert_eq!(full.keys().next(), Some(&at(-32, 5, z)));
    // A chest hands out half of what the pipe could take.
    assert!(
        full.values().all(|&c| c == 4 | 1 << 6 | 1 << 12),
        "{full:?}"
    );
    let times: Vec<f64> = client.said("flows").iter().map(|f| f.0).collect();
    assert!(times.windows(2).skip(1).all(|w| w[1] - w[0] >= 1000.));
    // When the world comes to rest everything stands still, without waiting for a tick.
    while sim.pending().is_some() {
        let rounds = sim.step();
        client.view.stepped(&sim, &rounds);
    }
    client.settle(&mut sim, &land);
    assert_eq!(client.flows, Some(Map::new()));
    // Other layers are not told of, and from far away none is.
    sim.put(at(-41, 5, z), "base:ore", 200).unwrap();
    for (lod, z) in [("near", [0, 61]), ("far", [0, 63])] {
        client.watch(&mut sim, lod, [-1, 0, 0, 0], z);
        for _ in 0..60 {
            let rounds = sim.step();
            client.view.stepped(&sim, &rounds);
            client.settle(&mut sim, &land);
            assert_eq!(client.flows, Some(Map::new()));
        }
    }
}

// Who is told what, and how often.
#[test]
fn the_rest_of_it_comes_by_the_clock() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Creative, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    assert_eq!(client.heard.len(), 1);
    let names: Vec<&str> = vec![
        "layers",
        "machines",
        "hatches",
        "resources",
        "spots",
        "floors",
    ];
    assert!(names.iter().all(|n| !client.hello[n].is_null()));
    // Nothing is said before anybody asks.
    assert_eq!(client.settle(&mut sim, &land), 0);
    client.watch(&mut sim, "near", [-1, -1, 0, 0], [0, 63]);
    client.fetch(&mut sim, &span(-1, -1, 2));
    client.settle(&mut sim, &land);
    assert_eq!(client.said("player").len(), 1);
    assert_eq!(client.said("run")[0].1["all"], true);
    let z = 60;
    let furnace = at(-1, -1, z);
    sim.place(&[build(furnace, "base:furnace", 0)], &land)
        .unwrap();
    sim.give("base:ore", 64).unwrap();
    sim.give("base:log", 64).unwrap();
    sim.put(furnace, "base:ore", 4).unwrap();
    sim.put(furnace, "base:log", 4).unwrap();
    let id = id_at(&sim, furnace).0.to_string();
    let detail = json!([{"op":"detail","which":{"id":id}}]);
    client.call(&mut sim, detail);
    let mut works = vec![];
    for _ in 0..420 {
        sim.step();
        client.now += 50.;
        client.settle(&mut sim, &land);
        let job = sim.inspect(furnace)["job"].clone();
        works.push(job["remaining"] != 0)
    }
    assert!(
        works.contains(&true) && works.contains(&false),
        "{:?}",
        sim.inspect(furnace)
    );
    assert!(!client.running.contains(&id));
    let runs = client.said("run");
    assert!(runs.iter().any(|r| r.1["on"] == json!([id])));
    // Built, and that was all that looked different.
    assert_eq!(client.said("patch").len(), 1);
    let told = client.said("detail");
    assert!(told.len() > 3);
    assert_eq!(told[0].1["which"], json!({"id":id}));
    assert_eq!(told.last().unwrap().1["value"], sim.inspect(furnace));
    for name in ["run", "detail", "player"] {
        let times: Vec<f64> = client.said(name).iter().map(|m| m.0).collect();
        assert!(times.windows(2).all(|w| w[1] - w[0] >= 200.), "{name}");
    }
    // Named again for three seconds and then no more.
    let checks = client.said("check");
    assert!((2..=3).contains(&checks.len()), "{}", checks.len());
    let patch = &client.said("patch")[0].1;
    assert_eq!(checks[0].1["list"][0][3], patch["to"]);
    // A burst of changes comes as at most twenty patches a second.
    let from = client.now;
    for n in 0..200 {
        client.now += 5.;
        sim.stop(furnace, n % 2 == 0).unwrap();
        client.settle(&mut sim, &land);
    }
    let patches = client.said("patch");
    let patches = patches.iter().filter(|p| p.0 > from).count();
    assert!((18..=21).contains(&patches), "{patches}");
    // Gathering: begun, every ten ticks, and how it ended.
    client.now += 1000.;
    client.settle(&mut sim, &land);
    client.heard.clear();
    let spots: Vec<(Pos, u64)> = client
        .have
        .values()
        .flat_map(|h| h.shown.spots.keys().copied())
        .collect();
    let tree = spots
        .iter()
        .find(|s| client.hello["spots"][s.1 as usize] == "base:tree");
    sim.gather(tree.unwrap().0, Some(WRENCH), &land).unwrap();
    while sim.player()["gathering"].is_object() {
        client.settle(&mut sim, &land);
        sim.step();
        client.now += 50.;
    }
    client.settle(&mut sim, &land);
    let told = client.said("gather");
    assert_eq!(told[0].1["value"]["spot"], "base:tree");
    assert_eq!(told.last().unwrap().1["value"], Value::Null);
    assert_eq!(told.last().unwrap().1["harvest"], sim.player()["harvest"]);
    client.call(&mut sim, json!([{"op":"close"}]));
    client.now += 5000.;
    assert_eq!(client.settle(&mut sim, &land), 0);
    sim.stop(furnace, false).unwrap();
    assert_eq!(client.settle(&mut sim, &land), 0);
}

// Floors do not change yet, and commands nobody understands do nothing.
// At rest or while it is paused no tick goes by, however long one waits, and what is done to
// the world meanwhile has to be told all the same: by the clock on the wall.
#[test]
fn a_world_at_rest_is_told_of_too() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Creative, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    client.watch(&mut sim, "near", [-1, -1, 0, 0], [0, 63]);
    client.fetch(&mut sim, &span(-1, -1, 2));
    client.req += 1;
    let list = [[0, -1, -1, client.req as i32]];
    client.call(&mut sim, json!([{"op":"tiles","gen":1,"list":list}]));
    client.settle(&mut sim, &land);
    while sim.pending().is_some() {
        sim.step();
    }
    let tick = sim.tick();
    client.now += 5000.;
    client.settle(&mut sim, &land);
    client.heard.clear();
    let start = client.now;
    sim.give("base:ore", 1).unwrap();
    for x in [-9, -8] {
        sim.place(&[build(at(x, -9, 60), CHEST, 0)], &land).unwrap();
        while client.now < start + 4000. {
            client.now += 50.;
            client.settle(&mut sim, &land);
            if x == -9 {
                break;
            }
        }
    }
    assert_eq!(sim.tick(), tick);
    let times =
        |name: &str| -> Vec<f64> { client.said(name).iter().map(|m| m.0 - start).collect() };
    assert_eq!(times("patch"), [50., 100.]);
    assert!(times("check").len() >= 3);
    assert_eq!(times("worn").len(), 1);
    assert!(times("player").iter().all(|&t| t <= 200.) && !times("player").is_empty());
}

#[test]
fn what_is_refused() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Sandbox, 8);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    client.watch(&mut sim, "near", [0; 4], [0, 7]);
    client.settle(&mut sim, &land);
    for bad in [
        json!({"op":"fetch"}),
        json!([{"op":"look"}]),
        json!([{"op":"fetch","gen":1,"list":[[0, 0, 5]]},{"op":"detail","which":5}]),
        json!([{"op":"fetch","gen":1,"list":[[0, 0, 5]]},{"op":"fetch","gen":1,"list":[[0, 0]]}]),
    ] {
        let bytes = bad.to_string();
        assert_eq!(client.view.call(&mut sim, bytes.as_bytes()), Err("format"));
        assert_eq!(client.settle(&mut sim, &land), 0, "{bad}");
    }
    // Blocks there are none of, summaries of no level, and an old generation.
    client.watch(&mut sim, "near", [0; 4], [0, 7]);
    client.settle(&mut sim, &land);
    let far = i32::MAX / BLOCK + 1;
    let none = json!([
        {"op":"fetch","gen":2,"list":[[far, 0, 5], [0, -far - 1, 6]]},
        {"op":"tiles","gen":2,"list":[[3, 0, 0, 7], [-1, 0, 0, 8]]},
        {"op":"fetch","gen":1,"list":[[0, 0, 9]]}
    ]);
    client.call(&mut sim, none);
    assert_eq!(client.settle(&mut sim, &land), 0);
}
// Ground that is not there yet, for a while.
struct Fog<'a>(&'a Grown, std::cell::Cell<bool>);
impl Terrain for Fog<'_> {
    fn at(&self, p: Pos) -> Ground {
        match self.1.get() && p.x >= 32 {
            true => Ground::Unloaded,
            false => self.0.at(p),
        }
    }
    fn found(&self, p: Pos) -> Option<Found> {
        self.0.found(p).filter(|_| !self.1.get() || p.x < 32)
    }
}
#[test]
fn ground_that_is_not_loaded() {
    let (content, pack) = (easy(), easy_pack());
    let grown = generated(&content, 1);
    let land = Fog(&grown, true.into());
    let mut sim = open(&content, &grown, Mode::Sandbox, 8);
    let mut client = Client::new(&mut sim, &pack);
    client.watch(&mut sim, "near", [0; 4], [0, 7]);
    let blocks = [-1, 0, 1].map(|x| Block { x, y: 0 });
    client.fetch(&mut sim, &blocks);
    client.settle(&mut sim, &land);
    // The one beside the fog needs to know what hides its edge.
    assert_eq!(client.have.keys().collect::<Vec<_>>(), [&blocks[0]]);
    let waits: Vec<&Value> = client.said("wait").iter().map(|w| &w.1["list"]).collect();
    assert_eq!(waits, [&json!([[0, 0, 2]]), &json!([[1, 0, 3]])]);
    land.1.set(false);
    client.fetch(&mut sim, &blocks);
    client.settle(&mut sim, &land);
    // Cell by cell comes to the same as a whole plot at a time.
    let slow: Vec<Shown> = client.have.values().map(|h| h.shown.clone()).collect();
    client.fetch(&mut sim, &blocks);
    client.settle(&mut sim, &grown);
    let fast: Vec<Shown> = client.have.values().map(|h| h.shown.clone()).collect();
    assert_eq!(slow.len(), 3);
    assert!(slow == fast);
    let of =
        |client: &mut Client, sim: &mut Sim, land: &dyn Terrain| client.tile(sim, land, [1, 0, -1]);
    let slow = of(&mut client, &mut sim, &land);
    assert!(slow == of(&mut client, &mut sim, &grown));
}

// So much at once that the client is better off asking again.
#[test]
fn too_much_to_tell() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Sandbox, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.watch(&mut sim, "near", [0; 4], [0, 63]);
    client.fetch(&mut sim, &span(0, 0, 3));
    client.settle(&mut sim, &land);
    let edits = (0..64 * 64).map(|i| pipe(at(i % 64, i / 64, 40), BELT, 63));
    sim.place(&edits.collect::<Vec<_>>(), &land).unwrap();
    client.now += 60.;
    client.settle(&mut sim, &land);
    assert!(client.said("patch").is_empty());
    let stale = client.have.iter().filter(|(_, h)| h.stale).map(|(b, _)| *b);
    let stale: Vec<Block> = stale.collect();
    assert_eq!(stale, span(0, 0, 2));
    client.fetch(&mut sim, &stale);
    client.settle(&mut sim, &land);
    client.compare(&mut sim, &land);
    // Nobody took notes of this many changes.
    for z in 41..60 {
        let edits = (0..6000).map(|i| pipe(at(i % 100, i / 100, z), BELT, 63));
        sim.place(&edits.collect::<Vec<_>>(), &land).unwrap();
    }
    client.now += 60.;
    client.settle(&mut sim, &land);
    assert!(client.have.values().all(|h| h.stale));
}
// A version that got lost is found out about by the next check.
#[test]
fn what_got_lost() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Sandbox, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.watch(&mut sim, "near", [0; 4], [0, 63]);
    client.fetch(&mut sim, &span(0, 0, 2));
    client.settle(&mut sim, &land);
    client.now += 1100.;
    sim.place(&[pipe(at(1, 1, 40), BELT, 0)], &land).unwrap();
    let lost = client.view.next(&mut sim, &land, client.now);
    assert!(matches!(lost, Next::Packet(_)));
    client.settle(&mut sim, &land);
    client.now += 1100.;
    client.settle(&mut sim, &land);
    let stale = client.have.iter().filter(|(_, h)| h.stale);
    assert_eq!(stale.map(|(b, _)| *b).collect::<Vec<_>>(), span(0, 0, 1));
    // A patch that does not follow on what a block has is as good as lost.
    sim.place(&[pipe(at(33, 1, 40), BELT, 0)], &land).unwrap();
    client.have.get_mut(&Block { x: 1, y: 0 }).unwrap().rev -= 1;
    client.now += 60.;
    client.settle(&mut sim, &land);
    assert!(client.have[&Block { x: 1, y: 0 }].stale);
}
// Every block a machine stands on has it, so every one is told when it looks different, also
// where none of its cells changed hands.
#[test]
fn a_machine_on_four_blocks() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Sandbox, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    client.watch(&mut sim, "near", [-1, -1, 0, 0], [0, 63]);
    client.fetch(&mut sim, &span(-1, -1, 2));
    client.settle(&mut sim, &land);
    let corner = at(-1, -1, 40);
    let check = |client: &mut Client, sim: &mut Sim, patches: usize| {
        client.now += 60.;
        client.settle(sim, &land);
        let said = client.said("patch");
        assert_eq!(said.len(), patches);
        let blocks = said.last().unwrap().1["blocks"].as_array().unwrap().len();
        assert_eq!(blocks, 4);
        client.compare(sim, &land);
    };
    sim.place(&[build(corner, "base:kiln", 0)], &land).unwrap();
    check(&mut client, &mut sim, 1);
    sim.stop(corner, true).unwrap();
    check(&mut client, &mut sim, 2);
    let socket = at(-1, 0, 40);
    sim.hatch(socket, 2, Some("base:item_in")).unwrap();
    check(&mut client, &mut sim, 3);
    sim.undo(&land).unwrap();
    check(&mut client, &mut sim, 4);
    assert_eq!(client.gaps, 0);
}
// Whoever jumps away does not wait for what was on the way there.
#[test]
fn what_is_not_wanted_any_more() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Sandbox, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    client.watch(&mut sim, "near", [0; 4], [0, 63]);
    client.settle(&mut sim, &land);
    client.fetch(&mut sim, &span(0, 0, 4));
    client.call(
        &mut sim,
        json!([{"op":"tiles","gen":1,"list":[[2,0,0,900]]}]),
    );
    client.watch(&mut sim, "near", [90, 90, 91, 91], [0, 63]);
    client.fetch(&mut sim, &span(90, 90, 2));
    let before = client.bytes;
    client.settle(&mut sim, &land);
    assert_eq!(client.have.keys().copied().collect::<Vec<_>>(), {
        let mut all = span(90, 90, 2);
        all.sort();
        all
    });
    // Four blocks and the little there is besides, no seventeen answers more.
    assert!(client.bytes - before < 40_000, "{}", client.bytes - before);
    // A question of the old generation that comes late is not answered either.
    client.call(&mut sim, json!([{"op":"fetch","gen":1,"list":[[0,0,901]]}]));
    assert_eq!(client.settle(&mut sim, &land), 0);
}

// The generated ground that is kept has an end, and nobody can tell.
#[test]
fn land_is_kept_for_a_while() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Sandbox, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.watch(&mut sim, "near", [0; 4], [0, 63]);
    let first = span(-2, -2, 3);
    client.fetch(&mut sim, &first);
    client.settle(&mut sim, &land);
    let before: Vec<Shown> = client.have.values().map(|h| h.shown.clone()).collect();
    for n in 0..2 * KEPT as i32 {
        land.at(at(n * BLOCK, 900, 0));
        assert!(land.kept() <= KEPT);
    }
    assert_eq!(land.kept(), KEPT);
    // Whatever was asked for last stays.
    let [old, new] = [0, KEPT as i32 * 2 - 1].map(|n| at(n * BLOCK, 900, 0));
    let count = || {
        let t = Instant::now();
        (0..50).for_each(|_| assert!(land.at(new) != Ground::Unloaded));
        t.elapsed()
    };
    count();
    assert_eq!(land.at(old), generated(&content, 1).at(old));
    client.have.clear();
    client.fetch(&mut sim, &first);
    client.settle(&mut sim, &land);
    let after: Vec<Shown> = client.have.values().map(|h| h.shown.clone()).collect();
    assert!(before == after);
}

fn timed(n: u32, mut f: impl FnMut(u32)) -> [Duration; 2] {
    let (start, mut worst) = (Instant::now(), Duration::ZERO);
    for k in 0..n {
        let t = Instant::now();
        f(k);
        worst = worst.max(t.elapsed())
    }
    [start.elapsed() / n, worst]
}
// What it all takes. Run it by name, in release:
//   node scripts/core.js test -p sim-core --release --test open_view -- --ignored --nocapture
#[test]
#[ignore]
fn what_it_takes() {
    let (content, pack) = (easy(), easy_pack());
    let land = generated(&content, 1);
    let mut sim = open(&content, &land, Mode::Sandbox, 64);
    let mut client = Client::new(&mut sim, &pack);
    client.settle(&mut sim, &land);
    client.watch(&mut sim, "near", [-5, -5, 5, 5], [0, 63]);
    client.settle(&mut sim, &land);
    // Plain ground has no rock in sight, mountains a lot of it.
    let rocks = |b: Block| {
        let cells = (0..BLOCK * BLOCK).map(|i| cell(b, i, BLOCK, 0).map(|v| v as i32));
        cells
            .filter(|c| land.roof(at(c[0], c[1], 0), 1) != 0)
            .count()
    };
    let all = span(-30, 10, 60);
    let pick = |keep: &dyn Fn(usize) -> bool| -> Vec<Block> {
        let fits = all.iter().copied().filter(|&b| keep(rocks(b)));
        fits.take(100).collect()
    };
    for (name, blocks) in [
        ("plain", pick(&|n| n < 60)),
        ("mountains", pick(&|n| n > 500)),
    ] {
        for way in ["new", "again"] {
            let fresh = generated(&content, 1);
            let mut before = client.bytes;
            let mut run = |land: &Grown| {
                timed(blocks.len() as u32, |k| {
                    client.fetch(&mut sim, &[blocks[k as usize]]);
                    client.settle(&mut sim, land);
                })
            };
            let mut times = run(&fresh);
            if way == "again" {
                times = run(&fresh);
                before += (client.bytes - before) / 2
            }
            let bytes = (client.bytes - before) / blocks.len();
            println!(
                "{name} {way}: {times:?}, {bytes} B, {} blocks",
                blocks.len()
            );
        }
    }
    for l in 0..3 {
        let fresh = generated(&content, 1);
        let mut steps = [Duration::ZERO; 2];
        let mut n = 0;
        let times = timed(10, |k| {
            client.req += 1;
            let list = [[l, 40 + k as i32, 7, client.req as i32]];
            client.call(&mut sim, json!([{"op":"tiles","gen":1,"list":list}]));
            loop {
                let t = Instant::now();
                let next = client.view.next(&mut sim, &fresh, client.now);
                let t = t.elapsed();
                steps = [steps[0] + t, steps[1].max(t)];
                n += 1;
                if !matches!(next, Next::Worked) {
                    break;
                }
            }
        });
        println!(
            "level {l}: {times:?} in steps of {:?}, {:?} at worst",
            steps[0] / n,
            steps[1]
        );
    }
    // Ten thousand machines, each with a pipe to the next, high up over everything.
    let mut far = open(&content, &land, Mode::Sandbox, 64);
    for (sim, side) in [(&mut sim, 100), (&mut far, 10)] {
        for j in 0..side {
            let row = (0..side).flat_map(|i| {
                let p = at(3 * i - 150, 3 * j - 150, 40);
                [
                    build(p, CHEST, 0),
                    pipe(at(p.x + 1, p.y, 40), BELT, E | W),
                    pipe(at(p.x + 2, p.y, 40), BELT, E | W),
                ]
            });
            sim.place(&row.collect::<Vec<_>>(), &land).unwrap();
        }
        let mut client = Client::new(sim, &pack);
        client.settle(sim, &land);
        client.watch(sim, "near", [-5, -5, 5, 5], [0, 63]);
        client.settle(sim, &land);
        let blocks = span(-4, -4, 3);
        let before = client.bytes;
        let times = timed(90, |k| {
            client.fetch(sim, &[blocks[k as usize % 9]]);
            client.settle(sim, &land);
        });
        let bytes = (client.bytes - before) / 90;
        println!("{} machines: {times:?}, {bytes} B a block", side * side);
        (0..100).for_each(|_| drop(sim.step()));
        let times = timed(1000, |_| {
            client.now += 0.01;
            let rounds = sim.step();
            client.view.stepped(sim, &rounds);
            client.settle(sim, &land);
        });
        println!("  a tick at rest: {times:?}");
        client.watch(sim, "near", [-5, -5, -4, -4], [0, 63]);
        let times = timed(200, |k| {
            client.now += 50.;
            let p = at(-149 + 3 * (k as i32 / 2 % 9), -150, 41);
            match k % 2 {
                0 => drop(sim.place(&[pipe(p, BELT, 0)], &land).unwrap()),
                _ => drop(sim.undo(&land).unwrap()),
            }
            client.settle(sim, &land);
        });
        println!("  a change and its patch: {times:?}");
    }
}
