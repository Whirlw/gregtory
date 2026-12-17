mod open_kit;
use open_kit::*;
use serde_json::{json, Value};
use sim_core::open::*;
use std::collections::BTreeMap;

fn level(packs: Vec<Value>, changes: Value) -> Release {
    serde_json::from_value(json!({"packs":packs,"changes":changes})).unwrap()
}
fn upgrade(
    data: &Records,
    levels: &[Release],
    packs: Vec<Value>,
) -> Result<(Sim, Report), UpgradeError> {
    let names: Vec<_> = data.keys().map(ToString::to_string).collect();
    let rows: Vec<_> = names
        .iter()
        .zip(data.values())
        .map(|(k, v)| (k.as_str(), v.as_bytes()))
        .collect();
    Sim::upgrade(
        Content::load(packs).unwrap(),
        "yard",
        SLOTS,
        &rows,
        levels,
        |_| Ok(Box::new(Bare)),
    )
}
fn blocked(data: &Records, old: Value, new: Value) -> BTreeMap<String, u64> {
    match upgrade(data, &[level(vec![old], json!({}))], vec![new]) {
        Err(UpgradeError::Blocked(items)) => items,
        _ => panic!("expected a missing declaration"),
    }
}
#[test]
fn published_worlds() {
    let levels: Vec<Release> = serde_json::from_str(RELEASES).unwrap();
    let packs: Vec<String> =
        serde_json::from_str(include_str!("../../../public/pack.json")).unwrap();
    let public = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../public/mods");
    let target = Content::load(
        packs
            .iter()
            .map(|p| json_of(&std::fs::read_to_string(public.join(format!("{p}.json"))).unwrap()))
            .collect(),
    )
    .unwrap();
    assert_eq!(
        target.packs,
        Content::load(levels.last().unwrap().packs.clone())
            .unwrap()
            .packs,
        "发布前请追加一级和完整样档"
    );
    for (i, l) in levels.iter().enumerate() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("tests/data/open/release-{}.jsonl", i + 1));
        let data = std::fs::read_to_string(path).unwrap();
        let rows: Vec<_> = data
            .lines()
            .map(|line| {
                let (key, text) = line
                    .strip_prefix("[\"")
                    .unwrap()
                    .strip_suffix(']')
                    .unwrap()
                    .split_once("\",[\"1\",\"0\"],")
                    .unwrap();
                (key, text.as_bytes())
            })
            .collect();
        let g = Generator::of(rows.last().unwrap().1).unwrap();
        let ground = |c: &Content| Ok(Box::new(Grown::new(c, &g)?) as Box<dyn Terrain>);
        let old = Content::load(l.packs.clone()).unwrap();
        if let Some(to) = levels.get(i + 1) {
            let next = Content::load(to.packs.clone()).unwrap();
            assert_ne!(old.packs, next.packs);
            assert_eq!(
                l.undeclared(&old, &next),
                Vec::<String>::new(),
                "缺少转换声明"
            );
        }
        Sim::load(
            old.clone(),
            "start",
            60,
            &*ground(&old).unwrap(),
            rows.iter().copied(),
        )
        .unwrap();
        let (_, report) =
            Sim::upgrade(target.clone(), "start", 60, &rows, &levels, ground).unwrap();
        assert_eq!(report.steps, levels.len() - 1 - i);
        if i == 0 {
            let mut changed = l.packs.clone();
            changed[0]["recipes"][0]["duration_ticks"] = json!(41);
            let (sim, report) = Sim::upgrade(
                Content::load(changed).unwrap(),
                "start",
                60,
                &rows,
                &levels[..1],
                ground,
            )
            .unwrap();
            assert_eq!((report.steps, report.batches), (1, 1));
            let lines: String = sim
                .records()
                .into_iter()
                .map(|(k, v)| format!("[\"{k}\",[\"1\",\"0\"],{v}]\n"))
                .collect();
            assert_eq!(
                lines,
                include_str!("data/open/upgrade-1.jsonl").replace("\r\n", "\n")
            );
            assert!(report.lost.is_empty());
        }
    }
}
#[test]
fn running_inputs_and_limits() {
    let c = mini();
    let p = at(0, 0, 0);
    let mut s = sandbox(&c, 4);
    s.place(
        &[
            build(p, "mini:press", 0),
            pipe(at(-1, 0, 0), "mini:item_pipe", 63),
        ],
        &Bare,
    )
    .unwrap();
    let mut s = conjure(&s, &c, p, &[("mini:ore", 16), ("mini:water", 200)]).unwrap();
    s.step();
    let data = s.records();
    let old = mini_pack();
    for (ticks, cap, rate, yielded) in [(10, 4, 2, 2), (40, 32, 20, 3)] {
        let mut new = old.clone();
        new["recipes"][1]["outputs"]["mini:plate"] = json!(yielded);
        new["recipes"][1]["duration_ticks"] = json!(ticks);
        new["machines"][2]["slots"]["mini:ore"] = json!(cap);
        new["machines"][2]["ports"][0]["rate"] = json!(rate);
        new["machines"][3]["pipe"]["rate"] = json!(rate);
        let (mut t, r) = upgrade(&data, &[level(vec![old.clone()], json!({}))], vec![new]).unwrap();
        assert_eq!(
            stock(&t, p, "mini:ore")
                + r.lost
                    .get("mini:ore")
                    .map_or(0, |s| s.parse::<u64>().unwrap()),
            16
        );
        assert_eq!(stock(&t, p, "mini:water"), 200);
        assert_eq!(stock(&t, p, "mini:plate"), 0);
        let m = machine(&t.records(), Id(1));
        assert!(m["ports"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["rate"] == rate));
        assert!(m["ports"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v["credit"] == "0"));
        for _ in 0..ticks {
            t.step();
        }
        assert_eq!(stock(&t, p, "mini:plate"), yielded);
    }
    let mut new = old.clone();
    new["recipes"].as_array_mut().unwrap().pop();
    assert_eq!(
        blocked(&data, old.clone(), new.clone())["recipes/mini:press_plate"],
        1
    );
    let rule = level(vec![old], json!({"recipes/mini:press_plate":null}));
    let (t, r) = upgrade(&data, &[rule], vec![new]).unwrap();
    assert_eq!(
        (
            stock(&t, p, "mini:ore"),
            stock(&t, p, "mini:water"),
            r.batches
        ),
        (16, 200, 1)
    );
    assert_eq!(machine(&t.records(), Id(1))["recipe"], Value::Null);
}
#[test]
fn two_steps_and_unused_removals() {
    let old = mini_pack();
    let mut sim = sandbox(&mini(), 4);
    sim.place(
        &[
            build(at(0, 0, 0), "mini:crate", 0),
            build(at(4, 0, 0), "mini:crate", 0),
        ],
        &Bare,
    )
    .unwrap();
    let data = sim.records();
    let mut b = old.clone();
    b["machines"][0]["size"] = json!([1, 2, 1]);
    assert_eq!(
        blocked(&data, old.clone(), b.clone())["machines/mini:crate"],
        2
    );
    let mut c = b.clone();
    c["machines"][0]["id"] = json!("mini:box");
    c["machines"].as_array_mut().unwrap().pop();
    let levels = [
        level(
            vec![old.clone()],
            json!({"machines/mini:crate":"mini:crate"}),
        ),
        level(vec![b.clone()], json!({"machines/mini:crate":"mini:box"})),
    ];
    let (s, r) = upgrade(&data, &levels, vec![c.clone()]).unwrap();
    assert_eq!((r.steps, r.rebuilt), (2, 2));
    assert_eq!(machine(&s.records(), Id(1))["machine"], "mini:box");
    assert_eq!(id_at(&s, at(0, 1, 0)), Id(1));
    assert!(matches!(
        upgrade(&s.records(), &levels, vec![old.clone()]),
        Err(UpgradeError::Unknown)
    ));
    let mut bad = data.clone();
    bad.get_mut(&Key::Machine(Id(1))).unwrap().push(' ');
    assert!(matches!(
        upgrade(&bad, &levels, vec![c]),
        Err(UpgradeError::Damage(_))
    ));
    b["machines"][0]["size"] = json!([1, 1, 1]);
    b["machines"][0]["ports"][0]["mode"] = json!("out");
    assert_eq!(blocked(&data, old, b)["machines/mini:crate"], 2);
}
#[test]
fn paid_costs_and_partial_orders() {
    let old = play::play_packs();
    let c = Content::load(old.clone()).unwrap();
    let mut sim = world(
        &c,
        Mode::Creative,
        4,
        Some(&[
            ("play:log", 9),
            ("play:mallet", 1),
            ("play:flint", 2),
            ("play:rod", 1),
        ]),
    )
    .unwrap();
    let p = at(0, 0, 0);
    let belt = at(1, 0, 0);
    sim.place(
        &[build(p, "play:bench", 0), pipe(belt, "play:belt", 63)],
        &Bare,
    )
    .unwrap();
    sim.craft("play:make_hammer", 1).unwrap();
    sim.step();
    for price in [1, 5] {
        let mut changed = old.clone();
        changed[1]["machines"][0]["cost"]["play:log"] = json!(price);
        changed[1]["machines"][3]["cost"]["play:rod"] = json!(5);
        changed[1]["crafts"][0]["inputs"]["play:log"] = json!(4);
        let (mut t, r) = upgrade(
            &sim.records(),
            &[level(old.clone(), json!({}))],
            changed.clone(),
        )
        .unwrap();
        assert_eq!(r.orders, 2);
        if price == 5 {
            let mut bad = t.records();
            let mut m = machine(&bad, Id(1));
            assert_eq!(m["paid"]["play:log"], 2);
            m["paid"]["play:log"] = json!(6);
            bad.insert(Key::Machine(Id(1)), m.to_string());
            assert_eq!(
                load(&Content::load(changed).unwrap(), &bad)
                    .err()
                    .unwrap()
                    .why,
                "paid"
            );
        }
        t.place_with(&[clear(p), clear(belt)], Some("play:mallet"), &Bare)
            .unwrap();
        let stock = &t.player()["stock"];
        assert_eq!(stock["play:rod"], 1);
        assert_eq!(stock["play:flint"], 2);
        assert_eq!(
            stock["play:log"].as_u64().unwrap()
                + r.lost
                    .get("play:log")
                    .map_or(0, |n| n.parse::<u64>().unwrap()),
            9
        );
    }
}

