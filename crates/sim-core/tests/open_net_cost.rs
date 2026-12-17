// What a change of topology costs in a large domain. Not a test of behaviour: run it by
// name, in release, and read the numbers.
//   node scripts/core.js test -p sim-core --target-dir target/f4 --release --test open_net_cost -- --ignored --nocapture --test-threads=1
mod open_kit;
use open_kit::*;
use sim_core::open::*;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::time::Instant;

// Counts the bytes that are allocated, for the bus below.
struct Counted;
static HELD: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let bytes = HELD.fetch_add(l.size(), Relaxed) + l.size();
        if bytes > PEAK.load(Relaxed) {
            PEAK.fetch_max(bytes, Relaxed);
        }
        System.alloc(l)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        HELD.fetch_sub(l.size(), Relaxed);
        System.dealloc(p, l)
    }
}
#[global_allocator]
static ALLOCATOR: Counted = Counted;

const ITEM: &str = "mini:item_pipe";
const CRATE: &str = "mini:crate";

// A row of stores with `run` pipes between each two: one domain.
fn chain(stores: i32, run: i32) -> (Sim, Vec<Pos>) {
    let mut sim = sandbox(&mini(), 2);
    let step = run + 1;
    let mut pipes = vec![];
    // Built in pieces, as a player would, and so that no batch is huge.
    for part in 0..(stores + 99) / 100 {
        let mut edits = vec![];
        for i in (part * 100..stores).take(100) {
            let x = (i - stores / 2) * step;
            edits.push(build(at(x, 0, 0), CRATE, 0));
            for k in 1..=run {
                edits.push(pipe(at(x + k, 0, 0), ITEM, E | W));
                pipes.push(at(x + k, 0, 0))
            }
        }
        sim.place(&edits, &Bare).unwrap();
        sim.collect();
    }
    (sim, pipes)
}
fn domains(sim: &Sim) -> usize {
    let keys = sim.records().into_keys();
    keys.filter(|k| matches!(k, Key::Network(_))).count()
}
// The mean time of one command, in microseconds, over a few places along the row.
fn time(sim: &mut Sim, spots: &[Pos], mut act: impl FnMut(&mut Sim, Pos)) -> f64 {
    let mut spent = 0.0;
    for &at in spots {
        let start = Instant::now();
        act(sim, at);
        spent += start.elapsed().as_secs_f64();
        sim.collect();
    }
    spent * 1e6 / spots.len() as f64
}
fn measure(name: &str, stores: i32, run: i32) {
    let start = Instant::now();
    let (mut sim, pipes) = chain(stores, run);
    let built = start.elapsed().as_secs_f64();
    assert_eq!(domains(&sim), 1);
    let n = pipes.len();
    println!("{name}: {stores} stores, {n} pipes, one domain, built in {built:.2} s");
    let place = |s: &mut Sim, e: Edit| s.place(&[e], &Bare).unwrap();
    let middle: Vec<Pos> = (0..20)
        .map(|i| pipes[n / 2 + i * (run as usize + 3)])
        .collect();
    let ends: Vec<Pos> = (0..20)
        .map(|i| pipes[n - 1 - i * 7 * run as usize])
        .collect();
    let beside = |at: Pos| at.shift([0, 1, 0]).unwrap();
    let far: Vec<Pos> = (0..20).map(|i| at(i * 3, 500, 0)).collect();

    let t = time(&mut sim, &far, |s, at| place(s, pipe(at, ITEM, 0)));
    println!("  {t:8.1} us  a pipe by itself, far from everything");
    let t = time(&mut sim, &middle, |s, at| {
        place(s, pipe(at, ITEM, E | W | S))
    });
    println!("  {t:8.1} us  another open side on a pipe in the middle");
    let t = time(&mut sim, &middle, |s, at| {
        place(s, pipe(beside(at), ITEM, N))
    });
    println!("  {t:8.1} us  a pipe joined to the middle");
    assert_eq!(domains(&sim), 21);
    let t = time(&mut sim, &middle, |s, at| place(s, clear(beside(at))));
    println!("  {t:8.1} us  and taken up again");
    let t = time(&mut sim, &ends, |s, at| {
        place(s, pipe(at, ITEM, W));
        place(s, pipe(at, ITEM, E | W))
    });
    println!("  {t:8.1} us  a cut near the end and the repair, together");
    let t = time(&mut sim, &middle[..1], |s, at| place(s, pipe(at, ITEM, W)));
    println!("  {t:8.1} us  a cut in the middle");
    assert_eq!(domains(&sim), 22);
    let t = time(&mut sim, &middle[..1], |s, at| {
        place(s, pipe(at, ITEM, E | W))
    });
    println!("  {t:8.1} us  and the repair");
    let t = time(&mut sim, &middle, |s, at| {
        place(s, pipe(at, ITEM, W));
        place(s, pipe(at, ITEM, E | W))
    });
    println!("  {t:8.1} us  both, twenty times over");
    assert_eq!(domains(&sim), 21);
    let start = Instant::now();
    for _ in 0..40 {
        sim.step();
        sim.collect();
    }
    let t = start.elapsed().as_secs_f64() * 1e6 / 10.0;
    println!("  {t:8.1} us  a round of the whole domain");
}
#[test]
#[ignore]
fn the_cost_of_a_change_in_ten_thousand() {
    measure("short runs", 5000, 1);
    measure("long runs", 1000, 9);
}

