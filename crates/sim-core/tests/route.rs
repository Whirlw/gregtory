// The whole stock-world route on the real start map: from an empty stock through the
// bronze age to the first circuit, driven through the same calls the client makes.
// Every call and every tick checks the stock against a ledger kept here from the
// pack's own numbers, so what goes in and out of the stock adds up item by item.
// What each thing costs is read from the pack: `need` works back from an item to the
// spots, furnaces and hand crafts that make it.
use serde_json::{json, Value};
use sim_core::factory::{live::Live, Registry, Scenario};
use std::collections::BTreeMap as Map;

const E: u8 = 1;
const S: u8 = 2;
const W: u8 = 4;
const N: u8 = 8;
fn at(x: u32, y: u32) -> u32 {
    x + 64 * y
}
const TREE: u32 = 1753;
const ROCK: u32 = 1763;
const COPPER: u32 = 2150;
const TIN: u32 = 2337;
const IRON: u32 = 2408;
const GRAVEL: u32 = 2332;
const CLAY: u32 = 2264;
const PICK: Option<&str> = Some("base:pickaxe");
// Where a raw material is gathered and with what.
fn raw(id: &str) -> Option<(u32, Option<&'static str>)> {
    Some(match id {
        "base:flint" => (GRAVEL, None),
        "base:clay" => (CLAY, None),
        "base:stone" => (ROCK, PICK),
        "base:ore" => (COPPER, PICK),
        "base:tin_ore" => (TIN, PICK),
        "base:iron_ore" => (IRON, PICK),
        _ => return None,
    })
}
// What the stone furnace makes and from what.
const SMELT: [(&str, &str); 4] = [
    ("base:copper_ingot", "base:ore"),
    ("base:tin_ingot", "base:tin_ore"),
    ("base:bronze_ingot", "base:bronze_dust"),
    ("base:fired_brick", "base:clay"),
];

