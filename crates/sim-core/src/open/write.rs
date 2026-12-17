// Records as text: canonical JSON, straight into a buffer. Every batch that is saved goes
// through here, so nothing is built up on the way. Fields stand in byte order of their
// names; docs/architecture/open-world-commit.md has them all.
use super::{Block, Id, Key, Mode, Pace, Page, Port, Pos, State, BLOCK, FORMAT, PERIOD, RULES};
use serde::Serialize;

struct Out<'a>(&'a mut Vec<u8>);
impl Out<'_> {
    fn raw(&mut self, text: &str) {
        self.0.extend_from_slice(text.as_bytes())
    }
    fn num(&mut self, mut n: u64) {
        let mut digits = [0; 20];
        let mut at = digits.len();
        loop {
            at -= 1;
            digits[at] = b'0' + (n % 10) as u8;
            n /= 10;
            if n == 0 {
                break;
            }
        }
        self.0.extend_from_slice(&digits[at..])
    }
    fn int(&mut self, n: i32) {
        if n < 0 {
            self.0.push(b'-')
        }
        self.num(n.unsigned_abs() as u64)
    }
    // A u64, which records carry as a string.
    fn long(&mut self, n: u64) {
        self.0.push(b'"');
        self.num(n);
        self.0.push(b'"')
    }
    // Ids of content are lowercase letters, digits and a few signs, so nothing in them is
    // ever escaped.
    fn id(&mut self, id: &str) {
        self.0.push(b'"');
        self.raw(id);
        self.0.push(b'"')
    }
    // Anything that may need escapes, or is too rare to matter.
    fn json(&mut self, v: &impl Serialize) {
        serde_json::to_writer(&mut *self.0, v).unwrap()
    }
    fn flag(&mut self, b: bool) {
        self.raw(if b { "true" } else { "false" })
    }
    fn option<T>(&mut self, v: Option<T>, write: impl FnOnce(&mut Self, T)) {
        match v {
            Some(v) => write(self, v),
            None => self.raw("null"),
        }
    }
    // With commas in between, and `open` and `close` around.
    fn all<T>(
        &mut self,
        [open, close]: [u8; 2],
        items: impl IntoIterator<Item = T>,
        mut write: impl FnMut(&mut Self, T),
    ) {
        self.0.push(open);
        for (i, item) in items.into_iter().enumerate() {
            if i > 0 {
                self.0.push(b',')
            }
            write(self, item)
        }
        self.0.push(close)
    }
    fn list<T>(&mut self, items: impl IntoIterator<Item = T>, write: impl FnMut(&mut Self, T)) {
        self.all(*b"[]", items, write)
    }
    // An object with ids of content for names.
    fn map<'a, T>(
        &mut self,
        items: impl IntoIterator<Item = (&'a str, T)>,
        mut write: impl FnMut(&mut Self, T),
    ) {
        self.all(*b"{}", items, |o, (id, v)| {
            o.id(id);
            o.0.push(b':');
            write(o, v)
        })
    }
    fn pos(&mut self, at: Pos) {
        self.raw("{\"x\":");
        self.int(at.x);
        self.raw(",\"y\":");
        self.int(at.y);
        self.raw(",\"z\":");
        self.num(at.z as u64);
        self.raw("}")
    }
    fn port(&mut self, p: Port) {
        self.raw("{\"face\":");
        self.num(p.face as u64);
        self.raw(",\"id\":");
        self.long(p.id.0);
        self.raw(",\"pos\":");
        self.pos(p.pos);
        self.raw("}")
    }
}

