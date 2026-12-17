// Storage in a few lines: batches are read out of a world and laid over what is there.
use super::*;

pub fn read(s: &mut Sim, budget: usize) -> Vec<u8> {
    let mut bytes = vec![];
    loop {
        let chunk = s.encode(budget).unwrap();
        assert!(chunk.bytes.len() <= budget);
        assert!(chunk.done || !chunk.bytes.is_empty());
        let done = chunk.done;
        bytes.extend(chunk.into_lines());
        if done {
            return bytes;
        }
    }
}

pub fn identity(b: &Boundary, bytes: &[u8]) -> Identity {
    Identity {
        world: b.world.clone(),
        epoch: b.epoch,
        request: b.request,
        // With room for a few more jobs before the next batch.
        batch: b.seq * 10 + 7,
        seq: b.seq,
        tick: b.tick,
        digest: hash(bytes),
    }
}

pub fn seal(s: &mut Sim, b: &Boundary, bytes: &[u8]) -> Identity {
    let id = identity(b, bytes);
    s.bind(id.epoch, id.request, id.batch).unwrap();
    s.seal(&id).unwrap();
    id
}

pub struct Disk {
    pub records: Records,
    pub rev: BTreeMap<Key, [u64; 2]>,
    pub head: Option<Head>,
    // Of whoever writes to it.
    pub epoch: u64,
}
impl Default for Disk {
    fn default() -> Self {
        Self {
            records: Records::new(),
            rev: BTreeMap::new(),
            head: None,
            epoch: 1,
        }
    }
}

impl Disk {
    pub fn apply(&mut self, b: &Boundary, bytes: &[u8], want: &Records) -> Vec<Key> {
        assert_eq!(b.prev, self.head);
        assert_eq!(b.seq, self.head.as_ref().map_or(0, |h| h.seq + 1));
        let text = std::str::from_utf8(bytes).unwrap();
        assert!(text.ends_with('\n'));
        let mut keys = vec![];
        for line in text.lines() {
            let (name, [epoch, change], value): (String, [String; 2], Option<Value>) =
                serde_json::from_str(line).unwrap();
            let key: Key = name.parse().unwrap();
            assert!(keys.last().is_none_or(|k: &Key| k.to_string() < name));
            keys.push(key);
            let rev = [epoch.parse().unwrap(), change.parse().unwrap()];
            assert_eq!(rev[0], b.epoch);
            assert!(rev[1] <= b.change);
            assert!(self.rev.insert(key, rev).is_none_or(|r| r < rev));
            let prefix = format!("[\"{key}\",[\"{}\",\"{}\"],", rev[0], rev[1]);
            let raw = line
                .strip_prefix(&prefix)
                .unwrap()
                .strip_suffix(']')
                .unwrap();
            if let Some(value) = value {
                assert!(value.is_object());
                self.records.insert(key, raw.to_owned());
            } else {
                assert_eq!(raw, "null");
                assert!(b.prev.is_some());
                self.records.remove(&key);
            }
        }
        assert_eq!(keys.len(), b.count);
        assert_eq!(keys.last(), Some(&Key::World));
        assert_eq!(
            json_of(&self.records[&Key::World])["tick"],
            b.tick.to_string()
        );
        assert_eq!(&self.records, want);
        self.head = Some(Head {
            seq: b.seq,
            digest: hash(bytes),
        });
        keys
    }

    pub fn publish(&mut self, s: &mut Sim, b: &Boundary, want: &Records) -> Vec<Key> {
        let bytes = read(s, 37);
        let id = seal(s, b, &bytes);
        let keys = self.apply(b, &bytes, want);
        assert_eq!(s.ack(&id), Ack::Applied);
        keys
    }
}
