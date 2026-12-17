// What a tick costs in a large world most of which has nothing to do, and how much of it
// a save would have to write. Not a test of behaviour: run it by name, in release, and
// read the numbers.
//   node scripts/core.js test -p sim-core --release --test open_pace -- --ignored --nocapture
mod open_kit;
use open_kit::*;
use serde_json::json;
use sim_core::open::*;
use std::time::Instant;

const ITEM: &str = "mini:item_pipe";
const CRATE: &str = "mini:crate";
const PRESS: &str = "mini:press";
const WELL: &str = "mini:well";
const ORE: &str = "mini:ore";

struct Plan {
    // Lines that run: a store of ore, a pipe, a press with a well on it, a pipe, a store.
    lines: i32,
    // Rows of a thousand empty stores with a pipe between each two.
    rows: i32,
    // Presses by themselves, with nothing to work on.
    lone: i32,
    // Stores in one row that ore trickles down: the largest domain that is busy.
    trunk: i32,
}
fn place(sim: &mut Sim, edits: &mut Vec<Edit>) {
    if !edits.is_empty() {
        sim.place(edits, &Bare).unwrap();
        sim.collect();
        edits.clear()
    }
}
// The world, and how many machines and pipes it has.
fn world_of(plan: &Plan) -> (Sim, usize, usize) {
    let content = mini();
    let mut sim = sandbox(&content, 2);
    let mut edits = vec![];
    let mut fed = vec![];
    let (mut machines, mut pipes) = (0, 0);
    for i in 0..plan.lines {
        let (x, y) = ((i % 50) * 8, (i / 50) * 4);
        fed.push((at(x, y, 0), 400));
        edits.extend([
            build(at(x, y, 0), CRATE, 0),
            pipe(at(x + 1, y, 0), ITEM, E | W),
            build(at(x + 2, y, 0), PRESS, 0),
            // Turned so that its outlet looks south, onto the press.
            build(at(x + 3, y - 1, 0), WELL, 1),
            pipe(at(x + 4, y + 1, 0), ITEM, E | W),
            build(at(x + 5, y + 1, 0), CRATE, 0),
        ]);
        machines += 4;
        pipes += 2;
        if edits.len() >= 300 {
            place(&mut sim, &mut edits)
        }
    }
    place(&mut sim, &mut edits);
    for row in 0..plan.rows {
        for i in 0..1000 {
            let (x, y) = (i * 2, -10 - row * 2);
            edits.push(build(at(x, y, 0), CRATE, 0));
            edits.push(pipe(at(x + 1, y, 0), ITEM, E | W));
            if edits.len() >= 200 {
                place(&mut sim, &mut edits)
            }
        }
        machines += 1000;
        pipes += 1000;
        place(&mut sim, &mut edits);
    }
    for i in 0..plan.lone {
        let (x, y) = ((i % 200) * 3, 100_000 + (i / 200) * 3);
        edits.push(build(at(x, y, 0), PRESS, 0));
        if edits.len() >= 300 {
            place(&mut sim, &mut edits)
        }
    }
    machines += plan.lone as usize;
    place(&mut sim, &mut edits);
    for i in 0..plan.trunk {
        let (x, y) = (i * 2, -100_000);
        edits.push(build(at(x, y, 0), CRATE, 0));
        edits.push(pipe(at(x + 1, y, 0), ITEM, E | W));
        if i % 10 == 0 {
            fed.push((at(x, y, 0), 1000))
        }
        if edits.len() >= 200 {
            place(&mut sim, &mut edits)
        }
    }
    machines += plan.trunk as usize;
    pipes += plan.trunk as usize;
    place(&mut sim, &mut edits);
    // Ore from nowhere: no factory stock holds this much.
    let mut records = sim.records();
    for (spot, n) in fed {
        let key = Key::Machine(id_at(&sim, spot));
        let mut m = json_of(&records[&key]);
        let slots = m["slots"].as_array_mut().unwrap();
        let slot = slots.iter_mut().find(|s| s["resource"] == ORE).unwrap();
        slot["stock"] = json!(n);
        records.insert(key, m.to_string());
    }
    (load(&content, &records).unwrap(), machines, pipes)
}
struct Pace {
    mean: f64,
    p99: f64,
    // Records a save every second would write, and their bytes, per second.
    keys: f64,
    bytes: f64,
    ticks: u64,
}
fn run(sim: &mut Sim, warm: u32, seconds: u32) -> Pace {
    for _ in 0..warm {
        sim.step();
    }
    sim.collect();
    let from = sim.tick();
    let mut times = vec![];
    let (mut keys, mut bytes) = (0usize, 0usize);
    for _ in 0..seconds {
        for _ in 0..20 {
            let start = Instant::now();
            sim.step();
            times.push(start.elapsed().as_secs_f64() * 1e6)
        }
        for key in sim.collect() {
            keys += 1;
            bytes += sim.record(&key).map_or(0, |r| r.len())
        }
    }
    times.sort_by(|a, b| a.total_cmp(b));
    Pace {
        mean: times.iter().sum::<f64>() / times.len() as f64,
        p99: times[times.len() * 99 / 100],
        keys: keys as f64 / seconds as f64,
        bytes: bytes as f64 / seconds as f64,
        ticks: sim.tick() - from,
    }
}
fn report(name: &str, plan: &Plan) -> f64 {
    let start = Instant::now();
    let (mut sim, machines, pipes) = world_of(plan);
    let built = start.elapsed().as_secs_f64();
    let p = run(&mut sim, 400, 30);
    // The lines are at work all the while, and what is at rest has no clock to run.
    if plan.lines > 0 {
        assert_eq!(p.ticks, 600);
        assert!(stock(&sim, at(5, 1, 0), "mini:plate") > 20);
    } else {
        assert_eq!(p.ticks, 0);
    }
    println!("{name}: {machines} machines, {pipes} pipes, built in {built:.1} s");
    println!(
        "  a tick {:.0} us on average, {:.0} us at the 99th of a hundred, over {} ticks",
        p.mean, p.p99, p.ticks
    );
    println!(
        "  {:.0} records and {:.0} bytes a second to save",
        p.keys, p.bytes
    );
    p.mean
}
#[test]
#[ignore]
fn the_cost_of_a_tick_in_a_world_mostly_at_rest() {
    let whole = Plan {
        lines: 2500,
        rows: 10,
        lone: 10000,
        trunk: 500,
    };
    let all = report("all of it", &whole);
    let rest = report("without the trunk", &Plan { trunk: 0, ..whole });
    println!(
        "  the trunk, the largest busy domain, takes {:.0}% of a tick",
        (1.0 - rest / all) * 100.0
    );
    report(
        "only what is at rest",
        &Plan {
            lines: 0,
            rows: 10,
            lone: 10000,
            trunk: 0,
        },
    );
}
