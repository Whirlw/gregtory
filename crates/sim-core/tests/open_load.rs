mod open_kit;
use open_kit::*;
use serde_json::{json, Value};
use sim_core::open::*;
use std::{collections::BTreeMap, sync::Arc};

const P: &str = "base:item_pipe";

// A world with something in every field there is: a batch in progress, reserved room,
// produced counts, hatches put in by hand, faces open to anything, remembered
// destinations, credit, and a machine on four blocks.
fn rich(content: &Arc<Content>) -> Records {
    let mut sim = sandbox(content, 4);
    let edits = [
        build(at(31, -1, 0), "base:steam_furnace", 1),
        build(at(34, 0, 0), "base:chest", 0),
        build(at(27, 4, 0), "base:kiln", 0),
        build(at(0, 0, 1), "base:well", 2),
        build(at(0, 9, 0), "base:bench", 0),
        pipe(at(31, 1, 0), P, N | E),
        pipe(at(32, 1, 0), P, W | E),
        pipe(at(33, 1, 0), P, W | E),
        pipe(at(34, 1, 0), P, W | N),
        pipe(at(-1, -1, 3), "base:fluid_pipe", 63),
    ];
    sim.place(&edits, &Bare).unwrap();
    sim.hatch(at(27, 5, 0), WEST, Some("base:item_out"))
        .unwrap();
    let open = Config {
        resource: None,
        mode: 3,
        rate: 4,
    };
    sim.port(at(34, 0, 0), SOUTH, Some(&open)).unwrap();
    let furnace = [("base:steam", 8000), ("base:ore", 9), ("base:tin_ore", 3)];
    let sim = conjure(&sim, content, at(31, -1, 0), &furnace).unwrap();
    let mut sim = conjure(&sim, content, at(27, 4, 0), &[("base:waste", 8)]).unwrap();
    for _ in 0..123 {
        sim.step();
    }
    assert_eq!(sim.tick(), 123);
    let records = sim.records();
    let furnace = machine(&records, Id(1));
    assert!(
        !furnace["done"].is_null() && furnace["batches"] != "0",
        "{furnace}"
    );
    let ports = furnace["ports"].as_array().unwrap();
    assert!(ports.iter().any(|p| !p["served"].is_null()), "{furnace}");
    records
}
fn machine_is(text: &str, id: &str) -> bool {
    json_of(text)["machine"] == id
}
fn broken(content: &Arc<Content>, records: &Records) -> &'static str {
    load(content, records).err().map_or("loaded", |d| d.why)
}

