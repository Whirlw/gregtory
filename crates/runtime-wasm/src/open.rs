// The unbounded world behind the same buffers: `reserve`, one of the calls below, `output`.
// Commands and replies are JSON. Records travel as raw bytes, one `[key,rev,value]` a line,
// the way storage hands them out and takes them in. Numbers that may pass 2^53 are decimal
// strings and a seq is 16 hex digits, as in docs/architecture/open-world-commit.md.
//
// Whoever looks at the world has calls and buffers of its own, `open_view_*`, so packets can
// be made between any two of the others: docs/architecture/open-world-view.md.
use super::{INPUT, OUTPUT};
use serde_json::{from_value, json, Value};
use sim_core::open::*;
use std::{cell::RefCell, sync::Arc};

thread_local! {
    static SIM:RefCell<Option<World>>=const{RefCell::new(None)};
    // Lines fed so far, until `load` builds a world from them.
    static FEED:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
    // Commands of the viewer, and its packets.
    static ASKED:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
    static SHOWN:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
}

// A world, the ground it stands on, and who looks at it. Another world is looked at anew.
struct World {
    sim: Sim,
    land: Box<dyn Terrain>,
    view: Option<Viewer>,
    dump: Option<Dump>,
}
// How far the whole world has been read out, apart from any batch. A record is written when
// its turn comes, so the world has to stand still until the last one: what was read before
// and after a change would not be one world.
struct Dump {
    keys: std::vec::IntoIter<Key>,
    // The line whose turn it is, and how much of it has been read.
    line: Vec<u8>,
    at: usize,
    changed: bool,
}
impl Dump {
    fn read(&mut self, sim: &Sim, budget: usize) -> Result<Vec<u8>, &'static str> {
        if self.changed {
            return Err("changed");
        }
        if budget == 0 {
            return Err("budget");
        }
        let mut out = vec![];
        while out.len() < budget {
            if self.at == self.line.len() {
                let Some(key) = self.keys.next() else { break };
                let value = sim.record(&key).ok_or("changed")?;
                self.line = format!("[\"{key}\",[\"1\",\"0\"],{value}]\n").into();
                self.at = 0
            }
            let left = &self.line[self.at..];
            let n = left.len().min(budget - out.len());
            out.extend_from_slice(&left[..n]);
            self.at += n
        }
        Ok(out)
    }
}
impl World {
    fn new(sim: Sim, land: Box<dyn Terrain>) -> Self {
        Self {
            sim,
            land,
            view: None,
            dump: None,
        }
    }
}

fn no(why: &str) -> Value {
    json!({"error":why})
}
fn blocks(missing: &[Block]) -> Value {
    missing.iter().map(|b| json!([b.x, b.y])).collect()
}
fn refused(r: Refused) -> Value {
    json!({"error":r.why,"missing":blocks(&r.missing)})
}
fn damaged(d: Damage) -> Value {
    json!({"error":"record","key":d.key,"why":d.why,"missing":blocks(&d.missing)})
}
// A field the command has to carry, even when it is null.
macro_rules! get {
    ($cmd:expr, $name:literal) => {
        match $cmd.get_mut($name) {
            Some(v) => from_value(v.take()).map_err(|_| no("format"))?,
            None => return Err(no("format")),
        }
    };
}