// A bus: stores that send on one side of a trunk of pipe, stores that take on the other.
fn bus(pairs: i32, stride: i32) {
    let pipes = pairs * stride;
    let held = HELD.load(Relaxed);
    PEAK.store(held, Relaxed);
    let start = Instant::now();
    let mut sim = stocked(&mini(), 2, &[("mini:ore", 1000)]);
    let mut edits = vec![];
    for y in 0..pipes {
        edits.push(pipe(at(1, y, 0), ITEM, E | W | N | S));
        if y % stride == 0 {
            edits.extend([build(at(0, y, 0), CRATE, 0), build(at(2, y, 0), CRATE, 0)]);
        }
        if edits.len() >= 60 || y == pipes - 1 {
            sim.place(&edits, &Bare).unwrap();
            sim.collect();
            edits.clear()
        }
    }
    let built = start.elapsed().as_secs_f64();
    assert_eq!(domains(&sim), 1);
    let bytes = HELD.load(Relaxed) - held;
    let middle = at(1, pipes / 2, 0);
    let start = Instant::now();
    sim.place(&[pipe(middle, ITEM, E | W | N)], &Bare).unwrap();
    sim.place(&[pipe(middle, ITEM, E | W | N | S)], &Bare)
        .unwrap();
    let cut = start.elapsed().as_secs_f64() * 1e3;
    for y in (0..pairs).step_by(10) {
        sim.put(at(0, y * stride, 0), "mini:ore", 10).unwrap();
    }
    let start = Instant::now();
    for _ in 0..40 {
        sim.step();
    }
    let round = start.elapsed().as_secs_f64() * 1e5;
    let warm = HELD.load(Relaxed) - held;
    let peak = PEAK.load(Relaxed) - held;
    println!(
        "  {:5} faces {pipes} pipes: {:8.3} MB built, {:.3} MB warm, {:.3} MB peak, built in {built:6.2} s, {cut:8.1} ms a cut and repair in the middle, {round:8.1} us a round",
        pairs * 2,
        bytes as f64 / 1e6, warm as f64 / 1e6, peak as f64 / 1e6
    );
    assert!(peak < 50_000_000);
}
// The allocator counts the entire process. Run this test in isolation.
#[test]
#[ignore]
fn the_memory_of_a_bus() {
    for pairs in [50, 100, 200, 300, 500, 1000] {
        bus(pairs, 1)
    }
    bus(1000, 5)
}
