// What the player holds and does: the factory stock, the tools in it, hand crafting,
// gathering, quests, and what has been seen.
use super::{
    content::{Amounts, Craft, Gate, Have, Name, Price, Spot},
    Content, Mode, Pos, Res,
};
use crate::factory::{BATCH, WASTE};
use std::collections::{BTreeMap as Map, BTreeSet as Set, VecDeque};

#[derive(Clone, Default)]
pub(super) struct Player {
    // Items held, none of them zero, tools among them. A sandbox may go without a stock,
    // and then nothing can be carried by hand.
    pub stock: Option<Map<Res, u64>>,
    // Uses left on every tool in the stock, most worn first.
    pub tools: Map<Res, Vec<u32>>,
    // Orders are made one item at a time from the front.
    pub queue: VecDeque<Order>,
    // The id of the newest order.
    pub last: u64,
    pub picking: Option<Picking>,
    // Every item that has ever been in the stock, and the kinds of the tools among them.
    pub seen: Set<Name>,
    pub quests: Set<u16>,
}
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Order {
    // Tells this order from the others for as long as the world is open: where it stands in
    // the queue changes under whoever wants to cancel it. Given anew on loading and in no
    // record.
    pub id: u64,
    pub craft: u16,
    // Not delivered yet, the one being made included.
    pub count: u32,
    // Ticks left on the one being made. Zero while it is done and waits for room.
    pub left: u32,
    // Inputs not paid yet, because orders ahead are still to make them. They leave the
    // stock when this order reaches the front.
    pub owed: Map<Res, u64>,
}
impl Order {
    // Whether the rules could have left it like this. Only the front order is worked on,
    // and only once it owes nothing.
    pub fn sound(&self, c: &Content, front: bool) -> bool {
        let craft = &c.crafts[self.craft as usize];
        let owes = |(r, &n): (&Res, &u64)| {
            let input = craft.price.cost.iter().find(|i| i.0 == *r);
            n > 0 && input.is_some_and(|i| n <= i.1 as u64 * self.count as u64)
        };
        let started = front && self.owed.is_empty() && self.left < craft.time;
        (1..=BATCH).contains(&self.count)
            && (started || self.left == craft.time)
            && self.owed.iter().all(owes)
    }
}
// The one spot being gathered.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Picking {
    pub origin: Pos,
    pub spot: u16,
    pub tool: Option<Res>,
    pub time: u32,
    pub left: u32,
    // The tool is wrong for the spot, so nothing will come of it.
    pub waste: bool,
}
// What one operation takes from the stock, less than nothing for what it puts in. Settled
// as a whole, so something both taken and returned is only counted once.
#[derive(Default)]
pub(super) struct Bill(pub Map<Res, i128>);
impl Bill {
    pub fn of(amounts: &Amounts, times: i64) -> Self {
        let mut bill = Self::default();
        bill.add(amounts, times);
        bill
    }
    pub fn add(&mut self, amounts: &Amounts, times: i64) {
        for &(r, n) in amounts {
            self.take(r, n as i128 * times as i128)
        }
    }
    pub fn take(&mut self, r: Res, n: i128) {
        *self.0.entry(r).or_default() += n
    }
}

