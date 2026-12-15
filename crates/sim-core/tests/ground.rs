use serde_json::{json, Value};
use sim_core::factory::{live::Live, Registry, Scenario};

// Machines sort as pipe 1, pump 2, tall 3.
fn pack() -> Value {
    json!({
        "id":"t","api":1,"version":"1","requires":{},
        "resources":[{"id":"t:w","name":"水","unit":"ml"}],
        "floors":[
            {"id":"t:grass","name":"草地","look":"grass"},
            {"id":"t:water","name":"水面","look":"water","solid":false}
        ],
        "machines":[
            {"id":"t:pipe","type":"pipe","name":"管","slots":{},"pipe":{"carries":"fluid","rate":20}},
            {"id":"t:pump","type":"pump","name":"泵","size":[2,1,1],"slots":{"t:w":20},
             "floor":"t:water"},
            {"id":"t:tall","type":"tank","name":"罐","size":[1,1,2],"slots":{"t:w":20}}
        ],
        "recipes":[]
    })
}
// A river two cells wide down the middle of a 6 × 4 world, three layers high.
fn world(fixtures: Value) -> Scenario {
    serde_json::from_value(json!({
        "size":[6,4,3],"nodes":[],"fixtures":fixtures,"links":[],"cases":[],
        "floor":{"legend":{".":"t:grass","~":"t:water"},
                 "rows":["..~~..","..~~..","..~~..","..~~.."]}
    }))
    .unwrap()
}
fn reg(p: Value) -> Result<Registry, String> {
    Registry::load(vec![serde_json::from_value(p).unwrap()])
}
fn open(fixtures: Value) -> Result<Live, String> {
    Live::new(reg(pack()).unwrap(), world(fixtures), None)
}
fn edit(f: &mut Live, base: u32, edits: Value) -> Result<Value, String> {
    f.edit(serde_json::from_value(json!({"op":"edit","base":base,"edits":edits})).unwrap())
}

#[test]
fn water_keeps_the_bottom_layer_free_and_is_bridged_above() {
    let mut f = open(json!([])).unwrap();
    // On the bank, in the river, and with only the far cell in the river.
    edit(&mut f, 0, json!([[0, 1, 0]])).unwrap();
    assert_eq!(edit(&mut f, 1, json!([[2, 1, 0]])).unwrap_err(), "floor");
    assert_eq!(edit(&mut f, 1, json!([[3, 3, 0]])).unwrap_err(), "floor");
    // One refused cell refuses the whole batch.
    assert_eq!(
        edit(&mut f, 1, json!([[1, 1, 0], [2, 1, 0]])).unwrap_err(),
        "floor"
    );
    // The layer above the river is free, and so is a pipe run across it.
    let across: Vec<Value> = (0..6).map(|x| json!([24 + x, 1, 5])).collect();
    edit(&mut f, 1, json!(across)).unwrap();
    // Taking a machine away and undoing that never asks the ground again.
    edit(&mut f, 2, json!([[0, 0, 0]])).unwrap();
    f.edit(serde_json::from_value(json!({"op":"undo","base":3})).unwrap())
        .unwrap();
}

#[test]
fn a_pump_stands_with_one_cell_in_the_water() {
    let mut f = open(json!([])).unwrap();
    // Wholly on the bank, and above the river, it has no water under it.
    assert_eq!(edit(&mut f, 0, json!([[0, 2, 0]])).unwrap_err(), "ground");
    assert_eq!(edit(&mut f, 0, json!([[26, 2, 0]])).unwrap_err(), "ground");
    // Across the bank, wholly in the river, and turned to lie along it.
    edit(&mut f, 0, json!([[1, 2, 0]])).unwrap();
    edit(&mut f, 1, json!([[8, 2, 0]])).unwrap();
    edit(&mut f, 2, json!([[15, 2, 0, 1]])).unwrap();
    assert_eq!(
        edit(&mut f, 3, json!([[5, 2, 0, 1]])).unwrap_err(),
        "ground"
    );
}