fn hex(seq: u64) -> String {
    format!("{seq:016x}")
}
fn seq(text: &str) -> Result<u64, Value> {
    let n = u64::from_str_radix(text, 16).map_err(|_| no("format"))?;
    if hex(n) != text {
        return Err(no("format"));
    }
    Ok(n)
}
fn boundary(b: Boundary) -> Value {
    let prev = b.prev.map(|h| json!({"seq":hex(h.seq),"digest":h.digest}));
    json!({
        "world":b.world,"epoch":Id(b.epoch),"request":Id(b.request),"prev":prev,
        "seq":hex(b.seq),"tick":Id(b.tick),"count":b.count.to_string(),"change":Id(b.change)
    })
}
fn identity(mut id: Value) -> Result<Identity, Value> {
    let (Id(epoch), Id(request), Id(batch)) =
        (get!(id, "epoch"), get!(id, "request"), get!(id, "batch"));
    let at: String = get!(id, "seq");
    let Id(tick) = get!(id, "tick");
    Ok(Identity {
        world: get!(id, "world"),
        epoch,
        request,
        batch,
        seq: seq(&at)?,
        tick,
        digest: get!(id, "digest"),
    })
}
fn content(cmd: &mut Value) -> Result<Arc<Content>, Value> {
    let packs: Vec<Value> = get!(cmd, "packs");
    Content::load(packs).map_err(|e| no(&e))
}
// A tool to do it with, where the command names one.
fn tool(cmd: &Value) -> Result<Option<&str>, Value> {
    match &cmd["tool"] {
        Value::Null => Ok(None),
        tool => tool.as_str().map(Some).ok_or_else(|| no("format")),
    }
}
// The ground a drawing gives, or the one the description of a generator asks for. A
// generator nobody here knows is refused, never replaced.
fn drawn(cmd: &mut Value, content: &Content) -> Result<Option<Template>, Value> {
    let Some(mut d) = cmd.get_mut("land").map(Value::take) else {
        return Ok(None);
    };
    let (name, scenario): (String, Value) = (get!(d, "name"), get!(d, "scenario"));
    let land = Template::new(content, &name, &scenario, get!(d, "corner"));
    land.map(Some).map_err(no)
}
fn ground(content: &Content, g: &Generator) -> Result<Box<dyn Terrain>, &'static str> {
    Ok(match g.id() {
        "bare" => Box::new(Bare),
        GENERATOR => Box::new(Grown::new(content, g)?),
        _ => return Err("generator"),
    })
}
fn setup(mut s: Value, drawn: Option<&Template>) -> Result<Setup, Value> {
    let generator = match drawn.and_then(Terrain::generator) {
        Some(g) => g.clone(),
        None => {
            let mut g: Value = get!(s, "generator");
            let (id, version, Id(seed)): (String, u32, Id) =
                (get!(g, "id"), get!(g, "version"), get!(g, "seed"));
            let g = Generator::new(&id, version, seed, get!(g, "params"));
            g.ok_or_else(|| no("generator"))?
        }
    };
    Ok(Setup {
        id: get!(s, "id"),
        scenario: get!(s, "scenario"),
        mode: get!(s, "mode"),
        height: get!(s, "height"),
        slots: get!(s, "slots"),
        stock: get!(s, "stock"),
        generator,
    })
}
// Splits the fed lines without reading the values: `Sim::load` compares each of those
// byte for byte with what it writes itself.
fn records(feed: &[u8]) -> Option<Vec<(&str, &[u8])>> {
    if feed.is_empty() {
        return Some(vec![]);
    }
    let lines = feed.strip_suffix(b"\n")?.split(|&b| b == b'\n');
    let record = |line| -> Option<(&str, &[u8])> {
        let line = <[u8]>::strip_prefix(line, b"[\"")?;
        let end = line.iter().position(|&b| b == b'"')?;
        let rest = line[end..].strip_prefix(b"\",[\"")?;
        let rev = rest.windows(3).position(|w| w == b"\"],")?;
        let value = rest[rev + 3..].strip_suffix(b"]")?;
        Some((std::str::from_utf8(&line[..end]).ok()?, value))
    };
    lines.map(record).collect()
}