impl State {
    // What the record of a key says right now; None where there is none.
    pub fn record(&self, key: &Key) -> Option<String> {
        let mut out = vec![];
        let there = self.write(key, &mut out);
        there.then(|| String::from_utf8(out).unwrap())
    }
    // The same, added to a buffer. Nothing is added where there is no record.
    pub fn write(&self, key: &Key, out: &mut Vec<u8>) -> bool {
        let mut out = Out(out);
        match *key {
            Key::World => self.write_world(&mut out),
            Key::Player => self.write_player(&mut out),
            Key::Terrain(b) => return self.write_terrain(b, &mut out),
            Key::Machine(id) => return self.write_machine(id, &mut out).is_some(),
            Key::Pipes(page) => return self.write_pipes(page, &mut out),
            Key::Network(id) => return self.write_network(id, &mut out).is_some(),
        }
        true
    }
    fn write_world(&self, o: &mut Out) {
        let w = self.world();
        o.raw("{\"block\":");
        o.int(BLOCK);
        o.raw(",\"format\":");
        o.num(FORMAT as u64);
        o.raw(",\"generator\":");
        o.json(&w.generator);
        o.raw(",\"height\":");
        o.num(w.height as u64);
        o.raw(",\"id\":");
        o.json(&w.id);
        o.raw(",\"mode\":");
        o.id(match w.mode {
            Mode::Normal => "normal",
            Mode::Creative => "creative",
            Mode::Sandbox => "sandbox",
        });
        o.raw(",\"nextId\":");
        o.long(w.next_id);
        o.raw(",\"packs\":");
        o.json(&self.content.packs);
        // No rule draws random numbers yet, so there is no stream to keep.
        o.raw(",\"rng\":{},\"rules\":");
        o.num(RULES as u64);
        o.raw(",\"scenario\":");
        o.json(&w.scenario);
        o.raw(",\"tick\":");
        o.long(w.tick);
        o.raw("}")
    }
    fn write_player(&self, o: &mut Out) {
        let (c, p) = (&self.content, self.player());
        let res = |r: &u32| c.resources[*r as usize].id.as_str();
        o.raw("{\"picking\":");
        o.option(p.picking.as_ref(), |o, p| {
            o.raw("{\"left\":");
            o.num(p.left as u64);
            o.raw(",\"origin\":");
            o.pos(p.origin);
            o.raw(",\"spot\":");
            o.id(&c.spots[p.spot as usize].id);
            o.raw(",\"time\":");
            o.num(p.time as u64);
            o.raw(",\"tool\":");
            o.option(p.tool, |o, r| o.id(res(&r)));
            o.raw(",\"waste\":");
            o.flag(p.waste);
            o.raw("}")
        });
        o.raw(",\"quests\":");
        o.list(&p.quests, |o, &q| o.id(&c.quests[q as usize].id));
        o.raw(",\"queue\":");
        o.list(&p.queue, |o, order| {
            o.raw("{\"count\":");
            o.num(order.count as u64);
            o.raw(",\"craft\":");
            o.id(&c.crafts[order.craft as usize].id);
            o.raw(",\"left\":");
            o.num(order.left as u64);
            o.raw(",\"owed\":");
            o.map(order.owed.iter().map(|(r, &n)| (res(r), n)), Out::long);
            o.raw("}")
        });
        o.raw(",\"seen\":");
        o.list(&p.seen, |o, &n| o.id(&c.names[n as usize]));
        o.raw(",\"stock\":");
        o.option(p.stock.as_ref(), |o, stock| {
            o.map(stock.iter().map(|(r, &n)| (res(r), n)), Out::long)
        });
        o.raw(",\"tools\":");
        o.map(p.tools.iter().map(|(r, list)| (res(r), list)), |o, list| {
            o.list(list, |o, &n| o.num(n as u64))
        });
        o.raw("}")
    }
    fn write_terrain(&self, b: Block, o: &mut Out) -> bool {
        let Some(change) = self.land().change(b) else {
            return false;
        };
        let c = &self.content;
        o.raw("{\"features\":");
        o.list(&change.features, |o, (&(z, y, x, kind), &left)| {
            o.raw("{\"kind\":");
            o.id(&c.spots[kind as usize].id);
            o.raw(",\"left\":");
            o.num(left as u64);
            o.raw(",\"lx\":");
            o.num(x as u64);
            o.raw(",\"ly\":");
            o.num(y as u64);
            o.raw(",\"z\":");
            o.num(z as u64);
            o.raw("}")
        });
        o.raw(",\"floors\":");
        o.list(&change.floors, |o, (&(z, y, x), &floor)| {
            o.raw("{\"floor\":");
            o.id(c.floor_id(floor));
            o.raw(",\"lx\":");
            o.num(x as u64);
            o.raw(",\"ly\":");
            o.num(y as u64);
            o.raw(",\"z\":");
            o.num(z as u64);
            o.raw("}")
        });
        o.raw("}");
        true
    }
    fn write_paid(&self, o: &mut Out, at: (Pos, u8)) {
        if let Some(cost) = self.paid.get(&at) {
            o.raw(",\"paid\":");
            o.map(
                cost.iter()
                    .map(|&(r, n)| (self.content.resources[r as usize].id.as_str(), n as u64)),
                Out::num,
            )
        }
    }
    fn write_machine(&self, id: Id, o: &mut Out) -> Option<()> {
        let c = &self.content;
        let m = self.machines().get(&id)?;
        let def = &c.machines[m.kind as usize];
        let name = |k: u16| c.resources[def.slots[k as usize].0 as usize].id.as_str();
        // Cells of one machine are at most a few apart, but may span the middle of the
        // coordinates.
        let within = |o: &mut Out, at: Pos| {
            let a = m.anchor;
            o.raw("{\"at\":[");
            o.num(at.x.wrapping_sub(a.x) as u32 as u64);
            o.raw(",");
            o.num(at.y.wrapping_sub(a.y) as u32 as u64);
            o.raw(",");
            o.num((at.z - a.z) as u64);
            o.raw("]")
        };
        o.raw("{\"anchor\":");
        o.pos(m.anchor);
        o.raw(",\"batches\":");
        o.long(m.batches);
        o.raw(",\"done\":");
        o.option(m.done, Out::long);
        o.raw(",\"energy\":");
        o.long(m.energy);
        o.raw(",\"hatches\":");
        o.list(m.mounted(c), |o, ((at, face), hatch)| {
            within(o, at);
            o.raw(",\"face\":");
            o.num(face as u64);
            o.raw(",\"hatch\":");
            o.id(&c.hatches[hatch as usize].id);
            self.write_paid(o, (at, face));
            o.raw("}")
        });
        o.raw(",\"machine\":");
        o.id(&def.id);
        self.write_paid(o, (m.anchor, 6));
        o.raw(",\"ports\":");
        o.list(&m.ends, |o, (&(at, face), e)| {
            within(o, at);
            o.raw(",\"credit\":");
            o.long(e.credit);
            o.raw(",\"face\":");
            o.num(face as u64);
            o.raw(",\"mode\":");
            o.num(e.mode as u64);
            o.raw(",\"rate\":");
            o.num(e.rate as u64);
            o.raw(",\"resource\":");
            o.option(e.slot, |o, k| o.id(name(k)));
            o.raw(",\"served\":");
            o.option(e.served, Out::port);
            o.raw("}")
        });
        o.raw(",\"recipe\":");
        o.option(m.recipe, |o, r| o.id(&c.recipes[r as usize].id));
        o.raw(",\"rot\":");
        o.num(m.rot as u64);
        o.raw(",\"slots\":");
        o.list((0..).zip(&m.slots), |o, (k, s)| {
            o.raw("{\"produced\":");
            o.long(s.produced);
            o.raw(",\"resource\":");
            o.id(name(k));
            o.raw(",\"stock\":");
            o.num(s.stock as u64);
            o.raw("}")
        });
        o.raw(",\"stopped\":");
        o.flag(m.stopped);
        o.raw("}");
        Some(())
    }
    fn write_pipes(&self, page: Page, o: &mut Out) -> bool {
        let mut cells = self.space().tubes(page).peekable();
        if cells.peek().is_none() {
            return false;
        }
        o.raw("{\"cells\":");
        o.list(cells, |o, (i, t)| {
            o.raw("{\"credit\":");
            o.long(t.credit);
            o.raw(",\"i\":");
            o.num(i as u64);
            o.raw(",\"links\":");
            o.num(t.links as u64);
            self.write_paid(o, (page.cell(i).unwrap(), 6));
            o.raw(",\"pipe\":");
            o.id(&self.content.machines[t.kind as usize].id);
            o.raw("}")
        });
        o.raw("}");
        true
    }
    // The digest of the members is the flow's to keep: it only changes with the topology,
    // and this record is written after every round. A domain goes to sleep only in its
    // round, so the period it has left when it wakes is always a whole one.
    fn write_network(&self, id: Id, o: &mut Out) -> Option<()> {
        let flow = self.flow();
        let d = flow.domain(id)?;
        let (first, members) = (flow.first(id)?, flow.members(id)?);
        let (due, since) = match d.pace {
            Pace::Due(tick) => (Some(tick), None),
            Pace::Asleep { since } => (None, since),
        };
        o.raw("{\"due\":");
        o.option(due, Out::long);
        o.raw(",\"first\":");
        o.pos(first);
        o.raw(",\"left\":");
        o.option(d.asleep().then_some(PERIOD as u64), Out::num);
        o.raw(",\"members\":");
        o.id(members);
        o.raw(",\"next\":");
        o.option(d.next, Out::port);
        o.raw(",\"since\":");
        o.option(since, Out::long);
        o.raw(",\"sleeping\":");
        o.flag(d.asleep());
        o.raw("}");
        Some(())
    }
}