#[test]
fn a_world_is_checked_against_its_ground_when_it_opens() {
    assert_eq!(open(json!([[2, "t:tall", 0]])).err().unwrap(), "floor");
    assert_eq!(open(json!([[0, "t:pump", 0]])).err().unwrap(), "ground");
    let mut f = open(json!([[1, "t:pump", 0], [0, "t:pipe", 1]])).unwrap();
    // A save does not keep the ground: it opens only where what it built still fits.
    let save = f.save();
    assert!(Live::new(reg(pack()).unwrap(), world(json!([])), Some(save.clone())).is_ok());
    let mut dry = world(json!([]));
    dry.floor.as_mut().unwrap().rows = vec!["......".into(); 4];
    assert_eq!(
        Live::new(reg(pack()).unwrap(), dry, Some(save.clone()))
            .err()
            .unwrap(),
        "save"
    );
    // Without ground nothing is asked, and a pump goes anywhere.
    let mut bare = world(json!([]));
    bare.floor = None;
    let mut b = Live::new(reg(pack()).unwrap(), bare, Some(save)).unwrap();
    edit(&mut b, 0, json!([[12, 2, 0]])).unwrap();
    edit(&mut f, 0, json!([[13, 2, 0]])).unwrap();
}

#[test]
fn bad_ground_is_refused() {
    let rows = |rows: Value, legend: Value| {
        let mut s = json!({"size":[6,4,3],"nodes":[],"fixtures":[],"links":[],"cases":[]});
        s["floor"] = json!({"legend":legend,"rows":rows});
        Live::new(
            reg(pack()).unwrap(),
            serde_json::from_value(s).unwrap(),
            None,
        )
        .err()
        .unwrap()
    };
    let legend = json!({".":"t:grass","~":"t:water"});
    assert_eq!(
        rows(json!(["......", "......", "......"]), legend.clone()),
        "floor"
    );
    assert_eq!(
        rows(
            json!(["......", "......", "......", "....."]),
            legend.clone()
        ),
        "floor"
    );
    assert_eq!(
        rows(json!(["......", "......", "......", ".....x"]), legend),
        "floor"
    );
    assert_eq!(
        rows(json!(vec!["......"; 4]), json!({".":"t:sand"})),
        "floor"
    );
    assert_eq!(
        rows(json!(vec!["......"; 4]), json!({"..":"t:grass"})),
        "floor"
    );
    let mut p = pack();
    p["machines"][1]["floor"] = json!("t:sand");
    assert_eq!(reg(p).err().unwrap(), "t:pump floor");
    let mut p = pack();
    p["floors"][1]["look"] = json!("big water");
    assert_eq!(reg(p).err().unwrap(), "t:water floor");
}

// A hill on a 5 × 5 world, three layers high: a ring one rock high around a middle
// that is three high. Rock is taken by hand here so the test needs no tool.
fn hill_pack() -> Value {
    let mut p = pack();
    p["resources"] =
        json!([{"id":"t:w","name":"水","unit":"ml"},{"id":"t:s","name":"石","unit":"item"}]);
    p["spots"] = json!([
        {"id":"t:rock","name":"岩体","class":"stone","time":2,"hand":true,"yields":{"t:s":2},"rock":true},
        {"id":"t:tree","name":"树","class":"wood","time":2,"hand":true,"yields":{"t:s":1},
         "parts":[{"shape":"box","center":[0,0,0.5],"size":[0.5,0.5,1],"material":"wood"}]}
    ]);
    p
}
fn hill_world() -> Value {
    json!({
        "size":[5,5,3],"stock":{},"nodes":[],"fixtures":[],"links":[],"cases":[],
        "relief":{"legend":{".":[],"1":["t:rock"],"3":["t:rock","t:rock","t:rock"]},
                  "rows":[".....", ".111.", ".131.", ".111.", "....."]}
    })
}
fn hill() -> Live {
    Live::new(
        reg(hill_pack()).unwrap(),
        serde_json::from_value(hill_world()).unwrap(),
        None,
    )
    .unwrap()
}
fn dig(f: &mut Live, i: usize) -> Value {
    f.gather(i, None).unwrap();
    f.step();
    f.step();
    f.harvest().unwrap()
}

