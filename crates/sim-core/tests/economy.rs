use serde_json::{json, Value};
use sim_core::factory::{live::Live, Registry, Scenario};

fn pack() -> Value {
    json!({
        "id":"t","api":1,"version":"1","requires":{},
        "resources":[
            {"id":"t:a","name":"A","unit":"item"},
            {"id":"t:b","name":"B","unit":"item"},
            {"id":"t:w","name":"水","unit":"ml"}
        ],
        "hatches":[
            {"id":"t:out","name":"输出","mode":"out","carries":"item","rate":10,"cost":{"t:b":2}},
            {"id":"t:in","name":"输入","mode":"in","carries":"item","rate":5}
        ],
        "machines":[
            {"id":"t:big","type":"press","name":"机器","size":[2,2,1],
             "slots":{"t:a":20,"t:b":20,"t:w":20},"cost":{"t:a":5,"t:b":1},
             "sockets":[{"face":"west","accepts":["t:in","t:out"]},
                        {"cell":[1,0,0],"face":"east","hatch":"t:out"}]},
            {"id":"t:pipe","type":"pipe","name":"管","slots":{},
             "pipe":{"carries":"item","rate":20},"cost":{"t:a":1}}
        ],
        "recipes":[{"id":"t:make","machine":"t:big","duration_ticks":3,
                    "energy_per_tick":1,"inputs":{"t:b":1},"outputs":{"t:a":1}}]
    })
}
fn reg(p: Value) -> Result<Registry, String> {
    Registry::load(vec![serde_json::from_value(p).unwrap()])
}
fn scenario(stock: Value) -> Scenario {
    serde_json::from_value(
        json!({"size":[8,8,2],"stock":stock,"nodes":[],"fixtures":[],"links":[],"cases":[]}),
    )
    .unwrap()
}
fn start(stock: Value) -> Live {
    Live::new(reg(pack()).unwrap(), scenario(stock), None).unwrap()
}
fn edit(f: &mut Live, base: u32, edits: Value) -> Result<Value, String> {
    f.edit(serde_json::from_value(json!({"op":"edit","base":base,"edits":edits})).unwrap())
}
fn undo(f: &mut Live, base: u32) -> Result<Value, String> {
    f.edit(serde_json::from_value(json!({"op":"undo","base":base})).unwrap())
}
fn stock(f: &Live) -> Value {
    f.status(None)["stock"].clone()
}

#[test]
fn building_pays_and_removal_refunds() {
    let mut f = start(json!({"t:a":7,"t:b":1}));
    // Two machines need 10 A; the batch is refused whole and nothing is taken.
    assert_eq!(
        edit(&mut f, 0, json!([[0, 1, 0], [4, 1, 0]])).unwrap_err(),
        "cost"
    );
    assert_eq!(stock(&f), json!({"t:a":7,"t:b":1}));
    let patch = edit(&mut f, 0, json!([[0, 1, 0], [16, 2, 0], [17, 2, 0]])).unwrap();
    assert_eq!(patch["stock"], json!({}));
    assert_eq!(edit(&mut f, 1, json!([[18, 2, 0]])).unwrap_err(), "cost");
    // Changing a pipe's links in place is not a new pipe.
    edit(&mut f, 1, json!([[16, 2, 1], [17, 2, 4]])).unwrap();
    assert_eq!(stock(&f), json!({}));
    edit(&mut f, 2, json!([[0, 0, 0], [16, 0, 0]])).unwrap();
    assert_eq!(stock(&f), json!({"t:a":6,"t:b":1}));
    // A removal in the same batch pays for what replaces it.
    edit(&mut f, 3, json!([[17, 0, 0], [24, 2, 0]])).unwrap();
    assert_eq!(stock(&f), json!({"t:a":6,"t:b":1}));
}

