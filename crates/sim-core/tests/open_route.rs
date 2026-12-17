// The route of `route.rs`, from an empty stock to the first LV machine, played on the old
// core and the new one at once, with a clock that never rests as the old one has it. Then
// the new one does it all again by itself and lets the world rest, beside a copy that
// takes every tick the plain way, and again stopped at random moments and started from
// what had been saved; all of them end in the same state.
mod open_kit;

mod route {
    // What the included file knows as the old core is both of them.
    mod sim_core {
        pub mod factory {
            pub use ::sim_core::factory::{Registry, Scenario};
            pub mod live {
                pub use super::super::super::super::both::Both as Live;
            }
        }
    }
    include!("route.rs");
}

mod both {
    use super::open_kit::{disk::*, play::*, *};
    use serde_json::{json, Value};
    use sim_core::{
        factory::{Registry, Scenario},
        open::*,
    };
    use std::time::Instant;

    const SLOTS: u64 = 60;
    fn packs() -> Vec<Value> {
        let demo = json_of(include_str!("../../../public/mods/demo.json"));
        vec![base_pack(), demo]
    }
    fn start() -> Value {
        json_of(include_str!("../../../public/start.json"))
    }

    pub struct Both {
        twin: Twin,
        ended: Option<Value>,
    }
    impl Both {
        pub fn new(_: Registry, _: Scenario, _: Option<Value>) -> Result<Self, String> {
            let twin = Twin::new(&packs(), &start(), [-32, -32], Mode::Normal);
            Ok(Self { twin, ended: None })
        }
        // A machine fed through pipes with more than one way to go may be a delivery ahead
        // on one side, so a slot holds what it holds in both.
        pub fn status(&self, cell: Option<usize>) -> Value {
            let mut old = self.twin.live.status(cell);
            if let Some(cell) = cell {
                let new = self.twin.sim.inspect(self.twin.pos(cell));
                for (id, slot) in old["slots"].as_object_mut().unwrap() {
                    let [a, b] = [&*slot, &new["slots"][id]].map(|s| s["stock"].as_u64().unwrap());
                    slot["stock"] = json!(a.min(b))
                }
            }
            old
        }
        pub fn gather(&mut self, cell: usize, tool: Option<&str>) -> Result<Value, String> {
            let at = self.twin.pos(cell);
            self.twin.run(Do::Gather(at, tool.map(str::to_owned)))
        }
        pub fn order(&mut self, craft: &str, n: u32) -> Result<Value, String> {
            self.twin.run(Do::Craft(craft.into(), n))
        }
        pub fn step(&mut self) {
            self.twin.run(Do::Step).unwrap();
            let end = self.twin.sim.harvest();
            let end = end.filter(|h| h.tick == self.twin.sim.tick());
            self.ended = end.map(Harvest::view).or(self.ended.take())
        }
        pub fn harvest(&mut self) -> Option<Value> {
            self.ended.take()
        }
        // The old core carries on every fourth tick, the new one every fourth after it was
        // built, which comes to the same when building is kept to those.
        pub fn edit_with(&mut self, cmd: Value, tool: Option<&str>) -> Result<Value, String> {
            while self.twin.sim.tick() % 4 != 0 {
                self.step()
            }
            let edits = cmd["edits"].as_array().unwrap().iter().map(|e| {
                let [cell, kind, links] = [0, 1, 2].map(|i| e[i].as_u64().unwrap() as usize);
                Edit {
                    at: self.twin.pos(cell),
                    id: Some(self.twin.kinds()[kind - 1].clone()),
                    rot: 0,
                    links: links as u8,
                }
            });
            let edits = edits.collect();
            self.twin.run(Do::Place(edits, tool.map(str::to_owned)))
        }
        pub fn carry(
            &mut self,
            cell: usize,
            id: &str,
            n: u32,
            take: bool,
        ) -> Result<Value, String> {
            let at = self.twin.pos(cell);
            let most = |v: Value| {
                let s = &v["slots"][id];
                let [stock, reserved, cap] =
                    ["stock", "reserved", "cap"].map(|k| s[k].as_u64().unwrap() as u32);
                if take {
                    stock
                } else {
                    cap - stock - reserved
                }
            };
            let old = most(self.twin.live.status(Some(cell)));
            let n = n.min(old).min(most(self.twin.sim.inspect(at)));
            let moved = self.twin.run(Do::Carry(at, id.into(), n, take))?;
            Ok(json!({"moved":moved}))
        }
    }
    // The route is over when the game it was played in goes away.
    impl Drop for Both {
        fn drop(&mut self) {
            if std::thread::panicking() {
                return;
            }
            assert!(self.twin.trace.len() > 70_000);
            let t = Instant::now();
            let end = alone(&self.twin.trace);
            println!("alone: {:?}", t.elapsed());
            for seed in [1, 2, 3] {
                let t = Instant::now();
                assert_eq!(again(&self.twin.trace, seed), end, "seed {seed}");
                println!("again {seed}: {:?}", t.elapsed());
            }
        }
    }
    // Everything once more without the old core, so that the world may rest, and beside
    // it the same on a world that asks every machine and walks every domain in every
    // tick. They say and mark the same after everything that is done.
    fn alone(trace: &[Do]) -> String {
        let content = Content::load(packs()).unwrap();
        let (mut sim, land) = scene(&content, &start(), [-32, -32], Mode::Normal);
        let (mut plain, _) = scene(&content, &start(), [-32, -32], Mode::Normal);
        plain.plain();
        let (mut held, mut refused, mut rests) = (0, 0, 0);
        for (i, act) in trace.iter().enumerate() {
            if let Do::Step = act {
                let (tick, next) = (sim.tick(), sim.pending());
                assert_eq!(plain.pending(), next, "act {i}");
                assert_eq!(sim.step(), plain.step(), "act {i}");
                // A world at rest stays as it is, clock and all.
                let rest = next.is_none();
                assert_eq!(sim.tick(), tick + !rest as u64, "act {i}");
                assert!(!rest || sim.dirty().is_empty(), "act {i}");
                rests += rest as usize
            } else {
                let done = act.run(&mut sim, &land);
                assert_eq!(act.run(&mut plain, &land), done, "act {i}");
                held += done.is_ok() as usize;
                refused += done.is_err() as usize
            }
            assert_eq!(sim.dirty(), plain.dirty(), "act {i}");
            for key in sim.dirty() {
                assert_eq!(sim.record(key), plain.record(key), "act {i}, {key}");
            }
            sim.collect();
            plain.collect();
            if i % 5000 == 0 {
                assert_eq!(sim.records(), plain.records(), "act {i}");
            }
        }
        assert_eq!(sim.records(), plain.records());
        println!(
            "alone: {held} commands held, {refused} refused, {rests} steps at rest, tick {}",
            sim.tick()
        );
        // The commands are those of a game whose clock never stood still; nearly all
        // of them hold in this one too.
        assert!(
            held > refused * 20 && rests > 20,
            "{held} {refused} {rests}"
        );
        digest_of(&sim.records())
    }
    // Everything once more, with saves that are sometimes confirmed, sometimes fail, and
    // now and then are all that is left.
    fn again(trace: &[Do], seed: u64) -> String {
        let content = Content::load(packs()).unwrap();
        let (mut sim, land) = scene(&content, &start(), [-32, -32], Mode::Normal);
        let mut rng = Rng(seed);
        let mut disk = Disk::default();
        let mut request = 0;
        let first = sim.initial(1, 0).unwrap();
        let want = sim.records();
        disk.publish(&mut sim, &first, &want);
        let mut saved = 0;
        let (mut i, mut crashes) = (0, 0);
        while i < trace.len() {
            let stop = (i + 1 + rng.below(4000)).min(trace.len());
            while i < stop {
                trace[i].run(&mut sim, &land).unwrap_or_default();
                i += 1;
            }
            request += 1;
            let want = sim.records();
            let Some(batch) = sim.freeze(disk.epoch, request).unwrap() else {
                continue;
            };
            // The world goes on while the batch is written.
            let (mut bytes, at) = (vec![], i);
            loop {
                let chunk = sim.encode(1 + rng.below(9000)).unwrap();
                let done = chunk.done;
                bytes.extend(chunk.into_lines());
                for _ in 0..rng.below(4) {
                    if i < trace.len() {
                        trace[i].run(&mut sim, &land).unwrap_or_default();
                        i += 1;
                    }
                }
                if done {
                    break;
                }
            }
            let lost = rng.below(3) == 0;
            if !lost {
                let id = seal(&mut sim, &batch, &bytes);
                disk.apply(&batch, &bytes, &want);
                saved = at;
                assert_eq!(sim.ack(&id), Ack::Applied);
            }
            if lost || rng.below(3) == 0 {
                let records = disk.records.iter().map(|(k, v)| (k.to_string(), v));
                sim = Sim::load(content.clone(), "yard", SLOTS, &land, records).unwrap();
                assert_eq!(sim.records(), disk.records);
                disk.epoch += 1;
                sim.resume(disk.epoch, disk.head.clone().unwrap()).unwrap();
                i = saved;
                crashes += 1
            }
        }
        assert!(crashes > 8, "{crashes}");
        digest_of(&sim.records())
    }
}
