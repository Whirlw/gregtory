use serde_json::{json, Value};
use sim_core::factory::{live::Live, Registry, Scenario};

fn pack() -> Value {
    json!({
        "id":"t","api":1,"version":"1","requires":{},
        "resources":[
            {"id":"t:a","name":"A","unit":"item"},
            {"id":"t:b","name":"B","unit":"item"},
            {"id":"t:w","name":"水","unit":"ml"},
            {"id":"t:k","name":"扳手","unit":"item","tool":{"works":["machine"],"uses":50}},
            {"id":"t:axe","name":"斧","unit":"item","tool":{"works":["wood"],"uses":50,"speed":3}}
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
             "pipe":{"carries":"item","rate":20},"cost":{"t:a":1}},
            {"id":"t:wood","type":"crate","name":"木箱","slots":{},"class":"wood",
             "cost":{"t:a":1}}
        ],
        "recipes":[{"id":"t:make","machine":"t:big","duration_ticks":3,
                    "energy_per_tick":1,"inputs":{"t:b":1},"outputs":{"t:a":1}}],
        "crafts":[
            {"id":"t:split","time":2,"inputs":{"t:a":1},"outputs":{"t:b":2}},
            {"id":"t:forge","time":4,"inputs":{"t:a":2},"outputs":{"t:k":1},
             "station":"t:wood","tools":["t:axe"]}
        ],
        "spots":[
            {"id":"t:tree","name":"树","class":"wood","hand":true,"time":6,"yields":{"t:a":1},
             "parts":[{"shape":"box","center":[0,0,0.5],"size":[0.4,0.4,1],"material":"wood"}]},
            {"id":"t:rock","name":"石","class":"stone","time":4,"yields":{"t:b":2},
             "parts":[{"shape":"box","center":[0,0,0.3],"size":[0.8,0.8,0.6],"material":"ore"}]}
        ]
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
// Every world here starts with one wrench on top of what the test names, and edits
// are made with it in hand.
fn start(mut stock: Value) -> Live {
    stock["t:k"] = json!(1);
    Live::new(reg(pack()).unwrap(), scenario(stock), None).unwrap()
}
fn place(base: u32, edits: Value) -> sim_core::Command {
    serde_json::from_value(json!({"op":"edit","base":base,"edits":edits})).unwrap()
}
fn edit(f: &mut Live, base: u32, edits: Value) -> Result<Value, String> {
    f.edit_with(place(base, edits), Some("t:k"))
}
// The stock without the wrench.
fn rest(v: &Value) -> Value {
    let mut v = v.clone();
    v.as_object_mut().unwrap().remove("t:k");
    v
}
fn undo(f: &mut Live, base: u32) -> Result<Value, String> {
    f.edit(serde_json::from_value(json!({"op":"undo","base":base})).unwrap())
}
fn tools(f: &Live) -> Value {
    f.status(None)["tools"].clone()
}
fn stock(f: &Live) -> Value {
    rest(&f.status(None)["stock"])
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
    assert_eq!(rest(&patch["stock"]), json!({}));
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
fn removal_returns_mounted_hatches_and_cannot_be_undone() {
    let mut f = start(json!({"t:a":6,"t:b":3}));
    edit(&mut f, 0, json!([[0, 1, 0]])).unwrap();
    assert_eq!(stock(&f), json!({"t:a":1,"t:b":2}));
    // A mistake is taken apart and built again; there is no undo where building costs.
    assert_eq!(undo(&mut f, 1).unwrap_err(), "history");
    f.hatch(0, 2, Some("t:out")).unwrap();
    assert_eq!(stock(&f), json!({"t:a":1}));
    // Removing the machine returns the hatch the player mounted, not the built-in one.
    edit(&mut f, 1, json!([[0, 0, 0]])).unwrap();
    assert_eq!(stock(&f), json!({"t:a":6,"t:b":3}));
    assert_eq!(undo(&mut f, 2).unwrap_err(), "history");
}

#[test]
fn tools_wear_out_and_gate_removal() {
    let mut p = pack();
    p["resources"][3]["tool"]["uses"] = json!(2);
    let world = scenario(json!({"t:a":20,"t:b":5,"t:k":2,"t:axe":1}));
    let mut f = Live::new(reg(p.clone()).unwrap(), world.clone(), None).unwrap();
    assert_eq!(tools(&f), json!({"t:axe":[50],"t:k":[2,2]}));
    f.edit(place(
        0,
        json!([[0, 1, 0], [16, 2, 0], [17, 2, 0], [24, 3, 0]]),
    ))
    .unwrap();
    // Nothing in hand, the wrong tool, and something that is not a tool at all.
    for hand in [None, Some("t:axe"), Some("t:a"), Some("t:none")] {
        let err = f.edit_with(place(1, json!([[16, 0, 0]])), hand);
        assert_eq!(err.unwrap_err(), "tool");
    }
    // Wood comes apart with an axe, and one tool has to work on the whole batch.
    for edits in [json!([[24, 0, 0]]), json!([[16, 0, 0], [24, 0, 0]])] {
        let err = f.edit_with(place(1, edits), Some("t:k"));
        assert_eq!(err.unwrap_err(), "tool");
    }
    f.edit_with(place(1, json!([[24, 0, 0]])), Some("t:axe"))
        .unwrap();
    // A batch takes one use, off the most worn tool of its kind.
    let patch = f
        .edit_with(place(2, json!([[16, 0, 0], [17, 0, 0]])), Some("t:k"))
        .unwrap();
    assert_eq!(patch["tools"], json!({"t:axe":[49],"t:k":[1,2]}));
    assert!(patch.get("broke").is_none());
    // Mounting needs no tool, taking a hatch off does. The worn wrench breaks on it.
    f.hatch(0, 2, Some("t:in")).unwrap();
    assert_eq!(f.hatch(0, 2, None).unwrap_err(), "tool");
    let patch = f.hatch_with(0, 2, None, Some("t:k")).unwrap();
    assert_eq!(patch["broke"], "t:k");
    assert_eq!(patch["stock"]["t:k"], 1);
    assert_eq!(tools(&f), json!({"t:axe":[49],"t:k":[2]}));
    // Tools stay in the stock: they are not put into machines.
    assert_eq!(f.carry(0, "t:k", 1, false).unwrap_err(), "carry");
    f.edit_with(place(3, json!([[0, 0, 0]])), Some("t:k"))
        .unwrap();
    // The last wrench breaks on the next job and nothing can be removed after it.
    f.edit(place(4, json!([[16, 2, 0], [17, 2, 0]]))).unwrap();
    let save = f.save();
    assert_eq!(save["tools"], json!({"t:axe":[49],"t:k":[1]}));
    let patch = f
        .edit_with(place(5, json!([[16, 0, 0]])), Some("t:k"))
        .unwrap();
    assert_eq!(patch["broke"], "t:k");
    assert_eq!(patch["tools"], json!({"t:axe":[49]}));
    assert!(patch["stock"].get("t:k").is_none());
    let err = f.edit_with(place(6, json!([[17, 0, 0]])), Some("t:k"));
    assert_eq!(err.unwrap_err(), "tool");
    // A save keeps the wear, and is refused when the list does not match the stock.
    let open = |save: Value| Live::new(reg(p.clone()).unwrap(), world.clone(), Some(save));
    assert_eq!(tools(&open(save.clone()).unwrap()), save["tools"]);
    for bad in [
        json!({"t:axe":[49]}),
        json!({"t:axe":[49],"t:k":[0]}),
        json!({"t:axe":[49],"t:k":[3]}),
        json!({"t:axe":[49],"t:k":[1,2]}),
        json!({"t:axe":[49],"t:k":[1],"t:a":[1]}),
    ] {
        let mut s = save.clone();
        s["tools"] = bad;
        assert_eq!(open(s).err().unwrap(), "save");
    }
    // Tools are items that never stack; classes are plain names.
    for (path, key, value) in [
        ("resources", "unit", json!("ml")),
        ("resources", "stack", json!(4)),
        ("resources", "tool", json!({"works":["machine"],"uses":0})),
        ("machines", "class", json!("Wood!")),
    ] {
        let mut bad = pack();
        let n = if path == "machines" { 2 } else { 3 };
        bad[path][n][key] = value;
        let err = reg(bad).err().unwrap();
        assert!(err.ends_with("tool") || err.ends_with("class"), "{err}");
    }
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
    assert_eq!(rest(&patch["stock"]), json!({}));
    // The built-in hatch is locked and never billed.
    assert_eq!(f.hatch_with(1, 0, None, Some("t:k")).unwrap_err(), "socket");
    f.hatch_with(0, 2, Some("t:in"), Some("t:k")).unwrap();
    assert_eq!(stock(&f), json!({"t:b":2}));
    f.hatch_with(0, 2, None, Some("t:k")).unwrap();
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
    assert_eq!(rest(&save["stock"]), json!({"t:a":4,"t:b":3}));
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
fn a_part_is_never_made_bare_handed() {
    // B is a part now: the hand craft that makes it has to name a tool.
    let mut p = pack();
    p["resources"][1]["layer"] = json!("part");
    assert!(reg(p.clone()).err().unwrap().ends_with("t:split tools"));
    p["crafts"][0]["tools"] = json!(["t:axe"]);
    assert!(reg(p.clone()).is_ok());
    // Only items stand in a layer, and only in one of the four.
    p["resources"][1]["layer"] = json!("gadget");
    assert!(reg(p.clone()).err().unwrap().ends_with("t:b layer"));
    p["resources"][1]["layer"] = json!("material");
    p["resources"][2]["layer"] = json!("material");
    assert!(reg(p).err().unwrap().ends_with("t:w layer"));
}

#[test]
fn stock_is_held_in_slots() {
    let mut p = pack();
    p["resources"][0]["stack"] = json!(10);
    let world = |slots: u32, stock: Value| -> Scenario {
        // One more slot than the test counts, for the wrench.
        let mut stock = stock;
        stock["t:k"] = json!(1);
        serde_json::from_value(json!({
            "size":[8,8,2],"stock":stock,"slots":slots + 1,"fixtures":[],"links":[],"cases":[],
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
    // A refund that does not fit refuses the removal.
    assert_eq!(edit(&mut f, 1, json!([[16, 0, 0]])).unwrap_err(), "full");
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

#[test]
fn hand_crafting_queues_and_takes_time() {
    let mut p = pack();
    p["resources"][4]["tool"]["uses"] = json!(2);
    let world = |slots: u32, stock: Value| -> Scenario {
        serde_json::from_value(json!({
            "size":[8,8,2],"stock":stock,"slots":slots,"nodes":[],"fixtures":[],"links":[],"cases":[]
        }))
        .unwrap()
    };
    let open =
        |slots, stock| Live::new(reg(p.clone()).unwrap(), world(slots, stock), None).unwrap();
    let mut f = open(24, json!({"t:a":12,"t:axe":1}));
    let raw = |f: &Live| f.status(None)["stock"].clone();
    let queue = |f: &Live| f.status(None)["queue"].clone();
    // The inputs of the whole order leave the stock when it is queued.
    assert_eq!(f.order("t:split", 3).unwrap()["stock"]["t:a"], 9);
    assert_eq!(f.order("t:split", 10).unwrap_err(), "cost");
    for (id, n) in [("t:none", 1), ("t:split", 0), ("t:split", 97)] {
        assert!(matches!(
            f.order(id, n).unwrap_err().as_str(),
            "craft" | "queue"
        ));
    }
    // A craft that needs a station is refused until one stands in the world.
    assert_eq!(f.order("t:forge", 1).unwrap_err(), "station");
    f.step();
    assert_eq!(queue(&f), json!([{"craft":"t:split","count":3,"left":1}]));
    assert!(raw(&f).get("t:b").is_none());
    f.step();
    assert_eq!(raw(&f)["t:b"], 2);
    assert_eq!(queue(&f), json!([{"craft":"t:split","count":2,"left":2}]));
    f.edit(place(0, json!([[0, 3, 0]]))).unwrap();
    f.order("t:forge", 3).unwrap();
    // The same craft as the last order joins it; anything else starts a new one.
    assert_eq!(f.order("t:forge", 2).unwrap_err(), "cost");
    f.order("t:split", 1).unwrap();
    assert_eq!(raw(&f)["t:a"], 1);
    assert_eq!(queue(&f).as_array().unwrap().len(), 3);
    // Cancelling returns the inputs of everything not made yet.
    f.cancel(2).unwrap();
    assert_eq!(f.cancel(5).unwrap_err(), "queue");
    assert_eq!(raw(&f)["t:a"], 2);
    for _ in 0..4 {
        f.step()
    }
    assert_eq!(raw(&f)["t:b"], 6);
    assert_eq!(queue(&f)[0], json!({"craft":"t:forge","count":3,"left":4}));
    // Without its station the front order waits, and nothing behind it moves.
    f.edit_with(place(1, json!([[0, 0, 0]])), Some("t:axe"))
        .unwrap();
    for _ in 0..3 {
        f.step()
    }
    assert_eq!(f.status(None)["wait"], "station");
    assert_eq!(queue(&f)[0]["left"], 4);
    f.edit(place(2, json!([[0, 3, 0]]))).unwrap();
    let save = f.save();
    assert_eq!(save["queue"], queue(&f));
    for _ in 0..4 {
        f.step()
    }
    // Each item made takes a use off the tools the craft names. The axe had two and
    // one went on the removal, so it breaks here and the rest of the order waits.
    assert_eq!(f.status(None)["tools"], json!({"t:k":[50]}));
    f.step();
    assert_eq!(f.status(None)["wait"], "tool");
    assert_eq!(queue(&f)[0], json!({"craft":"t:forge","count":2,"left":4}));
    f.cancel(0).unwrap();
    assert_eq!(raw(&f), json!({"t:a":6,"t:b":6,"t:k":1}));
    assert_eq!(f.status(None)["wait"], Value::Null);
    // A saved queue carries on where it was, and a bad one is refused.
    let load = |save: Value| Live::new(reg(p.clone()).unwrap(), world(24, json!({})), Some(save));
    let mut g = load(save.clone()).unwrap();
    for _ in 0..4 {
        g.step()
    }
    assert_eq!(g.status(None)["stock"]["t:k"], 1);
    for bad in [
        json!([{"craft":"t:none","count":1,"left":1}]),
        json!([{"craft":"t:split","count":0,"left":1}]),
        json!([{"craft":"t:split","count":1,"left":3}]),
    ] {
        let mut s = save.clone();
        s["queue"] = bad;
        assert_eq!(load(s).err().unwrap(), "save");
    }
    // A finished item with nowhere to go holds the queue until a slot frees up.
    let mut f = open(1, json!({"t:a":64}));
    f.order("t:split", 1).unwrap();
    for _ in 0..3 {
        f.step()
    }
    assert_eq!(f.status(None)["wait"], "full");
    assert_eq!(raw(&f), json!({"t:a":63}));
    // Cancelling it puts the input back in the stack it came from.
    f.cancel(0).unwrap();
    assert_eq!(raw(&f), json!({"t:a":64}));
    let mut f = open(2, json!({"t:a":64}));
    f.order("t:split", 2).unwrap();
    for _ in 0..4 {
        f.step()
    }
    assert_eq!(raw(&f), json!({"t:a":62,"t:b":4}));
    // The sandbox has no stock to craft from.
    let s: Scenario = serde_json::from_value(
        json!({"size":[8,8,2],"nodes":[],"fixtures":[],"links":[],"cases":[]}),
    )
    .unwrap();
    let mut free = Live::new(reg(p.clone()).unwrap(), s, None).unwrap();
    assert_eq!(free.order("t:split", 1).unwrap_err(), "craft");
    // Crafts are made of whole items, name real stations and real tools.
    for (key, value) in [
        ("time", json!(0)),
        ("inputs", json!({"t:w":1})),
        ("outputs", json!({})),
        ("outputs", json!({"t:a":1})),
        ("station", json!("t:none")),
        ("tools", json!(["t:a"])),
        ("tools", json!(["t:axe", "t:axe"])),
    ] {
        let mut bad = pack();
        bad["crafts"][1][key] = value;
        assert!(reg(bad).err().unwrap().ends_with("craft"));
    }
}

// An order whose inputs are short queues the hand crafts that make them ahead of
// itself, pays what the stock holds now and takes the rest when its turn comes.
#[test]
fn short_inputs_are_queued_ahead_as_orders_of_their_own() {
    let mut p = pack();
    p["resources"].as_array_mut().unwrap().extend(
        ["c", "d", "e", "f"].map(|x| json!({"id":format!("t:{x}"),"name":x,"unit":"item"})),
    );
    p["crafts"] = json!([
        {"id":"t:split","time":2,"inputs":{"t:a":1},"outputs":{"t:b":2}},
        {"id":"t:join","time":3,"inputs":{"t:b":3,"t:a":1},"outputs":{"t:c":1}},
        {"id":"t:top","time":1,"inputs":{"t:c":2,"t:b":1},"outputs":{"t:d":1}},
        {"id":"t:there","time":1,"inputs":{"t:e":1},"outputs":{"t:f":1}},
        {"id":"t:back","time":1,"inputs":{"t:f":1},"outputs":{"t:e":1}}
    ]);
    let open = |stock: Value| {
        let mut stock = stock;
        stock["t:k"] = json!(1);
        Live::new(reg(p.clone()).unwrap(), scenario(stock), None).unwrap()
    };
    let queue = |f: &Live| f.status(None)["queue"].clone();
    let held = |f: &Live, id: &str| f.status(None)["stock"][id].as_u64().unwrap_or(0);
    // The top order takes the one B that is held. Its 2 C take 6 B and 2 A; no B is
    // left, so 3 splits make the 6 from 3 A, and nothing is left over.
    let mut f = open(json!({"t:a":6,"t:b":1}));
    f.order("t:top", 1).unwrap();
    assert_eq!(
        queue(&f),
        json!([
            {"craft":"t:split","count":3,"left":2},
            {"craft":"t:join","count":2,"left":3,"owed":{"t:b":6}},
            {"craft":"t:top","count":1,"left":1,"owed":{"t:c":2}}
        ])
    );
    // What the stock held was paid at once: 3 A for the splits, 2 A for the joins and
    // the B for the top order.
    assert_eq!((held(&f, "t:a"), held(&f, "t:b")), (1, 0));
    for _ in 0..40 {
        f.step();
    }
    assert_eq!(queue(&f), json!([]));
    assert_eq!(
        (
            held(&f, "t:a"),
            held(&f, "t:b"),
            held(&f, "t:c"),
            held(&f, "t:d")
        ),
        (1, 0, 0, 1)
    );

    // Cancelling an order gives back only what it has paid; the order that was waiting
    // for its product then waits for it without being lost.
    let mut f = open(json!({"t:a":6,"t:b":1}));
    f.order("t:top", 1).unwrap();
    f.cancel(1).unwrap();
    assert_eq!((held(&f, "t:a"), held(&f, "t:b")), (3, 0));
    for _ in 0..20 {
        f.step();
    }
    assert_eq!(f.status(None)["wait"], "lack");
    assert_eq!(queue(&f)[0]["owed"], json!({"t:c":2}));
    assert_eq!(held(&f, "t:b"), 6);
    // It goes on once the stock holds what it owes.
    f.cancel(0).unwrap();
    assert_eq!(held(&f, "t:b"), 7);
    f.order("t:top", 1).unwrap();
    assert_eq!(queue(&f)[0], json!({"craft":"t:join","count":2,"left":3}));
    for _ in 0..20 {
        f.step();
    }
    assert_eq!(
        (queue(&f), held(&f, "t:d"), held(&f, "t:b")),
        (json!([]), 1, 0)
    );

    // Nothing is queued or paid when a raw material is short, when the plan does not
    // fit the queue, or when a craft would need its own product.
    let mut f = open(json!({"t:a":1,"t:b":1}));
    assert_eq!(f.order("t:top", 1).unwrap_err(), "cost");
    assert_eq!(f.order("t:there", 1).unwrap_err(), "locked");
    let mut g = open(json!({"t:e":1}));
    g.order("t:there", 1).unwrap();
    g.step();
    g.step();
    assert_eq!(g.order("t:there", 2).unwrap_err(), "cost");
    assert_eq!(
        (queue(&f), held(&f, "t:a"), held(&f, "t:b")),
        (json!([]), 1, 1)
    );
    let mut f = open(json!({"t:a":64,"t:b":0}));
    for _ in 0..5 {
        f.order("t:split", 1).unwrap();
        f.order("t:join", 1).unwrap_or_default();
    }
    let before = (queue(&f), held(&f, "t:a"));
    assert_eq!(before.0.as_array().unwrap().len(), 10);
    assert_eq!(f.order("t:top", 1).unwrap_err(), "queue");
    assert_eq!((queue(&f), held(&f, "t:a")), before);

    // A saved queue keeps what is owed, and a save that owes more than the order
    // takes is refused.
    let mut f = open(json!({"t:a":6,"t:b":1}));
    f.order("t:top", 1).unwrap();
    let mut save = f.save();
    let again = |save: &Value| {
        Live::new(
            reg(p.clone()).unwrap(),
            scenario(json!({"t:a":6,"t:b":1,"t:k":1})),
            Some(save.clone()),
        )
    };
    assert_eq!(queue(&again(&save).unwrap()), queue(&f));
    save["queue"][1]["owed"]["t:b"] = json!(7);
    assert!(again(&save).is_err());
}
#[test]
fn gathering_from_spots() {
    let world = |stock: Value, slots: u32, spots: Value, fixtures: Value| -> Scenario {
        serde_json::from_value(json!({
            "size":[8,8,2],"stock":stock,"slots":slots,"spots":spots,"seed":7,
            "fixtures":fixtures,"nodes":[],"links":[],"cases":[]
        }))
        .unwrap()
    };
    let spots = json!([[5, "t:tree"], [6, "t:rock"]]);
    let open = |stock: Value, slots: u32| {
        Live::new(
            reg(pack()).unwrap(),
            world(stock, slots, spots.clone(), json!([])),
            None,
        )
    };
    let mut f = open(json!({"t:k":1,"t:axe":1}), 24).unwrap();
    assert_eq!(f.snapshot().unwrap()["spots"], spots);
    let steps = |f: &mut Live, n: u32| {
        for _ in 0..n {
            f.step()
        }
    };
    // Bare hands are enough for a tree and cost nothing, but take the spot's full time.
    assert_eq!(
        f.gather(5, None).unwrap()["gathering"],
        json!({"cell":5,"tool":null,"time":6,"left":6})
    );
    steps(&mut f, 5);
    assert_eq!(stock(&f), json!({"t:axe":1}));
    assert_eq!(f.harvest(), None);
    // Clicking the same spot again does not start over.
    f.gather(5, None).unwrap();
    assert_eq!(f.status(None)["gathering"]["left"], 1);
    steps(&mut f, 1);
    assert_eq!(f.harvest(), Some(json!({"spot":"t:tree","cell":5})));
    assert_eq!(f.harvest(), None);
    assert_eq!(f.status(None)["gathering"], json!(null));
    assert_eq!(stock(&f), json!({"t:a":1,"t:axe":1}));
    // An axe three times as fast; it wears when the gathering is done. Changing the
    // tool half way starts over.
    f.gather(5, None).unwrap();
    steps(&mut f, 3);
    assert_eq!(f.gather(5, Some("t:axe")).unwrap()["gathering"]["left"], 2);
    steps(&mut f, 1);
    assert_eq!(f.status(None)["tools"]["t:axe"], json!([50]));
    steps(&mut f, 1);
    assert_eq!(f.status(None)["tools"]["t:axe"], json!([49]));
    assert_eq!(f.harvest().unwrap().get("waste"), None);
    // The axe does nothing to a rock, nor a wrench to a tree: they and bare hands take
    // ten times as long at bare-hand speed and get nothing, though the tool wears. A
    // tool that is not in the stock is refused.
    for (cell, hand, time) in [(6, None, 40), (6, Some("t:axe"), 40), (5, Some("t:k"), 60)] {
        let id = if cell == 5 { "t:tree" } else { "t:rock" };
        assert_eq!(
            f.gather(cell, hand).unwrap()["gathering"],
            json!({"cell":cell,"tool":hand,"time":time,"left":time,"waste":true})
        );
        steps(&mut f, time);
        assert_eq!(
            f.harvest(),
            Some(json!({"spot":id,"cell":cell,"waste":true}))
        );
    }
    assert_eq!(tools(&f)["t:axe"], json!([48]));
    assert_eq!(f.gather(5, Some("t:none")).unwrap_err(), "tool");
    assert_eq!(f.gather(7, None).unwrap_err(), "spot");
    assert_eq!(stock(&f), json!({"t:a":2,"t:axe":1}));
    // Nothing is built on a spot.
    assert_eq!(edit(&mut f, 0, json!([[6, 3, 0]])).unwrap_err(), "spot");
    edit(&mut f, 0, json!([[7, 3, 0]])).unwrap();
    // Spots are world data: the save keeps them, and the seed, over the scenario's.
    let save = f.save();
    assert_eq!(save["spots"], spots);
    assert_eq!(save["seed"], 7);
    let mut g = Live::new(
        reg(pack()).unwrap(),
        world(json!({}), 24, json!([]), json!([])),
        Some(save.clone()),
    )
    .unwrap();
    assert_eq!(g.snapshot().unwrap()["spots"], spots);
    let mut bad = save;
    bad["spots"] = json!([[7, "t:tree"]]);
    assert_eq!(
        Live::new(
            reg(pack()).unwrap(),
            world(json!({}), 24, json!([]), json!([])),
            Some(bad)
        )
        .err()
        .unwrap(),
        "save"
    );
    // A full stock leaves the spot alone.
    let mut full = open(json!({"t:k":1}), 1).unwrap();
    assert_eq!(full.gather(5, None).unwrap_err(), "full");
    // The sandbox has no stock to gather into.
    let mut free: Live = Live::new(
        reg(pack()).unwrap(),
        serde_json::from_value(json!({
            "size":[8,8,2],"spots":spots,"fixtures":[],"nodes":[],"links":[],"cases":[]
        }))
        .unwrap(),
        None,
    )
    .unwrap();
    assert_eq!(free.gather(5, None).unwrap_err(), "gather");
    // Not even the corner of a larger machine, in the sandbox too.
    assert_eq!(free.edit(place(0, json!([[4, 1, 0]]))).unwrap_err(), "spot");
    // A spot has to be a known one on a free cell.
    for (spots, fixtures) in [
        (json!([[5, "t:bush"]]), json!([])),
        (json!([[5, "t:tree"], [5, "t:rock"]]), json!([])),
        (json!([[5, "t:tree"]]), json!([[5, "t:wood", 0]])),
        (json!([[999, "t:tree"]]), json!([])),
    ] {
        assert_eq!(
            Live::new(
                reg(pack()).unwrap(),
                world(json!({}), 24, spots, fixtures),
                None
            )
            .err()
            .unwrap(),
            "spot"
        );
    }
    for (key, value) in [
        ("yields", json!({"t:w":1})),
        ("yields", json!({})),
        ("class", json!("Wood")),
        ("parts", json!([])),
        ("time", json!(0)),
    ] {
        let mut p = pack();
        p["spots"][0][key] = value;
        assert!(reg(p).err().unwrap().ends_with("spot"));
    }
    let mut p = pack();
    p["resources"][4]["tool"]["speed"] = json!(0);
    assert!(reg(p).err().unwrap().ends_with("tool"));
}

#[test]
fn things_show_up_once_any_material_was_held() {
    let mut p = pack();
    p["machines"][2]["unlock"] = json!(["t:b"]);
    let world = |stock: Value| -> Scenario {
        serde_json::from_value(json!({
            "size":[8,8,2],"stock":stock,"fixtures":[],"links":[],"cases":[],
            "nodes":[{"key":"m","machine":"t:big","cell":0,"initial":{"t:a":5,"t:b":1}}]
        }))
        .unwrap()
    };
    let mut f = Live::new(reg(p.clone()).unwrap(), world(json!({"t:k":1})), None).unwrap();
    assert_eq!(f.status(None)["seen"], json!(["t:k"]));
    // Nothing made of A has been held yet.
    assert_eq!(edit(&mut f, 0, json!([[16, 2, 0]])).unwrap_err(), "locked");
    assert_eq!(f.order("t:split", 1).unwrap_err(), "locked");
    f.carry(0, "t:a", 2, true).unwrap();
    assert_eq!(f.status(None)["seen"], json!(["t:a", "t:k"]));
    // One material is enough: the big machine also wants B, which only its cost lacks.
    edit(&mut f, 0, json!([[16, 2, 0]])).unwrap();
    assert_eq!(edit(&mut f, 1, json!([[18, 1, 0]])).unwrap_err(), "cost");
    // A gate has to be held itself.
    assert_eq!(edit(&mut f, 1, json!([[17, 3, 0]])).unwrap_err(), "locked");
    f.order("t:split", 1).unwrap();
    // What was held once stays known with none left.
    assert_eq!(stock(&f), json!({}));
    assert_eq!(edit(&mut f, 1, json!([[17, 2, 0]])).unwrap_err(), "cost");
    // Holding B opens the gate; only the cost is missing now.
    f.carry(0, "t:b", 1, true).unwrap();
    assert_eq!(edit(&mut f, 1, json!([[17, 3, 0]])).unwrap_err(), "cost");
    let save = f.save();
    assert_eq!(save["seen"], json!(["t:a", "t:b", "t:k"]));
    let g = Live::new(
        reg(p.clone()).unwrap(),
        world(json!({})),
        Some(save.clone()),
    )
    .unwrap();
    assert_eq!(g.status(None)["seen"], save["seen"]);
    let mut bad = save;
    bad["seen"] = json!(["t:w"]);
    assert_eq!(
        Live::new(reg(p.clone()).unwrap(), world(json!({})), Some(bad))
            .err()
            .unwrap(),
        "save"
    );
    // The sandbox hides nothing.
    let mut free: Live = Live::new(
        reg(p.clone()).unwrap(),
        serde_json::from_value(
            json!({"size":[8,8,2],"fixtures":[],"nodes":[],"links":[],"cases":[]}),
        )
        .unwrap(),
        None,
    )
    .unwrap();
    free.edit(place(0, json!([[17, 3, 0]]))).unwrap();
    assert!(free.status(None).get("seen").is_none());
    let mut q = pack();
    q["crafts"][0]["unlock"] = json!(["t:w"]);
    assert!(reg(q).err().unwrap().ends_with("unlock"));
}

#[test]
fn a_creative_world_conjures_items_and_locks_nothing() {
    let mut p = pack();
    p["machines"][2]["unlock"] = json!(["t:b"]);
    let world = |creative: bool| -> Scenario {
        serde_json::from_value(json!({
            "size":[8,8,2],"stock":{},"slots":3,"creative":creative,
            "fixtures":[],"nodes":[],"links":[],"cases":[]
        }))
        .unwrap()
    };
    let mut plain = Live::new(reg(p.clone()).unwrap(), world(false), None).unwrap();
    assert_eq!(plain.conjure("t:a", 1, false).unwrap_err(), "creative");

    let mut f = Live::new(reg(p.clone()).unwrap(), world(true), None).unwrap();
    // Nothing is locked, but building still costs.
    assert_eq!(edit(&mut f, 0, json!([[17, 3, 0]])).unwrap_err(), "cost");
    assert_eq!(f.conjure("t:none", 1, false).unwrap_err(), "creative");
    assert_eq!(f.conjure("t:w", 1, false).unwrap_err(), "creative");
    // A tool comes unworn and fills a slot of its own.
    let v = f.conjure("t:k", 1, false).unwrap();
    assert_eq!(v["stock"], json!({"t:k":1}));
    assert_eq!(v["tools"]["t:k"].as_array().unwrap().len(), 1);
    // Only as many as fit arrive, and none at all is an error.
    let v = f.conjure("t:a", 1000, false).unwrap();
    let full = v["stock"]["t:a"].as_u64().unwrap();
    assert!(full < 1000);
    assert_eq!(f.conjure("t:a", 1, false).unwrap_err(), "full");
    f.conjure("t:a", 1, true).unwrap();
    assert_eq!(stock(&f)["t:a"], json!(full - 1));
    assert_eq!(
        f.conjure("t:a", u32::MAX, true).unwrap()["stock"],
        json!({"t:k":1})
    );
    // The save is an ordinary one.
    let save = f.save();
    let g = Live::new(reg(p).unwrap(), world(false), Some(save)).unwrap();
    assert_eq!(g.status(None)["stock"], json!({"t:k":1}));
}

#[test]
fn machines_with_several_recipes_pick_by_what_is_loaded() {
    let mut p = pack();
    p["resources"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"t:c","name":"C","unit":"item"}));
    p["machines"].as_array_mut().unwrap().push(json!(
        {"id":"t:zoven","type":"kiln","name":"炉","slots":{"t:a":10,"t:b":10,"t:c":10}}
    ));
    for (id, from) in [("t:bake_a", "t:a"), ("t:bake_b", "t:b")] {
        p["recipes"].as_array_mut().unwrap().push(json!(
            {"id":id,"machine":"t:zoven","duration_ticks":2,"energy_per_tick":0,
             "inputs":{from:1},"outputs":{"t:c":1}}
        ));
    }
    let mut f = Live::new(
        reg(p).unwrap(),
        serde_json::from_value(json!({
            "size":[8,8,2],"fixtures":[],"links":[],"cases":[],
            "nodes":[{"key":"o","machine":"t:zoven","cell":0,"initial":{"t:b":2}}]
        }))
        .unwrap(),
        None,
    )
    .unwrap();
    // The first recipe has nothing to work with, so the oven bakes B.
    for _ in 0..2 {
        f.step()
    }
    let s = f.status(Some(0));
    assert_eq!(s["job"]["recipe"], "t:bake_b");
    assert_eq!(s["slots"]["t:c"]["stock"], 1);
    for _ in 0..2 {
        f.step()
    }
    assert_eq!(f.status(Some(0))["slots"]["t:c"]["stock"], 2);
    // With B gone it stays on its last recipe until something else is loaded.
    f.step();
    assert_eq!(f.status(Some(0))["job"]["recipe"], "t:bake_b");
}

#[test]
fn quests_open_in_order_and_deliveries_open_gates() {
    let mut p = pack();
    p["quests"] = json!([
        {"id":"t:q1","name":"拿 A","have":{"t:a":2}},
        {"id":"t:q2","name":"放木箱","after":["t:q1"],"build":{"t:wood":1}},
        {"id":"t:q3","name":"交 B","after":["t:q2"],"have":{"t:b":2},"deliver":true}
    ]);
    p["crafts"][1]["unlock"] = json!(["t:q3"]);
    let world = |stock: Value| -> Scenario {
        serde_json::from_value(json!({
            "size":[8,8,2],"stock":stock,"fixtures":[],"links":[],"cases":[],
            "nodes":[{"key":"m","machine":"t:big","cell":0,"initial":{"t:a":5,"t:b":3}}]
        }))
        .unwrap()
    };
    let mut f = Live::new(reg(p.clone()).unwrap(), world(json!({"t:k":1})), None).unwrap();
    f.step();
    assert_eq!(f.status(None)["quests"], json!([]));
    f.carry(0, "t:a", 2, true).unwrap();
    // A delivery cannot be made before the quests it follows.
    assert_eq!(f.deliver("t:q3").unwrap_err(), "quest");
    f.step();
    assert_eq!(f.status(None)["quests"], json!(["t:q1"]));
    // The second quest only opens now; the box takes one A, and the first stays done.
    f.edit_with(place(0, json!([[17, 3, 0]])), Some("t:k"))
        .unwrap();
    f.step();
    assert_eq!(f.status(None)["quests"], json!(["t:q1", "t:q2"]));
    assert_eq!(f.order("t:forge", 1).unwrap_err(), "locked");
    assert_eq!(f.deliver("t:q3").unwrap_err(), "cost");
    f.carry(0, "t:b", 3, true).unwrap();
    for _ in 0..5 {
        f.step()
    }
    // Holding the items is not enough for a delivery.
    assert_eq!(f.status(None)["quests"], json!(["t:q1", "t:q2"]));
    // The machine keeps turning B into A meanwhile, so compare against the stock now.
    let mut left = stock(&f);
    left["t:b"] = json!(left["t:b"].as_u64().unwrap() - 2);
    let v = f.deliver("t:q3").unwrap();
    assert_eq!(v["quests"], json!(["t:q1", "t:q2", "t:q3"]));
    assert_eq!(
        stock(&f)["t:b"].as_u64().unwrap_or(0),
        left["t:b"].as_u64().unwrap()
    );
    assert_eq!(f.deliver("t:q3").unwrap_err(), "quest");
    // The delivered quest is a gate: the forge now only lacks its tool.
    assert_eq!(f.order("t:forge", 1).unwrap_err(), "tool");
    let save = f.save();
    assert_eq!(save["quests"], json!(["t:q1", "t:q2", "t:q3"]));
    let g = Live::new(
        reg(p.clone()).unwrap(),
        world(json!({})),
        Some(save.clone()),
    )
    .unwrap();
    assert_eq!(g.status(None)["quests"], save["quests"]);
    let mut bad = save;
    bad["quests"] = json!(["t:q9"]);
    assert_eq!(
        Live::new(reg(p.clone()).unwrap(), world(json!({})), Some(bad))
            .err()
            .unwrap(),
        "save"
    );
    // A quest may only follow one listed before it, and needs a goal.
    for q in [
        json!([{"id":"t:q1","name":"一","after":["t:q2"],"have":{"t:a":1}},
               {"id":"t:q2","name":"二","have":{"t:a":1}}]),
        json!([{"id":"t:q1","name":"一"}]),
        json!([{"id":"t:q1","name":"一","build":{"t:wood":1},"deliver":true}]),
        json!([{"id":"t:q1","name":"一","have":{"t:w":1}}]),
    ] {
        let mut bad = pack();
        bad["quests"] = q;
        assert!(reg(bad).err().unwrap().ends_with("quest"));
    }
}

#[test]
fn a_spot_covers_its_whole_footprint() {
    // A tree two cells wide and deep and five layers high in a world of two layers.
    let tall = || {
        let mut p = pack();
        p["spots"][0]["size"] = json!([2, 2, 5]);
        p["spots"][0]["parts"] = json!([
            {"shape":"drum","center":[0.5,0.5,1],"size":[0.4,0.4,2],"sides":6,"top":0.7},
            {"shape":"drum","center":[0.5,0.5,3.5],"size":[2,2,3],"sides":7,"bottom":0.6,"top":0},
            {"shape":"drum","center":[0.5,0.5,1.5],"size":[1.6,0.2,0.2],"axis":"x"},
            {"shape":"drum","center":[0.5,0.5,1.5],"size":[0.2,1.6,0.2],"axis":"y"}
        ]);
        p
    };
    let world = |stock: Value, spots: Value| -> Scenario {
        serde_json::from_value(json!({
            "size":[8,8,2],"stock":stock,"spots":spots,"seed":7,
            "fixtures":[],"nodes":[],"links":[],"cases":[]
        }))
        .unwrap()
    };
    let spots = json!([[9, "t:tree"]]);
    // Any cell under it gathers from it, and the gathering is the spot's own.
    let mut f = Live::new(reg(tall()).unwrap(), world(json!({}), spots.clone()), None).unwrap();
    assert_eq!(f.gather(18, None).unwrap()["gathering"]["cell"], 9);
    for _ in 0..6 {
        f.step()
    }
    assert_eq!(f.harvest().unwrap(), json!({"spot":"t:tree","cell":9}));
    assert_eq!(f.status(None)["stock"], json!({"t:a":1}));
    assert_eq!(f.gather(11, None).unwrap_err(), "spot");
    // Nothing is built on any cell it covers, on the upper layer either; the cell
    // beside it is free.
    let mut free = Live::new(
        reg(tall()).unwrap(),
        world(Value::Null, spots.clone()),
        None,
    )
    .unwrap();
    for cell in [9, 10, 17, 18, 64 + 9, 64 + 18] {
        assert_eq!(
            free.edit(place(0, json!([[cell, 3, 0]]))).unwrap_err(),
            "spot"
        );
    }
    free.edit(place(0, json!([[11, 3, 0]]))).unwrap();
    // Spots may not overlap or hang over the edge of the map.
    for spots in [
        json!([[9, "t:tree"], [10, "t:rock"]]),
        json!([[7, "t:tree"]]),
    ] {
        let made = Live::new(reg(tall()).unwrap(), world(json!({}), spots), None);
        assert_eq!(made.err().unwrap(), "spot");
    }
    for size in [json!([5, 1, 1]), json!([1, 1, 9]), json!([0, 1, 1])] {
        let mut p = tall();
        p["spots"][0]["size"] = size;
        assert!(reg(p).err().unwrap().ends_with("spot"));
    }
    // A drum's two sizes across its axis are one diameter; its ends are shares of it,
    // not both nothing; a prism has three sides or more; a box takes none of these.
    for part in [
        json!({"shape":"drum","center":[0.5,0.5,1],"size":[0.4,0.4,2],"axis":"x"}),
        json!({"shape":"drum","center":[0.5,0.5,1],"size":[0.4,0.4,2],"axis":"z"}),
        json!({"shape":"drum","center":[0.5,0.5,1],"size":[0.4,0.4,2],"top":1.5}),
        json!({"shape":"drum","center":[0.5,0.5,1],"size":[0.4,0.4,2],"top":0,"bottom":0}),
        json!({"shape":"drum","center":[0.5,0.5,1],"size":[0.4,0.4,2],"sides":2}),
        json!({"shape":"box","center":[0.5,0.5,1],"size":[0.4,0.4,2],"sides":4}),
        json!({"shape":"box","center":[0.5,0.5,1],"size":[0.4,0.4,2],"top":0.5}),
    ] {
        let mut p = tall();
        p["spots"][0]["parts"][0] = part;
        assert!(reg(p).err().unwrap().ends_with("spot"));
    }
}

// A pack lists kinds of tool and materials, and every material makes its own tool of
// each kind it names: the kind says what it works on, the material how well.
#[test]
fn tools_come_in_materials() {
    let packed = || {
        let mut p = pack();
        p["tools"] = json!([
            {"id":"t:pick","name":"镐","icon":"pickaxe","works":["stone"]},
            {"id":"t:saw","name":"锯","icon":"saw","uses":50,"speed":150}
        ]);
        p["materials"] = json!([
            {"id":"t:a","name":"燧石","level":1,"speed":2,"uses":3,
             "dark":0,"tint":1,"light":2,"tools":["t:pick","t:saw"]},
            {"id":"t:iron","name":"铁","level":2,"speed":4,"uses":8,
             "dark":0,"tint":1,"light":2,"grain":10,"tools":["t:pick"]}
        ]);
        p["spots"][1]["level"] = json!(2);
        p["spots"][1]["time"] = json!(8);
        p["crafts"][0]["tools"] = json!(["t:pick"]);
        p["quests"] = json!([{"id":"t:q","name":"镐","have":{"t:pick":2}}]);
        p
    };
    let made = serde_json::to_value(reg(packed()).unwrap()).unwrap();
    assert_eq!(
        made["resources"]["t:iron_pick"],
        json!({"id":"t:iron_pick","name":"铁镐","unit":"item","icon":"pickaxe","tint":1,
               "tool":{"works":["stone"],"uses":8,"speed":4,"level":2,
                       "kind":"t:pick","material":"t:iron"}})
    );
    // The kind takes its share of the material's uses and speed.
    assert_eq!(made["resources"]["t:a_saw"]["tool"]["uses"], 1);
    assert_eq!(made["resources"]["t:a_saw"]["tool"]["speed"], 3);
    let world: Scenario = serde_json::from_value(json!({
        "size":[8,8,2],"stock":{"t:a":9,"t:a_pick":1,"t:iron_pick":1},"spots":[[6, "t:rock"]],
        "fixtures":[],"nodes":[],"links":[],"cases":[]
    }))
    .unwrap();
    let mut f = Live::new(reg(packed()).unwrap(), world, None).unwrap();
    let steps = |f: &mut Live, n: u32| {
        for _ in 0..n {
            f.step()
        }
    };
    // The right kind a level too low keeps its speed, but still wastes ten times that.
    let g = f.gather(6, Some("t:a_pick")).unwrap();
    assert_eq!(g["gathering"]["time"], 40);
    assert_eq!(g["gathering"]["waste"], true);
    let g = f.gather(6, Some("t:iron_pick")).unwrap();
    assert_eq!(g["gathering"]["time"], 2);
    steps(&mut f, 2);
    assert_eq!(f.status(None)["stock"]["t:b"], 2);
    assert_eq!(tools(&f), json!({"t:a_pick":[3],"t:iron_pick":[7]}));
    // A quest that asks for a kind counts all its tools.
    assert_eq!(f.status(None)["quests"], json!(["t:q"]));
    // A craft takes any tool of the kind, the lowest level first, then the next.
    f.order("t:split", 4).unwrap();
    steps(&mut f, 8);
    assert_eq!(tools(&f), json!({"t:iron_pick":[6]}));
    for (path, value) in [
        ("/materials/0/level", json!(0)),
        ("/materials/0/tools/0", json!("t:k")),
        ("/materials/1/id", json!("t:a")),
        ("/tools/0/icon", json!("no icon")),
        ("/tools/0/id", json!("t:a")),
        ("/crafts/0/tools/0", json!("t:iron_pick")),
        ("/quests/0/have", json!({"t:none":1})),
    ] {
        let mut bad = packed();
        *bad.pointer_mut(path).unwrap() = value;
        assert!(reg(bad).is_err(), "{path}");
    }
}
