mod open;

use serde_json::json;
use sim_core::World;
use std::cell::RefCell;

// A single worker owns both buffers. Pointers expire on the next call.
thread_local! {
 static WORLD:RefCell<World>=RefCell::new(World::default());
 static INPUT:RefCell<Vec<u8>>=RefCell::new(Vec::new());
 static OUTPUT:RefCell<Vec<u8>>=RefCell::new(Vec::new());
}
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn dispatch() -> usize {
    let result = INPUT
        .with_borrow(|buf| serde_json::from_slice(buf))
        .map_err(|_| "format")
        .and_then(|cmd| WORLD.with_borrow_mut(|w| w.execute(cmd)));
    OUTPUT.with_borrow_mut(|buf| {
        buf.clear();
        match result {
            Ok(update) => serde_json::to_writer(&mut *buf, &update),
            Err(error) => serde_json::to_writer(&mut *buf, &json!({"error":error})),
        }
        .unwrap();
        buf.len()
    })
}
#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    OUTPUT.with_borrow(|buf| buf.as_ptr())
}

use sim_core::factory::{run, Pack, Registry, Scenario};

#[no_mangle]
pub extern "C" fn experiment() -> usize {
    let result = INPUT.with_borrow(|buf| -> Result<_, String> {
        let (packs, scenario, warm, ticks): (Vec<Pack>, Scenario, u32, u32) =
            serde_json::from_slice(buf).map_err(|e| e.to_string())?;
        let reg = Registry::load(packs)?;
        // A scenario without cases has no experiment; the caller still needs the registry.
        let reports = if scenario.cases.is_empty() {
            vec![]
        } else {
            run(&reg, &scenario, warm, ticks)?
        };
        Ok((reg, reports))
    });
    OUTPUT.with_borrow_mut(|buf| {
        buf.clear();
        match result {
            Ok(data) => serde_json::to_writer(&mut *buf, &data),
            Err(error) => serde_json::to_writer(&mut *buf, &json!({"error":error})),
        }
        .unwrap();
        buf.len()
    })
}

use serde_json::Value;
use sim_core::factory::live::Live;
thread_local! { static LIVE:RefCell<Option<Live>>=const{RefCell::new(None)}; }
fn request(mut cmd: Value) -> Result<Value, String> {
    let op = cmd["op"].as_str().ok_or("command")?.to_owned();
    let parse = |e: serde_json::Error| e.to_string();
    LIVE.with_borrow_mut(|state| {
        if op == "init" {
            let reg = Registry::load(serde_json::from_value(cmd["packs"].take()).map_err(parse)?)?;
            let scenario = serde_json::from_value(cmd["scenario"].take()).map_err(parse)?;
            let save = serde_json::from_value(cmd["save"].take()).map_err(parse)?;
            let mut sim = Live::new(reg, scenario, save)?;
            let data = sim.snapshot()?;
            *state = Some(sim);
            return Ok(data);
        }
        let sim = state.as_mut().ok_or("uninitialized")?;
        let index = cmd["index"].as_u64().and_then(|i| usize::try_from(i).ok());
        // The tool in hand, for the operations that take something apart.
        let tool = cmd
            .as_object_mut()
            .and_then(|o| o.remove("tool"))
            .and_then(|v| v.as_str().map(str::to_owned));
        match op.as_str() {
            "step" => {
                for _ in 0..cmd["ticks"].as_u64().unwrap_or(0).min(1200) {
                    sim.step()
                }
                let mut status = sim.status(index);
                if let Some(h) = sim.harvest() {
                    status["harvest"] = h
                }
                if let Some(flows) = sim.flows() {
                    status["flows"] = flows;
                    status["busy"] = json!(sim.busy())
                }
                if let Some(i) = cmd["monitor"].as_u64() {
                    let i = usize::try_from(i).unwrap_or(usize::MAX);
                    status["monitorAnchor"] = json!(sim.anchor(i));
                    status["inventory"] = sim.inventory(i)
                }
                Ok(status)
            }
            "save" => Ok(json!({"save":sim.save()})),
            "hatch" => sim.hatch_with(
                index.ok_or("socket")?,
                cmd["face"]
                    .as_u64()
                    .and_then(|d| usize::try_from(d).ok())
                    .ok_or("socket")?,
                match cmd.get("hatch") {
                    Some(Value::Null) => None,
                    Some(Value::String(id)) => Some(id),
                    _ => return Err("socket".into()),
                },
                tool.as_deref(),
            ),
            "port" => sim.configure(
                index.ok_or("port")?,
                cmd["face"]
                    .as_u64()
                    .and_then(|d| usize::try_from(d).ok())
                    .ok_or("port")?,
                serde_json::from_value(cmd["config"].take()).map_err(|_| "port")?,
            ),
            // Hand transfers; without an amount, as many as will move.
            "take" | "put" => sim.carry(
                index.ok_or("carry")?,
                cmd["resource"].as_str().ok_or("carry")?,
                cmd["amount"]
                    .as_u64()
                    .map_or(u32::MAX, |n| n.min(u32::MAX as u64) as u32),
                op == "take",
            ),
            // Creative worlds: items out of nowhere and back; without an amount, all.
            "give" | "void" => sim.conjure(
                cmd["resource"].as_str().ok_or("creative")?,
                cmd["amount"]
                    .as_u64()
                    .map_or(u32::MAX, |n| n.min(u32::MAX as u64) as u32),
                op == "void",
            ),
            "craft" => sim.order(
                cmd["craft"].as_str().ok_or("craft")?,
                cmd["count"]
                    .as_u64()
                    .map_or(1, |n| n.min(u32::MAX as u64) as u32),
            ),
            "cancel" => sim.cancel(
                cmd["at"]
                    .as_u64()
                    .and_then(|i| usize::try_from(i).ok())
                    .ok_or("queue")?,
            ),
            "gather" => sim.gather(index.ok_or("spot")?, tool.as_deref()),
            "deliver" => sim.deliver(cmd["quest"].as_str().ok_or("quest")?),
            "stop" => {
                let i = index.ok_or("empty")?;
                sim.stop(i)?;
                Ok(json!({"stopped":true,"anchor":sim.anchor(i)}))
            }
            _ => sim.edit_with(serde_json::from_value(cmd).map_err(parse)?, tool.as_deref()),
        }
    })
}
#[no_mangle]
pub extern "C" fn live() -> usize {
    let data = INPUT
        .with_borrow(|buf| serde_json::from_slice(buf).map_err(|e| e.to_string()))
        .and_then(request)
        .unwrap_or_else(|error| json!({"error":error}));
    OUTPUT.with_borrow_mut(|buf| {
        buf.clear();
        serde_json::to_writer(&mut *buf, &data).unwrap();
        buf.len()
    })
}