#[test]
fn a_rock_is_taken_once_and_only_from_the_open() {
    let mut f = hill();
    let snap = f.snapshot().unwrap();
    assert_eq!(snap["spots"].as_array().unwrap().len(), 11);
    // Nothing is built on rock. The bottom of the middle column is shut in on every
    // side; the top of it is under the sky.
    assert_eq!(edit(&mut f, 0, json!([[6, 3, 0]])).unwrap_err(), "spot");
    assert_eq!(f.gather(12, None).unwrap_err(), "buried");
    assert_eq!(f.gather(0, None).unwrap_err(), "spot");
    assert_eq!(
        dig(&mut f, 62),
        json!({"spot":"t:rock","cell":62,"gone":true})
    );
    assert_eq!(f.status(None)["stock"]["t:s"], 2);
    assert_eq!(f.gather(62, None).unwrap_err(), "spot");
    // Still buried under the rock above it, until a rock of the ring is out of the way.
    assert_eq!(f.gather(12, None).unwrap_err(), "buried");
    dig(&mut f, 11);
    f.gather(12, None).unwrap();
    // The freed cell takes a machine, and the save lists only the rocks left.
    edit(&mut f, 0, json!([[11, 3, 0]])).unwrap();
    let save = f.save();
    assert_eq!(save["spots"].as_array().unwrap().len(), 9);
    let again = Live::new(
        Registry::load(vec![serde_json::from_value(hill_pack()).unwrap()]).unwrap(),
        serde_json::from_value(hill_world()).unwrap(),
        Some(save),
    )
    .unwrap();
    assert_eq!(again.save()["spots"].as_array().unwrap().len(), 9);
}

#[test]
fn bad_rocks_and_relief_are_refused() {
    let with = |spot: Value| {
        let mut p = hill_pack();
        p["spots"][0] = spot;
        reg(p).err().unwrap()
    };
    let rock = json!({"id":"t:rock","name":"岩体","class":"stone","time":2,"yields":{"t:s":2},"rock":true});
    let mut big = rock.clone();
    big["size"] = json!([2, 1, 1]);
    assert_eq!(with(big), "t:rock spot");
    let mut bare = rock.clone();
    bare.as_object_mut().unwrap().remove("rock");
    assert_eq!(with(bare), "t:rock spot");
    let relief = |legend: Value, rows: Value| {
        let mut s = hill_world();
        s["relief"] = json!({"legend":legend,"rows":rows});
        Live::new(
            reg(hill_pack()).unwrap(),
            serde_json::from_value(s).unwrap(),
            None,
        )
        .err()
        .unwrap()
    };
    let flat = json!(vec!["....."; 5]);
    assert_eq!(relief(json!({".":["t:tree"]}), flat.clone()), "relief");
    assert_eq!(
        relief(json!({".":vec!["t:rock"; 4]}), flat.clone()),
        "relief"
    );
    assert_eq!(relief(json!({".":[]}), json!(vec!["....."; 4])), "relief");
    assert_eq!(relief(json!({".":[]}), json!(vec!["...."; 5])), "relief");
    assert_eq!(relief(json!({"x":[]}), flat), "relief");
}

#[test]
fn a_pack_raises_the_world_and_saves_follow_it() {
    let open = |layers: u32, save: Option<Value>| {
        let mut p = pack();
        p["layers"] = json!(layers);
        Live::new(reg(p).unwrap(), world(json!([])), save)
    };
    // The scenario is three layers high: its fourth layer is out of the world.
    let mut low = open(0, None).unwrap();
    assert_eq!(
        edit(&mut low, 0, json!([[72, 1, 0]])).unwrap_err(),
        "bounds"
    );
    edit(&mut low, 0, json!([[48, 1, 0]])).unwrap();
    // A pack that asks for fewer layers than the scenario has changes nothing.
    assert_eq!(open(2, None).unwrap().save()["size"], json!([6, 4, 3]));
    // One that asks for eight gets them, and the save from the low world loads as it is.
    let mut high = open(8, Some(low.save())).unwrap();
    assert_eq!(high.save()["size"], json!([6, 4, 8]));
    assert_eq!(high.save()["entries"], low.save()["entries"]);
    edit(&mut high, 0, json!([[72, 1, 0]])).unwrap();
    // Back in the low world the save still loads once nothing stands above its top.
    assert_eq!(open(0, Some(high.save())).err().unwrap(), "save");
    edit(&mut high, 1, json!([[72, 0, 0]])).unwrap();
    assert_eq!(
        open(0, Some(high.save())).unwrap().save()["entries"],
        low.save()["entries"]
    );
}
