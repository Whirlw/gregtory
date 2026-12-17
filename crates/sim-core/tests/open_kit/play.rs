// What a player can do, as data that can be kept and done again; books that say where every
// item has to have come from; and the two cores side by side.
use super::*;
use serde_json::{from_value, to_value};
use sim_core::{
    factory::{live::Live, Registry, Scenario},
    Command,
};

pub type Counts = BTreeMap<String, i64>;

pub fn play_packs() -> Vec<Value> {
    vec![mini_pack(), json_of(include_str!("../data/open/play.json"))]
}
pub fn yard() -> Value {
    json_of(include_str!("../data/open/yard.json"))
}
pub fn registry(packs: &[Value]) -> Registry {
    let packs = packs.iter().map(|p| from_value(p.clone()).unwrap());
    Registry::load(packs.collect()).unwrap()
}

#[derive(Clone, Debug)]
pub enum Do {
    Step,
    Place(Vec<Edit>, Option<String>),
    Undo,
    Hatch(Pos, u8, Option<String>, Option<String>),
    Port(Pos, u8, Option<Config>),
    Stop(Pos, bool),
    Carry(Pos, String, u32, bool),
    Craft(String, u32),
    Cancel(usize),
    Gather(Pos, Option<String>),
    Deliver(String),
    Give(String, u32),
    Vanish(String, u32),
}
impl Do {
    // What came of it: how many moved, or the tool that broke.
    pub fn run(&self, s: &mut Sim, land: &dyn Terrain) -> Result<Value, Refused> {
        let none = |()| Value::Null;
        match self {
            Self::Step => {
                s.step();
                Ok(Value::Null)
            }
            Self::Place(edits, tool) => s.place_with(edits, tool.as_deref(), land).map(Value::from),
            Self::Undo => s.undo(land).map(none),
            Self::Hatch(at, face, hatch, tool) => s
                .hatch_with(*at, *face, hatch.as_deref(), tool.as_deref())
                .map(Value::from),
            Self::Port(at, face, config) => s.port(*at, *face, config.as_ref()).map(none),
            Self::Stop(at, stopped) => s.stop(*at, *stopped).map(none),
            Self::Carry(at, id, n, true) => s.take(*at, id, *n).map(Value::from),
            Self::Carry(at, id, n, false) => s.put(*at, id, *n).map(Value::from),
            Self::Craft(id, n) => s.craft(id, *n).map(none),
            // By where it stands, as the old core has it.
            Self::Cancel(i) => {
                let id = s.player()["queue"][*i]["id"].as_u64();
                s.cancel(id.unwrap_or(0)).map(none)
            }
            Self::Gather(at, tool) => s.gather(*at, tool.as_deref(), land).map(none),
            Self::Deliver(id) => s.deliver(id).map(none),
            Self::Give(id, n) => s.give(id, *n).map(Value::from),
            Self::Vanish(id, n) => s.vanish(id, *n).map(Value::from),
        }
    }
}