#[test]
fn what_is_written_loads_whatever_order_it_comes_in() {
    let content = base();
    let records = rich(&content);
    let texts = records.iter().map(|(k, v)| (k.to_string(), v.as_bytes()));
    let mut texts: Vec<_> = texts.collect();
    let sim = load(&content, &records).unwrap();
    assert_eq!(sim.records(), records);
    assert!(sim.dirty().is_empty());
    texts.reverse();
    let sim = Sim::load(content.clone(), "yard", SLOTS, &Bare, texts.clone()).unwrap();
    assert_eq!(sim.records(), records);
    texts.push(texts[3].clone());
    let twice = Sim::load(content, "yard", SLOTS, &Bare, texts);
    assert_eq!(twice.err().unwrap().why, "twice");
}
// Records are canonical JSON: no spaces, fields sorted by name, u64 as strings.
#[test]
fn records_are_written_one_way() {
    let content = base();
    for text in rich(&content).values() {
        // Parsing sorts the fields.
        assert_eq!(&json_of(text).to_string(), text);
    }
    let mut mini = stocked(&mini(), 2, &[("mini:ore", 5)]);
    mini.place(&[build(at(-1, 0, 0), "mini:crate", 0)], &Bare)
        .unwrap();
    let records = mini.records();
    let player =
        r#"{"picking":null,"quests":[],"queue":[],"seen":[],"stock":{"mini:ore":"5"},"tools":{}}"#;
    assert_eq!(records[&Key::Player], player);
    let network = concat!(
        r#"{"due":"4","first":{"x":-1,"y":0,"z":0},"left":null,"#,
        r#""members":"MEMBERS","next":null,"since":null,"sleeping":false}"#
    );
    // The west and the east face of machine 1.
    let members = hash(br#"[[0,0,-1,1,0,"1"],[0,0,-1,1,2,"1"]]"#);
    assert_eq!(
        records[&Key::Network(Id(2))],
        network.replace("MEMBERS", &members)
    );
    let crate_ = concat!(
        r#"{"anchor":{"x":-1,"y":0,"z":0},"batches":"0","done":null,"energy":"0","hatches":[],"#,
        r#""machine":"mini:crate","ports":[{"at":[0,0,0],"credit":"0","face":0,"mode":2,"#,
        r#""rate":16,"resource":null,"served":null},{"at":[0,0,0],"credit":"0","face":2,"#,
        r#""mode":1,"rate":16,"resource":null,"served":null}],"recipe":null,"#,
        r#""rot":0,"slots":[{"produced":"0","resource":"mini:ore","stock":0},"#,
        r#"{"produced":"0","resource":"mini:plate","stock":0}],"stopped":false}"#
    );
    assert_eq!(records[&Key::Machine(Id(1))], crate_);
}

// Nothing about the texts may change without a new format, or worlds already saved would no
// longer load. When this fails, new values here are not the answer.
#[test]
fn records_are_written_the_way_they_always_were() {
    let wanted: BTreeMap<String, String> =
        serde_json::from_str(include_str!("data/open/records.json")).unwrap();
    let records = varied().records();
    let records = records.into_iter().map(|(k, v)| (k.to_string(), v));
    assert_eq!(records.collect::<BTreeMap<_, _>>(), wanted);
}

// Every place inside a value, as a path of steps.
fn paths(v: &Value, here: &mut Vec<Value>, all: &mut Vec<Vec<Value>>) {
    all.push(here.clone());
    let children: Vec<(Value, &Value)> = match v {
        Value::Array(list) => list
            .iter()
            .enumerate()
            .map(|(i, v)| (json!(i), v))
            .collect(),
        Value::Object(map) => map.iter().map(|(k, v)| (json!(k), v)).collect(),
        _ => vec![],
    };
    for (step, child) in children {
        here.push(step);
        paths(child, here, all);
        here.pop();
    }
}
fn reach<'a>(mut v: &'a mut Value, path: &[Value]) -> &'a mut Value {
    for step in path {
        v = match step {
            Value::String(k) => &mut v[k.as_str()],
            k => &mut v[k.as_u64().unwrap() as usize],
        }
    }
    v
}
// Every field of every record is taken out, doubled, joined by a stranger and set to
// values of every kind. Most of it has to be refused, and whatever is not has to be a
// world that says just what it was given and runs. Nothing may panic.
#[test]
fn every_field_is_checked() {
    let content = base();
    let records = rich(&content);
    let wrong = [
        json!(null),
        json!(true),
        json!(false),
        json!(-1),
        json!(0),
        json!(1),
        json!(7),
        json!(64),
        json!(255),
        json!(u32::MAX),
        json!(i32::MAX),
        json!(i32::MIN),
        json!(u64::MAX),
        json!(0.5),
        json!(""),
        json!("0"),
        json!("1"),
        json!("01"),
        json!("-1"),
        json!("7"),
        json!("9223372036854775807"),
        json!("18446744073709551615"),
        json!("18446744073709551616"),
        json!("base:ore"),
        json!("base:chest"),
        json!("base:item_pipe"),
        json!("base:item_in"),
        json!("base:steam_tin"),
        json!([]),
        json!({}),
        json!([null]),
    ];
    let (mut tried, mut held) = (0, BTreeMap::new());
    let mut attempt = |key: &Key, what: String, text: String, sure: bool| {
        if records[key] == text {
            return;
        }
        tried += 1;
        let mut records = records.clone();
        records.insert(*key, text);
        let Ok(mut sim) = load(&content, &records) else {
            return;
        };
        assert!(!sure, "{key} loaded with {what}");
        assert_eq!(sim.records(), records, "{key} {what}");
        *held.entry(what).or_insert(0) += 1;
        for _ in 0..9 {
            sim.step();
        }
    };
    for (key, text) in &records {
        let value = json_of(text);
        let mut all = vec![];
        paths(&value, &mut vec![], &mut all);
        for path in all {
            let name = |what: &str| {
                let steps: Vec<_> = path.iter().filter_map(Value::as_str).collect();
                format!("{what} {}", steps.join("."))
            };
            for new in &wrong {
                let mut v = value.clone();
                let old = reach(&mut v, &path);
                // Of another type, unless it is one of the fields that may be null.
                let kind = std::mem::discriminant(new) != std::mem::discriminant(old);
                let sure = kind && !new.is_boolean() && !new.is_null() && !old.is_null();
                *old = new.clone();
                attempt(key, name("other"), v.to_string(), sure);
            }
            let mut v = value.clone();
            match reach(&mut v, &path) {
                Value::Object(map) => {
                    for field in map.clone().keys() {
                        let mut v = value.clone();
                        let map = reach(&mut v, &path).as_object_mut().unwrap();
                        let was = map.remove(field).unwrap();
                        // The generator keeps its parameters whatever they are, but knows
                        // their hash.
                        attempt(key, name("missing"), v.to_string(), true);
                        // The same field twice, which no parsed value can show.
                        let field = json!(field).to_string();
                        let one = format!("{field}:{was}");
                        if text.matches(&one).count() == 1 {
                            let two = text.replace(&one, &format!("{one},{one}"));
                            attempt(key, name("doubled"), two, true);
                        }
                    }
                    map.insert("zzz".into(), json!(0));
                    attempt(key, name("extra"), v.to_string(), true);
                }
                Value::Array(list) if !list.is_empty() => {
                    let last = list.last().unwrap().clone();
                    list.push(last);
                    attempt(key, name("repeated"), v.to_string(), true);
                    let mut v = value.clone();
                    let list = reach(&mut v, &path).as_array_mut().unwrap();
                    if list.len() > 1 {
                        list.reverse();
                        attempt(key, name("reversed"), v.to_string(), false);
                    }
                }
                _ => {}
            }
        }
        for text in [
            format!(" {text}"),
            format!("{text} "),
            text[1..].into(),
            "".into(),
        ] {
            attempt(key, "text".into(), text, true);
        }
        attempt(key, "spaces".into(), text.replacen(':', ": ", 1), true);
        // Cut off anywhere it does not parse at all; a few places will do.
        for n in (1..text.len())
            .step_by(37)
            .filter(|&n| text.is_char_boundary(n))
        {
            attempt(key, "cut".into(), text[..n].into(), true);
        }
    }
    println!("{tried} tried, loaded: {held:#?}");
    // What may be another value and still make a world: counters nobody can check, the
    // state of things that are free to have it, and where a machine stands.
    let free = [
        "id",
        "mode",
        "height",
        "tick",
        "nextId",
        "generator.id",
        "generator.seed",
        "generator.version",
        "anchor.x",
        "anchor.y",
        "anchor.z",
        "batches",
        "energy",
        "produced",
        "stock",
        "done",
        "stopped",
        "rot",
        "recipe",
        "machine",
        "ports",
        "hatches",
        "ports.at",
        "ports.credit",
        "ports.face",
        "ports.mode",
        "ports.rate",
        "ports.resource",
        "ports.served",
        "ports.served.face",
        "ports.served.id",
        "ports.served.pos.x",
        "ports.served.pos.y",
        "ports.served.pos.z",
        "slots.produced",
        "slots.stock",
        "hatches.at",
        "hatches.face",
        "cells.credit",
        "cells.links",
        "cells.i",
        "cells.pipe",
        "due",
        "next",
    ];
    for what in held.keys() {
        let field = what.split_once(' ').map_or("", |w| w.1);
        assert!(free.contains(&field), "{what} went through");
    }
    assert!(tried > 5000, "{tried}");
}

