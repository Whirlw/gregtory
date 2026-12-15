use serde_json::{json, Value};
use sim_core::{
    factory::{live::Live, *},
    Command,
};
fn map() -> Scenario {
    serde_json::from_str(include_str!("../../../public/workshop.json")).unwrap()
}
fn reg() -> Registry {
    Registry::load(vec![serde_json::from_str(include_str!(
        "../../../public/mods/base.json"
    ))
    .unwrap()])
    .unwrap()
}
fn sim() -> Live {
    Live::new(reg(), map(), None).unwrap()
}
fn run(f: &mut Live, n: u32) {
    for _ in 0..n {
        f.step()
    }
}
fn count(f: &Live, i: usize) -> u64 {
    f.status(Some(i))["job"]["batches"].as_u64().unwrap()
}
fn id(k: &str) -> u16 {
    1 + reg().machines.keys().position(|s| s == k).unwrap() as u16
}
fn edit(f: &mut Live, base: u32, edits: Vec<(u32, u16, u8)>) -> Value {
    f.edit(Command::Edit { base, edits }).unwrap()
}
// Link bits: east, south, west, north, up, down.
const E: u8 = 1;
const S: u8 = 2;
const W: u8 = 4;
const N: u8 = 8;
const UP: u8 = 16;
const DOWN: u8 = 32;
#[test]
fn live_chain() {
    let mut f = sim();
    run(&mut f, 2400);
    let start = count(&f, 2084);
    run(&mut f, 6000);
    assert_eq!(count(&f, 2084) - start, 150);
}
#[test]
fn cut_rejoin_and_save() {
    let mut f = sim();
    let patch = edit(&mut f, 0, vec![(6176, 0, 0)]);
    assert!(patch["visited"].as_u64().unwrap() < 25);
    run(&mut f, 1000);
    assert_eq!(count(&f, 2080), 4);
    f.edit(Command::Undo { base: 1 }).unwrap();
    run(&mut f, 513);
    assert!(count(&f, 2080) > 4);
    let mut loaded = Live::new(reg(), map(), Some(f.save())).unwrap();
    run(&mut f, 1000);
    run(&mut loaded, 1000);
    assert_eq!(loaded.save(), f.save());
    assert!(f
        .edit(Command::Edit {
            base: 2,
            edits: vec![(2087, 0, 0), (6176, 0, 0)]
        })
        .is_err());
    assert_eq!(f.status(Some(6176))["mask"], 33);
}
#[test]
fn faces_and_layers() {
    let mut f = sim();
    f.configure(2080, 4, None).unwrap();
    run(&mut f, 1000);
    assert_eq!(count(&f, 2080), 4);
    let cfg = |mode| {
        Some(
            serde_json::from_value(json!({"resource":"base:return","rate":5000,"mode":mode}))
                .unwrap(),
        )
    };
    // The built-in output hatch fixes the direction: an input config is refused.
    assert!(f.configure(2080, 4, cfg(1)).is_err());
    run(&mut f, 500);
    assert_eq!(count(&f, 2080), 4);
    f.configure(2080, 4, cfg(2)).unwrap();
    run(&mut f, 500);
    assert!(count(&f, 2080) > 4);
}
// Pipes side by side stay apart until both ends carry a link towards each other.
#[test]
fn links_connect_explicitly() {
    let mut f = sim();
    let fluid = id("base:fluid_pipe");
    let item = id("base:item_pipe");
    let mask = |f: &Live, i: usize| f.status(Some(i))["mask"].as_u64().unwrap() as u8;
    edit(
        &mut f,
        0,
        vec![
            (0, fluid, E),
            (1, fluid, 0),
            (4096, fluid, E),
            (4097, fluid, UP | DOWN),
            (8193, fluid, DOWN),
            (2, item, W),
        ],
    );
    // One-sided links, bare neighbours and another carrier do not connect.
    assert_eq!(mask(&f, 0), 0);
    assert_eq!(mask(&f, 1), 0);
    assert_eq!(mask(&f, 4097), UP);
    assert_eq!(f.status(Some(0))["links"], E);
    // Relinking in place joins them; the kind stays, only the links change.
    edit(
        &mut f,
        1,
        vec![(1, fluid, W | E | UP), (4097, fluid, W | UP | DOWN)],
    );
    assert_eq!(mask(&f, 0), E);
    assert_eq!(mask(&f, 1), W | UP);
    assert_eq!(mask(&f, 4097), W | UP | DOWN);
    edit(&mut f, 2, vec![(4097, 0, 0)]);
    assert_eq!(mask(&f, 8193), 0);
    assert_eq!(mask(&f, 1), W);
    f.edit(Command::Undo { base: 3 }).unwrap();
    assert_eq!(mask(&f, 4097), W | UP | DOWN);
    f.edit(Command::Undo { base: 4 }).unwrap();
    assert_eq!(mask(&f, 1), 0);
    assert_eq!(f.status(Some(1))["links"], 0);
    // Links belong to pipes only, and a machine cannot be replaced in place.
    for bad in [
        (3, id("base:tank"), E),
        (0, item, E),
        (2080, id("base:washer"), E),
    ] {
        assert!(f
            .edit(Command::Edit {
                base: 5,
                edits: vec![bad]
            })
            .is_err());
    }
}
// A second return line over L3 keeps the washer running after the L2 main is cut.
#[test]
fn bypass_across_three_layers() {
    let mut f = sim();
    let pipe = id("base:fluid_pipe");
    // Up from the washer riser, east along L3 around the battery, down onto the purifier riser.
    let mut line = vec![(10272, pipe, E | DOWN), (10084, pipe, E | DOWN)];
    for i in [10273, 10274, 10275, 10276] {
        line.push((i, pipe, E | W));
    }
    line.push((10277, pipe, W | N));
    for i in [10213, 10149] {
        line.push((i, pipe, S | N));
    }
    line.push((10085, pipe, S | W));
    // Both risers gain an upward link; the rest of the main stays as built.
    line.push((6176, pipe, E | UP | DOWN));
    line.push((5988, pipe, S | UP | DOWN));
    let patch = edit(&mut f, 0, line);
    assert_eq!(patch["edits"].as_array().unwrap().len(), 12);
    edit(&mut f, 1, vec![(6114, 0, 0)]);
    run(&mut f, 2400);
    let start = count(&f, 2084);
    run(&mut f, 6000);
    assert_eq!(count(&f, 2084) - start, 150);
    f.edit(Command::Undo { base: 2 }).unwrap();
    f.edit(Command::Undo { base: 3 }).unwrap();
    assert_eq!(f.status(Some(6176))["links"], E | DOWN);
    assert!(f.status(Some(10272)).get("mask").is_none());
}
#[test]
fn shared_segment_caps_throughput() {
    let mut s = map();
    s.fixtures = vec![
        (65, "base:item_pipe".into(), E | W | N),
        (66, "base:item_pipe".into(), E | W),
    ];
    s.nodes.clear();
    for cell in [1, 64, 67] {
        s.nodes.push(Node {
            rot: 0,
            cell,
            key: cell.to_string(),
            machine: "base:plates".into(),
            recipe: None,
            initial: if cell == 67 {
                Default::default()
            } else {
                [("base:plate".into(), 1000)].into()
            },
        });
    }
    let mut f = Live::new(reg(), s, None).unwrap();
    f.configure(
        1,
        1,
        Some(serde_json::from_value(json!({"resource":"base:plate","rate":16,"mode":2})).unwrap()),
    )
    .unwrap();
    run(&mut f, 1200);
    let stock = |i| {
        f.status(Some(i))["slots"]["base:plate"]["stock"]
            .as_u64()
            .unwrap()
    };
    assert_eq!(stock(67), 480);
    assert!(stock(1) < 1000 && stock(64) < 1000);
    assert_eq!(stock(1) + stock(64) + stock(67), 2000);
    // Both pipe cells carry all the pipe allows, so they report the full level.
    let list: Vec<u64> = serde_json::from_value(f.flows().unwrap()).unwrap();
    assert_eq!(
        list.chunks(2)
            .map(|e| (e[0], e[1] >> 12 & 3))
            .collect::<Vec<_>>(),
        [(65, 2), (66, 2)]
    );
}
#[test]
fn busy_lists_machines_at_work() {
    let mut f = sim();
    run(&mut f, 400);
    let busy = f.busy();
    assert!(!busy.is_empty());
    // Every machine listed has a batch on, unless it is about to start the next one.
    for &i in &busy {
        let v = f.status(Some(i));
        assert_eq!(v["anchor"], i);
        assert!(v["job"]["remaining"].as_u64().unwrap() > 0 || v["job"]["reason"].is_null());
    }
    // A stopped machine finishes its batch and drops out.
    let i = busy[0];
    f.stop(i).unwrap();
    assert!(f.busy().contains(&i) || f.status(Some(i))["job"]["remaining"] == 0);
    run(&mut f, 1200);
    assert!(!f.busy().contains(&i));
}
#[test]
fn flows_report_per_window() {
    let mut f = sim();
    run(&mut f, 2400);
    let list: Vec<u64> = serde_json::from_value(f.flows().unwrap()).unwrap();
    assert!(f.flows().is_none());
    assert!(!list.is_empty() && list.len() % 2 == 0);
    for entry in list.chunks(2) {
        let (code, mask) = (
            entry[1],
            f.status(Some(entry[0] as usize))["mask"].as_u64().unwrap(),
        );
        let (ins, outs, level) = (code & 63, code >> 6 & 63, code >> 12 & 3);
        assert!(ins != 0 && outs != 0 && (ins | outs) & !mask == 0 && level != 0);
    }
    // A cut pipe stops every cell that fed through it once the report span has passed.
    assert!(list.chunks(2).any(|e| e[0] == 6177));
    edit(&mut f, 0, vec![(6176, 0, 0)]);
    run(&mut f, 120);
    let list: Vec<u64> = serde_json::from_value(f.flows().unwrap()).unwrap();
    assert!(list.chunks(2).all(|e| e[0] != 6177));
}

