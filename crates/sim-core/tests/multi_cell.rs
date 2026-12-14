use serde_json::{json, Value};
use sim_core::{
    factory::{
        live::{Config, Live},
        Registry, Scenario,
    },
    Command,
};

fn pack() -> Value {
    json!({
        "id":"t","api":1,"version":"1","requires":{},
        "resources":[
            {"id":"t:a","name":"A","unit":"item"},
            {"id":"t:b","name":"B","unit":"item"},
            {"id":"t:w","name":"水","unit":"ml"}
        ],
        "hatches":[
            {"id":"t:out","name":"输出","mode":"out","carries":"item","rate":10},
            {"id":"t:in","name":"输入","mode":"in","carries":"item","rate":5},
            {"id":"t:water","name":"水仓","mode":"in","carries":"fluid","rate":20}
        ],
        "machines":[
            {"id":"t:big","type":"press","name":"机器","size":[2,2,2],
             "slots":{"t:a":20,"t:b":20,"t:w":20},
             "ports":[{"cell":[1,0,0],"face":"east","mode":"out","resource":"t:a","rate":10}]},
            {"id":"t:pipe","type":"pipe","name":"管","slots":{},"pipe":{"carries":"item","rate":20}},
            {"id":"t:sink","type":"crate","name":"箱","slots":{"t:a":20},
             "ports":[{"face":"west","mode":"in","resource":"t:a","rate":20}]}
        ],
        "recipes":[{"id":"t:make","machine":"t:big","duration_ticks":3,
                    "energy_per_tick":1,"inputs":{"t:b":1},"outputs":{"t:a":1}}]
    })
}
fn sockets() -> Value {
    let mut p = pack();
    let m = &mut p["machines"][0];
    m.as_object_mut().unwrap().remove("ports");
    m["sockets"] = json!([
        {"cell":[1,0,0],"face":"east","accepts":["t:out"]},
        {"cell":[1,0,1],"face":"east","hatch":"t:out"},
        {"face":"west","accepts":["t:in","t:out"]},
        {"face":"north"}]);
    p
}
fn scenario(nodes: Value, fixtures: Value) -> Scenario {
    serde_json::from_value(
        json!({"size":[8,8,3],"nodes":nodes,"fixtures":fixtures,"links":[],"cases":[]}),
    )
    .unwrap()
}
fn reg(p: Value) -> Result<Registry, String> {
    Registry::load(vec![serde_json::from_value(p).unwrap()])
}
fn start(p: Value, rot: i64, initial: Value, fixtures: Value) -> Live {
    Live::new(
        reg(p).unwrap(),
        scenario(
            json!([{"key":"m","machine":"t:big","cell":18,"rot":rot,"initial":initial}]),
            fixtures,
        ),
        None,
    )
    .unwrap()
}
fn empty(p: Value) -> Live {
    Live::new(reg(p).unwrap(), scenario(json!([]), json!([])), None).unwrap()
}
fn edit(f: &mut Live, base: u32, edits: Value) -> Result<Value, String> {
    f.edit(serde_json::from_value(json!({"op":"edit","base":base,"edits":edits})).unwrap())
}
fn cfg(r: &str, mode: u8, rate: u32) -> Option<Config> {
    Some(serde_json::from_value(json!({"resource":r,"mode":mode,"rate":rate})).unwrap())
}
fn run(f: &mut Live, n: u32) {
    for _ in 0..n {
        f.step()
    }
}
fn at(rows: &Value, i: usize) -> &Value {
    &rows.as_array().unwrap().iter().find(|v| v[0] == i).unwrap()[1]
}