// Each rule of loading on its own, with the reason it gives.
#[test]
fn damage_is_named() {
    let content = base();
    let records = rich(&content);
    let edit = |key: Key, change: &dyn Fn(&mut Value)| {
        let mut records = records.clone();
        let mut v = json_of(&records[&key]);
        change(&mut v);
        records.insert(key, v.to_string());
        broken(&content, &records)
    };
    let furnace = Key::Machine(Id(1));
    let chest = Key::Machine(Id(2));
    let kiln = Key::Machine(Id(3));
    let network = *records
        .iter()
        .find(|(k, v)| matches!(k, Key::Network(_)) && !json_of(v)["next"].is_null())
        .unwrap()
        .0;
    let pipes = *records.keys().find(|k| matches!(k, Key::Pipes(_))).unwrap();
    let cases: Vec<(Key, Box<dyn Fn(&mut Value)>, &str)> = vec![
        (Key::World, Box::new(|v| v["format"] = json!(1)), "version"),
        (Key::World, Box::new(|v| v["rules"] = json!(2)), "version"),
        (Key::World, Box::new(|v| v["block"] = json!(16)), "version"),
        (
            Key::World,
            Box::new(|v| v["packs"][0]["hash"] = json!("0")),
            "content",
        ),
        (Key::World, Box::new(|v| v["packs"] = json!([])), "content"),
        (
            Key::World,
            Box::new(|v| v["scenario"] = json!("other")),
            "scenario",
        ),
        (
            Key::World,
            Box::new(|v| v["generator"]["params"] = json!({})),
            "generator",
        ),
        (
            Key::World,
            Box::new(|v| v["rng"] = json!({"a":["1"]})),
            "range",
        ),
        (Key::World, Box::new(|v| v["nextId"] = json!("0")), "range"),
        (
            Key::World,
            Box::new(|v| v["tick"] = json!("9223372036854775808")),
            "range",
        ),
        // Ids handed out already would be handed out again.
        (Key::World, Box::new(|v| v["nextId"] = json!("2")), "id"),
        (Key::World, Box::new(|v| v["height"] = json!(1)), "bounds"),
        (
            Key::World,
            Box::new(|v| v["mode"] = json!("normal")),
            "mode",
        ),
        (
            Key::Player,
            Box::new(|v| v["seen"] = json!(["base:ore"])),
            "player",
        ),
        (
            furnace,
            Box::new(|v| v["anchor"]["x"] = json!(33)),
            "occupied",
        ),
        (
            furnace,
            Box::new(|v| v["anchor"]["x"] = json!(i32::MAX)),
            "bounds",
        ),
        (
            furnace,
            Box::new(|v| v["machine"] = json!("base:gone")),
            "unknown",
        ),
        (
            furnace,
            Box::new(|v| v["machine"] = json!("base:item_pipe")),
            "unknown",
        ),
        (
            furnace,
            Box::new(|v| v["recipe"] = json!("base:gone")),
            "unknown",
        ),
        (
            furnace,
            Box::new(|v| v["recipe"] = json!("base:boil")),
            "recipe",
        ),
        (furnace, Box::new(|v| v["recipe"] = json!(null)), "recipe"),
        // A batch that ends in a tick gone by, or later than one begun now would, or on
        // a machine that makes nothing.
        (furnace, Box::new(|v| v["done"] = json!("123")), "recipe"),
        (furnace, Box::new(|v| v["done"] = json!("999")), "recipe"),
        (chest, Box::new(|v| v["done"] = json!("124")), "recipe"),
        (kiln, Box::new(|v| v["energy"] = json!("1")), "recipe"),
        // Full but for what the batch in progress has reserved.
        (
            furnace,
            Box::new(|v| v["slots"][3]["stock"] = json!(16)),
            "stock",
        ),
        (
            chest,
            Box::new(|v| v["slots"][0]["stock"] = json!(257)),
            "stock",
        ),
        (
            chest,
            Box::new(|v| v["slots"][0]["resource"] = json!("base:water")),
            "slots",
        ),
        (
            furnace,
            Box::new(|v| v["ports"][0]["credit"] = json!("99999")),
            "port",
        ),
        (
            chest,
            Box::new(|v| v["ports"][0]["rate"] = json!(0)),
            "port",
        ),
        (
            chest,
            Box::new(|v| v["ports"][0]["at"] = json!([1, 0, 0])),
            "port",
        ),
        (
            chest,
            Box::new(|v| v["ports"][0]["face"] = json!(6)),
            "port",
        ),
        // A destination nobody ever had, and one remembered by a face that only takes in.
        (
            chest,
            Box::new(|v| {
                v["ports"][0]["served"] = json!({"face":0,"id":"999","pos":{"x":0,"y":0,"z":0}})
            }),
            "port",
        ),
        (
            furnace,
            Box::new(|v| {
                v["ports"][0]["served"] = json!({"face":2,"id":"2","pos":{"x":34,"y":0,"z":0}})
            }),
            "port",
        ),
        (
            kiln,
            Box::new(|v| v["hatches"][0]["face"] = json!(1)),
            "socket",
        ),
        (
            kiln,
            Box::new(|v| v["hatches"][0]["hatch"] = json!("base:fluid_in")),
            "socket",
        ),
        (kiln, Box::new(|v| v["hatches"] = json!([])), "port"),
        (pipes, Box::new(|v| v["cells"] = json!([])), "empty"),
        (
            pipes,
            Box::new(|v| v["cells"][0]["links"] = json!(64)),
            "links",
        ),
        (
            pipes,
            Box::new(|v| v["cells"][0]["i"] = json!(64)),
            "bounds",
        ),
        (
            pipes,
            Box::new(|v| v["cells"][0]["credit"] = json!("999999")),
            "credit",
        ),
        (
            pipes,
            Box::new(|v| v["cells"][0]["pipe"] = json!("base:chest")),
            "unknown",
        ),
        (network, Box::new(|v| v["due"] = json!("123")), "network"),
        (network, Box::new(|v| v["due"] = json!("128")), "network"),
        (
            network,
            Box::new(|v| v["first"]["x"] = json!(30)),
            "network",
        ),
        (network, Box::new(|v| v["next"] = json!(null)), "network"),
        (
            network,
            Box::new(|v| v["next"]["id"] = json!("2")),
            "network",
        ),
        (network, Box::new(|v| v["members"] = json!("0")), "form"),
        (
            network,
            Box::new(|v| v["sleeping"] = json!(v["sleeping"] == false)),
            "network",
        ),
        // A domain only ever sleeps a whole period short of its round, and gains
        // nothing asleep once all its credit is full.
        (network, Box::new(|v| v["left"] = json!(3)), "network"),
        (
            network,
            Box::new(|v| {
                v["since"] = match v["since"].is_null() {
                    true => json!("120"),
                    false => json!(null),
                }
            }),
            "network",
        ),
    ];
    for (n, (key, change, why)) in cases.iter().enumerate() {
        assert_eq!(&edit(*key, change.as_ref()), why, "case {n} on {key}");
    }
    // A pipe moved into the chest next to it.
    let (beside, _) = Page::of(at(32, 1, 0));
    let (same, inside) = Page::of(at(34, 0, 0));
    assert_eq!(beside, same);
    let why = edit(Key::Pipes(same), &|v| v["cells"][0]["i"] = json!(inside));
    assert_eq!(why, "occupied");
    // Whole records gone, or where they do not belong.
    let keys: Vec<Key> = records.keys().copied().collect();
    for key in &keys {
        let mut records = records.clone();
        let text = records.remove(key).unwrap();
        let why = broken(&content, &records);
        // Nothing in the world knows of a machine without ports, so only storage, which
        // counts the records, can tell that its record is gone.
        let bench = machine_is(&text, "base:bench");
        let gone = ["missing", "network", "form", "port"].contains(&why);
        assert!(gone != bench, "{key} {why}");
        let other = match key {
            Key::Machine(_) => Key::Machine(Id(900)),
            Key::Network(_) => Key::Network(Id(1)),
            Key::Pipes(p) => Key::Pipes(Page { z: 9, ..*p }),
            _ => continue,
        };
        records.insert(other, text);
        assert!(
            ["id", "bounds"].contains(&broken(&content, &records)),
            "{key}"
        );
    }
    for (name, why) in [
        ("terrain/0/0", "form"),
        ("machine/01", "key"),
        ("pipes/0/0/0/16", "bounds"),
        ("meta", "key"),
    ] {
        let all = records.iter().map(|(k, v)| (k.to_string(), v.as_str()));
        let page = r#"{"cells":[{"credit":"0","i":0,"links":0,"pipe":"base:item_pipe"}]}"#;
        let all = all.chain([(name.to_owned(), page)]);
        let damage = Sim::load(content.clone(), "yard", SLOTS, &Bare, all)
            .err()
            .unwrap();
        assert_eq!((damage.key.as_str(), damage.why), (name, why));
    }
}
#[test]
fn the_factory_stock_is_checked() {
    let content = base();
    let sim = world(&content, Mode::Normal, 1, Some(&[("base:ore", 64)]));
    let records = sim.unwrap().records();
    let with = |stock: Value| {
        let mut records = records.clone();
        let mut v = json_of(&records[&Key::Player]);
        v["stock"] = stock;
        records.insert(Key::Player, v.to_string());
        load(&content, &records).err().map(|d| d.why)
    };
    assert_eq!(with(json!({"base:ore":"1536"})), None);
    assert_eq!(with(json!({"base:ore":"1537"})), Some("inventory"));
    assert_eq!(
        with(json!({"base:ore":"18446744073709551615"})),
        Some("inventory")
    );
    assert_eq!(with(json!({"base:ore":"0"})), Some("inventory"));
    assert_eq!(with(json!({"base:water":"1"})), Some("inventory"));
    assert_eq!(with(json!({"base:gone":"1"})), Some("unknown"));
    assert_eq!(with(json!({"base:ore":1})), Some("form"));
    // Only a sandbox may be without one, and it may have one too.
    assert_eq!(with(json!(null)), Some("mode"));
    let mut records = sandbox(&content, 1).records();
    let mut v = json_of(&records[&Key::Player]);
    v["stock"] = json!({"base:ore":"9"});
    records.insert(Key::Player, v.to_string());
    assert_eq!(load(&content, &records).unwrap().records(), records);
}

// The fingerprint of a pack follows its rules and nothing else.
#[test]
fn a_world_knows_its_packs_by_their_rules() {
    let content = base();
    let records = rich(&content);
    let with = |change: &dyn Fn(&mut Value)| {
        let mut pack = base_pack();
        change(&mut pack);
        load(&Content::load(vec![pack]).unwrap(), &records).err()
    };
    assert_eq!(with(&|_| {}), None);
    let looks = |p: &mut Value| {
        p["machines"][0]["name"] = json!("别名");
        p["machines"].as_array_mut().unwrap().reverse();
        p["resources"][0]["tint"] = json!(1);
    };
    assert_eq!(with(&looks), None);
    let rules: [&dyn Fn(&mut Value); 4] = [
        &|p| p["recipes"][0]["duration_ticks"] = json!(41),
        &|p| p["machines"][0]["cost"] = json!({}),
        &|p| p["hatches"][0]["rate"] = json!(17),
        &|p| p["version"] = json!("9"),
    ];
    for change in rules {
        assert_eq!(with(change).unwrap().why, "content");
    }
}
