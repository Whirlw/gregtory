mod open_kit;
use open_kit::*;
use serde_json::{json, Value};
use sim_core::open::*;
use std::collections::{BTreeMap as Map, BTreeSet as Set};

fn wild(seed: u64) -> Wild {
    Wild::new(GENERATOR, GENERATOR_VERSION, seed, &Wild::params())
        .ok()
        .unwrap()
}
fn block(x: i32, y: i32) -> Block {
    Block { x, y }
}
// The first and the last block there are.
fn ends() -> [i32; 2] {
    [i32::MIN, i32::MAX].map(|v| v.div_euclid(BLOCK))
}
fn cells(b: Block) -> impl Iterator<Item = Pos> {
    let [x, y] = [b.x, b.y].map(|v| v * BLOCK);
    (0..BLOCK).flat_map(move |j| (0..BLOCK).map(move |i| at(x + i, y + j, 0)))
}
fn floor(land: &Land, p: Pos) -> &'static str {
    FLOORS[land.floor(p).unwrap() as usize]
}
fn shuffle<T>(list: &mut [T], rng: &mut Rng) {
    for n in (1..list.len()).rev() {
        list.swap(n, rng.below(n + 1));
    }
}
// Every block of a square around the start, in order.
fn around(wild: &Wild, r: i32) -> Map<Block, Land> {
    let all = (-r..r).flat_map(|y| (-r..r).map(move |x| block(x, y)));
    all.map(|b| (b, wild.block(b).unwrap())).collect()
}

// What version 1 makes, for good. When this fails the algorithm has changed, and worlds made
// before it would change under their factories: it needs a new version, not new values here.
#[test]
fn fixed_vectors() {
    let file = json_of(include_str!("data/open/gen.json"));
    assert_eq!(json!(Wild::describe(7)), file["generator"]);
    let blocks = file["blocks"].as_array().unwrap();
    assert!(blocks.len() > 20);
    let made = blocks.iter().map(|b| {
        let [x, y] = ["x", "y"].map(|k| b[k].as_i64().unwrap() as i32);
        let land = wild(b["seed"].as_str().unwrap().parse().unwrap())
            .block(block(x, y))
            .unwrap();
        json!({"seed":b["seed"],"x":x,"y":y,"spots":land.spots().len(),"hash":hash(&land.bytes())})
    });
    let made: Vec<Value> = made.collect();
    assert_eq!(&made, blocks, "{}", json!(made));
}
// The ids and sizes are written into the generator; the packs have to agree.
#[test]
fn the_default_pack_has_everything_there_is() {
    let pack = base_pack();
    let spots = pack["spots"].as_array().unwrap();
    let made: Vec<Value> = NATURALS
        .iter()
        .map(|n| json!([n.id, n.size, n.rock]))
        .collect();
    let mut wanted: Vec<Value> = spots
        .iter()
        .map(|s| {
            let size = s.get("size").cloned().unwrap_or(json!([1, 1, 1]));
            json!([s["id"], size, s.get("rock").is_some()])
        })
        .collect();
    wanted.sort_by_key(|s| s[0].as_str().unwrap().to_owned());
    assert_eq!(made, wanted);
    assert!(FLOORS.is_sorted());
    assert!(Palette::of(&base()).is_some());
    assert!(Palette::of(&mini()).is_none());
    // A wider fir would stand on cells the generator thinks free.
    let mut pack = base_pack();
    let fir = pack["spots"].as_array_mut().unwrap();
    let fir = fir.iter_mut().find(|s| s["id"] == "base:fir").unwrap();
    fir["size"] = json!([3, 2, 5]);
    assert!(Palette::of(&Content::load(vec![pack]).unwrap()).is_none());
}
#[test]
fn anything_else_is_refused() {
    let new = |id, version, params: &Value| Wild::new(id, version, 1, params).err();
    let params = Wild::params();
    assert_eq!(new(GENERATOR, 1, &params), None);
    assert_eq!(new("bare", 1, &params), Some("generator"));
    for version in [0, 2] {
        assert_eq!(new(GENERATOR, version, &params), Some("version"));
    }
    for params in [
        json!({}),
        json!(null),
        json!({"template":{"id":"start","version":2}}),
        json!({"template":{"id":"start","version":1},"ore":2}),
    ] {
        assert_eq!(new(GENERATOR, 1, &params), Some("params"), "{params}");
    }
}

