// The whole stock-world route on the real start map: from an empty stock through the
// bronze age and the steel gate to the first LV machine, driven through the same calls
// the client makes.
// Every call and every tick checks the stock against a ledger kept here from the
// pack's own numbers, so what goes in and out of the stock adds up item by item.
// What each thing costs is read from the pack: `need` works back from an item to the
// spots, furnaces, machines and hand crafts that make it.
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
// A spot covers several cells and any of them will do: the tree is taken by its trunk in
// the middle of its three by three, the others by their own cell in the north-west.
const TREE: u32 = 22 + 64 * 23;
const ROCK: u32 = 37 + 64 * 22;
const COPPER: u32 = 42 + 64 * 33;
const TIN: u32 = 34 + 64 * 40;
const IRON: u32 = 45 + 64 * 42;
const GRAVEL: u32 = 26 + 64 * 37;
const CLAY: u32 = 18 + 64 * 35;
const COAL: u32 = 46 + 64 * 21;
const SULFUR: u32 = 50 + 64 * 33;
const RUBBER: u32 = 13 + 64 * 27;
const PICK: Option<&str> = Some("base:flint_pickaxe");
const AXE: &str = "base:flint_axe";
// The tool this route makes of each kind a craft asks for: the first it can afford.
fn tool(kind: &str) -> String {
    let of = match kind {
        "base:mortar" => "flint",
        "base:wire_cutter" | "base:screwdriver" => "steel",
        _ => "bronze",
    };
    format!("base:{of}_{}", &kind[5..])
}
// Where a raw material is gathered and with what.
fn raw(id: &str) -> Option<(u32, Option<&'static str>)> {
    Some(match id {
        "base:flint" => (GRAVEL, None),
        "base:clay" => (CLAY, None),
        "base:stone" => (ROCK, PICK),
        "base:ore" => (COPPER, PICK),
        "base:tin_ore" => (TIN, PICK),
        // Flint does nothing to iron ore.
        "base:iron_ore" => (IRON, Some("base:bronze_pickaxe")),
        "base:coal" => (COAL, PICK),
        "base:sulfur" => (SULFUR, PICK),
        "base:resin" => (RUBBER, None),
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
    // The resources as the core holds them, the tools made out of materials included.
    items: Value,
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
    alloy: Option<u32>,
    // The forge hammer and the chest its plates end up in.
    hammer: Option<(u32, u32)>,
    oven: Option<u32>,
    blast: Option<u32>,
}
impl Game {
    fn new() -> Self {
        let pack: Value =
            serde_json::from_str(include_str!("../../../public/mods/base.json")).unwrap();
        // The packs the game loads (public/pack.json).
        let demo = serde_json::from_str(include_str!("../../../public/mods/demo.json")).unwrap();
        let reg =
            Registry::load(vec![serde_json::from_value(pack.clone()).unwrap(), demo]).unwrap();
        let items = serde_json::to_value(&reg.resources).unwrap();
        let kinds = reg.machines.keys().cloned().collect();
        let world: Scenario =
            serde_json::from_str(include_str!("../../../public/start.json")).unwrap();
        Game {
            f: Live::new(reg, world, None).unwrap(),
            pack,
            items,
            kinds,
            base: 0,
            want: Map::new(),
            worn: Map::new(),
            last: None,
            tooled: false,
            furnace: None,
            boiler: None,
            steam: None,
            alloy: None,
            hammer: None,
            oven: None,
            blast: None,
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
                    let t = &tool(t.as_str().unwrap());
                    let full = self.items[t]["tool"]["uses"].as_u64().unwrap();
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
            if self.tooled && self.held(AXE) == 0 {
                if self.held("base:log") == 0 {
                    self.gather(TREE, None, 1)
                }
                self.make("base:craft_flint_axe", 1);
                continue;
            }
            let axe = (self.held(AXE) > 0).then_some(AXE);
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
        match id {
            "base:coke" => return self.coke(short as u32),
            "base:steel_ingot" => return self.steel(short as u32),
            "base:rubber" => return self.rubber(short as u32),
            "base:steel_plate" if self.hammer.is_some() => return self.plates(short as u32),
            _ => {}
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
                let t = &tool(t.as_str().unwrap());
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
    // Put a batch into a machine, wait for what it makes to show up in `out` and take
    // it. The boiler is kept burning for the ones that run on steam.
    fn batch(&mut self, cell: u32, inputs: &[(&str, u32)], out: u32, id: &str, n: u32) {
        let before = self.slot(out, id);
        for &(input, k) in inputs {
            assert_eq!(self.carry(cell, input, k, false), k as i64, "{input}");
        }
        let mut ticks = 0;
        while self.slot(out, id) < before + n as u64 {
            self.feed();
            self.run(20);
            ticks += 20;
            assert!(ticks < 40000, "no {id}");
        }
        assert_eq!(self.carry(out, id, n, true), n as i64);
    }
    // Coal bakes into coke in the coke oven, one for one.
    fn coke(&mut self, mut n: u32) {
        let oven = self.oven.expect("coke needs the coke oven");
        while n > 0 {
            let k = n.min(32);
            self.need("base:coal", k as i64);
            self.batch(oven, &[("base:coal", k)], oven, "base:coke", k);
            n -= k
        }
    }
    // Steel comes out of the blast furnace: an iron ingot and a coke each.
    fn steel(&mut self, mut n: u32) {
        let blast = self.blast.expect("steel needs the blast furnace");
        while n > 0 {
            let k = n.min(16);
            self.need("base:coke", k as i64);
            self.need("base:iron_ingot", k as i64);
            let inputs = [("base:iron_ingot", k), ("base:coke", k)];
            self.batch(blast, &inputs, blast, "base:steel_ingot", k);
            n -= k
        }
    }
    // The alloy smelter makes 4 rubber out of 3 resin and 1 sulfur. Nothing downstream
    // takes rubber, so it waits in the smelter.
    fn rubber(&mut self, n: u32) {
        let alloy = self.alloy.expect("rubber needs the alloy smelter");
        let mut batches = n.div_ceil(4);
        while batches > 0 {
            let k = batches.min(5);
            self.need("base:resin", 3 * k as i64);
            self.need("base:sulfur", k as i64);
            let inputs = [("base:resin", 3 * k), ("base:sulfur", k)];
            self.batch(alloy, &inputs, alloy, "base:rubber", 4 * k);
            batches -= k
        }
    }
    // Once the forge hammer stands, steel plates come from it, 2 out of 3 ingots, and
    // land in the chest behind it.
    fn plates(&mut self, n: u32) {
        let (hammer, chest) = self.hammer.unwrap();
        let mut batches = n.div_ceil(2);
        while batches > 0 {
            let k = batches.min(5);
            self.need("base:steel_ingot", 3 * k as i64);
            let inputs = [("base:steel_ingot", 3 * k)];
            self.batch(hammer, &inputs, chest, "base:steel_plate", 2 * k);
            batches -= k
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
fn from_an_empty_stock_to_the_first_lv_machine() {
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
    g.need(PICK.unwrap(), 1);
    g.need(AXE, 1);
    g.tooled = true;
    g.run(1);
    assert!(g.has("base:q03_tools"));
    g.need("base:stone", 8);
    g.need("base:ore", 3);
    g.need("base:tin_ore", 1);
    g.run(1);
    assert!(g.has("base:q04_ore"));
    g.place(&[(at(13, 10), "base:furnace", 0)]);
    g.furnace = Some(at(13, 10));
    g.run(1);
    assert!(g.has("base:q05_furnace"));
    // Bronze by hand: the mortar turns 3 copper ore and 1 tin ore into 3 dust.
    g.need("base:bronze_ingot", 3);
    assert_eq!((g.held("base:ore"), g.held("base:tin_ore")), (0, 0));
    g.run(1);
    assert!(g.has("base:q06_bronze"));
    // Parts need tools: the hammer for plates, then file, saw and wrench.
    g.need("base:bronze_hammer", 1);
    g.need("base:bronze_plate", 1);
    g.run(1);
    assert!(g.has("base:q07_plate"));
    g.need("base:bronze_file", 1);
    g.need("base:bronze_saw", 1);
    g.need("base:bronze_wrench", 1);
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
    // The well and the boiler stand two cells wide and deep. Water leaves the well by its
    // south-east cell and enters the boiler by its south-west cell, on row 17.
    let boiler = at(13, 16);
    g.place(&[
        (at(10, 16), "base:well", 0),
        (at(12, 17), "base:fluid_pipe", E | W),
        (boiler, "base:boiler", 0),
    ]);
    g.boiler = Some(boiler);
    g.run(1);
    assert!(g.has("base:q09_steam"));
    // Steam leaves the boiler's south-east cell into a main along row 17, with a riser
    // to the west face of each machine's south-west cell.
    let steam = "base:fluid_pipe";
    let furnace = at(21, 10);
    let mut main = vec![(furnace, "base:steam_furnace", 0)];
    for x in 15..20 {
        main.push((at(x, 17), steam, if x == 17 { E | W | N } else { E | W }))
    }
    main.push((at(20, 17), steam, E | W | N));
    for y in 12..17 {
        main.push((at(20, y), steam, N | S))
    }
    main.push((at(20, 11), steam, S | E));
    g.place(&main);
    g.steam = Some(furnace);
    g.run(1);
    assert!(g.has("base:q10_steam_furnace"));
    // The bronze line steps down to the south-east: a machine gives by the east face of
    // its south-east cell and the next one takes by the north face of its north-west
    // cell, with a bent pipe between them. Macerator, steam furnace, alloy smelter, forge
    // hammer, and the hammer's giving face against the chest.
    let (mill, alloy, hammer, chest) = (at(18, 8), at(23, 12), at(26, 14), at(28, 15));
    let item = "base:item_pipe";
    let mut line = vec![
        (mill, "base:macerator", 0),
        (alloy, "base:alloy_smelter", 0),
        (hammer, "base:forge_hammer", 0),
        (chest, "base:chest", 0),
        (at(21, 9), item, W | S),
        (at(23, 11), item, W | S),
        (at(26, 13), item, W | S),
        (at(17, 9), steam, S | E),
        (at(21, 17), steam, E | W),
        (at(22, 17), steam, E | W | N),
        (at(22, 16), steam, N | S),
        (at(22, 15), steam, N | S),
        (at(22, 14), steam, N | S),
        (at(22, 13), steam, S | E),
        (at(23, 17), steam, E | W),
        (at(24, 17), steam, E | W),
        (at(25, 17), steam, W | N),
        (at(25, 16), steam, N | S),
        (at(25, 15), steam, S | E),
    ];
    for y in 10..17 {
        line.push((at(17, y), steam, N | S))
    }
    g.place(&line);
    g.alloy = Some(alloy);
    g.hammer = Some((hammer, chest));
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
    // The steel gate. The coke oven and the blast furnace burn by themselves: coal
    // bakes into coke, and an iron ingot with a coke comes out as steel.
    let (oven, blast) = (at(32, 8), at(36, 8));
    g.place(&[(oven, "base:coke_oven", 0)]);
    g.oven = Some(oven);
    g.run(3);
    assert!(g.has("base:q15_coke"));
    g.place(&[(blast, "base:blast_furnace", 0)]);
    g.blast = Some(blast);
    g.run(3);
    assert!(g.has("base:q16_blast"));
    g.need("base:steel_ingot", 4);
    g.run(3);
    assert!(g.has("base:q17_steel"));
    // Steel plates come from the forge hammer; the wire cutter and the screwdriver are
    // the first tools made of steel.
    g.need("base:steel_wire_cutter", 1);
    g.need("base:steel_screwdriver", 1);
    g.run(3);
    assert!(g.has("base:q18_tools"));
    g.need("base:rubber", 4);
    g.run(3);
    assert!(g.has("base:q19_rubber"));
    g.need("base:copper_wire", 4);
    g.need("base:cable", 2);
    g.run(3);
    assert!(g.has("base:q20_cable"));
    // LV shows up with the first LV hull, not before: neither the machines' recipes nor
    // the tank itself.
    g.need("base:circuit", 1);
    g.need("base:motor", 1);
    g.run(3);
    assert!(g.has("base:q21_circuit") && g.has("base:q22_motor"));
    assert_eq!(g.f.order("base:craft_press", 1).unwrap_err(), "locked");
    assert_eq!(g.refused(at(40, 10), "base:tank"), "locked");
    g.need("base:lv_hull", 1);
    g.run(3);
    assert!(g.has("base:q23_hull"));
    // An LV machine is a hull, a motor, a circuit and parts of its own, made into one
    // item at the bench.
    g.place(&[(at(44, 10), "base:generator", 0)]);
    g.run(3);
    assert!(g.has("base:q24_lv"));
    assert_eq!(g.done().as_array().unwrap().len(), 24);
    eprintln!("route took {} ticks", g.f.status(None)["tick"]);
}