fn counts(v: &Value) -> Counts {
    let all = v.as_object().into_iter().flatten();
    // Records carry a u64 as text.
    let n = |v: &Value| {
        v.as_i64()
            .unwrap_or_else(|| v.as_str().unwrap().parse().unwrap())
    };
    all.map(|(id, v)| (id.clone(), n(v))).collect()
}
fn add(all: &mut Counts, amounts: &Counts, times: i64) {
    for (id, n) in amounts {
        *all.entry(id.clone()).or_default() += n * times
    }
}
type Tools = BTreeMap<String, Vec<u64>>;
struct Recipe {
    uses: Counts,
    makes: Counts,
}
struct Craft {
    uses: Counts,
    makes: Counts,
    tools: Vec<String>,
}
// Where every item is, worked out from the records and the numbers of the packs alone: in
// the stock, in a machine or its batch, paid into an order, or built into something. What
// the whole amounts to only changes with what is gathered, made, worn out, delivered or
// conjured, and each of these is booked item by item.
pub struct Books {
    // Of machines, pipes and hatches.
    costs: BTreeMap<String, Counts>,
    recipes: BTreeMap<String, Recipe>,
    crafts: BTreeMap<String, Craft>,
    yields: BTreeMap<String, Counts>,
    quests: BTreeMap<String, Counts>,
    // Kind, level and uses.
    tools: BTreeMap<String, (String, u64, u64)>,
}
impl Books {
    pub fn new(reg: &Registry) -> Self {
        let all = |v: Value| v.as_object().unwrap().clone().into_iter();
        let of = |v: Value, side: &'static str| all(v).map(move |(id, v)| (id, counts(&v[side])));
        let reg = to_value(reg).unwrap();
        let list = |name: &str| match &reg[name] {
            Value::Null => json!({}),
            v => v.clone(),
        };
        let tool = |(id, r): (String, Value)| {
            let t = r.get("tool")?;
            let kind = t["kind"].as_str().unwrap_or(&id).to_owned();
            let level = t["level"].as_u64().unwrap_or(1);
            Some((id, (kind, level, t["uses"].as_u64().unwrap())))
        };
        Self {
            costs: of(list("machines"), "cost")
                .chain(of(list("hatches"), "cost"))
                .collect(),
            recipes: all(list("recipes"))
                .map(|(id, r)| {
                    let [uses, makes] = ["inputs", "outputs"].map(|k| counts(&r[k]));
                    (id, Recipe { uses, makes })
                })
                .collect(),
            crafts: all(list("crafts"))
                .map(|(id, c)| {
                    let [uses, makes] = ["inputs", "outputs"].map(|k| counts(&c[k]));
                    let tools = c.get("tools").cloned().unwrap_or(json!([]));
                    let tools = from_value(tools).unwrap();
                    (id, Craft { uses, makes, tools })
                })
                .collect(),
            yields: of(list("spots"), "yields").collect(),
            quests: of(list("quests"), "have").collect(),
            tools: all(list("resources")).filter_map(tool).collect(),
        }
    }
    fn held(&self, key: &Key, v: &Value, free: bool, all: &mut Counts) {
        let built = |id: &Value, all: &mut Counts| {
            if !free {
                add(all, &self.costs[id.as_str().unwrap()], 1)
            }
        };
        match key {
            Key::Player => {
                add(all, &counts(&v["stock"]), 1);
                for o in v["queue"].as_array().unwrap() {
                    let craft = &self.crafts[o["craft"].as_str().unwrap()];
                    add(all, &craft.uses, o["count"].as_i64().unwrap());
                    add(all, &counts(&o["owed"]), -1)
                }
            }
            Key::Machine(_) => {
                built(&v["machine"], all);
                for h in v["hatches"].as_array().unwrap() {
                    built(&h["hatch"], all)
                }
                for s in v["slots"].as_array().unwrap() {
                    let id = s["resource"].as_str().unwrap().to_owned();
                    *all.entry(id).or_default() += s["stock"].as_i64().unwrap()
                }
                if !v["done"].is_null() {
                    add(all, &self.recipes[v["recipe"].as_str().unwrap()].uses, 1)
                }
            }
            Key::Pipes(_) => {
                for c in v["cells"].as_array().unwrap() {
                    built(&c["pipe"], all)
                }
            }
            _ => {}
        }
    }
    // Whether something that stood there was taken off, if only to put another like it in.
    fn takes(&self, was: &BTreeMap<Key, Value>, now: &BTreeMap<Key, Value>, act: &Do) -> bool {
        if let Do::Hatch(at, face, ..) = act {
            return was.values().any(|v| {
                let Ok(a) = from_value::<Pos>(v["anchor"].clone()) else {
                    return false;
                };
                let d = [at.x - a.x, at.y - a.y, at.z as i32 - a.z as i32];
                let list = v["hatches"].as_array().unwrap();
                list.iter()
                    .any(|h| h["at"] == json!(d) && h["face"] == *face)
            });
        }
        was.iter().any(|(key, v)| match (key, now.get(key)) {
            (Key::Machine(_), next) => next.is_none(),
            (Key::Pipes(_), next) => {
                let cells = |v: &Value| -> Vec<u64> {
                    let cells = v["cells"].as_array().unwrap().iter();
                    cells.map(|c| c["i"].as_u64().unwrap()).collect()
                };
                let left = next.map_or(vec![], cells);
                cells(v).iter().any(|i| !left.contains(i))
            }
            _ => false,
        })
    }
    fn wear(&self, tools: &mut Tools, id: &str, booked: &mut Counts) {
        let list = tools.get_mut(id).unwrap();
        list[0] -= 1;
        if list[0] == 0 {
            list.remove(0);
            *booked.entry(id.to_owned()).or_default() -= 1
        }
        if list.is_empty() {
            tools.remove(id);
        }
    }
    // `was` and `now` hold at least every record that changed.
    pub fn balance(&self, was: &Records, now: &Records, act: &Do, out: &Value, sim: &Sim) {
        let free = sim.mode() == Mode::Sandbox;
        // A world at rest lets the tick pass by, and what ended before is not new.
        let ticked = was.get(&Key::World) != now.get(&Key::World);
        let parse = |r: &Records| -> BTreeMap<Key, Value> {
            let odd = |k: &Key| !matches!(k, Key::World | Key::Network(_) | Key::Terrain(_));
            let r = r.iter().filter(|(k, _)| odd(k));
            r.map(|(k, v)| (*k, json_of(v))).collect()
        };
        let (was, now) = (parse(was), parse(now));
        let mut moved = Counts::new();
        for (key, v) in &was {
            self.held(key, v, free, &mut moved)
        }
        moved.values_mut().for_each(|n| *n = -*n);
        for (key, v) in &now {
            self.held(key, v, free, &mut moved)
        }
        let mut booked = Counts::new();
        let player = |r: &BTreeMap<Key, Value>| r.get(&Key::Player).cloned();
        let hands = player(&was).zip(player(&now));
        let mut tools: Tools = match &hands {
            Some((p, _)) => from_value(p["tools"].clone()).unwrap(),
            None => Tools::new(),
        };
        // Tools come unworn and go most worn first, by what the stock holds in the end.
        let settle = |tools: &mut Tools, amounts: &Counts, times: i64| {
            for (id, n) in amounts {
                let Some((_, _, uses)) = self.tools.get(id) else {
                    continue;
                };
                let list = tools.entry(id.clone()).or_default();
                for _ in 0..n * times {
                    list.push(*uses)
                }
                list.drain(..(-n * times).max(0) as usize);
            }
            tools.retain(|_, l| !l.is_empty())
        };
        match act {
            Do::Step => {
                for (key, v) in &now {
                    let (Key::Machine(_), Some(id)) = (key, v["recipe"].as_str()) else {
                        continue;
                    };
                    let batches =
                        |v: &Value| v["batches"].as_str().unwrap().parse::<i64>().unwrap();
                    let old = was.get(key).filter(|o| o["recipe"] == v["recipe"]);
                    let done = batches(v) - old.map_or(0, batches);
                    add(&mut booked, &self.recipes[id].uses, -done);
                    add(&mut booked, &self.recipes[id].makes, done)
                }
                let first = hands.iter().find_map(|(p, _)| p["queue"].get(0).cloned());
                if let (Some(o), Some((p, q))) = (first, &hands) {
                    let [m, n] = [p, q].map(|p| p["queue"].as_array().unwrap().len());
                    if m != n || q["queue"][0]["count"] != o["count"] {
                        let craft = &self.crafts[o["craft"].as_str().unwrap()];
                        add(&mut booked, &craft.uses, -1);
                        add(&mut booked, &craft.makes, 1);
                        settle(&mut tools, &craft.makes, 1);
                        for kind in &craft.tools {
                            // The plainest of the kind.
                            let of = tools.keys().filter(|id| self.tools[*id].0 == *kind);
                            let tool = of.min_by_key(|id| self.tools[*id].1).unwrap().clone();
                            self.wear(&mut tools, &tool, &mut booked)
                        }
                    }
                }
                let end = sim.harvest().filter(|h| ticked && h.tick == sim.tick());
                if let Some(h) = end.filter(|h| h.error.is_none()) {
                    if !h.waste {
                        add(&mut booked, &self.yields[&h.spot], 1);
                        settle(&mut tools, &self.yields[&h.spot], 1)
                    }
                    let (p, _) = hands.as_ref().unwrap();
                    if let Some(tool) = p["picking"]["tool"].as_str() {
                        self.wear(&mut tools, tool, &mut booked);
                        let left = tools.get(tool).map_or(0, Vec::len);
                        let had = p["tools"][tool].as_array().unwrap().len();
                        assert_eq!(h.broke.is_some(), left < had, "{h:?}")
                    }
                }
            }
            Do::Place(_, tool) | Do::Hatch(_, _, _, tool) if !free => {
                if self.takes(&was, &now, act) {
                    self.wear(&mut tools, tool.as_ref().unwrap(), &mut booked)
                }
                let broke: Vec<&String> = booked.keys().collect();
                assert_eq!(json!(broke.first()), *out)
            }
            Do::Deliver(id) => {
                add(&mut booked, &self.quests[id], -1);
                settle(&mut tools, &self.quests[id], -1)
            }
            Do::Give(id, _) | Do::Vanish(id, _) => {
                let n = out.as_i64().unwrap() * if matches!(act, Do::Give(..)) { 1 } else { -1 };
                let all = Counts::from([(id.clone(), n)]);
                add(&mut booked, &all, 1);
                settle(&mut tools, &all, 1)
            }
            _ => {}
        }
        moved.retain(|_, n| *n != 0);
        booked.retain(|_, n| *n != 0);
        assert_eq!(moved, booked, "tick {} {act:?}", sim.tick());
        if let Some((_, p)) = hands {
            assert_eq!(json!(tools), p["tools"], "tick {} {act:?}", sim.tick());
        }
    }
}
// A world with its ground and its books, that is also checked the way `Checked` does.
pub struct Yard {
    pub w: Checked,
    pub land: Box<dyn Terrain>,
    pub books: Books,
}
impl Yard {
    pub fn new(sim: Sim, land: Box<dyn Terrain>, packs: &[Value]) -> Self {
        Self {
            w: Checked::new(sim, Value::Null),
            land,
            books: Books::new(&registry(packs)),
        }
    }
    pub fn run(&mut self, act: &Do) -> Result<Value, Refused> {
        let was = self.w.records.clone();
        let out = self.w.run(|s| act.run(s, &*self.land));
        if let Ok(v) = &out {
            let now = &self.w.records;
            self.books.balance(&was, now, act, v, &self.w.sim)
        }
        out
    }
}

