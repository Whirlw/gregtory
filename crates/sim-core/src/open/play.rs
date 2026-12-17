// What the player does besides building: crafting by hand, gathering, quests, and the
// items of a creative world. A command that is refused has changed nothing.
use super::{
    land::Now,
    player::{effort, Bill, Order, Picking},
    sim::{Done, Harvest, Refused, Sim},
    Found, Ground, Mode, Pos, Res, Terrain,
};
use crate::{
    factory::{BATCH, ORDERS},
    offsets,
};
use std::collections::{BTreeMap as Map, BTreeSet as Set};

// A hand craft being planned: what is left of the stock, what the orders planned so far
// will have made, the orders themselves with what each pays now and what it owes, and the
// crafts being expanded, to stop at a loop.
struct Plan {
    real: Map<Res, u64>,
    made: Map<Res, u64>,
    steps: Vec<(u16, u32, Vec<(Res, u64)>, Map<Res, u64>)>,
    path: Vec<u16>,
}

impl Sim {
    fn sandbox(&self) -> bool {
        self.mode() == Mode::Sandbox
    }
    // A tool the player holds, by its id.
    pub(super) fn tool(&self, id: &str) -> Option<Res> {
        let r = self.state.content.resource(id)?;
        self.state.player().tools.contains_key(&r).then_some(r)
    }
    pub(super) fn afford(&self, bill: &Bill) -> Result<(), &'static str> {
        let state = &self.state;
        state.player().afford(&state.content, self.slots, bill)
    }
    fn lacks(&self, craft: u16) -> Option<&'static str> {
        let (state, c) = (&self.state, &self.state.content);
        let craft = &c.crafts[craft as usize];
        state.player().lacks(c, state.census(), craft)
    }
    // Why the front order is not moving, if it is not.
    pub(super) fn waits(&self) -> Option<&'static str> {
        let o = self.state.player().queue.front()?;
        let lacks = self.lacks(o.craft);
        if lacks.is_some() || !o.owed.is_empty() {
            return lacks.or_else(|| self.afford(&owing(o)).err().map(|_| "lack"));
        }
        let outputs = &self.state.content.crafts[o.craft as usize].outputs;
        let full = || self.afford(&Bill::of(outputs, -1)).is_err();
        (o.left == 0 && full()).then_some("full")
    }

    // Queue `count` of a craft. What the stock holds of the inputs leaves it now. Inputs
    // that are short and can be made by hand are queued ahead as orders of their own, and
    // this order takes them when its turn comes. An order that owes nothing joins the last
    // order when that is the same craft.
    pub fn craft(&mut self, craft: &str, count: u32) -> Done {
        self.writable()?;
        if self.sandbox() {
            return Err("craft".into());
        }
        let (c, player) = (&self.state.content, self.state.player());
        let id = c.craft(craft).ok_or("craft")?;
        if !player.known(&c.crafts[id as usize].price, self.mode()) {
            return Err("locked".into());
        }
        let last = player.queue.back().filter(|o| o.craft == id);
        if count == 0 || count as u64 + last.map_or(0, |o| o.count as u64) > BATCH as u64 {
            return Err("queue".into());
        }
        let mut plan = Plan {
            real: player.stock.clone().unwrap_or_default(),
            made: Map::new(),
            steps: vec![],
            path: vec![],
        };
        self.expand(id, count, &mut plan)?;
        let (mut queue, mut last) = (player.queue.clone(), player.last);
        let mut bill = Bill::default();
        for (craft, count, paid, owed) in plan.steps {
            for (r, n) in paid {
                bill.take(r, n as i128)
            }
            match queue.back_mut() {
                Some(o) if o.craft == craft && owed.is_empty() => o.count += count,
                _ => {
                    last += 1;
                    queue.push_back(Order {
                        id: last,
                        craft,
                        count,
                        left: c.crafts[craft as usize].time,
                        owed,
                    })
                }
            }
        }
        if queue.len() > ORDERS || queue.iter().any(|o| o.count > BATCH) {
            return Err("queue".into());
        }
        self.afford(&bill)?;
        self.state.settle(&bill);
        let player = self.state.player_mut();
        (player.queue, player.last) = (queue, last);
        Ok(())
    }
    // Plan `count` of a craft. Each input comes from the stock first, then from what the
    // orders planned so far leave over, and what is still short is planned as an order of
    // its own ahead of this one.
    fn expand(&self, craft: u16, count: u32, p: &mut Plan) -> Result<(), &'static str> {
        let c = &self.state.content.crafts[craft as usize];
        if let Some(why) = self.lacks(craft) {
            return Err(why);
        }
        if count > BATCH {
            return Err("queue");
        }
        if p.path.contains(&craft) {
            return Err("cost");
        }
        p.path.push(craft);
        let (mut paid, mut owed) = (vec![], Map::new());
        for &(r, a) in &c.price.cost {
            let mut need = a as u64 * count as u64;
            let draw = |from: &mut Map<Res, u64>, need: &mut u64| {
                let left = from.entry(r).or_default();
                let n = (*need).min(*left);
                *left -= n;
                *need -= n;
                n
            };
            let now = draw(&mut p.real, &mut need);
            if now != 0 {
                paid.push((r, now));
            }
            if need == 0 {
                continue;
            }
            owed.insert(r, need);
            draw(&mut p.made, &mut need);
            if need != 0 {
                let (sub, per) = self.maker(r).ok_or("cost")?;
                let n = need.div_ceil(per);
                if n > BATCH as u64 {
                    return Err("queue");
                }
                self.expand(sub, n as u32, p)?;
                *p.made.get_mut(&r).unwrap() -= need;
            }
        }
        for &(r, a) in &c.outputs {
            *p.made.entry(r).or_default() += a as u64 * count as u64
        }
        p.path.pop();
        p.steps.push((craft, count, paid, owed));
        Ok(())
    }
    // The first hand craft that makes this and could be made right now.
    fn maker(&self, r: Res) -> Option<(u16, u64)> {
        let (c, player) = (&self.state.content, self.state.player());
        c.crafts.iter().enumerate().find_map(|(k, craft)| {
            let &(_, n) = craft.outputs.iter().find(|o| o.0 == r)?;
            let able = player.known(&craft.price, self.mode()) && self.lacks(k as u16).is_none();
            able.then_some((k as u16, n as u64))
        })
    }
    // Drop an order and take back the inputs it has paid for everything not made yet, the
    // item in progress included. An order is named by its id: by the time this is asked the
    // one that was meant may be done, and another may stand in its place.
    pub fn cancel(&mut self, id: u64) -> Done {
        self.writable()?;
        let queue = &self.state.player().queue;
        let at = queue.iter().position(|o| o.id == id).ok_or("order")?;
        let o = &queue[at];
        let craft = &self.state.content.crafts[o.craft as usize];
        let mut bill = Bill::of(&craft.price.cost, -(o.count as i64));
        for (&r, &n) in &o.owed {
            bill.take(r, n as i128)
        }
        self.afford(&bill)?;
        self.state.settle(&bill);
        self.state.player_mut().queue.remove(at);
        Ok(())
    }
    // Whether a tick would change anything about the front order.
    fn crafting(&self) -> bool {
        let Some(o) = self.state.player().queue.front() else {
            return false;
        };
        if self.lacks(o.craft).is_some() {
            return false;
        }
        if !o.owed.is_empty() {
            return self.afford(&owing(o)).is_ok();
        }
        let outputs = &self.state.content.crafts[o.craft as usize].outputs;
        o.left != 0 || self.afford(&Bill::of(outputs, -1)).is_ok()
    }
    // Whether a tick would change anything about the player: an order moves on, something
    // is being gathered, or a quest is met.
    pub(super) fn hands(&self) -> bool {
        self.crafting() || self.state.player().picking.is_some() || !self.met().is_empty()
    }
    // One tick of hand crafting. A finished item needs room in the stock; until there is
    // room the order stays at the front, done but not delivered.
    pub(super) fn handwork(&mut self) {
        let Some(o) = self.state.player().queue.front() else {
            return;
        };
        if self.lacks(o.craft).is_some() {
            return;
        }
        // Take what this order still owes; it waits while the stock does not hold it.
        if !o.owed.is_empty() {
            let owed = owing(o);
            if self.afford(&owed).is_ok() {
                self.state.settle(&owed);
                self.state.player_mut().queue[0].owed.clear();
            }
            return;
        }
        if o.left > 1 {
            self.state.player_mut().queue[0].left -= 1;
            return;
        }
        let c = self.state.content.clone();
        let craft = &c.crafts[o.craft as usize];
        let bill = Bill::of(&craft.outputs, -1);
        if self.afford(&bill).is_err() {
            if o.left != 0 {
                self.state.player_mut().queue[0].left = 0;
            }
            return;
        }
        self.state.settle(&bill);
        for &kind in &craft.tools {
            let tool = self.state.player().spare(&c, kind);
            self.state.wear(tool);
        }
        let queue = &mut self.state.player_mut().queue;
        queue[0].count -= 1;
        queue[0].left = craft.time;
        if queue[0].count == 0 {
            queue.pop_front();
        }
    }

    // Start gathering something natural, by any cell it covers. It takes the spot's time
    // divided by the tool's speed; what it yields reaches the stock, and the tool loses its
    // use, only when it is done. One spot is gathered at a time: the same one again changes
    // nothing, another one starts over there.
    //
    // Nothing about the ground is asked again until it is done. Only being gathered can take
    // a natural thing away and nothing is built where it stands, so it is still there, with
    // its block loaded or not.
    pub fn gather<T: Terrain + ?Sized>(
        &mut self,
        at: Pos,
        tool: Option<&str>,
        terrain: &T,
    ) -> Done {
        self.writable()?;
        let (state, c) = (&self.state, &self.state.content);
        let land = Now(terrain, state.land());
        let found = match land.at(at) {
            _ if at.z >= state.world().height => None,
            Ground::Unloaded if !self.sandbox() => return Err(unloaded([at])),
            _ => land.found(at),
        };
        let Found { kind, origin, .. } = found.ok_or("spot")?;
        if self.sandbox() {
            return Err("gather".into());
        }
        let spot = &c.spots[kind as usize];
        let mut unknown = Set::new();
        if !self.bare(&land, kind, origin, &mut unknown) {
            if unknown.is_empty() {
                return Err("buried".into());
            }
            return Err(unloaded(unknown));
        }
        let tool = match tool {
            Some(id) => Some(self.tool(id).ok_or("tool")?),
            None => None,
        };
        let (time, waste) = effort(c, spot, tool);
        if !waste {
            self.afford(&Bill::of(&spot.yields, -1))?;
        }
        let same = |p: &Picking| p.origin == origin && p.spot == kind && p.tool == tool;
        if !state.player().picking.as_ref().is_some_and(same) {
            self.state.player_mut().picking = Some(Picking {
                origin,
                spot: kind,
                tool,
                time,
                left: time,
                waste,
            });
        }
        Ok(())
    }
    // Whether something natural can be reached: one of its faces is open to the air, or to
    // the sky above the top layer. What lies past an edge and under the ground is not air,
    // and neither is anything natural, but for one thing: next to a spot that is out in the
    // open itself a rock is too. A spot rock has closed in on all sides is as solid as the
    // rock, or a mountain could be worked from inside through its ores. Cells that decide it
    // and are not loaded go to `unknown`.
    pub(super) fn bare<T: Terrain + ?Sized>(
        &self,
        land: &T,
        kind: u16,
        origin: Pos,
        unknown: &mut Set<Pos>,
    ) -> bool {
        let (c, height) = (&self.state.content, self.state.world().height);
        let cells = offsets(c.spot_size(kind)).filter_map(|o| origin.shift(o.map(i64::from)));
        for at in cells.filter(|at| at.z < height) {
            if at.z + 1 == height {
                return true;
            }
            for next in (0..6).filter_map(|d| at.step(d)) {
                match land.at(next) {
                    Ground::Edge => {}
                    Ground::Unloaded => drop(unknown.insert(next)),
                    Ground::Blocked => {
                        let spot = |f: &Found| c.rock(kind) && !c.rock(f.kind);
                        if let Some(f) = land.found(next).filter(spot) {
                            if self.bare(land, f.kind, f.origin, unknown) {
                                return true;
                            }
                        }
                    }
                    _ => return true,
                }
            }
        }
        false
    }
    // One tick of gathering. When it is done the yield goes into the stock if there is room
    // and the tool is still there; otherwise this gathering is lost. With the wrong tool
    // there is no yield, but the tool wears and a rock is gone all the same.
    pub(super) fn pick(&mut self) {
        let Some(p) = &self.state.player().picking else {
            return;
        };
        if p.left > 1 {
            self.state.player_mut().picking.as_mut().unwrap().left -= 1;
            return;
        }
        let p = self.state.player_mut().picking.take().unwrap();
        let c = self.state.content.clone();
        let spot = &c.spots[p.spot as usize];
        let bill = match p.waste {
            true => Bill::default(),
            false => Bill::of(&spot.yields, -1),
        };
        let player = self.state.player();
        let held = p.tool.is_none_or(|r| player.tools.contains_key(&r));
        let mut end = Harvest {
            tick: self.tick(),
            spot: spot.id.clone(),
            origin: p.origin,
            waste: p.waste,
            error: None,
            broke: None,
            gone: false,
        };
        let done = if held { Ok(()) } else { Err("tool") };
        match done.and_then(|_| self.afford(&bill)) {
            Err(why) => end.error = Some(why),
            Ok(()) => {
                self.state.settle(&bill);
                let broke = self.state.wear(p.tool);
                end.broke = broke.map(|r| c.resources[r as usize].id.clone());
                // A rock is gone once it is taken, and its cell is free to build on.
                if spot.rock {
                    self.state.set_feature(p.origin, p.spot, Some(0));
                    end.gone = true
                }
            }
        }
        self.harvest = Some(end)
    }

    fn open(&self, quest: u16) -> bool {
        let done = &self.state.player().quests;
        let after = &self.state.content.quests[quest as usize].after;
        !done.contains(&quest) && after.iter().all(|q| done.contains(q))
    }
    fn has(&self, quest: u16) -> bool {
        let (state, c) = (&self.state, &self.state.content);
        let have = &c.quests[quest as usize].have;
        have.iter().all(|h| state.player().has(c, h))
    }
    // Quests that do not deliver are done by themselves once their goals are met. They are
    // only looked at after something they could ask for has changed.
    pub(super) fn check_quests(&mut self) {
        let met = self.met();
        self.state.stale = false;
        if !met.is_empty() {
            self.state.complete(met)
        }
    }
    // The quests that are done by themselves as things stand. The plain way looks every
    // time.
    pub(super) fn met(&self) -> Vec<u16> {
        if !(self.state.stale || self.state.plain) || self.sandbox() {
            return vec![];
        }
        let built = |&(k, n): &(u16, u32)| self.state.census()[k as usize] >= n as u64;
        let quests = (0..).zip(&self.state.content.quests);
        let met = quests.filter(|&(k, q)| {
            !q.deliver && self.open(k) && self.has(k) && q.build.iter().all(built)
        });
        met.map(|(k, _)| k).collect()
    }
    // Hand in the items of a delivering quest that is open.
    pub fn deliver(&mut self, quest: &str) -> Done {
        self.writable()?;
        let c = self.state.content.clone();
        let k = c.quest(quest).ok_or("quest")?;
        let q = &c.quests[k as usize];
        if self.sandbox() || !q.deliver || !self.open(k) {
            return Err("quest".into());
        }
        if !self.has(k) {
            return Err("cost".into());
        }
        let mut bill = Bill::default();
        for (what, n) in &q.have {
            // A delivery always names items.
            if let super::content::Have::Item(r) = what {
                bill.take(*r, *n as i128)
            }
        }
        self.state.settle(&bill);
        self.state.complete(vec![k]);
        Ok(())
    }

    // Creative worlds only: put items into the factory stock out of nowhere, as many as
    // fit, or make what is held of them vanish. Tools come unworn. The result says how many.
    pub fn give(&mut self, resource: &str, amount: u32) -> Done<u32> {
        self.conjure(resource, amount, |sim, r| {
            let state = &sim.state;
            match state.player().room(&state.content, sim.slots, r) {
                0 => Err("full"),
                room => Ok((room, -1)),
            }
        })
    }
    pub fn vanish(&mut self, resource: &str, amount: u32) -> Done<u32> {
        self.conjure(resource, amount, |sim, r| {
            Ok((sim.state.player().held(r) as u128, 1))
        })
    }
    fn conjure(
        &mut self,
        resource: &str,
        amount: u32,
        most: impl Fn(&Self, Res) -> Result<(u128, i128), &'static str>,
    ) -> Done<u32> {
        self.writable()?;
        let c = &self.state.content;
        let r = c.resource(resource).ok_or("creative")?;
        if self.mode() != Mode::Creative || c.resources[r as usize].fluid {
            return Err("creative".into());
        }
        let (most, sign) = most(self, r)?;
        let n = most.min(amount as u128);
        if n != 0 {
            let mut bill = Bill::default();
            bill.take(r, sign * n as i128);
            self.state.settle(&bill);
        }
        Ok(n as u32)
    }
}
fn owing(o: &Order) -> Bill {
    Bill(o.owed.iter().map(|(&r, &n)| (r, n as i128)).collect())
}
fn unloaded(cells: impl IntoIterator<Item = Pos>) -> Refused {
    let blocks: Set<_> = cells.into_iter().map(Pos::block).collect();
    Refused {
        why: "unloaded",
        missing: blocks.into_iter().collect(),
    }
}