struct Game {
    f: Live,
    pack: Value,
    kinds: Vec<String>,
    base: u32,
    want: Map<String, i64>,
    // Uses left on the oldest tool of each kind that crafting has worn.
    worn: Map<String, u64>,
    last: Option<Value>,
    // Set once the first axe is made: from then on a broken axe is replaced.
    tooled: bool,
    furnace: Option<u32>,
    boiler: Option<u32>,
    steam: Option<u32>,
}
impl Game {
    fn new() -> Self {
        let pack: Value =
            serde_json::from_str(include_str!("../../../public/mods/base.json")).unwrap();
        // The packs the game loads (public/pack.json).
        let demo = serde_json::from_str(include_str!("../../../public/mods/demo.json")).unwrap();
        let reg =
            Registry::load(vec![serde_json::from_value(pack.clone()).unwrap(), demo]).unwrap();
        let kinds = reg.machines.keys().cloned().collect();
        let world: Scenario =
            serde_json::from_str(include_str!("../../../public/start.json")).unwrap();
        Game {
            f: Live::new(reg, world, None).unwrap(),
            pack,
            kinds,
            base: 0,
            want: Map::new(),
            worn: Map::new(),
            last: None,
            tooled: false,
            furnace: None,
            boiler: None,
            steam: None,
        }
    }
    fn find(&self, list: &str, id: &str) -> Value {
        self.pack[list]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["id"] == id)
            .unwrap_or_else(|| panic!("{id}"))
            .clone()
    }
    fn add(&mut self, amounts: &Value, times: i64) {
        for (id, n) in amounts.as_object().unwrap() {
            *self.want.entry(id.clone()).or_default() += times * n.as_i64().unwrap()
        }
    }
    fn check(&self) {
        let got = self.f.status(None)["stock"].clone();
        let want: Map<_, _> = self.want.iter().filter(|(_, &n)| n != 0).collect();
        assert_eq!(
            got,
            json!(want),
            "stock off the ledger at tick {}",
            self.f.status(None)["tick"]
        );
    }
    fn held(&self, id: &str) -> i64 {
        self.want.get(id).copied().unwrap_or(0)
    }
    // Uses left on all the tools of a kind, as the core counts them.
    fn uses(&self, tool: &str) -> u64 {
        self.f.status(None)["tools"][tool]
            .as_array()
            .map_or(0, |l| l.iter().map(|n| n.as_u64().unwrap()).sum())
    }
    fn queued(&self) -> (Option<String>, u64) {
        let q = self.f.status(None)["queue"].clone();
        let q = q.as_array().unwrap();
        (
            q.first().map(|o| o["craft"].as_str().unwrap().to_owned()),
            q.iter().map(|o| o["count"].as_u64().unwrap()).sum(),
        )
    }
    // Run ticks: hand crafts finishing and gatherings ending are booked as they happen.
    // Every item a craft finishes takes one use off each of its tools; a tool at zero
    // leaves the stock.
    fn run(&mut self, n: u32) {
        for _ in 0..n {
            let (front, before) = self.queued();
            self.f.step();
            let (_, after) = self.queued();
            if after < before {
                let c = self.find("crafts", &front.unwrap());
                self.add(&c["outputs"], (before - after) as i64);
                for t in c["tools"].as_array().into_iter().flatten() {
                    let t = t.as_str().unwrap();
                    let full = self.find("resources", t)["tool"]["uses"].as_u64().unwrap();
                    for _ in after..before {
                        let left = self.worn.entry(t.to_owned()).or_insert(full);
                        *left -= 1;
                        if *left == 0 {
                            self.worn.remove(t);
                            *self.want.get_mut(t).unwrap() -= 1
                        }
                    }
                }
            }
            if let Some(h) = self.f.harvest() {
                assert!(h["error"].is_null(), "{h}");
                let spot = self.find("spots", h["spot"].as_str().unwrap());
                self.add(&spot["yields"], 1);
                if let Some(t) = h["broke"].as_str() {
                    *self.want.get_mut(t).unwrap() -= 1
                }
                self.last = Some(h)
            }
            self.check()
        }
    }
    fn done(&self) -> Value {
        self.f.status(None)["quests"].clone()
    }
    fn has(&self, quest: &str) -> bool {
        self.done().as_array().unwrap().iter().any(|q| q == quest)
    }
    fn gather(&mut self, cell: u32, tool: Option<&str>, n: u32) {
        for _ in 0..n {
            if let Some(t) = tool {
                self.need(t, 1)
            }
            self.f.gather(cell as usize, tool).unwrap();
            self.last = None;
            while self.last.is_none() {
                self.run(1)
            }
        }
    }
    fn logs(&mut self, n: i64) {
        while self.held("base:log") < n {
            if self.tooled && self.held("base:axe") == 0 {
                if self.held("base:log") == 0 {
                    self.gather(TREE, None, 1)
                }
                self.make("base:craft_axe", 1);
                continue;
            }
            let axe = (self.held("base:axe") > 0).then_some("base:axe");
            self.gather(TREE, axe, 1)
        }
    }
    // Get the stock up to n of something, by whatever makes it: a spot, the stone
    // furnace, the steam furnace for iron, or a hand craft with everything it takes.
    fn need(&mut self, id: &str, n: i64) {
        let short = n - self.held(id);
        if short <= 0 {
            return;
        }
        if id == "base:log" {
            return self.logs(n);
        }
        if let Some((cell, tool)) = raw(id) {
            return self.gather(cell, tool, short as u32);
        }
        if let Some(&(_, ore)) = SMELT.iter().find(|s| s.0 == id) {
            self.need(ore, short);
            let furnace = self.furnace.expect("no furnace yet");
            return self.smelt(furnace, ore, id, short as u32);
        }
        if id == "base:iron_ingot" {
            return self.iron(short as u32);
        }
        let c = self.pack["crafts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| !c["outputs"][id].is_null())
            .unwrap_or_else(|| panic!("nothing makes {id}"))
            .clone();
        let per = c["outputs"][id].as_i64().unwrap();
        self.make(c["id"].as_str().unwrap(), ((short + per - 1) / per) as u32)
    }
    // Queue a hand craft and wait for the whole queue. Its materials are made first,
    // and a tool about to wear out gets a spare.
    fn make(&mut self, craft: &str, n: u32) {
        let c = self.find("crafts", craft);
        loop {
            let mut ready = true;
            for t in c["tools"].as_array().into_iter().flatten() {
                let t = t.as_str().unwrap();
                if self.uses(t) < n as u64 {
                    self.need(t, self.held(t) + 1);
                    ready = false
                }
            }
            for (id, k) in c["inputs"].as_object().unwrap() {
                let all = k.as_i64().unwrap() * n as i64;
                if self.held(id) < all {
                    self.need(id, all);
                    ready = false
                }
            }
            if ready {
                break;
            }
        }
        self.f.order(craft, n).unwrap();
        self.add(&c["inputs"], -(n as i64));
        self.check();
        let mut ticks = 0;
        while self.queued().1 > 0 {
            self.run(1);
            ticks += 1;
            assert!(
                ticks < 20000,
                "{craft} waits: {}",
                self.f.status(None)["wait"]
            );
        }
    }
    // Order one of a craft with its parts missing and let the queue plan them. The
    // ledger is read back from the stock afterwards; the caller checks what matters.
    fn auto(&mut self, craft: &str) -> usize {
        self.f.order(craft, 1).unwrap();
        let orders = self.f.status(None)["queue"].as_array().unwrap().len();
        let mut ticks = 0;
        while self.queued().1 > 0 {
            self.f.step();
            ticks += 1;
            assert!(
                ticks < 20000,
                "{craft} waits: {}",
                self.f.status(None)["wait"]
            );
        }
        let v = self.f.status(None);
        self.want = serde_json::from_value(v["stock"].clone()).unwrap();
        let tools: Map<String, Vec<u64>> = serde_json::from_value(v["tools"].clone()).unwrap();
        self.worn = tools.into_iter().map(|(t, l)| (t, l[0])).collect();
        orders
    }
    fn build(&mut self, edits: &[(u32, &str, u8)]) {
        let list: Vec<Value> = edits
            .iter()
            .map(|&(cell, id, links)| {
                let k = 1 + self.kinds.iter().position(|s| s == id).unwrap();
                json!([cell, k, links])
            })
            .collect();
        let cmd =
            serde_json::from_value(json!({"op":"edit","base":self.base,"edits":list})).unwrap();
        self.f.edit_with(cmd, None).unwrap();
        self.base += 1;
        for &(_, id, _) in edits {
            let cost = self.find("machines", id)["cost"].clone();
            self.add(&cost, -1)
        }
        self.check()
    }
    // Make everything a batch of edits costs, then build it.
    fn place(&mut self, edits: &[(u32, &str, u8)]) {
        let mut cost: Map<String, i64> = Map::new();
        for &(_, id, _) in edits {
            for (r, n) in self.find("machines", id)["cost"].as_object().unwrap() {
                *cost.entry(r.clone()).or_default() += n.as_i64().unwrap()
            }
        }
        loop {
            let mut ready = true;
            for (r, &n) in &cost {
                if self.held(r) < n {
                    self.need(r, n);
                    ready = false
                }
            }
            if ready {
                break;
            }
        }
        self.build(edits)
    }
    fn refused(&mut self, cell: u32, id: &str) -> String {
        let k = 1 + self.kinds.iter().position(|s| s == id).unwrap();
        let cmd =
            serde_json::from_value(json!({"op":"edit","base":self.base,"edits":[[cell,k,0]]}))
                .unwrap();
        self.f.edit_with(cmd, None).unwrap_err()
    }
    fn carry(&mut self, cell: u32, id: &str, n: u32, take: bool) -> i64 {
        let v = self.f.carry(cell as usize, id, n, take).unwrap();
        let moved = v["moved"].as_i64().unwrap();
        *self.want.entry(id.to_owned()).or_default() += if take { moved } else { -moved };
        self.check();
        moved
    }
    fn slot(&self, cell: u32, id: &str) -> u64 {
        self.f.status(Some(cell as usize))["slots"][id]["stock"]
            .as_u64()
            .unwrap_or(0)
    }
    // Smelt in the stone furnace, up to a slot at a time, and take what comes out.
    fn smelt(&mut self, furnace: u32, ore: &str, ingot: &str, mut n: u32) {
        while n > 0 {
            let k = n.min(16);
            self.logs(k as i64);
            assert_eq!(self.carry(furnace, ore, k, false), k as i64);
            assert_eq!(self.carry(furnace, "base:log", k, false), k as i64);
            while self.slot(furnace, ingot) < k as u64 {
                self.run(20)
            }
            assert_eq!(self.carry(furnace, ingot, k, true), k as i64);
            n -= k
        }
    }
    // Keep the boiler burning.
    fn feed(&mut self) {
        let boiler = self.boiler.expect("no boiler yet");
        if self.slot(boiler, "base:log") < 2 {
            self.logs(8);
            self.carry(boiler, "base:log", 8, false);
        }
    }
    // Iron only melts in the steam furnace. Nothing downstream takes iron ingots, so
    // they wait in it.
    fn iron(&mut self, mut n: u32) {
        let furnace = self.steam.expect("iron needs the steam furnace");
        while n > 0 {
            let k = n.min(16);
            self.need("base:iron_ore", k as i64);
            assert_eq!(self.carry(furnace, "base:iron_ore", k, false), k as i64);
            let mut ticks = 0;
            while self.slot(furnace, "base:iron_ingot") < k as u64 {
                self.feed();
                self.run(20);
                ticks += 20;
                assert!(ticks < 20000, "no iron");
            }
            assert_eq!(self.carry(furnace, "base:iron_ingot", k, true), k as i64);
            n -= k
        }
    }
}