#[test]
fn split_by_recipe_and_declared_removal() {
    let old = mini_pack();
    let mut sim = sandbox(&mini(), 4);
    sim.place(
        &[
            build(at(0, 0, 0), "mini:well", 0),
            build(at(5, 0, 0), "mini:crate", 0),
        ],
        &Bare,
    )
    .unwrap();
    let mut new = old.clone();
    new["machines"][1]["id"] = json!("mini:pump");
    new["recipes"][0]["machine"] = json!("mini:pump");
    new["machines"].as_array_mut().unwrap().remove(0);
    let mut rule = level(vec![old], json!({"machines/mini:crate":null}));
    rule.split =
        serde_json::from_value(json!({"mini:well":{"mini:draw_water":"mini:pump"}})).unwrap();
    let (t, r) = upgrade(&sim.records(), &[rule], vec![new]).unwrap();
    assert_eq!(r.removed, 1);
    assert_eq!(machine(&t.records(), Id(1))["machine"], "mini:pump");
    assert!(t.record(&Key::Machine(Id(2))).is_none());
}

#[test]
fn mined_rock_stays_clear_when_ids_shift() {
    let g = Wild::describe(7);
    let c = base();
    let ground = |c: &Content| Ok(Box::new(Grown::new(c, &g)?) as Box<dyn Terrain>);
    let mut sim = Sim::new(
        c.clone(),
        Setup {
            id: "w".into(),
            scenario: "yard".into(),
            mode: Mode::Sandbox,
            height: 64,
            slots: SLOTS,
            stock: None,
            generator: g.clone(),
        },
    )
    .unwrap();
    let land = ground(&c).unwrap();
    let p = (-32..32)
        .flat_map(|x| (-32..32).map(move |y| at(x, y, 1)))
        .find(|&p| {
            land.found(p).is_some_and(|s| {
                s.origin == p && [c.spot("base:hill"), c.spot("base:cliff")].contains(&Some(s.kind))
            })
        })
        .unwrap();
    let kind = if c.spot("base:hill") == Some(land.found(p).unwrap().kind) {
        "base:hill"
    } else {
        "base:cliff"
    };
    let [x, y] = p.local();
    let mut records = sim.records();
    let key = Key::Terrain(p.block());
    records.insert(
        key,
        json!({"features":[{"kind":kind,"left":0,"lx":x,"ly":y,"z":1}],"floors":[]}).to_string(),
    );
    sim = Sim::load(
        c,
        "yard",
        SLOTS,
        &*land,
        records.iter().map(|(k, v)| (k.to_string(), v)),
    )
    .unwrap();
    sim.place(&[pipe(p, "base:item_pipe", 63)], &*land).unwrap();
    let mut next = base_pack();
    let mut extra = next["spots"][0].clone();
    extra["id"] = json!("base:aaa");
    next["spots"].as_array_mut().unwrap().push(extra);
    let data = sim.records();
    let names: Vec<_> = data.keys().map(ToString::to_string).collect();
    let rows: Vec<_> = names
        .iter()
        .zip(data.values())
        .map(|(k, v)| (k.as_str(), v.as_bytes()))
        .collect();
    let (after, _) = Sim::upgrade(
        Content::load(vec![next]).unwrap(),
        "yard",
        SLOTS,
        &rows,
        &[level(vec![base_pack()], json!({}))],
        ground,
    )
    .unwrap();
    assert_eq!(after.record(&key), sim.record(&key));
    assert_eq!(after.owner(p), Owner::Pipe);
}

#[test]
fn smaller_stacks_report_the_exact_shortfall() {
    let sim = stocked(&mini(), 4, &[("mini:ore", 80), ("mini:plate", 16)]);
    let mut pack = mini_pack();
    pack["resources"][0]["stack"] = json!(3);
    let (t, r) = upgrade(
        &sim.records(),
        &[level(vec![mini_pack()], json!({}))],
        vec![pack],
    )
    .unwrap();
    assert_eq!(t.player()["stock"], json!({"mini:ore":72}));
    assert_eq!(json!(r.lost), json!({"mini:ore":"8","mini:plate":"16"}));
}