#[test]
fn undo_reverses_the_bill() {
    let mut f = start(json!({"t:a":6,"t:b":3}));
    edit(&mut f, 0, json!([[0, 1, 0]])).unwrap();
    assert_eq!(stock(&f), json!({"t:a":1,"t:b":2}));
    undo(&mut f, 1).unwrap();
    assert_eq!(stock(&f), json!({"t:a":6,"t:b":3}));
    edit(&mut f, 2, json!([[0, 1, 0]])).unwrap();
    f.hatch(0, 2, Some("t:out")).unwrap();
    assert_eq!(stock(&f), json!({"t:a":1}));
    // Removing the machine returns the hatch the player mounted, not the built-in one.
    edit(&mut f, 3, json!([[0, 0, 0]])).unwrap();
    assert_eq!(stock(&f), json!({"t:a":6,"t:b":3}));
    // Spend the refund, then the undo cannot pay for the machine and its hatch again.
    edit(&mut f, 4, json!([[32, 2, 0], [33, 2, 0]])).unwrap();
    f.carry(0, "t:a", 1, true).unwrap_err();
    let before = stock(&f);
    edit(&mut f, 5, json!([[40, 1, 0]])).unwrap_err();
    assert_eq!(stock(&f), before);
    undo(&mut f, 5).unwrap();
    assert_eq!(stock(&f), json!({"t:a":6,"t:b":3}));
    undo(&mut f, 6).unwrap();
    assert_eq!(stock(&f), json!({"t:a":1}));
    assert_eq!(f.status(Some(0))["sockets"][0]["hatch"], "t:out");
}

#[test]
fn hatches_cost_on_mount_and_swap() {
    let mut f = start(json!({"t:a":5,"t:b":2}));
    edit(&mut f, 0, json!([[0, 1, 0]])).unwrap();
    assert_eq!(f.hatch(0, 2, Some("t:out")).unwrap_err(), "cost");
    assert_eq!(f.status(Some(0))["sockets"][0]["hatch"], Value::Null);
    f.hatch(0, 2, Some("t:in")).unwrap();
    assert_eq!(stock(&f), json!({"t:b":1}));
    f.carry(0, "t:b", 0, true).unwrap();
    edit(&mut f, 1, json!([[0, 0, 0]])).unwrap();
    let mut f = start(json!({"t:a":5,"t:b":3}));
    edit(&mut f, 0, json!([[0, 1, 0]])).unwrap();
    let patch = f.hatch(0, 2, Some("t:out")).unwrap();
    assert_eq!(patch["stock"], json!({}));
    // The built-in hatch is locked and never billed.
    assert_eq!(f.hatch(1, 0, None).unwrap_err(), "socket");
    f.hatch(0, 2, Some("t:in")).unwrap();
    assert_eq!(stock(&f), json!({"t:b":2}));
    f.hatch(0, 2, None).unwrap();
    assert_eq!(stock(&f), json!({"t:b":2}));
}

#[test]
fn carrying_by_hand() {
    let mut f = start(json!({"t:a":5,"t:b":30}));
    edit(&mut f, 0, json!([[0, 1, 0]])).unwrap();
    // Putting stops at the slot's capacity, taking at what is there.
    assert_eq!(f.carry(1, "t:b", 99, false).unwrap()["moved"], 20);
    assert_eq!(stock(&f), json!({"t:b":9}));
    assert_eq!(f.carry(0, "t:b", 3, true).unwrap()["moved"], 3);
    assert_eq!(f.carry(0, "t:a", 3, true).unwrap()["moved"], 0);
    assert_eq!(stock(&f), json!({"t:b":12}));
    for _ in 0..3 {
        f.step()
    }
    assert_eq!(f.carry(0, "t:a", 9, true).unwrap()["stock"]["t:a"], 1);
    for (cell, id) in [(0, "t:w"), (0, "t:x"), (20, "t:a")] {
        assert_eq!(f.carry(cell, id, 1, true).unwrap_err(), "carry");
    }
    // Putting also stops at what the factory holds.
    assert_eq!(f.carry(0, "t:a", 99, false).unwrap()["moved"], 1);
    assert_eq!(stock(&f), json!({"t:b":12}));
}

#[test]
fn sandbox_is_free_and_saves_keep_the_stock() {
    let s: Scenario = serde_json::from_value(
        json!({"size":[8,8,2],"nodes":[],"fixtures":[],"links":[],"cases":[]}),
    )
    .unwrap();
    let mut free = Live::new(reg(pack()).unwrap(), s.clone(), None).unwrap();
    let patch = edit(&mut free, 0, json!([[0, 1, 0], [4, 1, 0]])).unwrap();
    assert!(patch.get("stock").is_none());
    assert!(free.status(None).get("stock").is_none());
    assert_eq!(free.carry(0, "t:a", 1, true).unwrap_err(), "carry");
    let mut f = start(json!({"t:a":9,"t:b":4}));
    edit(&mut f, 0, json!([[0, 1, 0]])).unwrap();
    let save = f.save();
    assert_eq!(save["stock"], json!({"t:a":4,"t:b":3}));
    let g = Live::new(
        reg(pack()).unwrap(),
        scenario(json!({})),
        Some(save.clone()),
    )
    .unwrap();
    assert_eq!(stock(&g), json!({"t:a":4,"t:b":3}));
    // A stock belongs to a world with an economy and holds items only.
    assert_eq!(
        Live::new(reg(pack()).unwrap(), s, Some(save.clone()))
            .err()
            .unwrap(),
        "save"
    );
    assert!(free.save().get("stock").is_none());
    let sandbox = free.save();
    assert_eq!(
        Live::new(reg(pack()).unwrap(), scenario(json!({})), Some(sandbox))
            .err()
            .unwrap(),
        "save"
    );
    let mut bad = save;
    bad["stock"] = json!({"t:w":1});
    assert_eq!(
        Live::new(reg(pack()).unwrap(), scenario(json!({})), Some(bad))
            .err()
            .unwrap(),
        "save"
    );
    assert_eq!(
        Live::new(reg(pack()).unwrap(), scenario(json!({"t:w":1})), None)
            .err()
            .unwrap(),
        "inventory"
    );
}