impl Player {
    pub fn held(&self, r: Res) -> u64 {
        let stock = self.stock.as_ref();
        stock.and_then(|s| s.get(&r)).copied().unwrap_or(0)
    }
    // How many more of one item fit: what tops up its last stack, and every empty slot.
    pub fn room(&self, c: &Content, slots: u64, r: Res) -> u128 {
        let stack = c.resources[r as usize].stack;
        let used = self.stock.as_ref().map_or(0, |s| c.used(s));
        let top = (stack - self.held(r) % stack) % stack;
        (slots as u128).saturating_sub(used) * stack as u128 + top as u128
    }
    // Whether the stock covers what a bill takes and has slots for what it puts in.
    pub fn afford(&self, c: &Content, slots: u64, bill: &Bill) -> Result<(), &'static str> {
        let Some(stock) = &self.stock else {
            return Ok(());
        };
        let mut used = c.used(stock) as i128;
        for (&r, &n) in &bill.0 {
            let held = self.held(r) as i128;
            if held < n {
                return Err("cost");
            }
            let stack = c.resources[r as usize].stack as i128;
            used += (held - n + stack - 1) / stack - (held + stack - 1) / stack
        }
        if used > slots as i128 {
            return Err("full");
        }
        Ok(())
    }
    // Tools put in are unworn, tools given up are the most worn ones.
    pub fn settle(&mut self, c: &Content, bill: &Bill, mode: Mode) {
        let Some(stock) = &mut self.stock else {
            return;
        };
        for (&r, &n) in &bill.0 {
            let left = (stock.get(&r).copied().unwrap_or(0) as i128 - n) as u64;
            if left == 0 {
                stock.remove(&r);
            } else {
                stock.insert(r, left);
            }
            let def = &c.resources[r as usize];
            if let Some(t) = &def.tool {
                let list = self.tools.entry(r).or_default();
                let left = left as usize;
                if list.len() > left {
                    list.drain(..list.len() - left);
                }
                list.resize(left, t.uses);
                if left == 0 {
                    self.tools.remove(&r);
                }
            }
            // Nothing is hidden in a sandbox, so nothing is remembered either.
            if left != 0 && mode != Mode::Sandbox {
                self.seen.extend(def.name);
                self.seen.extend(def.tool.as_ref().map(|t| t.kind))
            }
        }
    }
    // One use off the most worn tool of this sort. A tool at zero breaks and leaves the
    // stock; the result names it then.
    pub fn wear(&mut self, tool: Option<Res>) -> Option<Res> {
        let r = tool?;
        let list = self.tools.get_mut(&r)?;
        list[0] -= 1;
        if list[0] != 0 {
            return None;
        }
        list.remove(0);
        if list.is_empty() {
            self.tools.remove(&r);
        }
        let stock = self.stock.as_mut().unwrap();
        let held = stock.get_mut(&r).unwrap();
        *held -= 1;
        if *held == 0 {
            stock.remove(&r);
        }
        Some(r)
    }
    // Taking something apart needs a tool in hand that works on its class.
    pub fn fits(&self, c: &Content, tool: Option<Res>, class: u16) -> Result<(), &'static str> {
        let held = tool.filter(|r| self.tools.contains_key(r));
        let works = held.and_then(|r| c.resources[r as usize].tool.as_ref());
        match works.is_some_and(|t| t.works.contains(&class)) {
            true => Ok(()),
            false => Err("tool"),
        }
    }
    // The tool hand crafting takes when it asks for a kind: the one of the lowest level, so
    // that better ones are kept for gathering.
    pub fn spare(&self, c: &Content, kind: Name) -> Option<Res> {
        let tools = self.tools.keys().filter_map(|&r| {
            let t = c.resources[r as usize].tool.as_ref()?;
            (t.kind == kind).then_some((t.level, r))
        });
        tools.min().map(|(_, r)| r)
    }
    // Whether something shows up yet. Outside a normal world nothing is hidden, nor
    // anything without materials.
    pub fn known(&self, price: &Price, mode: Mode) -> bool {
        let open = |g: &Gate| match g {
            Gate::Seen(n) => self.seen.contains(n),
            Gate::Done(q) => self.quests.contains(q),
        };
        let list = &price.materials;
        mode != Mode::Normal
            || price.gates.iter().all(open)
                && (list.is_empty() || list.iter().any(|n| self.seen.contains(n)))
    }
    // What keeps a craft from being made right now: its station is not built, or a tool it
    // needs is not in the stock. `census` counts what is built, by kind.
    pub fn lacks(&self, c: &Content, census: &[u64], craft: &Craft) -> Option<&'static str> {
        if craft.station.is_some_and(|k| census[k as usize] == 0) {
            Some("station")
        } else if craft.tools.iter().any(|&t| self.spare(c, t).is_none()) {
            Some("tool")
        } else {
            None
        }
    }
    pub fn has(&self, c: &Content, (what, n): &(Have, u32)) -> bool {
        let held = match what {
            Have::Item(r) => self.held(*r),
            Have::Kind(k) => {
                let kind = |r: &Res| c.resources[*r as usize].tool.as_ref().unwrap().kind;
                let tools = self.tools.iter().filter(|(r, _)| kind(r) == *k);
                tools.map(|(_, list)| list.len() as u64).sum()
            }
        };
        held >= *n as u64
    }
}
// How many ticks gathering a spot takes with this in hand, and whether it is wasted: a tool
// that does not work on the spot's class or is not up to its level, and empty hands where
// the spot does not allow them, take ten times as long and get nothing. A kind that works on
// the class brings its speed even when its level is too low.
pub(super) fn effort(c: &Content, s: &Spot, tool: Option<Res>) -> (u32, bool) {
    let (speed, right) = match tool.and_then(|r| c.resources[r as usize].tool.as_ref()) {
        None => (1, s.hand),
        Some(t) if t.works.contains(&s.class) => (t.speed, t.level >= s.level),
        Some(_) => (1, false),
    };
    let time = s.time.div_ceil(speed);
    if right {
        (time, false)
    } else {
        (time.saturating_mul(WASTE), true)
    }
}
