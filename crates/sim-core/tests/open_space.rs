mod open_kit;
use open_kit::*;
use serde_json::{json, Value};
use sim_core::open::*;
use std::collections::BTreeSet;

fn samples() -> Value {
    json_of(include_str!("data/open/coords.json"))
}
fn int(v: &Value) -> i64 {
    v.as_i64().unwrap()
}
fn pos(v: &Value) -> Pos {
    at(int(&v[0]) as i32, int(&v[1]) as i32, int(&v[2]) as u32)
}
fn size(v: &Value) -> [u32; 3] {
    [0, 1, 2].map(|i| int(&v[i]) as u32)
}
fn each<'a>(v: &'a Value, name: &str) -> impl Iterator<Item = &'a Value> {
    let list = v[name].as_array().unwrap();
    assert!(!list.is_empty());
    list.iter()
}

#[test]
fn blocks_and_local_cells() {
    for c in each(&samples(), "coords") {
        let p = at(int(&c["x"]) as i32, int(&c["y"]) as i32, 3);
        assert_eq!(json!([p.block().x, p.block().y]), c["block"], "{c}");
        assert_eq!(json!(p.local()), c["local"], "{c}");
        // Every cell is one place on one page, and finds its way back.
        let (page, i) = Page::of(p);
        let [x, y] = p.local();
        assert_eq!((page.block, page.z), (p.block(), 3));
        assert_eq!(page.n as u32, x / 8 + 4 * (y / 8));
        assert_eq!(i as u32, x % 8 + 8 * (y % 8));
        assert_eq!(page.cell(i), Some(p));
    }
}
#[test]
fn pages_outside_the_world_have_no_cells() {
    let page = |x, n| Page {
        block: Block { x, y: 0 },
        z: 0,
        n,
    };
    let last = i32::MAX.div_euclid(BLOCK);
    assert_eq!(page(last, 3).cell(7), Some(at(i32::MAX, 0, 0)));
    assert_eq!(page(last + 1, 0).cell(0), None);
    assert_eq!(page(-last - 2, 15).cell(63), None);
    assert_eq!(page(0, 16).cell(0), None);
    assert_eq!(page(0, 0).cell(64), None);
}
#[test]
fn steps() {
    for s in each(&samples(), "steps") {
        let to = pos(&s["pos"]).step(int(&s["face"]) as u8);
        let to = to.filter(|p| (p.z as i64) < int(&s["layers"]));
        assert_eq!(to, s["to"].as_array().map(|_| pos(&s["to"])), "{s}");
    }
}
#[test]
fn order_is_layer_then_south_then_east() {
    let samples = samples();
    let want: Vec<Pos> = each(&samples, "order").map(pos).collect();
    let mut got = want.clone();
    got.reverse();
    got.sort();
    assert_eq!(got, want);
}
#[test]
fn neighbours_across_blocks() {
    for s in each(&samples(), "neighbours") {
        let (a, b, face) = (pos(&s["a"]), pos(&s["b"]), int(&s["face"]) as u8);
        assert_eq!(a.step(face), Some(b), "{s}");
        assert_eq!(b.step(OPP[face as usize]), Some(a), "{s}");
        assert_eq!(json!(a.block() == b.block()), s["same_block"], "{s}");
    }
}
#[test]
fn turned_ports() {
    for s in each(&samples(), "ports") {
        let (rot, face) = (int(&s["rot"]) as u8, int(&s["face"]) as u8);
        let (cell, face) = turn(size(&s["size"]), size(&s["cell"]), face, rot);
        let world = pos(&s["anchor"]).shift(cell.map(i64::from)).unwrap();
        assert_eq!(world, pos(&s["world_cell"]), "{s}");
        assert_eq!(json!(face), s["world_face"], "{s}");
    }
}
// The footprint on its own, and then what a world does with a machine of that size.
#[test]
fn footprints() {
    let samples = samples();
    for s in each(&samples, "footprints") {
        let (anchor, size) = (pos(&s["anchor"]), size(&s["size"]));
        let (rot, height) = (int(&s["rot"]) as u8, int(&s["layers"]) as u32);
        let want = s["cells"]
            .as_array()
            .map(|cells| cells.iter().map(pos).collect::<Vec<_>>());
        let cells = footprint(anchor, size, rot, height);
        assert_eq!(cells, want, "{s}");
        let pack = json!({
            "id":"t","api":1,"version":"1","requires":{},"resources":[],"recipes":[],
            "machines":[{"id":"t:m","type":"crate","name":"箱","slots":{},"size":size}]
        });
        let mut sim = sandbox(&Content::load(vec![pack]).unwrap(), height);
        let done = sim.place(&[build(anchor, "t:m", rot)], &Bare);
        let Some(cells) = want else {
            assert_eq!(done, Err("bounds".into()), "{s}");
            assert_eq!(sim.layers(), 0);
            continue;
        };
        done.unwrap();
        let id = id_at(&sim, anchor);
        for &c in &cells {
            assert_eq!(sim.owner(c), Owner::Machine(id), "{s}");
            for n in (0..6).filter_map(|d| c.step(d)) {
                assert_eq!(
                    sim.owner(n) == Owner::Machine(id),
                    cells.contains(&n),
                    "{s}"
                );
            }
        }
        let blocks: BTreeSet<Block> = cells.iter().map(|c| c.block()).collect();
        let want = each(s, "blocks").map(|b| Block {
            x: int(&b[0]) as i32,
            y: int(&b[1]) as i32,
        });
        assert_eq!(blocks, want.collect(), "{s}");
        let layers: BTreeSet<u32> = cells.iter().map(|c| c.z).collect();
        assert_eq!(sim.layers(), blocks.len() * layers.len(), "{s}");
        sim.place(&[clear(anchor)], &Bare).unwrap();
        assert_eq!(sim.layers(), 0, "{s}");
    }
}
