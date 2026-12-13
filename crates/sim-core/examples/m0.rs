use sim_core::factory::*;
use std::{fs, path::PathBuf, time::Instant};
fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let root = PathBuf::from(args.next().unwrap_or("public".into()));
    let read = |file: &str| fs::read_to_string(root.join(file)).map_err(|e| format!("{file}: {e}"));
    let ids: Vec<String> = serde_json::from_str(&read("pack.json")?).map_err(|e| e.to_string())?;
    let mut packs = vec![];
    for id in ids {
        if !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        {
            return Err(id);
        }
        let path = format!("mods/{id}.json");
        let p: Pack = serde_json::from_str(&read(&path)?).map_err(|e| format!("{path}: {e}"))?;
        if p.id != id {
            return Err(format!("{path}: id"));
        }
        packs.push(p);
    }
    let reg = Registry::load(packs)?;
    let s: Scenario =
        serde_json::from_str(&read("workshop.json")?).map_err(|e| format!("workshop.json: {e}"))?;
    if args.next().as_deref() == Some("bench") {
        for copies in [10, 100, 1000] {
            let mut large = s.clone();
            large.nodes.clear();
            large.links.clear();
            large.fixtures.clear();
            large.size = [s.size.iter().product(), copies, 1];
            for i in 0..copies {
                for node in &s.nodes {
                    let mut n = node.clone();
                    n.cell += large.size[0] * i;
                    n.key = format!("{i}.{}", n.key);
                    large.nodes.push(n)
                }
                for link in &s.links {
                    let mut l = link.clone();
                    l.from = format!("{i}.{}", l.from);
                    l.to = format!("{i}.{}", l.to);
                    large.links.push(l)
                }
            }
            let mut f = Factory::compile(&reg, &large, s.cases.last().ok_or("cases")?)?;
            for _ in 0..2400 {
                f.step()
            }
            let mut times = Vec::with_capacity(6000);
            for _ in 0..6000 {
                let start = Instant::now();
                f.step();
                times.push(start.elapsed())
            }
            std::hint::black_box(f);
            times.sort();
            println!(
                "{} nodes, {} routes | P50 {:?} P95 {:?} P99 {:?}",
                large.nodes.len(),
                large.links.len(),
                times[2999],
                times[5699],
                times[5939]
            );
        }
    } else {
        println!(
            "{}",
            serde_json::to_string(&run(&reg, &s, 2400, 6000)?).unwrap()
        )
    }
    Ok(())
}
