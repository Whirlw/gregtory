use serde_json::{json, Value};
use sim_core::factory::*;
fn data() -> Value {
    serde_json::from_str(include_str!("../../../public/mods/base.json")).unwrap()
}
fn demo() -> Pack {
    serde_json::from_str(include_str!("../../../public/mods/demo.json")).unwrap()
}
fn scenario() -> Scenario {
    serde_json::from_str(include_str!("../../../public/workshop.json")).unwrap()
}
fn pack(v: Value) -> Pack {
    serde_json::from_value(v).unwrap()
}
fn standard() -> Registry {
    Registry::load(vec![demo(), pack(data())]).unwrap()
}
#[test]
fn stop_and_recover() {
    let reg = standard();
    let map = scenario();
    let cold = run(&reg, &map, 0, 2400).unwrap();
    assert_eq!(cold[0].devices["washer"].batches, 4);
    assert_eq!(cold[1].devices["washer"].batches, 8);
    let result = run(&reg, &map, 2400, 6000).unwrap();
    let water = &result[0].devices["washer"].slots["base:return"];
    assert_eq!((water.stock, water.blocked), (12000, 6000));
    assert_eq!(
        result[1].devices["washer"].slots["base:waste"].blocked,
        6000
    );
    assert_eq!(result[2].devices["press"].batches, 100);
    assert_eq!(
        result[2].devices["washer"].slots["base:return"].blocked,
        2000
    );
    assert_eq!(result[3].devices["press"].batches, 150);
    assert_eq!(result[3].devices["kiln"].batches, 75);
    assert_eq!(
        result[3].devices["purifier"].slots["base:water"].produced,
        450000
    );
    for case in result {
        for id in reg.resources.keys() {
            let mut balance = 0i64;
            for d in case.devices.values() {
                if let Some(s) = d.slots.get(id) {
                    balance +=
                        s.start as i64 + s.produced as i64 - s.consumed as i64 - s.stock as i64;
                }
            }
            assert_eq!(balance, 0, "{} {id}", case.name);
        }
    }
}
#[test]
fn recipe_only_change() {
    let mut base = data();
    let press = base["recipes"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["machine"] == "base:press")
        .unwrap();
    press["duration_ticks"] = json!(80);
    let reg = Registry::load(vec![pack(base)]).unwrap();
    assert_eq!(
        run(&reg, &scenario(), 2400, 6000).unwrap()[3].devices["press"].batches,
        75
    );
}
#[test]
fn custom_machine_and_batch_boundary() {
    let reg = standard();
    let mut s = scenario();
    s.nodes = vec![Node {
        rot: 0,
        key: "test".into(),
        cell: 0,
        machine: "demo:reservoir".into(),
        recipe: Some("demo:boil".into()),
        initial: [("base:water".into(), 2000), ("demo:steam".into(), 4000)].into(),
    }];
    s.links.clear();
    s.cases.truncate(1);
    s.cases[0].rates.clear();
    let mut f = Factory::compile(&reg, &s, &s.cases[0]).unwrap();
    let before = f.measure("".into(), 0, 59);
    assert_eq!(before.devices["test"].slots["demo:steam"].stock, 4000);
    let after = f.measure("".into(), 0, 2);
    let d = &after.devices["test"];
    assert_eq!(
        (
            d.batches,
            d.slots["demo:steam"].stock,
            d.slots["base:water"].stock
        ),
        (1, 5000, 1000)
    );
    assert_eq!(d.slots["demo:steam"].blocked, 1);
}
#[test]
fn rejects_bad_content() {
    assert!(Registry::load(vec![demo()]).is_err());
    let mut base = data();
    base["requires"] = json!({"demo":"0.1.0"});
    assert!(Registry::load(vec![pack(base), demo()]).is_err());
    for (ptr, bad) in [
        ("/resources/0/unit", json!("kg")),
        ("/resources/1/id", json!("base:ore")),
        ("/machines/0/slots/base:ore", json!(0)),
        ("/recipes/0/duration_ticks", json!(0)),
        ("/recipes/0/outputs/base:ore", json!(9)),
        ("/recipes/0/machine", json!("bad:unknown")),
    ] {
        let mut base = data();
        *base.pointer_mut(ptr).unwrap() = bad;
        assert!(Registry::load(vec![pack(base)]).is_err(), "{ptr}");
    }
    let mut s = scenario();
    s.links[0].resource = "base:water".into();
    assert!(run(&standard(), &s, 0, 100).is_err());
}
