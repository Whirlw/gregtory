// The same commands and checkpoints as scripts/open-story.js. Yard also balances
// every tick against the recipes, including tools, work in progress and machines.
mod open_kit;
use open_kit::{play::*, *};
use serde_json::{from_value, json, Value};
use sim_core::open::*;

fn command(s: &Value) -> Do {
    let pos = |v: &Value| {
        let [x, y, z]: [i32; 3] = from_value(v["at"].clone()).unwrap();
        at(x, y, z.try_into().unwrap())
    };
    let id = |key: &str| s[key].as_str().unwrap().to_owned();
    match s["do"].as_str().unwrap() {
        "step" => Do::Step,
        "gather" => Do::Gather(pos(s), from_value(s["tool"].clone()).unwrap()),
        "craft" => Do::Craft(id("craft"), from_value(s["count"].clone()).unwrap()),
        "edit" => Do::Place(
            s["set"]
                .as_array()
                .unwrap()
                .iter()
                .map(|e| {
                    build(
                        pos(e),
                        e["id"].as_str().unwrap(),
                        from_value(e["rot"].clone()).unwrap(),
                    )
                })
                .collect(),
            None,
        ),
        op @ ("put" | "take") => Do::Carry(
            pos(s),
            id("resource"),
            from_value(s["amount"].clone()).unwrap(),
            op == "take",
        ),
        op => panic!("unknown command {op}"),
    }
}

#[test]
fn from_empty_hands_to_bronze() {
    let story = json_of(include_str!("data/open/story.json"));
    let packs = [
        base_pack(),
        json_of(include_str!("../../../public/mods/demo.json")),
    ];
    let content = Content::load(packs.to_vec()).unwrap();
    let start = &story["setup"];
    let g = &start["generator"];
    assert_eq!(start["mode"], "normal");
    assert_eq!(start["stock"], json!({}));
    assert_eq!(g["id"], "wild");
    let generator = Generator::new(
        "wild",
        from_value(g["version"].clone()).unwrap(),
        g["seed"].as_str().unwrap().parse().unwrap(),
        g["params"].clone(),
    )
    .unwrap();
    let land = Grown::new(&content, &generator).unwrap();
    let setup = Setup {
        id: "w".into(),
        scenario: from_value(start["scenario"].clone()).unwrap(),
        mode: Mode::Normal,
        slots: from_value(start["slots"].clone()).unwrap(),
        height: from_value(start["height"].clone()).unwrap(),
        stock: Some([].into()),
        generator,
    };
    let mut yard = Yard::new(Sim::new(content, setup).unwrap(), Box::new(land), &packs);
    let mut marks = 0;
    for s in story["steps"].as_array().unwrap() {
        if let Some(note) = s["note"].as_str() {
            assert_eq!(digest_of(&yard.w.records), s["digest"], "{note}");
            marks += 1;
            continue;
        }
        let act = command(s);
        for _ in 0..s["ticks"].as_u64().unwrap_or(1) {
            let out = yard.run(&act).unwrap();
            if let Some(n) = s.get("moved") {
                assert_eq!(&out, n);
            }
        }
    }
    let p = yard.w.sim.player();
    assert_eq!(marks, 9);
    assert_eq!(p["stock"]["base:bronze_plate"], 1);
    assert_eq!(p["quests"][6], "base:q07_plate");
    println!("自然地形空手到青铜板：{marks} 段摘要一致，逐笔对账通过");
}