// The old core and the new one, told the same and compared after everything they do. Both
// start from the same scenario file; `corner` is where the new one lays it.
pub struct Twin {
    pub live: Live,
    pub sim: Sim,
    pub land: Template,
    pub books: Books,
    pub content: Arc<Content>,
    pub trace: Vec<Do>,
    kinds: Vec<String>,
    size: [u32; 3],
    corner: [i32; 2],
    base: u32,
    records: Records,
}
pub fn scene(
    content: &Arc<Content>,
    scenario: &Value,
    corner: [i32; 2],
    mode: Mode,
) -> (Sim, Template) {
    let land = Template::new(content, "start", scenario, corner).unwrap();
    let setup = Setup {
        id: "w".into(),
        scenario: "yard".into(),
        mode,
        height: scenario["size"][2].as_u64().unwrap() as u32,
        slots: scenario["slots"].as_u64().unwrap(),
        stock: from_value(scenario["stock"].clone()).unwrap(),
        generator: land.generator().unwrap().clone(),
    };
    (Sim::new(content.clone(), setup).unwrap(), land)
}
impl Twin {
    pub fn new(packs: &[Value], scenario: &Value, corner: [i32; 2], mode: Mode) -> Self {
        let reg = registry(packs);
        let content = Content::load(packs.to_vec()).unwrap();
        let (mut sim, land) = scene(&content, scenario, corner, mode);
        // The old core never rests.
        sim.restless();
        let mut scenario = scenario.clone();
        scenario["creative"] = json!(mode == Mode::Creative);
        let size = from_value(scenario["size"].clone()).unwrap();
        let (books, kinds) = (Books::new(&reg), reg.machines.keys().cloned().collect());
        let scenario: Scenario = from_value(scenario).unwrap();
        let mut twin = Self {
            live: Live::new(reg, scenario, None).unwrap(),
            records: sim.records(),
            sim,
            land,
            books,
            content,
            trace: vec![],
            kinds,
            size,
            corner,
            base: 0,
        };
        twin.same();
        twin
    }
    pub fn kinds(&self) -> &[String] {
        &self.kinds
    }
    pub fn pos(&self, cell: usize) -> Pos {
        let [w, h, _] = self.size;
        let (c, [x, y]) = (cell as u32, self.corner);
        at(x + (c % w) as i32, y + (c / w % h) as i32, c / w / h)
    }
    pub fn cell(&self, p: Pos) -> usize {
        let [w, h, _] = self.size.map(|n| n as i32);
        ((p.x - self.corner[0]) + w * ((p.y - self.corner[1]) + h * p.z as i32)) as usize
    }
    // Everything the player has is the same.
    fn same(&mut self) {
        let (mut old, mut new) = (self.live.status(None), self.sim.player());
        // The old core names the spot by its cell only.
        if let Some(p) = new["gathering"].as_object_mut() {
            let origin = from_value(p.remove("origin").unwrap()).unwrap();
            p.remove("spot");
            p.insert("cell".into(), json!(self.cell(origin)));
        }
        // It leaves out that a gathering is not a waste and that an order owes nothing.
        if let Some(p) = old["gathering"].as_object_mut() {
            p.entry("waste").or_insert(json!(false));
        }
        for o in old["queue"].as_array_mut().unwrap() {
            let o = o.as_object_mut().unwrap();
            o.entry("owed").or_insert(json!({}));
        }
        for o in new["queue"].as_array_mut().unwrap() {
            o.as_object_mut().unwrap().remove("id");
        }
        // A refused gift leaves a zero in its stock until something else settles.
        let stock = old["stock"].as_object_mut().unwrap();
        stock.retain(|_, n| *n != 0);
        // Why an order waits is told by the old core as it was when the tick looked at it,
        // and by the new one as it is now.
        old["wait"].take();
        new["wait"].take();
        for key in ["stock", "tools", "queue", "gathering", "seen", "quests"] {
            assert_eq!(new[key], old[key], "{key} at tick {}", self.sim.tick());
        }
    }
    // Do it to both. They have to agree on whether and why not, and on what came of it.
    pub fn run(&mut self, act: Do) -> Result<Value, String> {
        let old = self.old(&act);
        let new = act.run(&mut self.sim, &self.land).map_err(|r| {
            assert_eq!(r.missing, []);
            r.why.to_owned()
        });
        assert_eq!(new, old, "tick {} {act:?}", self.sim.tick());
        let changed = self.sim.collect();
        let (mut was, mut now) = (Records::new(), Records::new());
        for key in changed {
            let text = self.sim.record(&key);
            now.extend(text.clone().map(|t| (key, t)));
            let old = match text {
                Some(t) => self.records.insert(key, t),
                None => self.records.remove(&key),
            };
            was.extend(old.map(|t| (key, t)));
        }
        if let Ok(v) = &new {
            self.books.balance(&was, &now, &act, v, &self.sim)
        }
        if matches!(act, Do::Step) {
            let old = self.live.harvest().map(|mut h| {
                h["origin"] = json!(self.pos(h["cell"].as_u64().unwrap() as usize));
                h
            });
            let end = self.sim.harvest().filter(|h| h.tick == self.sim.tick());
            let end = end.map(Harvest::view);
            assert_eq!(old.is_some(), end.is_some());
            let fields = ["spot", "origin", "error", "broke"];
            for (old, new) in old.iter().zip(&end) {
                assert!(fields.iter().all(|&k| new[k] == old[k]), "{new} {old}");
                let flag = |k: &str| (old[k] == true) == (new[k] == true);
                assert!(flag("waste") && flag("gone"), "{new} {old}");
            }
        }
        self.trace.push(act);
        self.same();
        new
    }
    fn old(&mut self, act: &Do) -> Result<Value, String> {
        let moved = |v: Value| v["moved"].clone();
        let broke = |v: Value| v["broke"].clone();
        let none = |_: Value| Value::Null;
        match act {
            Do::Step => {
                self.live.step();
                Ok(Value::Null)
            }
            Do::Place(edits, tool) => {
                let edits = edits.iter().map(|e| {
                    let kind = |id| 1 + self.kinds.iter().position(|k| k == id).unwrap();
                    let kind = e.id.as_ref().map_or(0, kind);
                    json!([self.cell(e.at), kind, e.links, e.rot])
                });
                let edits: Vec<_> = edits.collect();
                let cmd = json!({"op":"edit","base":self.base,"edits":edits});
                let cmd: Command = from_value(cmd).unwrap();
                let out = self.live.edit_with(cmd, tool.as_deref())?;
                self.base += 1;
                Ok(broke(out))
            }
            Do::Hatch(at, face, hatch, tool) => {
                let cell = self.cell(*at);
                let out =
                    self.live
                        .hatch_with(cell, *face as usize, hatch.as_deref(), tool.as_deref());
                out.map(broke)
            }
            Do::Carry(at, id, n, take) => {
                let cell = self.cell(*at);
                self.live.carry(cell, id, *n, *take).map(moved)
            }
            Do::Craft(id, n) => self.live.order(id, *n).map(none),
            Do::Cancel(i) => {
                let done = self.live.cancel(*i).map(none);
                done.map_err(|e| e.replace("queue", "order"))
            }
            Do::Gather(at, tool) => {
                let cell = self.cell(*at);
                self.live.gather(cell, tool.as_deref()).map(none)
            }
            Do::Deliver(id) => self.live.deliver(id).map(none),
            Do::Give(id, n) | Do::Vanish(id, n) => {
                let vanish = matches!(act, Do::Vanish(..));
                let held = |live: &Live| live.status(None)["stock"][id].as_u64().unwrap_or(0);
                let before = held(&self.live);
                self.live.conjure(id, *n, vanish)?;
                Ok(json!(held(&self.live).abs_diff(before)))
            }
            Do::Undo | Do::Port(..) | Do::Stop(..) => unreachable!("not compared"),
        }
    }
}