fn run(mut cmd: Value, world: &mut Option<World>) -> Result<Value, Value> {
    let op: String = get!(cmd, "op");
    match op.as_str() {
        "new" => {
            let content = content(&mut cmd)?;
            let drawn = drawn(&mut cmd, &content)?;
            let setup = setup(get!(cmd, "setup"), drawn.as_ref())?;
            let land = match drawn {
                Some(land) => Box::new(land),
                None => ground(&content, &setup.generator).map_err(no)?,
            };
            let sim = Sim::new(content, setup).map_err(no)?;
            *world = Some(World::new(sim, land));
            return Ok(Value::Null);
        }
        "packs" => return Ok(json!(content(&mut cmd)?.packs)),
        "load" | "upgrade" => {
            let feed = FEED.take();
            let content = content(&mut cmd)?;
            let (scenario, slots): (String, u64) = (get!(cmd, "scenario"), get!(cmd, "slots"));
            let records = records(&feed).ok_or_else(|| no("lines"))?;
            if op == "upgrade" {
                if let Some((_, text)) = records.iter().find(|r| r.0 == "world") {
                    let fail = |why| {
                        damaged(Damage {
                            key: "world".into(),
                            why,
                            missing: vec![],
                        })
                    };
                    let header: Value = serde_json::from_slice(text).map_err(|_| fail("form"))?;
                    // A later format can carry fields our strict decoder has never seen.
                    if header["format"].as_u64().is_some_and(|v| v > FORMAT as u64)
                        || header["rules"].as_u64().is_some_and(|v| v > RULES as u64)
                    {
                        return Err(fail("version"));
                    }
                    if header["packs"] != json!(content.packs) {
                        let g = Generator::of(text).map_err(fail)?;
                        let make = |c: &Content| -> Result<Box<dyn Terrain>, &'static str> {
                            if let Some(land) =
                                drawn(&mut cmd.clone(), c).map_err(|_| "generator")?
                            {
                                return Ok(Box::new(land));
                            }
                            ground(c, &g)
                        };
                        let releases: Vec<Release> =
                            serde_json::from_str(RELEASES).map_err(|_| fail("content"))?;
                        let result = Sim::upgrade(
                            content.clone(),
                            &scenario,
                            slots,
                            &records,
                            &releases,
                            make,
                        );
                        let (sim, report) = result.map_err(|e| match e {
                            UpgradeError::Damage(d) => damaged(d),
                            UpgradeError::Unknown => fail("content"),
                            UpgradeError::Blocked(items) => {
                                json!({"error":"record","key":"world","why":"content","items":items})
                            }
                        })?;
                        *world = Some(World::new(sim, make(&content).map_err(fail)?));
                        return Ok(json!(report));
                    }
                }
            }
            let land: Box<dyn Terrain> = match drawn(&mut cmd, &content)? {
                Some(land) => Box::new(land),
                None => {
                    let text = records.iter().find(|r| r.0 == "world").map(|r| r.1);
                    let of = |text| ground(&content, &Generator::of(text)?);
                    text.map_or(Err("missing"), of).map_err(|why| {
                        damaged(Damage {
                            key: "world".into(),
                            why,
                            missing: vec![],
                        })
                    })?
                }
            };
            let sim = Sim::load(content, &scenario, slots, &*land, records).map_err(damaged)?;
            *world = Some(World::new(sim, land));
            return Ok(Value::Null);
        }
        _ => {}
    }
    let World {
        sim,
        land,
        view,
        dump,
    } = world.as_mut().ok_or_else(|| no("uninitialized"))?;
    let land = &**land;
    // Doing something with a tool only has something to tell when that broke.
    let broke = |tool: Option<String>| tool.map_or(Value::Null, |id| json!({"broke":id}));
    Ok(match op.as_str() {
        "place" => {
            let edits: Vec<Value> = get!(cmd, "edits");
            let edit = |mut e: Value| -> Result<Edit, Value> {
                let turned = |v: &Value| match v {
                    Value::Null => Ok(0),
                    v => v
                        .as_u64()
                        .and_then(|n| n.try_into().ok())
                        .ok_or_else(|| no("format")),
                };
                Ok(Edit {
                    rot: turned(&e["rot"])?,
                    links: turned(&e["links"])?,
                    at: get!(e, "at"),
                    id: get!(e, "id"),
                })
            };
            let edits = edits.into_iter().map(edit).collect::<Result<Vec<_>, _>>()?;
            broke(sim.place_with(&edits, tool(&cmd)?, land).map_err(refused)?)
        }
        "undo" => {
            sim.undo(land).map_err(refused)?;
            Value::Null
        }
        "port" => {
            let config: Option<Config> = get!(cmd, "config");
            sim.port(get!(cmd, "at"), get!(cmd, "face"), config.as_ref())
                .map_err(refused)?;
            Value::Null
        }
        "hatch" => {
            let hatch: Option<String> = get!(cmd, "hatch");
            let (at, face): (Pos, u8) = (get!(cmd, "at"), get!(cmd, "face"));
            let done = sim.hatch_with(at, face, hatch.as_deref(), tool(&cmd)?);
            broke(done.map_err(refused)?)
        }
        "stop" => {
            let at: Pos = get!(cmd, "at");
            sim.stop(at, get!(cmd, "stopped")).map_err(refused)?;
            Value::Null
        }
        "take" | "put" => {
            let at: Pos = get!(cmd, "at");
            let (resource, amount): (String, u32) = (get!(cmd, "resource"), get!(cmd, "amount"));
            let moved = match op == "take" {
                true => sim.take(at, &resource, amount),
                false => sim.put(at, &resource, amount),
            };
            json!(moved.map_err(refused)?)
        }
        "craft" => {
            let craft: String = get!(cmd, "craft");
            sim.craft(&craft, get!(cmd, "count")).map_err(refused)?;
            Value::Null
        }
        "cancel" => {
            sim.cancel(get!(cmd, "id")).map_err(refused)?;
            Value::Null
        }
        "gather" => {
            let at: Pos = get!(cmd, "at");
            sim.gather(at, tool(&cmd)?, land).map_err(refused)?;
            Value::Null
        }
        "deliver" => {
            let quest: String = get!(cmd, "quest");
            sim.deliver(&quest).map_err(refused)?;
            Value::Null
        }
        "give" | "vanish" => {
            let (resource, amount): (String, u32) = (get!(cmd, "resource"), get!(cmd, "amount"));
            let moved = match op == "give" {
                true => sim.give(&resource, amount),
                false => sim.vanish(&resource, amount),
            };
            json!(moved.map_err(refused)?)
        }
        "player" => sim.player(),
        // By any cell of it, or by its id.
        "inspect" => {
            if cmd.get("id").is_some() {
                let id: Id = get!(cmd, "id");
                sim.inspect(id)
            } else {
                let at: Pos = get!(cmd, "at");
                sim.inspect(at)
            }
        }
        "step" => {
            let ticks: u32 = get!(cmd, "ticks");
            for _ in 0..ticks {
                let rounds = sim.step();
                if let Some(view) = view {
                    view.stepped(sim, &rounds)
                }
            }
            Value::Null
        }
        "digest" => {
            let mut all = Digest::default();
            for (key, text) in sim.records() {
                all.add(&key.to_string(), text.as_bytes()).map_err(no)?
            }
            json!(all.finish())
        }
        // Read all of it with `open_dump`, whatever becomes of the batches meanwhile.
        "dump" => {
            let keys = sim.keys();
            let count = keys.len().to_string();
            *dump = Some(Dump {
                keys: keys.into_iter(),
                line: vec![],
                at: 0,
                changed: false,
            });
            json!({"tick":Id(sim.tick()),"count":count})
        }
        "initial" => {
            let (Id(epoch), Id(request)) = (get!(cmd, "epoch"), get!(cmd, "request"));
            boundary(sim.initial(epoch, request).map_err(no)?)
        }
        "resume" => {
            let (Id(epoch), at): (Id, String) = (get!(cmd, "epoch"), get!(cmd, "seq"));
            let head = Head {
                seq: seq(&at)?,
                digest: get!(cmd, "digest"),
            };
            sim.resume(epoch, head).map_err(no)?;
            Value::Null
        }
        "freeze" => {
            let (Id(epoch), Id(request)) = (get!(cmd, "epoch"), get!(cmd, "request"));
            json!(sim.freeze(epoch, request).map_err(no)?.map(boundary))
        }
        // Storage names the job and the sealed batch at the same moment.
        "seal" => {
            let id = identity(get!(cmd, "id"))?;
            sim.bind(id.epoch, id.request, id.batch).map_err(no)?;
            sim.seal(&id).map_err(no)?;
            Value::Null
        }
        "ack" => json!(match sim.ack(&identity(get!(cmd, "id"))?) {
            Ack::Applied => "applied",
            Ack::Duplicate => "duplicate",
            Ack::Old => "old",
            Ack::Future => "future",
            Ack::Mismatch => "mismatch",
            Ack::Unsealed => "unsealed",
            Ack::Lost => "lost",
        }),
        "unknown" => {
            sim.unknown().map_err(no)?;
            Value::Null
        }
        "fail" => {
            sim.fail().map_err(no)?;
            Value::Null
        }
        "rebind" => {
            sim.rebind().map_err(no)?;
            Value::Null
        }
        "reset" => {
            let Id(epoch) = get!(cmd, "epoch");
            sim.reset(epoch).map_err(no)?;
            Value::Null
        }
        _ => return Err(no("command")),
    })
}
// The same, noticing when the world is no longer the one that is being read out. To freeze a
// batch counts as a change for storage, but changes nothing in any record.
fn call(cmd: Value, world: &mut Option<World>) -> Result<Value, Value> {
    let saving = matches!(cmd["op"].as_str(), Some("initial" | "freeze"));
    let change = |w: &Option<World>| w.as_ref().map(|w| w.sim.status().change);
    let was = change(world);
    let reply = run(cmd, world);
    if !saving && change(world) != was {
        if let Some(d) = world.as_mut().and_then(|w| w.dump.as_mut()) {
            d.changed = true
        }
    }
    reply
}
// Every reply says where the world stands now, so nobody has to ask after each command.
#[no_mangle]
pub extern "C" fn open_call() -> usize {
    let cmd = INPUT.with_borrow(|buf| serde_json::from_slice(buf).map_err(|_| no("format")));
    let reply = SIM.with_borrow_mut(|world| {
        let mut reply = match cmd.and_then(|cmd| call(cmd, world)) {
            Ok(value) => json!({"value":value}),
            Err(error) => error,
        };
        if let Some(World { sim, .. }) = world {
            let s = sim.status();
            reply["now"] = json!({
                "tick":Id(sim.tick()),"dirty":s.dirty,"change":Id(s.change),"bytes":s.bytes,
                // None at rest: then a step does nothing and the clock can be stopped.
                "pending":sim.pending().map(Id),"undo":sim.has_undo()
            });
        }
        reply
    });
    OUTPUT.with_borrow_mut(|buf| {
        buf.clear();
        serde_json::to_writer(&mut *buf, &reply).unwrap();
        buf.len()
    })
}
// The next piece of the records to load, cut anywhere.
#[no_mangle]
pub extern "C" fn open_feed() {
    INPUT.with_borrow(|buf| FEED.with_borrow_mut(|feed| feed.extend_from_slice(buf)))
}
// Throw away what was fed, when the rest of it is not coming.
#[no_mangle]
pub extern "C" fn open_drop() {
    FEED.take();
}
// The next lines of the frozen batch: about `budget` bytes, a large value with its line
// around it a little more. Nothing left gives 0, a failure minus the length of its name.
#[no_mangle]
pub extern "C" fn open_encode(budget: usize) -> isize {
    lines(SIM.with_borrow_mut(|world| {
        let World { sim, .. } = world.as_mut().ok_or("uninitialized")?;
        sim.encode(budget).map(Chunk::into_lines)
    }))
}
// The next `budget` bytes of the whole world, after the command `dump`, the same way. The
// name of the failure is `changed` once anything was done to the world since: start again.
#[no_mangle]
pub extern "C" fn open_dump(budget: usize) -> isize {
    lines(SIM.with_borrow_mut(|world| {
        let World { sim, dump, .. } = world.as_mut().ok_or("uninitialized")?;
        dump.as_mut().ok_or("idle")?.read(sim, budget)
    }))
}
fn lines(part: Result<Vec<u8>, &'static str>) -> isize {
    OUTPUT.with_borrow_mut(|buf| match part {
        Ok(bytes) => {
            *buf = bytes;
            buf.len() as isize
        }
        Err(why) => {
            *buf = why.into();
            -(buf.len() as isize)
        }
    })
}