#[test]
fn well_pipe_and_boiler_make_steam_and_the_furnace_takes_either_ore() {
    let world: Scenario = serde_json::from_value(json!({
        // The well and the boiler stand two cells wide and deep: water leaves the well by
        // the east face of its south-east cell and enters the boiler by the west face of
        // its south-west cell, with one pipe between them.
        "size":[8,8,2],"fixtures":[[10,"base:fluid_pipe",E | W]],"links":[],"cases":[],
        "nodes":[
            {"key":"w","machine":"base:well","cell":0,"initial":{}},
            {"key":"b","machine":"base:boiler","cell":3,"initial":{"base:log":4}},
            {"key":"f","machine":"base:furnace","cell":32,"initial":{"base:tin_ore":2,"base:log":2}}
        ]
    }))
    .unwrap();
    let mut f = Live::new(reg(), world, None).unwrap();
    run(&mut f, 400);
    let boiler = f.status(Some(3));
    assert!(boiler["slots"]["base:steam"]["produced"].as_u64().unwrap() > 0);
    // The furnace has no copper ore, so it smelts tin.
    let furnace = f.status(Some(32));
    assert_eq!(furnace["job"]["recipe"], "base:smelt_tin");
    assert_eq!(furnace["slots"]["base:tin_ingot"]["stock"], 2);
}