#[test]
fn any_order_and_any_part_gives_the_same() {
    let mut rng = Rng(5);
    let whole = around(&wild(3), 5);
    let mut order: Vec<Block> = whole.keys().copied().collect();
    shuffle(&mut order, &mut rng);
    let other = wild(3);
    for b in order.iter().chain(&order[..20]) {
        assert!(other.block(*b).unwrap() == whole[b], "{b:?}");
    }
    // On its own, with nothing generated before it.
    for b in &order[..10] {
        assert!(wild(3).block(*b).unwrap() == whole[b], "{b:?}");
    }
}
// The same cells whatever rectangle they are part of.
#[test]
fn the_size_of_the_step_does_not_show() {
    let wild = wild(11);
    let whole = around(&wild, 8);
    let mut rng = Rng(1);
    for n in 0..40 {
        let [w, h] = [0; 2].map(|_| 1 + rng.below(if n < 30 { 70 } else { 256 }) as u32);
        let [x, y] = [w, h].map(|n| rng.below(512 - n as usize) as i32 - 256);
        let area = wild.area(x, y, w, h).unwrap();
        let mut seen = Set::new();
        for p in (y..y + h as i32).flat_map(|y| (x..x + w as i32).map(move |x| at(x, y, 0))) {
            let land = &whole[&p.block()];
            assert_eq!(area.floor(p), land.floor(p), "{p:?}");
            assert_eq!(area.rock(p), land.rock(p), "{p:?}");
            let spot = area.feature(p).filter(|f| !f.natural().rock);
            assert_eq!(spot, land.feature(p).filter(|f| !f.natural().rock), "{p:?}");
            seen.extend(spot);
        }
        assert!(seen.iter().eq(area.spots()), "{x} {y} {w} {h}");
    }
}
#[test]
fn both_sides_of_a_border_agree() {
    let mut crossing = [0; 3];
    for seed in [1, 2, 3] {
        let whole = around(&wild(seed), 7);
        for (&b, land) in &whole {
            let mut origins = Set::from([b]);
            for s in land.spots() {
                let home = s.origin.block();
                origins.insert(home);
                if home != b {
                    crossing[(home.x != b.x) as usize + 2 * (home.y != b.y) as usize - 1] += 1
                }
                assert!(s.blocks().contains(&b));
                // Whole in every block it stands on.
                for c in s.blocks() {
                    if let Some(other) = whole.get(&c) {
                        assert!(other.spots().contains(s), "{s:?} in {c:?}")
                    }
                }
                for c in s.cells() {
                    if let Some(other) = whole.get(&c.block()) {
                        assert_eq!(other.feature(c), Some(*s), "{c:?}")
                    }
                }
            }
            assert!(land.origins().into_iter().eq(origins.iter().copied()));
            for o in origins {
                assert!([0, 1].contains(&(b.x - o.x)) && [0, 1].contains(&(b.y - o.y)));
            }
            for p in cells(b) {
                let Some((kind, top)) = land.rock(p) else {
                    continue;
                };
                // A rock is a thing of its own, one to a cell.
                let up = at(p.x, p.y, top - 1);
                let f = land.feature(up).unwrap();
                assert!(f.natural().rock && f.kind == kind && f.origin == up || top == 1);
                assert_eq!(land.feature(at(p.x, p.y, top)), None);
            }
        }
    }
    // Over a border to the east, to the south, and over a corner.
    assert!(crossing.iter().all(|&n| n > 0), "{crossing:?}");
}
#[test]
fn mountains_go_on_over_borders() {
    let whole = around(&wild(2), 7);
    let (mut both, mut cliffs) = (0, 0);
    for (b, land) in &whole {
        let Some(next) = whole.get(&block(b.x + 1, b.y)) else {
            continue;
        };
        let x = b.x * BLOCK + BLOCK - 1;
        for y in b.y * BLOCK..(b.y + 1) * BLOCK {
            let top = |l: &Land, x| l.rock(at(x, y, 0)).map_or(0, |r| r.1 as i32);
            let (a, b) = (top(land, x), top(next, x + 1));
            both += (a > 1 && b > 1) as u32;
            cliffs += ((a - b).abs() > 3) as u32;
        }
    }
    assert!(both > 100 && cliffs * 20 < both, "{both} {cliffs}");
}