// Start looking at the world there is, from the beginning. Gives 0, or -1 without a world.
#[no_mangle]
pub extern "C" fn open_view_start(session: u32) -> i32 {
    SIM.with_borrow_mut(|world| match world {
        Some(World { sim, view, .. }) => {
            *view = Some(Viewer::new(sim, session));
            0
        }
        None => -1,
    })
}
// Room for `len` bytes of commands.
#[no_mangle]
pub extern "C" fn open_view_reserve(len: usize) -> *mut u8 {
    ASKED.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}
// Carry out the commands that were written there. Gives 0, or -1 where they cannot be read
// or nobody looks, and then none of them was carried out.
#[no_mangle]
pub extern "C" fn open_view_call() -> i32 {
    SIM.with_borrow_mut(|world| {
        let Some(World {
            sim,
            view: Some(view),
            ..
        }) = world
        else {
            return -1;
        };
        let done = ASKED.with_borrow(|buf| view.call(sim, buf));
        done.map_or(-1, |()| 0)
    })
}
// The next packet: its length, -1 where some work was done and there is more of it, or 0
// where there is nothing to do. `now` is in milliseconds, of any clock that does not go back.
#[no_mangle]
pub extern "C" fn open_view_next(now: f64) -> isize {
    let next = SIM.with_borrow_mut(|world| match world {
        Some(World {
            sim,
            land,
            view: Some(view),
            ..
        }) => view.next(sim, &**land, now),
        _ => Next::Nothing,
    });
    match next {
        Next::Packet(bytes) => {
            let len = bytes.len() as isize;
            SHOWN.set(bytes);
            len
        }
        Next::Worked => -1,
        Next::Nothing => 0,
    }
}
// Where the last packet is, until the next one is asked for.
#[no_mangle]
pub extern "C" fn open_view_output() -> *const u8 {
    SHOWN.with_borrow(|buf| buf.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }
    // An interface asks for things by name and reads the answers by name.
    #[test]
    fn playing_by_commands() {
        let packs = json!([
            pack(include_str!("../../sim-core/tests/data/open/pack.json")),
            pack(include_str!("../../sim-core/tests/data/open/play.json")),
        ]);
        let yard = pack(include_str!("../../sim-core/tests/data/open/yard.json"));
        let land = json!({"name":"start","scenario":yard,"corner":[-9,26]});
        let setup = json!({
            "id":"w","scenario":"yard","mode":"creative","height":4,"slots":14,
            "stock":{"play:log":6,"play:flint":4}
        });
        let mut world = None;
        let mut ask = |cmd: Value| run(cmd, &mut world);
        let new = json!({"op":"new","packs":packs,"setup":setup,"land":land});
        assert_eq!(ask(new), Ok(Value::Null));
        let at = |x: i32, y: i32| json!({"x":x - 9,"y":y + 26,"z":0});
        let bench = json!([{"at":at(5, 5),"id":"play:bench"}]);
        assert_eq!(ask(json!({"op":"place","edits":bench})), Ok(Value::Null));
        for (id, n) in [("play:mallet", 1), ("play:flint_pick", 1)] {
            let give = json!({"op":"give","resource":id,"amount":n});
            assert_eq!(ask(give), Ok(json!(1)));
        }
        let craft = json!({"op":"craft","craft":"play:make_hammer","count":1});
        assert_eq!(ask(craft), Ok(Value::Null));
        let gather = json!({"op":"gather","at":at(10, 1),"tool":"play:flint_pick"});
        assert_eq!(ask(gather), Ok(Value::Null));
        ask(json!({"op":"step","ticks":1})).unwrap();
        let p = ask(json!({"op":"player"})).unwrap();
        assert_eq!(p["stock"]["play:flint"], 2);
        assert_eq!(p["tools"], json!({"play:flint_pick":[5],"play:mallet":[2]}));
        assert_eq!((&p["slots"], &p["used"]), (&json!(14), &json!(4)));
        let rods = json!({"id":1,"craft":"play:make_rod","count":1,"left":2,"owed":{}});
        assert_eq!((&p["queue"][0], &p["wait"]), (&rods, &Value::Null));
        assert_eq!(
            (&p["gathering"]["left"], &p["harvest"]),
            (&json!(2), &Value::Null)
        );
        ask(json!({"op":"step","ticks":5})).unwrap();
        let p = ask(json!({"op":"player"})).unwrap();
        assert_eq!(p["harvest"]["gone"], true);
        assert_eq!(p["harvest"]["origin"], at(10, 1));
        assert_eq!(p["harvest"]["tick"], "3");
        let bench = ask(json!({"op":"inspect","at":at(5, 5)})).unwrap();
        assert_eq!(
            (&bench["machine"], &bench["id"]),
            (&json!("play:bench"), &json!("1"))
        );
        assert_eq!(ask(json!({"op":"inspect","id":"1"})), Ok(bench));
        assert_eq!(ask(json!({"op":"inspect","at":at(0, 0)})), Ok(Value::Null));
        // Two uses, and the second one is told about.
        let mut tear = |cmd: Value| {
            let edit = json!([{"at":at(5, 5),"id":cmd}]);
            ask(json!({"op":"place","edits":edit,"tool":"play:mallet"}))
        };
        assert_eq!(tear(Value::Null), Ok(Value::Null));
        assert_eq!(tear(json!("play:bench")), Ok(Value::Null));
        assert_eq!(tear(Value::Null), Ok(json!({"broke":"play:mallet"})));
        let cancel = ask(json!({"op":"cancel","id":7}));
        assert_eq!(cancel, Err(json!({"error":"order","missing":[]})));
        assert_eq!(ask(json!({"op":"gather","at":at(1, 5)})), Ok(Value::Null));
        let vanish = json!({"op":"vanish","resource":"play:log","amount":99});
        assert!(ask(vanish).unwrap().as_u64().unwrap() > 0);
        let deliver = ask(json!({"op":"deliver","quest":"play:q4"}));
        assert_eq!(deliver, Err(json!({"error":"cost","missing":[]})));
        assert_eq!(ask(json!({"op":"rebind"})), Err(json!({"error":"idle"})));
        ask(json!({"op":"initial","epoch":"1","request":"0"})).unwrap();
        assert_eq!(ask(json!({"op":"rebind"})), Ok(Value::Null));
    }
    // Every reply says when something happens next, so that the clock can stop and start.
    #[test]
    fn whether_the_world_is_at_rest() {
        let base = pack(include_str!("../../../public/mods/base.json"));
        let ask = |cmd: Value| -> Value {
            INPUT.set(cmd.to_string().into_bytes());
            open_call();
            OUTPUT.with_borrow(|buf| serde_json::from_slice(buf).unwrap())
        };
        assert_eq!(ask(json!({"op":"player"}))["now"], Value::Null);
        let at = json!({"x":0,"y":0,"z":9});
        ask(json!({"op":"new","packs":[base],"setup":{
            "id":"w","scenario":"s","mode":"sandbox","height":64,"slots":9,"stock":null,
            "generator":{"id":"bare","version":1,"seed":"5","params":{}}
        }}));
        let step = json!({"op":"step","ticks":2000});
        let now = ask(step.clone())["now"].take();
        assert_eq!((&now["tick"], &now["pending"]), (&json!("0"), &Value::Null));
        // A miner needs nothing but to be there, and goes on until it is stopped.
        let edits = json!([{"at":at,"id":"base:miner"}]);
        let now = ask(json!({"op":"place","edits":edits}))["now"].take();
        assert_eq!((&now["tick"], &now["pending"]), (&json!("0"), &json!("1")));
        ask(json!({"op":"step","ticks":1}));
        ask(json!({"op":"stop","at":at,"stopped":true}));
        let now = ask(step.clone())["now"].take();
        assert_eq!(now["pending"], Value::Null);
        assert_ne!(now["tick"], "0");
        assert_eq!(ask(step)["now"]["tick"], now["tick"]);
    }
    // A saved world stands on the land it says, or it is not opened.
    #[test]
    fn the_ground_of_a_saved_world() {
        let base = pack(include_str!("../../../public/mods/base.json"));
        let g = |version: u32| {
            json!({
                "id":"wild","version":version,"seed":"5",
                "params":{"template":{"id":"start","version":1}}
            })
        };
        let new = |g: Value| {
            json!({"op":"new","packs":[base],"setup":{
                "id":"w","scenario":"s","mode":"sandbox","height":64,"slots":9,"stock":null,
                "generator":g
            }})
        };
        let mut world = None;
        assert_eq!(run(new(g(2)), &mut world), Err(no("version")));
        let odd = json!({"id":"dunes","version":1,"seed":"5","params":{}});
        assert_eq!(run(new(odd), &mut world), Err(no("generator")));
        assert!(world.is_none());
        run(new(g(1)), &mut world).unwrap();
        // The river of the start, which is not there on bare ground.
        let wet =
            json!({"op":"place","edits":[{"at":{"x":-27,"y":-32,"z":0},"id":"base:item_pipe"}]});
        assert_eq!(run(wet.clone(), &mut world).unwrap_err()["error"], "floor");
        let lines = |change: [&str; 2]| {
            let records = world.as_ref().unwrap().sim.records();
            let lines = records.iter().map(|(k, v)| {
                format!(
                    "[\"{k}\",[\"1\",\"0\"],{}]\n",
                    v.replace(change[0], change[1])
                )
            });
            lines.collect::<String>()
        };
        let load = |text: String| {
            FEED.set(text.into_bytes());
            let mut world = None;
            let cmd = json!({"op":"load","packs":[base],"scenario":"s","slots":9});
            run(cmd, &mut world).map(|_| world)
        };
        let mut again = load(lines(["", ""])).ok().unwrap();
        assert_eq!(run(wet, &mut again).unwrap_err()["error"], "floor");
        for (change, why) in [
            (
                ["\"version\":1},\"height", "\"version\":2},\"height"],
                "version",
            ),
            (["\"wild\"", "\"mild\""], "generator"),
            (["\"seed\":\"5\"", "\"seed\":5"], "form"),
        ] {
            let refused = load(lines(change)).err().unwrap();
            assert_eq!(
                (&refused["key"], &refused["why"]),
                (&json!("world"), &json!(why))
            );
        }
    }
    // Everything comes out, in pieces, as it stood when that was asked for, and whatever
    // storage does in between.
    #[test]
    fn the_whole_world_from_memory() {
        let base = pack(include_str!("../../../public/mods/base.json"));
        let new = json!({"op":"new","packs":[base],"setup":{
            "id":"w","scenario":"s","mode":"sandbox","height":64,"slots":9,"stock":null,
            "generator":{"id":"bare","version":1,"seed":"5","params":{}}
        }});
        let mut world = None;
        call(new, &mut world).unwrap();
        let chests: Vec<Value> = (0..30)
            .map(|i| json!({"at":{"x":i * 40 - 300,"y":i,"z":0},"id":"base:chest"}))
            .collect();
        call(json!({"op":"place","edits":chests}), &mut world).unwrap();
        let read = |world: &mut Option<World>, budget| {
            let World { sim, dump, .. } = world.as_mut().unwrap();
            dump.as_mut().unwrap().read(sim, budget)
        };
        let records = world.as_ref().unwrap().sim.records();
        let want: String = records
            .iter()
            .map(|(k, v)| format!("[\"{k}\",[\"1\",\"0\"],{v}]\n"))
            .collect();
        let start = json!({"op":"dump"});
        for budget in [7, 1000, 1 << 20] {
            let reply = call(start.clone(), &mut world).unwrap();
            let count = records.len().to_string();
            assert_eq!(reply, json!({"tick":"0","count":count}));
            let mut text = vec![];
            loop {
                let part = read(&mut world, budget).unwrap();
                assert!(part.len() <= budget);
                if part.is_empty() {
                    break;
                }
                text.extend(part)
            }
            assert_eq!(String::from_utf8(text).unwrap(), want);
            assert_eq!(read(&mut world, budget), Ok(vec![]));
        }
        // Asking, saving, losing the right to write and being refused change nothing.
        let at = json!({"x":-300,"y":0,"z":0});
        let quiet = [
            json!({"op":"initial","epoch":"1","request":"1"}),
            json!({"op":"inspect","at":at}),
            json!({"op":"place","edits":[{"at":at,"id":"base:chest"}]}),
            json!({"op":"reset","epoch":"2"}),
            json!({"op":"stop","at":at,"stopped":true}),
        ];
        call(start.clone(), &mut world).unwrap();
        let mut text = read(&mut world, 100).unwrap();
        for cmd in quiet {
            call(cmd, &mut world).ok();
            text.extend(read(&mut world, 100).unwrap())
        }
        text.extend(read(&mut world, 1 << 20).unwrap());
        assert_eq!(String::from_utf8(text).unwrap(), want);
        // A change does, and it stays that way until it is started again.
        FEED.set(want.into_bytes());
        let load = json!({"op":"load","packs":[base],"scenario":"s","slots":9});
        call(load, &mut world).unwrap();
        assert!(world.as_ref().unwrap().dump.is_none());
        call(start.clone(), &mut world).unwrap();
        read(&mut world, 100).unwrap();
        call(json!({"op":"stop","at":at,"stopped":true}), &mut world).unwrap();
        assert_eq!(read(&mut world, 100), Err("changed"));
        call(json!({"op":"inspect","at":at}), &mut world).unwrap();
        assert_eq!(read(&mut world, 100), Err("changed"));
        call(start, &mut world).unwrap();
        assert_eq!(read(&mut world, 0), Err("budget"));
        assert_eq!(read(&mut world, 9).unwrap().len(), 9);
    }
    #[test]
    fn lines_are_split_without_reading_the_values() {
        let text = "[\"a/1\",[\"1\",\"2\"],{\"b\":\"\\\"],é\"}]\n[\"world\",[\"12\",\"0\"],{}]\n";
        let all = records(text.as_bytes()).unwrap();
        let want: [(&str, &[u8]); 2] =
            [("a/1", "{\"b\":\"\\\"],é\"}".as_bytes()), ("world", b"{}")];
        assert_eq!(all, want);
        assert_eq!(records(b""), Some(vec![]));
        // Cut short anywhere, or anything missing, is no line at all.
        for end in 1..text.len() {
            let cut = records(&text.as_bytes()[..end]);
            assert!(cut.is_none() || cut.unwrap().len() == 1, "{end}");
        }
        for bad in [
            "\n",
            "[a,[\"1\",\"2\"],{}]\n",
            "[\"a\",null,{}]\n",
            "[\"a\",[\"1\",\"2\"],{}\n",
        ] {
            assert_eq!(records(bad.as_bytes()), None, "{bad}");
        }
    }
}
