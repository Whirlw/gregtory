use serde_json::{json, Value};
use sim_core::factory::{
    live::{Config, Live},
    Registry, Scenario,
};

// A port without a resource moves any item its machine holds a slot for.
fn pack() -> Value {
    let any = json!([{"face":"west","mode":"in","rate":20},{"face":"east","mode":"out","rate":20}]);
    json!({
        "id":"t","api":1,"version":"1","requires":{},
        "resources":[
            {"id":"t:a","name":"A","unit":"item"},
            {"id":"t:b","name":"B","unit":"item"},
            {"id":"t:c","name":"C","unit":"item"},
            {"id":"t:w","name":"水","unit":"ml"}
        ],
        "machines":[
            {"id":"t:box","type":"crate","name":"箱","slots":{"t:a":20,"t:b":20,"t:c":20},"ports":any},
            {"id":"t:mill","type":"press","name":"机器","slots":{"t:a":20,"t:b":20,"t:c":20,"t:w":20},
             "ports":any},
            {"id":"t:tank","type":"tank","name":"罐","slots":{"t:w":20}},
            {"id":"t:pipe","type":"pipe","name":"管","slots":{},"pipe":{"carries":"item","rate":20}},
            {"id":"t:tube","type":"pipe","name":"水管","slots":{},"pipe":{"carries":"fluid","rate":20}}
        ],
        "recipes":[
            {"id":"t:ab","machine":"t:mill","duration_ticks":2,"energy_per_tick":1,
             "inputs":{"t:a":1},"outputs":{"t:b":1}},
            {"id":"t:bc","machine":"t:mill","duration_ticks":2,"energy_per_tick":1,
             "inputs":{"t:b":1},"outputs":{"t:c":1}}
        ]
    })
}
fn reg(p: Value) -> Result<Registry, String> {
    Registry::load(vec![serde_json::from_value(p).unwrap()])
}
fn world(pipe: &str) -> Scenario {
    serde_json::from_value(json!({
        "size":[8,8,1],"links":[],"cases":[],
        "nodes":[
            {"key":"from","machine":"t:box","cell":8,"initial":{"t:a":6,"t:b":4,"t:c":3}},
            {"key":"mill","machine":"t:mill","cell":10,"initial":{}},
            {"key":"mid","machine":"t:box","cell":12,"initial":{}},
            {"key":"last","machine":"t:box","cell":13,"initial":{}},
            {"key":"tank","machine":"t:tank","cell":40,"initial":{}}
        ],
        "fixtures":[[9,pipe,5],[11,pipe,5]]
    }))
    .unwrap()
}
fn held(f: &Live, i: usize) -> Value {
    let s = &f.status(Some(i))["slots"];
    json!([s["t:a"]["stock"], s["t:b"]["stock"], s["t:c"]["stock"]])
}
fn run(f: &mut Live, n: u32) {
    for _ in 0..n {
        f.step()
    }
}
#[test]
fn a_port_without_a_resource_moves_any_item() {
    let mut f = Live::new(reg(pack()).unwrap(), world("t:pipe"), None).unwrap();
    // The ports report no resource.
    assert_eq!(
        f.status(Some(10))["ports"][0],
        json!({"mode":2,"rate":20,"credit":0})
    );
    run(&mut f, 400);
    // The mill takes what its recipes take, A and B, and leaves the C in the first box.
    // It gives out only what no recipe of its own takes, so the B it makes stays until
    // it is C. A box has no recipes: it passes everything on, pipe or no pipe between.
    assert_eq!(held(&f, 8), json!([0, 0, 3]));
    assert_eq!(held(&f, 10), json!([0, 0, 0]));
    assert_eq!(held(&f, 12), json!([0, 0, 0]));
    assert_eq!(held(&f, 13), json!([0, 0, 10]));

    // A saved world keeps such ports, and gives the same result when it goes on.
    let mut a = Live::new(reg(pack()).unwrap(), world("t:pipe"), None).unwrap();
    run(&mut a, 30);
    let mut b = Live::new(reg(pack()).unwrap(), world("t:pipe"), Some(a.save())).unwrap();
    run(&mut a, 400);
    run(&mut b, 400);
    assert_eq!(a.save(), b.save());
    assert_eq!(held(&b, 13), json!([0, 0, 10]));
}
#[test]
fn any_item_ports_are_item_ports() {
    // A fluid pipe does not reach them.
    let mut f = Live::new(reg(pack()).unwrap(), world("t:tube"), None).unwrap();
    run(&mut f, 400);
    assert_eq!(held(&f, 8), json!([6, 4, 3]));
    assert_eq!(held(&f, 13), json!([0, 0, 0]));

    // A face can be set to any item by hand, and back to one resource.
    let cfg = |v: Value| Some(serde_json::from_value::<Config>(v).unwrap());
    let mut f = Live::new(reg(pack()).unwrap(), world("t:pipe"), None).unwrap();
    f.configure(8, 0, cfg(json!({"resource":"t:c","mode":2,"rate":20})))
        .unwrap();
    run(&mut f, 400);
    assert_eq!(held(&f, 8), json!([6, 4, 3]));
    f.configure(8, 0, cfg(json!({"mode":2,"rate":20}))).unwrap();
    run(&mut f, 400);
    assert_eq!(held(&f, 13), json!([0, 0, 10]));

    // A machine that holds only fluids cannot have one, built in or set by hand.
    let mut p = pack();
    p["machines"][2]["ports"] = json!([{"face":"west","mode":"in","rate":20}]);
    assert!(reg(p).is_err_and(|e| e.contains("t:tank")));
    let mut f = Live::new(reg(pack()).unwrap(), world("t:pipe"), None).unwrap();
    assert_eq!(
        f.configure(40, 0, cfg(json!({"mode":1,"rate":20})))
            .unwrap_err(),
        "port"
    );
}