#[test]
fn seeds_make_different_worlds() {
    let far = block(40, -30);
    let hashes: Set<String> = (0..50)
        .chain([u64::MAX, 1 << 32, 1 << 63])
        .map(|seed| hash(&wild(seed).block(far).unwrap().bytes()))
        .collect();
    assert_eq!(hashes.len(), 53);
    // But the start is the same everywhere.
    let start = |seed| wild(seed).area(-32, -32, 64, 64).unwrap();
    assert!(start(1) == start(2));
}
#[test]
fn the_ends_of_the_coordinates() {
    let wild = wild(4);
    let mut found = 0;
    for x in ends().into_iter().chain([0]) {
        for y in ends().into_iter().chain([0]) {
            // One step in as well, whose things may reach into the last block.
            for [dx, dy] in [[0, 0], [1, 0], [0, 1], [1, 1]] {
                let b = block(x - x.signum() * dx, y - y.signum() * dy);
                let land = wild.block(b).unwrap();
                for s in land.spots() {
                    found += s.cells().count()
                }
                assert!(cells(b).all(|p| land.floor(p).is_some()));
                assert!(land.origins().contains(&b));
            }
        }
    }
    assert!(found > 0);
    let [low, high] = ends();
    for b in [
        block(low - 1, 0),
        block(0, high + 1),
        block(i32::MAX, 0),
        block(0, i32::MIN),
    ] {
        assert!(wild.block(b).is_none());
    }
    assert!(wild.area(i32::MAX - 9, i32::MIN, 10, 10).is_some());
    assert!(wild.area(i32::MAX - 9, 0, 11, 1).is_none());
    assert!(wild.area(0, i32::MAX, 1, 2).is_none());
    assert!(wild.area(0, 0, 0, 1).is_none());
    assert!(wild.area(0, 0, 1, AREA + 1).is_none());
}
// Trees and ores stand whole on ground that suits them, and never on each other.
#[test]
fn things_stand_where_they_should() {
    for seed in [1, 2] {
        for (b, land) in around(&wild(seed), 8) {
            let mut taken = Set::new();
            for s in land.spots() {
                for c in s.cells().filter(|c| c.z == 0 && c.block() == b) {
                    assert!(taken.insert(c), "{c:?}");
                    let on = floor(&land, c);
                    assert_ne!(on, "base:floor_water", "{s:?}");
                    let ore = match s.id() {
                        "base:gravel" | "base:claypit" | "base:fir" => false,
                        "base:tree" | "base:rubber_tree" => false,
                        _ => true,
                    };
                    // Only ores lie under rock.
                    assert!(ore || land.rock(c).is_none(), "{s:?}");
                }
            }
            for p in cells(b).filter(|&p| land.rock(p).is_some()) {
                assert_ne!(floor(&land, p), "base:floor_water", "{p:?}");
                assert!(land.rock(p).unwrap().1 <= 7);
            }
        }
    }
}

