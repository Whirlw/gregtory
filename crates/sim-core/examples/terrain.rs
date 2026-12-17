// Draws the land around a place from above and counts what is on it:
//   node scripts/core.js run --release -p sim-core --example terrain -- [seed] [x] [y] [side]
// Run from the root of the repository; it writes target/terrain/<seed>_<x>_<y>.png and needs
// node to pack the picture.
use serde_json::Value;
use sim_core::open::*;
use std::{
    collections::BTreeMap as Map,
    fs,
    process::Command,
    time::{Duration, Instant},
};

fn wild(seed: u64) -> Wild {
    Wild::new(GENERATOR, GENERATOR_VERSION, seed, &Wild::params()).unwrap()
}
// How many of the fixed blocks come out of this build as they should, over 2^16, and how
// many there are. `docs/architecture/open-world-terrain.md` runs it in a WASM build.
#[no_mangle]
pub extern "C" fn vectors() -> u32 {
    let file: Value = serde_json::from_str(include_str!("../tests/data/open/gen.json")).unwrap();
    let blocks = file["blocks"].as_array().unwrap();
    let good = blocks.iter().filter(|b| {
        let [x, y] = ["x", "y"].map(|k| b[k].as_i64().unwrap() as i32);
        let seed = b["seed"].as_str().unwrap().parse().unwrap();
        let land = wild(seed).block(Block { x, y }).unwrap();
        hash(&land.bytes()) == b["hash"]
    });
    (good.count() as u32) << 16 | blocks.len() as u32
}

// One pixel of a cell, by floor, then by layers of rock, then by what stands there.
fn colour(land: &Land, at: Pos) -> [u8; 3] {
    let lit = |[r, g, b]: [i32; 3], by: i32| [r + by, g + by, b + by].map(|v| v as u8);
    if let Some((kind, top)) = land.rock(at) {
        let buried = land.feature(at).is_some_and(|f| !f.natural().rock);
        let by = top as i32 * 16;
        let stone = if NATURALS[kind as usize].id == "base:hill" {
            [168, 128, 74]
        } else {
            [84, 86, 98]
        };
        return lit(stone, if buried { by - 40 } else { by });
    }
    if let Some(f) = land.feature(at) {
        return match f.id() {
            "base:tree" => [52, 104, 44],
            "base:fir" => [28, 80, 62],
            "base:rubber_tree" => [170, 214, 60],
            "base:copper" => [255, 112, 32],
            "base:tin" => [220, 240, 255],
            "base:iron" => [206, 40, 30],
            "base:coal_seam" => [10, 10, 16],
            "base:sulfur_rock" => [255, 240, 0],
            "base:rock" => [120, 120, 130],
            "base:gravel" => [110, 90, 120],
            _ => [120, 140, 200],
        };
    }
    match FLOORS[land.floor(at).unwrap() as usize] {
        "base:floor_dirt" => [124, 104, 66],
        "base:floor_grass" => [112, 152, 78],
        "base:floor_rock" => [128, 126, 124],
        "base:floor_sand" => [204, 184, 128],
        _ => [62, 118, 178],
    }
}
fn main() {
    let args: Vec<i64> = std::env::args()
        .skip(1)
        .map(|a| a.parse().expect("a number"))
        .collect();
    let arg = |n: usize, or: i64| args.get(n).copied().unwrap_or(or);
    let (seed, side) = (arg(0, 1), arg(3, 512));
    let [x0, y0] = [1, 2].map(|n| arg(n, 0) - side / 2);
    let world = wild(seed as u64);

    let mut pixels = vec![0; (side * side * 16) as usize];
    let mut count: Map<&str, u32> = Map::new();
    let (mut took, mut worst, mut blocks) = (Duration::ZERO, Duration::ZERO, 0);
    let edge = BLOCK as i64;
    for by in y0.div_euclid(edge)..=(y0 + side - 1).div_euclid(edge) {
        for bx in x0.div_euclid(edge)..=(x0 + side - 1).div_euclid(edge) {
            let block = Block {
                x: bx as i32,
                y: by as i32,
            };
            let Some(land) = world.block(block) else {
                continue;
            };
            // The least of a few runs, so that other programs count for little.
            let run = || {
                let now = Instant::now();
                std::hint::black_box(world.block(block));
                now.elapsed()
            };
            let t = (0..5).map(|_| run()).min().unwrap();
            (took, worst, blocks) = (took + t, worst.max(t), blocks + 1);
            for s in land.spots().iter().filter(|s| s.origin.block() == block) {
                *count.entry(s.id()).or_default() += 1
            }
            for y in by * edge..(by + 1) * edge {
                for x in bx * edge..(bx + 1) * edge {
                    let at = Pos::new(x as i32, y as i32, 0);
                    *count
                        .entry(FLOORS[land.floor(at).unwrap() as usize])
                        .or_default() += 1;
                    if let Some((kind, _)) = land.rock(at) {
                        *count.entry(NATURALS[kind as usize].id).or_default() += 1
                    }
                    let [px, py] = [x - x0, y - y0];
                    if !(0..side).contains(&px) || !(0..side).contains(&py) {
                        continue;
                    }
                    let [r, g, b] = colour(&land, at);
                    for i in 0..4 {
                        let to = 4 * (px * 2 + i % 2 + 2 * side * (py * 2 + i / 2)) as usize;
                        pixels[to..to + 4].copy_from_slice(&[r, g, b, 255]);
                    }
                }
            }
        }
    }
    let cells = blocks as f64 * (edge * edge) as f64;
    println!(
        "{blocks} blocks, {:?} each, {worst:?} at worst",
        took / blocks
    );
    for (id, n) in count {
        println!("{id:18} {n:7} {:8.3}%", n as f64 / cells * 100.)
    }
    let name = format!("target/terrain/{seed}_{}_{}", arg(1, 0), arg(2, 0));
    fs::create_dir_all("target/terrain").unwrap();
    fs::write(format!("{name}.rgba"), pixels).unwrap();
    let pack = format!(
        "import fs from 'node:fs';import {{encode}} from './scripts/png.js';\
         const n={name:?};fs.writeFileSync(n+'.png',encode({{w:{0},h:{0},data:fs.readFileSync(n+'.rgba')}}));\
         fs.rmSync(n+'.rgba')",
        side * 2
    );
    let node = Command::new("node")
        .args(["--input-type=module", "-e", &pack])
        .status();
    assert!(node.expect("node").success());
    println!("{name}.png");
}
