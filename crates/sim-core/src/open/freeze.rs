use super::{Key, Log, State};
use std::io::Write;

const INLINE: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Head {
    pub seq: u64,
    pub digest: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Boundary {
    pub world: String,
    pub epoch: u64,
    pub request: u64,
    pub prev: Option<Head>,
    pub seq: u64,
    pub tick: u64,
    pub count: usize,
    pub change: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Identity {
    pub world: String,
    pub epoch: u64,
    pub request: u64,
    pub batch: u64,
    pub seq: u64,
    pub tick: u64,
    pub digest: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ack {
    Applied,
    Duplicate,
    Old,
    Future,
    Mismatch,
    Unsealed,
    Lost,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Status {
    pub age: Option<u64>,
    pub bytes: usize,
    pub dirty: usize,
    pub change: u64,
    pub frozen: Option<Boundary>,
    pub checking: bool,
    pub lost: bool,
}

// Large values travel alone. The page reference doesn't exist until storage writes them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Raw {
    pub key: Key,
    pub rev: [u64; 2],
    pub offset: usize,
    pub length: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Chunk {
    pub bytes: Vec<u8>,
    pub raw: Option<Raw>,
    pub done: bool,
}

fn prefix(out: &mut Vec<u8>, key: Key, [epoch, change]: [u64; 2]) {
    write!(out, "[\"{key}\",[\"{epoch}\",\"{change}\"],").unwrap()
}

impl Chunk {
    // Adapter for the storage worker's LF-delimited input. It spills large values itself.
    pub fn into_lines(self) -> Vec<u8> {
        let mut bytes = self.bytes;
        if let Some(r) = self.raw {
            if r.offset + bytes.len() == r.length {
                bytes.extend_from_slice(b"]\n");
            }
            if r.offset == 0 {
                let mut line = vec![];
                prefix(&mut line, r.key, r.rev);
                line.extend(bytes);
                return line;
            }
        }
        bytes
    }
}

pub(super) struct Line {
    raw: bool,
    bytes: Vec<u8>,
}

struct Entry {
    key: Key,
    change: u64,
    // The first writer and the encoder fill the same cache, including tombstones.
    line: Option<Line>,
}
struct Frozen {
    at: Boundary,
    since: u64,
    // By key. Nothing joins or leaves once the batch is frozen.
    entries: Vec<Entry>,
    bytes: usize,
    // The entry whose turn it is to be read out, and how much of it has been.
    next: usize,
    offset: usize,
    batch: Option<u64>,
    // The last job given up on. Only a later one can take the batch.
    dropped: u64,
    sealed: Option<Identity>,
    checking: bool,
}

impl Frozen {
    fn find(&self, key: Key) -> Option<usize> {
        self.entries.binary_search_by(|e| e.key.cmp(&key)).ok()
    }
    fn save(&mut self, at: usize, line: Line) {
        self.bytes += line.bytes.capacity();
        self.entries[at].line = Some(line)
    }
    // Add what fits of the line whose turn it is, which has been written. Whether there is
    // room for more after it.
    fn copy(&mut self, out: &mut Chunk, budget: usize) -> bool {
        let entry = &self.entries[self.next];
        let line = entry.line.as_ref().unwrap();
        if line.raw {
            if !out.bytes.is_empty() {
                return false;
            }
            out.raw = Some(Raw {
                key: entry.key,
                rev: [self.at.epoch, entry.change],
                offset: self.offset,
                length: line.bytes.len(),
            });
        }
        let left = &line.bytes[self.offset..];
        let n = left.len().min(budget - out.bytes.len());
        out.bytes.extend_from_slice(&left[..n]);
        self.offset += n;
        if n == left.len() {
            self.next += 1;
            self.offset = 0;
        }
        !line.raw && out.bytes.len() < budget
    }
}

#[derive(Default)]
pub(super) struct Session {
    pub epoch: u64,
    pub lost: bool,
    head: Option<Head>,
    last: Option<Identity>,
    flight: Option<Frozen>,
}

fn hash_ok(hash: &str) -> bool {
    hash.len() == 32
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Session {
    pub fn start(&mut self, epoch: u64, head: Option<Head>) -> Result<(), &'static str> {
        if epoch == 0 || self.epoch != 0 {
            return Err("epoch");
        }
        if head.as_ref().is_some_and(|h| !hash_ok(&h.digest)) {
            return Err("digest");
        }
        self.epoch = epoch;
        self.head = head;
        Ok(())
    }
    // The place in the frozen batch of a record that is about to change and has not been
    // written yet, with its revision.
    pub fn needs(&self, key: Key) -> Option<(usize, [u64; 2])> {
        let f = self.flight.as_ref()?;
        let at = f.find(key)?;
        let e = &f.entries[at];
        e.line.is_none().then_some((at, [f.at.epoch, e.change]))
    }
    pub fn save(&mut self, at: usize, was: Line) {
        self.flight.as_mut().unwrap().save(at, was)
    }
    fn active(&mut self) -> Result<&mut Frozen, &'static str> {
        if self.lost {
            return Err("lost");
        }
        self.flight.as_mut().ok_or("idle")
    }
    pub fn bind(&mut self, epoch: u64, request: u64, batch: u64) -> Result<(), &'static str> {
        if batch == 0 || self.last.as_ref().is_some_and(|id| id.batch >= batch) {
            return Err("batch");
        }
        let f = self.active()?;
        if (epoch, request) != (f.at.epoch, f.at.request)
            || batch <= f.dropped
            || f.batch.is_some_and(|b| b != batch)
        {
            return Err("batch");
        }
        f.batch = Some(batch);
        Ok(())
    }
    pub fn seal(&mut self, id: &Identity) -> Result<(), &'static str> {
        let f = self.active()?;
        let at = &f.at;
        if f.next < f.entries.len() || f.checking {
            return Err("pending");
        }
        if id.world != at.world
            || id.epoch != at.epoch
            || id.request != at.request
            || Some(id.batch) != f.batch
            || id.seq != at.seq
            || id.tick != at.tick
            || !hash_ok(&id.digest)
            || f.sealed.as_ref().is_some_and(|s| s != id)
        {
            return Err("identity");
        }
        f.sealed = Some(id.clone());
        Ok(())
    }
    pub fn unknown(&mut self) -> Result<(), &'static str> {
        self.active()?.checking = true;
        Ok(())
    }
    pub fn fail(&mut self) -> Result<(), &'static str> {
        let f = self.active()?;
        f.next = 0;
        f.offset = 0;
        f.checking = false;
        Ok(())
    }
    // Let another job carry the frozen batch, from its first byte. Everything in it stays
    // what it was. Only for when storage has proved that the batch was not published and the
    // job it had has been given up for good: otherwise both could be published. The old job
    // can no longer confirm anything. Should it try, that is answered like any confirmation
    // that does not fit, and the head has to be looked up.
    pub fn rebind(&mut self) -> Result<(), &'static str> {
        let f = self.active()?;
        if f.checking {
            return Err("unknown");
        }
        f.dropped = f.batch.take().unwrap_or(f.dropped);
        f.sealed = None;
        f.next = 0;
        f.offset = 0;
        Ok(())
    }
    pub fn ack(&mut self, id: &Identity) -> Ack {
        if self.lost {
            return Ack::Lost;
        }
        if self.last.as_ref() == Some(id) {
            return Ack::Duplicate;
        }
        if id.epoch < self.epoch || self.head.as_ref().is_some_and(|h| id.seq < h.seq) {
            return Ack::Old;
        }
        let Some(f) = &mut self.flight else {
            return if self.head.as_ref().is_some_and(|h| h.seq == id.seq) {
                Ack::Mismatch
            } else {
                Ack::Future
            };
        };
        if f.sealed.as_ref() == Some(id) {
            // Everything through this boundary is confirmed. All later revisions
            // (even for the same keys) belong to the other map.
            self.head = Some(Head {
                seq: id.seq,
                digest: id.digest.clone(),
            });
            self.last = Some(id.clone());
            self.flight = None;
            Ack::Applied
        } else {
            f.checking = true;
            if id.seq > f.at.seq {
                Ack::Future
            } else if id.seq == f.at.seq && f.sealed.is_none() {
                Ack::Unsealed
            } else {
                Ack::Mismatch
            }
        }
    }
    pub fn reset(&mut self, epoch: u64) -> Result<(), &'static str> {
        if epoch <= self.epoch {
            return Err("epoch");
        }
        // Never relabel the local branch as edits made by the new writer.
        self.lost = true;
        self.epoch = epoch;
        Ok(())
    }
}

