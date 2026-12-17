// What an interface shows of a world. Nothing here changes anything, and everything is
// worked out from the state, so it is the same right after loading.
use super::{flow::linked, Harvest, Key, Owner, Pos, Sim, Which};
use serde_json::{json, Map as Object, Value};

impl Harvest {
    pub fn view(&self) -> Value {
        json!({
            "tick":self.tick.to_string(),"spot":self.spot,"origin":self.origin,
            "waste":self.waste,"error":self.error,"broke":self.broke,"gone":self.gone
        })
    }
}
impl Sim {
    // The names of all records in order, for whoever wants them one by one.
    pub fn keys(&self) -> Vec<Key> {
        let mut keys: Vec<Key> = self.state.keys().collect();
        keys.sort_unstable();
        keys
    }
    // How the last gathering of this session ended. It stays until another one ends; the
    // tick tells them apart.
    pub fn harvest(&self) -> Option<&Harvest> {
        self.harvest.as_ref()
    }
    // What the player holds and does, and how many of each kind stand anywhere in the world:
    // a viewer sees only the blocks around it. A world without a stock has only the latter.
    pub fn player(&self) -> Value {
        let (c, p) = (&self.state.content, self.state.player());
        let res = |r: &u32| c.resources[*r as usize].id.clone();
        let stock = p
            .stock
            .as_ref()
            .map(|s| -> Object<_, _> { s.iter().map(|(r, &n)| (res(r), json!(n))).collect() });
        let used = p.stock.as_ref().map(|s| c.used(s) as u64);
        let tools = p.tools.iter().map(|(r, list)| (res(r), json!(list)));
        let queue = p.queue.iter().map(|o| {
            let owed: Object<_, _> = o.owed.iter().map(|(r, &n)| (res(r), json!(n))).collect();
            let craft = &c.crafts[o.craft as usize].id;
            json!({"id":o.id,"craft":craft,"count":o.count,"left":o.left,"owed":owed})
        });
        let picking = p.picking.as_ref().map(|p| {
            json!({
                "spot":c.spots[p.spot as usize].id,"origin":p.origin,"tool":p.tool.as_ref().map(res),
                "time":p.time,"left":p.left,"waste":p.waste
            })
        });
        let built = c.machines.iter().zip(self.state.census());
        let built = built.filter(|(_, &n)| n > 0);
        json!({
            "stock":stock,"slots":self.slots,"used":used,
            "built":built.map(|(m, &n)| (m.id.clone(), json!(n))).collect::<Object<_, _>>(),
            "tools":tools.collect::<Object<_, _>>(),
            "queue":queue.collect::<Vec<_>>(),"wait":self.waits(),
            "gathering":picking,"harvest":self.harvest.as_ref().map(Harvest::view),
            "seen":p.seen.iter().map(|&n| &c.names[n as usize]).collect::<Vec<_>>(),
            "quests":p.quests.iter().map(|&q| &c.quests[q as usize].id).collect::<Vec<_>>()
        })
    }
    // The sides with which any of these cells is connected to something else.
    fn mask(&self, cells: &[Pos]) -> u8 {
        let open = |d: &u8| {
            cells
                .iter()
                .any(|&at| linked(&self.state, at, *d).is_some())
        };
        (0..6).filter(open).fold(0, |mask, d| mask | 1 << d)
    }
    // One machine or pipe, whole. Null where nothing stands.
    pub fn inspect(&self, which: impl Into<Which>) -> Value {
        let which = which.into();
        let c = &self.state.content;
        if let Which::At(at) = which {
            if self.owner(at) == Owner::Pipe {
                let t = self.state.space().tube(at).unwrap();
                let id = &c.machines[t.kind as usize].id;
                let mask = self.mask(&[at]);
                return json!({"anchor":at,"machine":id,"links":t.links,"mask":mask,"credit":t.credit});
            }
        }
        let Some((id, m)) = self.find(which) else {
            return Value::Null;
        };
        let remaining = m.remaining(self.tick());
        let def = &c.machines[m.kind as usize];
        let name = |k: u16| &c.resources[def.slots[k as usize].0 as usize].id;
        let slots = (0..).zip(&m.slots).map(|(k, s)| {
            let cap = def.slots[k as usize].1;
            let reserved = m.reserved(c, k);
            let slot = json!({"stock":s.stock,"reserved":reserved,"produced":s.produced,"cap":cap});
            (name(k).clone(), slot)
        });
        let port = |(&(at, face), e): (&(Pos, u8), &super::End)| {
            json!({
                "at":at,"face":face,"resource":e.slot.map(name),
                "mode":e.mode,"rate":e.rate,"credit":e.credit
            })
        };
        let sockets = m.mounts.iter().map(|(&(at, face), mount)| {
            let s = &def.sockets.as_ref().unwrap()[mount.socket as usize];
            let hatch = |h: &u16| &c.hatches[*h as usize].id;
            let accepts = s.accepts.as_ref();
            json!({
                "at":at,"face":face,"accepts":accepts.map(|l| l.iter().map(hatch).collect::<Vec<_>>()),
                "hatch":mount.hatch.as_ref().map(hatch),"builtin":s.hatch.is_some()
            })
        });
        // Why a machine between batches is not starting one.
        let reason = |r: &super::content::Recipe| {
            if remaining != 0 || m.stopped {
                return None;
            }
            let room = |k: u16| def.slots[k as usize].1 - m.slots[k as usize].stock;
            let held = |k: u16| m.slots[k as usize].stock;
            let blocked = r.outputs.iter().find(|&&(k, n)| room(k) < n);
            let missing = || r.inputs.iter().find(|&&(k, n)| held(k) < n);
            match blocked {
                Some(&(k, n)) => Some(json!(["blocked", name(k), n - room(k)])),
                None => missing().map(|&(k, n)| json!(["missing", name(k), n - held(k)])),
            }
        };
        let job = m.recipe.map(|r| {
            let r = &c.recipes[r as usize];
            json!({
                "recipe":r.id,"remaining":remaining,"duration":r.duration,
                "batches":m.batches,"reason":reason(r)
            })
        });
        json!({
            "id":id,"machine":def.id,"anchor":m.anchor,"rot":m.rot,"stopped":m.stopped,"job":job,
            "mask":self.mask(&self.state.cells(m)),
            "slots":slots.collect::<Object<_, _>>(),
            "sockets":sockets.collect::<Vec<_>>(),"ports":m.ends.iter().map(port).collect::<Vec<_>>()
        })
    }
}