#[test]
fn atomic_footprints() {
    let mut f = empty(pack());
    for (edits, err) in [
        (json!([[0, 1, 0], [9, 1, 0]]), "occupied"),
        (json!([[0, 3, 0], [7, 1, 0]]), "bounds"),
        (json!([[56, 1, 0]]), "bounds"),
        (json!([[128, 1, 0]]), "bounds"),
        (json!([[0, 1, 0, 4]]), "rot"),
        (json!([[0, 1, 0, -1]]), "rot"),
        (json!([[0, 2, 0, 1]]), "rot"),
    ] {
        assert_eq!(edit(&mut f, 0, edits).unwrap_err(), err);
        assert_eq!(f.snapshot().unwrap()["edits"], json!([]));
    }
    let patch = edit(&mut f, 0, json!([[0, 1, 0]])).unwrap();
    assert_eq!(patch["edits"], json!([[0, 1, 0]]));
    let cells = [0, 1, 8, 9, 64, 65, 72, 73];
    assert_eq!(patch["ports"].as_array().unwrap().len(), 8);
    for j in cells {
        assert_eq!(f.anchor(j), Some(0));
        assert_eq!(
            edit(&mut f, 1, json!([[15, 3, 0], [j, 3, 0]])).unwrap_err(),
            "occupied"
        );
        assert_eq!(f.anchor(15), None);
    }
    assert_eq!(edit(&mut f, 1, json!([[1, 0, 0]])).unwrap_err(), "anchor");
    assert_eq!(
        edit(&mut f, 1, json!([[0, 0, 0], [0, 1, 0]])).unwrap_err(),
        "occupied"
    );
    assert_eq!(f.configure(0, 0, None).unwrap_err(), "port");
    f.edit(Command::Undo { base: 1 }).unwrap();
    for j in cells {
        assert_eq!(f.anchor(j), None)
    }
    edit(&mut f, 2, json!([[73, 3, 0]])).unwrap();
    assert_eq!(edit(&mut f, 3, json!([[0, 1, 0]])).unwrap_err(), "occupied");
}

#[test]
fn rotated_footprints_and_delivery() {
    let mut p = pack();
    p["machines"][0]["size"] = json!([3, 2, 1]);
    p["machines"][0]["ports"] = json!([
        {"cell":[2,0,0],"face":"east","mode":"out","resource":"t:a","rate":10},
        {"cell":[2,0,0],"face":"up","mode":"in","resource":"t:b","rate":5},
        {"cell":[2,0,0],"face":"down","mode":"in","resource":"t:b","rate":5}]);
    for (r, (port, pipe, sink, mask)) in [
        (20, 21, 22, 5),
        (35, 43, 51, 10),
        (26, 25, 24, 5),
        (18, 10, 2, 10),
    ]
    .into_iter()
    .enumerate()
    {
        let mut f = start(
            p.clone(),
            r as i64,
            json!({"t:a":5}),
            json!([[pipe, "t:pipe", mask]]),
        );
        edit(&mut f, 0, json!([[sink, 3, 0, r]])).unwrap();
        if r == 1 {
            // A pipe facing the old east side cannot access the rotated output.
            edit(&mut f, 1, json!([[20, 2, 4]])).unwrap();
            assert_eq!(f.status(Some(20))["mask"], 0);
        }
        let expected = if r % 2 == 0 {
            vec![18, 19, 20, 26, 27, 28]
        } else {
            vec![18, 19, 26, 27, 34, 35]
        };
        let status = f.status(Some(port));
        assert_eq!(status["anchor"], 18);
        assert_eq!(status["ports"].as_array().unwrap().len(), 6);
        for j in expected {
            assert_eq!(f.anchor(j), Some(18));
            assert_eq!(
                at(&status["masks"], j),
                &json!(if j == port { 1 << r } else { 0 })
            );
        }
        let faces = at(&status["ports"], port);
        assert_eq!(faces[r]["mode"], 2);
        assert_eq!(faces[4]["mode"], 1);
        assert_eq!(faces[5]["mode"], 1);
        run(&mut f, 4);
        assert_eq!(f.inventory(sink)["t:a"], 2);
    }
    let mut f = empty(p);
    assert_eq!(
        edit(&mut f, 0, json!([[48, 1, 0, 1]])).unwrap_err(),
        "bounds"
    );
    assert_eq!(
        edit(&mut f, 0, json!([[0, 1, 0, 1], [17, 3, 0]])).unwrap_err(),
        "occupied"
    );
}