impl Log {
    pub fn status(&self, tick: u64) -> Status {
        let f = self.session.flight.as_ref();
        Status {
            age: f.map(|f| f.since).or(self.since).map(|t| tick - t),
            bytes: f.map_or(0, |f| f.bytes),
            dirty: self.changes.len(),
            change: self.change,
            frozen: f.map(|f| f.at.clone()),
            checking: f.is_some_and(|f| f.checking),
            lost: self.session.lost,
        }
    }
}

impl State {
    pub fn initial(&mut self, epoch: u64, request: u64) -> Result<Boundary, &'static str> {
        self.log.session.start(epoch, None)?;
        self.log.settle(self.log.change);
        let changes = self
            .keys()
            .map(|k| (k, self.log.changes.get(&k).copied().unwrap_or(0)))
            .collect();
        self.log.changes = changes;
        self.log.last = None;
        self.freeze(epoch, request).map(Option::unwrap)
    }
    pub fn freeze(&mut self, epoch: u64, request: u64) -> Result<Option<Boundary>, &'static str> {
        let s = &self.log.session;
        if s.lost || epoch == 0 || epoch != s.epoch {
            return Err("epoch");
        }
        if s.flight.is_some() {
            return Err("busy");
        }
        if s.last.as_ref().is_some_and(|id| request <= id.request) {
            return Err("request");
        }
        if self.log.changes.is_empty() {
            return Ok(None);
        }
        let seq = match &s.head {
            None => 0,
            Some(h) => h.seq.checked_add(1).ok_or("seq")?,
        };
        let tick = self.world().tick;
        if !self.log.changes.contains_key(&Key::World) {
            self.log.add(Key::World, tick);
        }
        let at = Boundary {
            world: self.world().id.clone(),
            epoch,
            request,
            prev: self.log.session.head.clone(),
            seq,
            tick,
            count: self.log.changes.len(),
            change: self.log.change,
        };
        let since = self.log.since.unwrap_or(tick);
        let entry = |(key, change)| Entry {
            key,
            change,
            line: None,
        };
        let entries: Vec<_> = self.log.drain().into_iter().map(entry).collect();
        self.log.session.flight = Some(Frozen {
            at: at.clone(),
            since,
            bytes: entries.capacity() * size_of::<Entry>(),
            next: 0,
            entries,
            offset: 0,
            batch: None,
            dropped: 0,
            sealed: None,
            checking: false,
        });
        Ok(Some(at))
    }
    // What a record of the frozen batch says right now, the way it travels. `work` is only
    // there to be used again.
    pub fn line(&self, key: Key, rev: [u64; 2], work: &mut Vec<u8>) -> Line {
        work.clear();
        prefix(work, key, rev);
        let start = work.len();
        if !self.write(&key, work) {
            work.extend_from_slice(b"null");
        }
        let raw = work.len() - start > INLINE;
        let bytes = if raw {
            work[start..].to_vec()
        } else {
            work.extend_from_slice(b"]\n");
            work.to_vec()
        };
        Line { raw, bytes }
    }
    pub fn encode(&mut self, budget: usize) -> Result<Chunk, &'static str> {
        if budget == 0 {
            return Err("budget");
        }
        let mut f = self.log.session.active()?;
        if f.checking {
            return Err("unknown");
        }
        let mut out = Chunk {
            bytes: vec![],
            raw: None,
            done: false,
        };
        let mut work = vec![];
        while let Some(e) = f.entries.get(f.next) {
            if e.line.is_none() {
                let (at, key, rev) = (f.next, e.key, [f.at.epoch, e.change]);
                let line = self.line(key, rev, &mut work);
                f = self.log.session.active()?;
                f.save(at, line);
            }
            if !f.copy(&mut out, budget) {
                break;
            }
        }
        out.done = f.next == f.entries.len();
        Ok(out)
    }
}