#[test]
fn bronze_line_turns_ores_into_plates_in_a_chest() {
    // Every item port in the line is an any-item port. A machine gives by the east face
    // of its south-east cell and takes by the north face of its north-west cell, so each
    // one stands south-east of the one before with a bent pipe between them, and the
    // hammer's giving face is against the chest.
    let pipe = "base:item_pipe";
    let world: Scenario = serde_json::from_value(json!({
        "size":[16,8,3],"links":[],"cases":[],
        "fixtures":[[18,pipe,W | S],[53,pipe,W | S]],
        "nodes":[
            {"key":"f","machine":"base:steam_furnace","cell":0,"initial":{"base:steam":8000,"base:ore":3,"base:tin_ore":1}},
            {"key":"a","machine":"base:alloy_smelter","cell":34,"initial":{"base:steam":8000}},
            {"key":"h","machine":"base:forge_hammer","cell":69,"initial":{"base:steam":4000}},
            {"key":"c","machine":"base:chest","cell":87,"initial":{}}
        ]
    }))
    .unwrap();
    let mut f = Live::new(reg(), world, None).unwrap();
    run(&mut f, 1000);
    // 3 copper and 1 tin make 4 bronze ingots; the hammer turns 3 of them into 2 plates.
    let chest = f.status(Some(87));
    assert_eq!(chest["slots"]["base:bronze_plate"]["stock"], 2);
    assert_eq!(f.status(Some(69))["slots"]["base:bronze_ingot"]["stock"], 1);
}