#[test]
fn separate_networks_share_stock() {
    let mut p = pack();
    let mut port = p["machines"][0]["ports"][0].clone();
    port["cell"] = json!([1, 0, 1]);
    p["machines"][0]["ports"].as_array_mut().unwrap().push(port);
    let mut f = start(
        p,
        0,
        json!({"t:a":5}),
        json!([
            [20, "t:pipe", 5],
            [21, "t:sink", 0],
            [84, "t:pipe", 5],
            [85, "t:sink", 0],
            [11, "t:pipe", 2]
        ]),
    );
    assert_eq!(f.status(Some(11))["mask"], 0);
    assert_eq!(f.status(None)["sources"], 2);
    run(&mut f, 4);
    for i in [21, 85] {
        assert_eq!(f.inventory(i)["t:a"], 2)
    }
    run(&mut f, 4);
    assert_eq!(f.inventory(83)["t:a"], 0);
    assert_eq!(
        f.inventory(21)["t:a"].as_u64().unwrap() + f.inventory(85)["t:a"].as_u64().unwrap(),
        5
    );
}

#[test]
fn direct_contact() {
    for (sink, qty) in [(20, 2), (28, 0)] {
        let mut p = pack();
        p["machines"][2]["size"] = json!([2, 2, 2]);
        let mut f = start(p, 0, json!({"t:a":4}), json!([[sink, "t:sink", 0]]));
        run(&mut f, 4);
        assert_eq!(f.inventory(sink + 1)["t:a"], qty);
    }
}

#[test]
fn hatch_transport_and_limits() {
    let mut f = start(
        sockets(),
        0,
        json!({"t:a":10}),
        json!([
            [20, "t:pipe", 5],
            [21, "t:sink", 0],
            [84, "t:pipe", 5],
            [85, "t:sink", 0]
        ]),
    );
    assert_eq!(f.status(Some(20))["mask"], 1);
    run(&mut f, 4);
    assert_eq!(f.inventory(21)["t:a"], 0);
    assert_eq!(f.inventory(85)["t:a"], 2);
    for (i, d, id) in [
        (83, 0, None),
        (83, 0, Some("t:in")),
        (19, 0, Some("t:in")),
        (19, 0, Some("t:bad")),
        (18, 5, Some("t:out")),
    ] {
        assert_eq!(f.hatch(i, d, id).unwrap_err(), "socket");
    }
    assert_eq!(f.configure(19, 0, None).unwrap_err(), "port");
    let patch = f.hatch(19, 0, Some("t:out")).unwrap();
    assert_eq!(patch["version"], 0);
    assert_eq!(patch["anchor"], 18);
    assert_eq!(at(&patch["hatches"], 19)[0], "t:out");
    assert_eq!(at(&patch["masks"], 20), 5);
    run(&mut f, 4);
    assert_eq!(f.inventory(21)["t:a"], 2);
    let patch = f.hatch(19, 0, None).unwrap();
    assert_eq!(at(&patch["masks"], 19), 0);
    assert_eq!(at(&patch["masks"], 20), 1);
    run(&mut f, 4);
    assert_eq!(f.inventory(21)["t:a"], 2);
    let patch = f.hatch(18, 2, Some("t:in")).unwrap();
    assert_eq!(at(&patch["ports"], 18)[2]["resource"], "t:b");
    for c in [cfg("t:a", 2, 5), cfg("t:a", 1, 6), cfg("t:w", 1, 5)] {
        assert_eq!(f.configure(18, 2, c).unwrap_err(), "port")
    }
    assert_eq!(f.configure(18, 5, cfg("t:a", 2, 1)).unwrap_err(), "port");
    let replaced = f.hatch(18, 2, Some("t:out")).unwrap();
    assert_eq!(at(&replaced["ports"], 18)[2]["resource"], "t:a");
    let water = f.hatch(18, 3, Some("t:water")).unwrap();
    assert_eq!(at(&water["ports"], 18)[3], Value::Null);
    f.configure(18, 3, cfg("t:w", 1, 10)).unwrap();
}