#[test]
fn costs_are_whole_items_from_known_packs() {
    for (path, cost) in [
        ("machines", json!({"t:w":1})),
        ("machines", json!({"t:a":0})),
        ("machines", json!({"x:a":1})),
        ("hatches", json!({"t:w":1})),
    ] {
        let mut p = pack();
        p[path][0]["cost"] = cost;
        assert!(reg(p).err().unwrap().ends_with("cost"));
    }
}

#[test]
fn stock_is_held_in_slots() {
    let mut p = pack();
    p["resources"][0]["stack"] = json!(10);
    let world = |slots: u32, stock: Value| -> Scenario {
        serde_json::from_value(json!({
            "size":[8,8,2],"stock":stock,"slots":slots,"fixtures":[],"links":[],"cases":[],
            "nodes":[{"key":"m","machine":"t:big","cell":0,"initial":{"t:a":20}}]
        }))
        .unwrap()
    };
    let open = |slots, stock| Live::new(reg(p.clone()).unwrap(), world(slots, stock), None);
    // Ten A fill a slot; eleven need two.
    assert_eq!(open(1, json!({"t:a":11})).err().unwrap(), "inventory");
    let mut f = open(1, json!({"t:a":10})).unwrap();
    assert_eq!(f.carry(0, "t:a", 99, true).unwrap()["moved"], 0);
    edit(&mut f, 0, json!([[16, 2, 0]])).unwrap();
    // Taking stops when the last stack is full and no slot is free.
    assert_eq!(f.carry(0, "t:a", 99, true).unwrap()["moved"], 1);
    assert_eq!(stock(&f), json!({"t:a":10}));
    // A refund that does not fit refuses the removal and the undo alike.
    assert_eq!(edit(&mut f, 1, json!([[16, 0, 0]])).unwrap_err(), "full");
    assert_eq!(undo(&mut f, 1).unwrap_err(), "full");
    assert_eq!(f.anchor(16), Some(16));
    assert_eq!(stock(&f), json!({"t:a":10}));
    // Putting one back makes room for the refund.
    assert_eq!(f.carry(0, "t:a", 5, false).unwrap()["moved"], 1);
    edit(&mut f, 1, json!([[16, 0, 0]])).unwrap();
    assert_eq!(stock(&f), json!({"t:a":10}));
    // A second kind needs a slot of its own.
    assert_eq!(f.carry(0, "t:b", 1, true).unwrap()["moved"], 0);
    let save = f.save();
    let mut big = open(3, json!({})).unwrap();
    for _ in 0..3 {
        big.step()
    }
    assert_eq!(big.carry(0, "t:a", 99, true).unwrap()["moved"], 20);
    assert_eq!(big.carry(0, "t:b", 99, true).unwrap()["moved"], 0);
    let mut wide = big.save();
    assert!(Live::new(
        reg(p.clone()).unwrap(),
        world(3, json!({})),
        Some(wide.clone())
    )
    .is_ok());
    // A save whose stock no longer fits the scenario's slots is refused.
    assert_eq!(
        Live::new(
            reg(p.clone()).unwrap(),
            world(1, json!({})),
            Some(wide.take())
        )
        .err()
        .unwrap(),
        "save"
    );
    assert!(Live::new(reg(p.clone()).unwrap(), world(1, json!({})), Some(save)).is_ok());
    for (unit, stack) in [("item", 0), ("ml", 8)] {
        let mut bad = pack();
        bad["resources"][0]["unit"] = json!(unit);
        bad["resources"][0]["stack"] = json!(stack);
        bad["machines"][0]["cost"] = json!({});
        bad["machines"][1]["cost"] = json!({});
        assert!(reg(bad).is_err());
    }
}