// The template, in full, whatever the seed: everything the first hours ask for lies within a
// screen of the start, and nothing generated gets in the way.
#[test]
fn the_start_has_what_it_takes() {
    for seed in [0, 1, 99] {
        let wild = wild(seed);
        let mut things: Map<&str, u32> = Map::new();
        let mut floors: Map<&str, u32> = Map::new();
        for b in [block(-1, -1), block(0, -1), block(-1, 0), block(0, 0)] {
            let land = wild.block(b).unwrap();
            for s in land.spots().iter().filter(|s| s.origin.block() == b) {
                *things.entry(s.id()).or_default() += 1
            }
            for p in cells(b) {
                *floors.entry(floor(&land, p)).or_default() += 1;
                if let Some((kind, top)) = land.rock(p) {
                    *things.entry(NATURALS[kind as usize].id).or_default() += top
                }
            }
        }
        assert_eq!(
            json!(things),
            json!({
                "base:tree":16,"base:fir":13,"base:rubber_tree":4,
                "base:gravel":3,"base:claypit":3,"base:rock":5,
                "base:copper":6,"base:tin":4,"base:iron":7,"base:coal_seam":5,
                "base:sulfur_rock":3,"base:cliff":1693,"base:hill":391
            })
        );
        assert_eq!(
            json!(floors),
            json!({
                "base:floor_grass":1990,"base:floor_sand":1022,"base:floor_water":392,
                "base:floor_rock":477,"base:floor_dirt":215
            })
        );
    }
}
// Walking once around the template, what lies just inside and just outside must mostly be
// the same, or its outline would show.
#[test]
fn the_template_has_no_outline() {
    let (mut pairs, mut floors, mut rocks) = (0, 0, 0);
    for seed in 0..16 {
        let land = wild(seed).area(-40, -40, 80, 80).unwrap();
        for n in -32..32 {
            for [a, b] in [
                [at(n, -32, 0), at(n, -33, 0)],
                [at(n, 31, 0), at(n, 32, 0)],
                [at(-32, n, 0), at(-33, n, 0)],
                [at(31, n, 0), at(32, n, 0)],
            ] {
                pairs += 1;
                floors += (land.floor(a) != land.floor(b)) as u32;
                let top = |p| land.rock(p).map_or(0, |r| r.1 as i32);
                rocks += ((top(a) - top(b)).abs() > 2) as u32;
            }
        }
        // The river comes in at the north and leaves in the east, three cells wide.
        let wet = |x, y| floor(&land, at(x, y, 0)) == "base:floor_water";
        let inside = (-32..32).map(|n| (wet(n, -32), wet(31, n)));
        let outside = (-40..40).map(|n| (wet(n, -34), wet(33, n)));
        let count = |all: Vec<(bool, bool)>| {
            let of = |f: fn(&(bool, bool)) -> bool| all.iter().filter(|&p| f(p)).count();
            [of(|p| p.0), of(|p| p.1)]
        };
        assert_eq!(count(inside.collect()), [3, 3]);
        let on = count(outside.collect());
        assert!(on.iter().all(|n| (2..=7).contains(n)), "{seed}: {on:?}");
    }
    // Along lines inside the template 12 to 17 pairs in a hundred differ in their floor.
    assert!(floors * 100 < pairs * 17, "{floors} of {pairs}");
    assert!(rocks * 100 < pairs * 2, "{rocks} of {pairs}");
}

// Shares of the ground in hundredths of a percent, and things per 100 000 cells, over places
// far enough apart to average out. The table in the document has what they come to.
#[test]
fn densities_stay_in_range() {
    let mut floors: Map<&str, u32> = Map::new();
    let mut things: Map<&str, u32> = Map::new();
    let (mut rock, mut blocks) = (Map::<&str, u32>::new(), 0);
    let (mut buried, mut open) = (0, 0);
    for seed in 0..8 {
        let wild = wild(seed);
        for n in 0..100 {
            let b = block(8 + n % 10 * 9, 8 + n / 10 * 9);
            let land = wild.block(b).unwrap();
            blocks += 1;
            for p in cells(b) {
                *floors.entry(floor(&land, p)).or_default() += 1;
                if let Some((kind, _)) = land.rock(p) {
                    *rock.entry(NATURALS[kind as usize].id).or_default() += 1
                }
            }
            for s in land.spots().iter().filter(|s| s.origin.block() == b) {
                *things.entry(s.id()).or_default() += 1;
                let ore = NATURALS[s.kind as usize].size == [2, 2, 1];
                if ore && s.id() != "base:claypit" {
                    let deep = land.rock(s.origin).is_some_and(|r| r.1 > 1);
                    *(if deep { &mut buried } else { &mut open }) += 1;
                }
            }
        }
    }
    let cells = blocks as f64 * 1024.;
    let check = |of: &Map<&str, u32>, per: f64, id: &str, from: f64, to: f64| {
        let got = of.get(id).copied().unwrap_or(0) as f64 / cells * per;
        println!("{id:18} {got:8.2}");
        assert!(got >= from && got <= to, "{id}: {got}");
    };
    for (id, from, to) in [
        ("base:floor_grass", 52., 70.),
        ("base:floor_sand", 10., 21.),
        ("base:floor_dirt", 7., 17.),
        ("base:floor_rock", 4., 9.),
        ("base:floor_water", 3.5, 7.5),
    ] {
        check(&floors, 100., id, from, to)
    }
    check(&rock, 100., "base:cliff", 3.5, 8.);
    check(&rock, 100., "base:hill", 1.8, 4.5);
    for (id, from, to) in [
        ("base:tree", 200., 450.),
        ("base:fir", 200., 450.),
        ("base:rubber_tree", 25., 90.),
        ("base:gravel", 12., 40.),
        ("base:claypit", 18., 55.),
        ("base:rock", 12., 50.),
        ("base:copper", 20., 70.),
        ("base:tin", 12., 50.),
        ("base:iron", 25., 80.),
        ("base:coal_seam", 18., 60.),
        ("base:sulfur_rock", 10., 40.),
    ] {
        check(&things, 100000., id, from, to)
    }
    // Some ore shows and some has to be dug for.
    println!("{buried} buried, {open} open");
    assert!(buried * 5 > open && open * 2 > buried, "{buried} {open}");
}
// Veins grow on the way out. Counting whole veins is not possible from outside, but the ore
// on the same amount of ground goes up with them.
#[test]
fn veins_grow_with_the_distance() {
    let ores = |from: i32| {
        let mut n = 0;
        for seed in 0..6 {
            let wild = wild(seed);
            for k in 0..81 {
                let b = block(from + k % 9 * 5, k / 9 * 5 - 20);
                let land = wild.block(b).unwrap();
                let ores = land.spots().iter().filter(|s| {
                    s.origin.block() == b
                        && ["copper", "tin", "iron", "coal", "sulfur"]
                            .iter()
                            .any(|o| s.id()[5..].starts_with(o))
                });
                n += ores.count();
            }
        }
        n
    };
    let (near, far) = (ores(5), ores(5000));
    println!("{near} {far}");
    assert!(far * 5 > near * 6, "{near} {far}");
}