#[test]
fn rotated_hatch_undo() {
    let mut f = empty(sockets());
    let edits = json!([[18, 1, 0, 1]]);
    assert_eq!(edit(&mut f, 0, edits.clone()).unwrap()["edits"], edits);
    f.hatch(27, 1, Some("t:out")).unwrap();
    f.configure(27, 1, cfg("t:b", 2, 4)).unwrap();
    f.stop(91).unwrap();
    let before = f.status(Some(18));
    assert_eq!(before["stopped"], true);
    assert_eq!(before["rot"], 1);
    assert_eq!(before["anchor"], 18);
    let mut sub = f.status(Some(91));
    sub["index"] = json!(18);
    assert_eq!(sub, before);
    assert!(before["sockets"].as_array().unwrap().contains(
        &json!({"cell":27,"face":1,"accepts":["t:out"],"builtin":false,"hatch":"t:out"})
    ));
    edit(&mut f, 1, json!([[18, 0, 0]])).unwrap();
    for j in [18, 19, 26, 27, 82, 83, 90, 91] {
        assert_eq!(f.anchor(j), None)
    }
    assert_eq!(f.edit(Command::Undo { base: 2 }).unwrap()["edits"], edits);
    assert_eq!(f.snapshot().unwrap()["edits"], edits);
    assert_eq!(f.status(Some(18)), before);
}

#[test]
fn progress_and_undo_after_drain() {
    let mut f = start(pack(), 0, json!({"t:b":1}), json!([[20, "t:sink", 0]]));
    run(&mut f, 1);
    assert_eq!(edit(&mut f, 0, json!([[18, 0, 0]])).unwrap_err(), "running");
    run(&mut f, 2);
    assert_eq!(edit(&mut f, 0, json!([[18, 0, 0]])).unwrap_err(), "stock");
    run(&mut f, 1);
    let before = f.save();
    edit(&mut f, 0, json!([[18, 0, 0]])).unwrap();
    assert_eq!(f.status(None)["sources"], 0);
    f.edit(Command::Undo { base: 1 }).unwrap();
    assert_eq!(f.save(), before);
    assert_eq!(f.status(Some(91))["job"]["batches"], 1);
    assert_eq!(f.status(None)["sources"], 1);
}

#[test]
fn save_and_invalid_entries() {
    let mut f = start(sockets(), 1, json!({"t:b":3,"t:a":4}), json!([]));
    f.hatch(27, 1, Some("t:out")).unwrap();
    f.configure(27, 1, cfg("t:b", 2, 3)).unwrap();
    f.configure(91, 1, None).unwrap();
    run(&mut f, 4);
    let save = f.save();
    let load = |save| {
        Live::new(
            reg(sockets()).unwrap(),
            scenario(json!([]), json!([])),
            Some(save),
        )
    };
    let mut restored = load(save.clone()).unwrap();
    assert_eq!(restored.status(Some(91)), f.status(Some(91)));
    assert_eq!(restored.save(), save);
    run(&mut f, 9);
    run(&mut restored, 9);
    assert_eq!(restored.save(), f.save());
    for bad in 0..6 {
        let mut s = save.clone();
        let e = &mut s["entries"][0];
        match bad {
            0 => e["cell"] = json!(128),
            1 => e["hatches"][0][2] = json!("t:missing"),
            2 => e["hatches"][0][2] = json!("t:in"),
            3 => e["extra_ports"][0][0] = json!([5, 0, 0]),
            4 => e["extra_ports"][0][2]["credit"] = json!(100),
            _ => s["entries"]
                .as_array_mut()
                .unwrap()
                .push(save["entries"][0].clone()),
        }
        assert_eq!(load(s).err().unwrap(), "save");
    }
}