// The yard of `yard.json`, where most of this is tried, and what it is built from. It lies
// on four blocks, half of it below zero.
pub const CORNER: [i32; 2] = [-9, 26];
pub const BENCH: &str = "play:bench";
pub const SHED: &str = "play:shed";
pub const KILN: &str = "play:kiln";
pub const BELT: &str = "play:belt";
pub const LOG: &str = "play:log";
pub const STONE: &str = "play:stone";
pub const ROD: &str = "play:rod";

pub fn p(x: i32, y: i32, z: u32) -> Pos {
    at(CORNER[0] + x, CORNER[1] + y, z)
}
pub fn some(id: &str) -> Option<String> {
    Some(id.into())
}
pub fn craft(id: &str, n: u32) -> Do {
    Do::Craft(format!("play:{id}"), n)
}
pub fn place(edit: Edit) -> Do {
    Do::Place(vec![edit], None)
}
pub fn reload(
    content: &Arc<Content>,
    land: &dyn Terrain,
    records: &Records,
) -> Result<Sim, Damage> {
    let records = records.iter().map(|(k, v)| (k.to_string(), v));
    Sim::load(content.clone(), "yard", 14, land, records)
}
// With `wide`, also what the old core has no like of or does at another time.
pub fn anything(rng: &mut Rng, sim: &Sim, wide: bool) -> Do {
    const TOOLS: [&str; 7] = [
        "play:flint_pick",
        "play:flint_axe",
        "play:flint_wrench",
        "play:flint_hammer",
        "play:iron_pick",
        "play:mallet",
        "play:gem",
    ];
    const ITEMS: [&str; 10] = [
        LOG,
        STONE,
        ROD,
        "play:flint",
        "play:gem",
        "play:gear",
        "mini:ore",
        "mini:water",
        "play:mallet",
        "play:flint_wrench",
    ];
    const CRAFTS: [&str; 12] = [
        "make_rod",
        "make_pick",
        "make_axe",
        "make_hammer",
        "make_wrench",
        "make_gear",
        "make_iron_pick",
        "make_iron_hammer",
        "make_mallet",
        "make_peg",
        "make_slag",
        "split_gem",
    ];
    // Where something may stand without touching anything else there is room for.
    let spots = [p(5, 5, 0), p(8, 5, 0), p(11, 6, 0), p(5, 8, 0), p(14, 6, 1)];
    let held: Vec<String> = sim.player()["tools"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    // Mostly a tool that is there.
    let tool = |rng: &mut Rng| match rng.below(8) {
        0 => None,
        1 => some(rng.pick(&TOOLS)),
        _ => held.get(rng.below(held.len().max(1))).cloned(),
    };
    let cell = |rng: &mut Rng| {
        p(
            rng.below(16) as i32,
            rng.below(12) as i32,
            rng.below(3) as u32,
        )
    };
    match rng.below(if wide { 28 } else { 25 }) {
        0..=6 => Do::Step,
        7..=9 => {
            let at = [p(1, 1, 0), p(3, 2, 1), p(1, 5, 0), p(8, 0, 0), p(9, 4, 0)];
            let at = [rng.pick(&at), cell(rng)][(rng.below(3) == 0) as usize];
            Do::Gather(at, tool(rng))
        }
        10 => {
            // The mountain, from its face inwards.
            let at = p(
                10 + rng.below(5) as i32,
                rng.below(4) as i32,
                rng.below(3) as u32,
            );
            Do::Gather(at, tool(rng))
        }
        11..=13 => craft(rng.pick(&CRAFTS), 1 + rng.below(3) as u32),
        14 => craft(rng.pick(&CRAFTS), rng.pick(&[0, 40, 99, 100])),
        15 => Do::Cancel(rng.below(4)),
        16..=17 => {
            let kind = rng.pick(&[BENCH, BENCH, SHED, KILN, BELT, "play:gone"]);
            let kind = if kind == "play:gone" { BENCH } else { kind };
            let at = [rng.pick(&spots), cell(rng)][(rng.below(6) == 0) as usize];
            let at = if kind == KILN { spots[0] } else { at };
            let edit = match kind {
                BELT => pipe(at, kind, 0),
                _ => build(at, kind, 0),
            };
            // Two at once now and then.
            let mut edits = vec![edit];
            if rng.below(4) == 0 {
                let other = rng.pick(&spots);
                if other != at {
                    edits.push(build(other, BENCH, 0))
                }
            }
            Do::Place(edits, tool(rng))
        }
        18..=19 => {
            let mut edits = vec![clear(rng.pick(&spots))];
            let other = rng.pick(&spots);
            if rng.below(4) == 0 && other != edits[0].at {
                edits.push(clear(other))
            }
            Do::Place(edits, tool(rng))
        }
        20 => {
            let hatch = rng.pick(&["play:in", "play:out", ""]);
            let hatch = some(hatch).filter(|h| !h.is_empty());
            let Pos { x, y, z } = [spots[0], rng.pick(&spots)][(rng.below(5) == 0) as usize];
            let face = rng.pick(&[EAST, EAST, EAST, WEST]);
            Do::Hatch(at(x, y + rng.below(2) as i32, z), face, hatch, tool(rng))
        }
        21..=22 => {
            let n = rng.pick(&[1, 4, 30]);
            let id = rng.pick(&[LOG, STONE, LOG, "mini:ore", "play:mallet", "play:slag"]);
            Do::Carry(rng.pick(&spots), id.into(), n, rng.below(2) == 0)
        }
        23..=24 => match rng.below(5) {
            0 => Do::Deliver(
                rng.pick(&["play:q4", "play:q4", "play:q3", "play:none"])
                    .into(),
            ),
            1 => Do::Vanish(rng.pick(&ITEMS).into(), rng.pick(&[1, 9, 5000])),
            _ => Do::Give(
                rng.pick(&ITEMS).into(),
                rng.pick(&[0, 1, 2, 3, 4, 5, 9, 5000]),
            ),
        },
        25 => Do::Stop(rng.pick(&spots), rng.below(2) == 0),
        26 => {
            let config = Config {
                resource: some(LOG),
                mode: 1,
                rate: 3,
            };
            let config = (rng.below(2) == 0).then_some(config);
            Do::Port(rng.pick(&spots), rng.below(4) as u8, config)
        }
        _ => {
            // Belts in a row, that carry.
            let at = p(6 + rng.below(8) as i32, 5 + rng.below(2) as i32, 0);
            place(pipe(at, BELT, E | W))
        }
    }
}
