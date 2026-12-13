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
fn edit(f: &mut Live, base: u32, edits: Vec<(u32, u16)>) -> Value {
    f.edit(Command::Edit { base, edits }).unwrap()
}
#[test]
fn live_chain() {
    let mut f = sim();
    run(&mut f, 2400);
    let start = count(&f, 2083);
    run(&mut f, 6000);
    assert_eq!(count(&f, 2083) - start, 100);
    let parts = [6177, 6178, 6179, 6180, 6116, 6052];
    edit(&mut f, 0, parts.map(|i| (i, 0)).to_vec());
    let fast = id("base:return_fast");
    edit(&mut f, 1, parts.map(|i| (i, fast)).to_vec());
    run(&mut f, 2400);
    let upgraded = count(&f, 2083);
    run(&mut f, 6000);
    assert_eq!(count(&f, 2083) - upgraded, 150);
}
#[test]
fn cut_rejoin_and_save() {
    let mut f = sim();
    let patch = edit(&mut f, 0, vec![(6176, 0)]);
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
            edits: vec![(2086, 0), (6176, 0)]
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
    f.configure(2080, 4, cfg(1)).unwrap();
    run(&mut f, 500);
    assert_eq!(count(&f, 2080), 4);
    f.configure(2080, 4, cfg(2)).unwrap();
    run(&mut f, 500);
    assert!(count(&f, 2080) > 4);
    let pipe = id("base:return_pipe");
    let lift = id("base:return_lift");
    edit(
        &mut f,
        0,
        vec![
            (0, pipe),
            (4096, pipe),
            (1, lift),
            (4097, lift),
            (8193, lift),
        ],
    );
    assert_eq!(f.status(Some(0))["mask"], 1);
    assert_eq!(f.status(Some(4097))["mask"], 52);
    edit(&mut f, 1, vec![(4097, 0)]);
    assert_eq!(f.status(Some(8193))["mask"], 0);
    assert_eq!(f.status(Some(1))["mask"], 4);
    f.edit(Command::Undo { base: 2 }).unwrap();
    assert_eq!(f.status(Some(4097))["mask"], 52);
}

#[test]
fn bypass_across_three_layers() {
    let mut f = sim();
    let lift = id("base:return_lift");
    let pipe = id("base:return_pipe");
    let mut line = vec![(10272, lift), (10084, lift)];
    for i in [10273, 10274, 10275, 10276, 10277, 10213, 10149, 10085] {
        line.push((i, pipe));
    }
    edit(&mut f, 0, line);
    run(&mut f, 2400);
    let start = count(&f, 2083);
    run(&mut f, 6000);
    assert_eq!(count(&f, 2083) - start, 150);
    f.edit(Command::Undo { base: 1 }).unwrap();
    run(&mut f, 2400);
    let start = count(&f, 2083);
    run(&mut f, 6000);
    assert_eq!(count(&f, 2083) - start, 100);
}
#[test]
fn shared_segment_caps_throughput() {
    let mut s = map();
    s.fixtures = vec![
        (65, "base:plate_pipe".into()),
        (66, "base:plate_pipe".into()),
    ];
    s.nodes.clear();
    for cell in [1, 64, 67] {
        s.nodes.push(Node {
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
}