#[test]
fn invalid_content_and_model_bounds() {
    for (field, value) in [
        ("size", json!([0, 1, 1])),
        ("size", json!([1, 1, 5])),
        ("ports", json!([])),
        ("sockets", json!([{"face":"east"}])),
        ("sockets", json!([{"face":"west"},{"face":"west"}])),
        (
            "sockets",
            json!([{"face":"west","hatch":"t:in","accepts":["t:out"]}]),
        ),
        ("sockets", json!([{"face":"west","accepts":["t:bad"]}])),
        (
            "sockets",
            json!([{"face":"west","hatch":"t:out","resource":"t:w"}]),
        ),
    ] {
        let mut p = sockets();
        p["machines"][0][field] = value;
        assert!(reg(p).is_err())
    }
    for c in [[0, 0, 0], [2, 0, 0]] {
        let mut p = pack();
        p["machines"][0]["ports"][0]["cell"] = json!(c);
        assert!(reg(p).is_err());
    }
    let mut p = pack();
    p["machines"][1]["size"] = json!([1, 2, 1]);
    assert!(reg(p).is_err());
    let mut p = pack();
    let m = &mut p["machines"][0];
    m.as_object_mut().unwrap().remove("type");
    m["parts"] = json!([{"shape":"box","size":[2,2,2],"center":[0.5,0.5,1],"color":"#ffffff"}]);
    assert!(reg(p.clone()).is_ok());
    p["machines"][0]["parts"][0] =
        json!({"shape":"box","size":[2,2,2],"center":[0.5,0.5,1],"material":"lampOk"});
    assert!(reg(p.clone()).is_ok());
    p["machines"][0]["parts"][0]["material"] = json!("no-dash");
    assert!(reg(p.clone()).is_err());
    p["machines"][0]["parts"][0]["material"] = json!("steel");
    p["machines"][0]["parts"][0]["size"][0] = json!(2.1);
    assert!(reg(p).is_err());
}

#[test]
fn legacy_registry_and_format_one() {
    let registry = || {
        Registry::load(vec![
            serde_json::from_str(include_str!("../../../public/mods/base.json")).unwrap(),
            serde_json::from_str(include_str!("../../../public/mods/demo.json")).unwrap(),
        ])
        .unwrap()
    };
    let s = scenario(json!([]), json!([]));
    // The default pack now ships hatches and multi-cell machines, so its fingerprint is read
    // from a fresh world instead of being pinned; the format-1 entry shape is what must hold.
    let content = Live::new(registry(), s.clone(), None).unwrap().save()["content"].clone();
    let save = json!({"format":1,"size":[8,8,3],"content":content,"tick":1,"entries":[
 {"id":"base:item_pipe","cell":1,"links":3,"ports":[],"credit":0,"stock":{},"produced":{},"recipe":null,"energy":0,"batches":0,"remaining":0,"stopped":false}]});
    let f = Live::new(registry(), s, Some(save.clone())).unwrap();
    assert_eq!(f.save(), save);
}

#[test]
fn removed_surface_invalidates_distant_routes() {
    let mut f = start(
        pack(),
        0,
        json!({}),
        json!([[20, "t:pipe", 5], [21, "t:pipe", 5], [22, "t:sink", 0]]),
    );
    assert_eq!(f.status(None)["sources"], 1);
    let patch = edit(&mut f, 0, json!([[18, 0, 0]])).unwrap();
    assert_eq!(at(&patch["masks"], 20), 1);
    assert_eq!(f.status(None)["sources"], 0);
    f.edit(Command::Undo { base: 1 }).unwrap();
    assert_eq!(f.status(None)["sources"], 1);
    assert_eq!(f.status(Some(20))["mask"], 5);
}

#[test]
fn single_cell_visited_and_history_limit() {
    let mut f = empty(pack());
    for base in 0..65 {
        let id = if base % 2 == 0 { 3 } else { 0 };
        let patch = edit(&mut f, base, json!([[82, id, 0]])).unwrap();
        assert_eq!(patch["visited"], 7);
    }
    for base in 65..129 {
        f.edit(Command::Undo { base }).unwrap();
    }
    assert_eq!(f.edit(Command::Undo { base: 129 }).unwrap_err(), "history");
    assert_eq!(f.anchor(82), Some(82));
}