#[test]
fn from_an_empty_stock_to_the_first_circuit() {
    let mut g = Game::new();
    g.check();
    assert_eq!(g.done(), json!([]));
    // Primitive age: logs by hand, a bench, flint tools.
    g.gather(TREE, None, 4);
    g.run(1);
    assert!(g.has("base:q01_wood"));
    g.place(&[(at(10, 10), "base:bench", 0)]);
    g.run(1);
    assert!(g.has("base:q02_bench"));
    g.need("base:pickaxe", 1);
    g.need("base:axe", 1);
    g.tooled = true;
    g.run(1);
    assert!(g.has("base:q03_tools"));
    g.need("base:stone", 8);
    g.need("base:ore", 3);
    g.need("base:tin_ore", 1);
    g.run(1);
    assert!(g.has("base:q04_ore"));
    g.place(&[(at(12, 10), "base:furnace", 0)]);
    g.furnace = Some(at(12, 10));
    g.run(1);
    assert!(g.has("base:q05_furnace"));
    // Bronze by hand: the mortar turns 3 copper ore and 1 tin ore into 3 dust.
    g.need("base:bronze_ingot", 3);
    assert_eq!((g.held("base:ore"), g.held("base:tin_ore")), (0, 0));
    g.run(1);
    assert!(g.has("base:q06_bronze"));
    // Parts need tools: the hammer for plates, then file, saw and wrench.
    g.need("base:hammer", 1);
    g.need("base:bronze_plate", 1);
    g.run(1);
    assert!(g.has("base:q07_plate"));
    g.need("base:file", 1);
    g.need("base:saw", 1);
    g.need("base:wrench", 1);
    g.run(1);
    assert!(g.has("base:q08_tools"));
    // The boiler in one order: with only bricks and ingots in the stock, the queue
    // plans the plates, the firebox and the pipes ahead of it.
    g.need("base:fired_brick", 4);
    g.need("base:bronze_ingot", 10);
    let bricks = g.held("base:fired_brick");
    assert!(g.auto("base:craft_boiler") >= 4);
    assert_eq!(g.held("base:boiler_item"), 1);
    assert_eq!(g.held("base:fired_brick"), bricks - 4);
    g.check();
    let boiler = at(13, 16);
    g.place(&[
        (at(11, 16), "base:well", 0),
        (at(12, 16), "base:fluid_pipe", E | W),
        (boiler, "base:boiler", 0),
    ]);
    g.boiler = Some(boiler);
    g.run(1);
    assert!(g.has("base:q09_steam"));
    // A steam main along row 16 with a riser to each machine's west face.
    let steam = "base:fluid_pipe";
    let furnace = at(22, 11);
    let mut main = vec![(furnace, "base:steam_furnace", 0)];
    for x in 14..21 {
        main.push((at(x, 16), steam, if x == 19 { E | W | N } else { E | W }))
    }
    main.push((at(21, 16), steam, E | W | N));
    for y in 12..16 {
        main.push((at(21, y), steam, N | S))
    }
    main.push((at(21, 11), steam, S | E));
    g.place(&main);
    g.steam = Some(furnace);
    g.run(1);
    assert!(g.has("base:q10_steam_furnace"));
    // LV shows up with the first circuit, not before.
    assert_eq!(g.refused(at(40, 10), "base:press"), "locked");
    // The bronze line, each machine's east face feeding the next one's north face:
    // macerator, steam furnace, alloy smelter, forge hammer, chest.
    let (mill, alloy, hammer, chest) = (at(20, 10), at(24, 13), at(26, 14), at(28, 14));
    let item = "base:item_pipe";
    let mut line = vec![
        (mill, "base:macerator", 0),
        (alloy, "base:alloy_smelter", 0),
        (hammer, "base:forge_hammer", 0),
        (chest, "base:chest", 0),
        (at(22, 10), item, W | S),
        (at(24, 12), item, W | S),
        (at(26, 13), item, W | S),
        (at(19, 10), steam, S | E),
        (at(22, 16), steam, E | W),
        (at(23, 16), steam, E | W | N),
        (at(23, 15), steam, N | S),
        (at(23, 14), steam, N | S),
        (at(23, 13), steam, S | E),
        (at(24, 16), steam, E | W),
        (at(25, 16), steam, W | N),
        (at(25, 15), steam, N | S),
        (at(25, 14), steam, S | E),
    ];
    for y in 11..16 {
        line.push((at(19, y), steam, N | S))
    }
    g.place(&line);
    // A quest opens the tick after the ones before it are done.
    g.run(3);
    for q in ["q11_alloy", "q12_hammer", "q13_macerator", "q14_line"] {
        assert!(g.has(&format!("base:{q}")), "{q}");
    }
    // 12 copper ore and 4 tin ore into the macerator: twice as many ingots, 8 batches
    // of bronze, and the hammer makes 20 plates out of 30 of the 32 ingots.
    g.need("base:ore", 12);
    g.need("base:tin_ore", 4);
    g.carry(mill, "base:ore", 12, false);
    g.carry(mill, "base:tin_ore", 4, false);
    let mut ticks = 0;
    while g.slot(chest, "base:bronze_plate") < 20 {
        g.feed();
        g.run(20);
        ticks += 20;
        assert!(ticks < 40000, "line stalled");
    }
    assert_eq!(g.slot(hammer, "base:bronze_ingot"), 2);
    g.carry(chest, "base:bronze_plate", 20, true);
    // The first circuit: iron plates from the steam furnace's iron, copper ingots.
    g.need("base:circuit", 1);
    g.run(1);
    assert!(g.has("base:q15_circuit"));
    assert_eq!(g.done().as_array().unwrap().len(), 15);
    // LV is known now: the press only lacks what it is built from.
    assert_eq!(g.refused(at(40, 10), "base:press"), "cost");
    eprintln!("route took {} ticks", g.f.status(None)["tick"]);
}