// As much of the land as has been asked for, the way the world will hold it.
struct Pages(Map<Block, Land>, Palette, Generator);
impl Terrain for Pages {
    fn at(&self, p: Pos) -> Ground {
        let land = self.0.get(&p.block());
        land.map_or(Ground::Unloaded, |l| l.ground(p, &self.1))
    }
    fn found(&self, p: Pos) -> Option<Found> {
        self.0.get(&p.block())?.found(p, &self.1)
    }
    fn generator(&self) -> Option<&Generator> {
        Some(&self.2)
    }
}
#[test]
fn building_on_it() {
    let content = base();
    let wild = wild(1);
    let mut pages = Pages(
        Map::new(),
        Palette::of(&content).unwrap(),
        Wild::describe(1),
    );
    let mut sim = sandbox(&content, 64);
    let mut lay = |pages: &Pages, at: Pos| {
        sim.place(&[pipe(at, "base:item_pipe", 0)], pages)
            .map_err(|r| (r.why, r.missing))
    };
    // A page that is not there is asked for, and after that the command goes through.
    let free = at(0, -8, 0);
    let home = free.block();
    assert_eq!(lay(&pages, free), Err(("unloaded", vec![home])));
    for b in [block(-1, -1), block(0, -1), block(-1, 0), block(0, 0)] {
        pages.0.insert(b, wild.block(b).unwrap());
    }
    assert_eq!(lay(&pages, free), Ok(()));
    // The river bars the bottom layer only, a tree every layer up to its top.
    assert_eq!(lay(&pages, at(-27, -32, 0)), Err(("floor", vec![])));
    assert_eq!(lay(&pages, at(-27, -32, 1)), Ok(()));
    let tree = at(-11, -10, 0);
    assert_eq!(
        pages.0[&tree.block()].feature(tree).unwrap().id(),
        "base:tree"
    );
    for z in [0, 4] {
        let on = at(tree.x + 2, tree.y + 2, z);
        assert_eq!(lay(&pages, on), Err(("spot", vec![])));
    }
    assert_eq!(lay(&pages, at(tree.x, tree.y, 5)), Ok(()));
    let found = pages.found(at(tree.x + 2, tree.y + 2, 4)).unwrap();
    assert_eq!(
        (Some(found.kind), found.origin),
        (content.spot("base:tree"), tree)
    );
    assert_eq!(found.under, Ground::Air);
    let found = pages.found(tree).unwrap();
    assert!(matches!(found.under, Ground::Floor(_)));
    assert_eq!(pages.found(free), None);
    // A mountain up to where it ends.
    let (p, top) = cells(block(0, -1))
        .find_map(|p| Some((p, pages.0[&p.block()].rock(p)?.1)))
        .unwrap();
    assert_eq!(lay(&pages, at(p.x, p.y, top - 1)), Err(("spot", vec![])));
    assert_eq!(lay(&pages, at(p.x, p.y, top)), Ok(()));
}
