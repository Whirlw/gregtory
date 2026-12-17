use super::{freeze::Session, Block, Id, Page};
use std::{
    cmp::Ordering, collections::BTreeMap as Map, collections::BTreeSet as Set, fmt, str::FromStr,
    sync::OnceLock,
};

// The name of one record: the unit that is marked changed, frozen, written and deleted.
// Its text is what storage sees. Keys are ordered like their texts, byte by byte, so any
// sorted collection of them is already in the order digests and pages want.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Key {
    World,
    Player,
    Terrain(Block),
    Machine(Id),
    Pipes(Page),
    Network(Id),
}
impl fmt::Display for Key {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Key::World => f.write_str("world"),
            Key::Player => f.write_str("player"),
            Key::Terrain(b) => write!(f, "terrain/{}/{}", b.x, b.y),
            Key::Machine(id) => write!(f, "machine/{}", id.0),
            Key::Pipes(p) => write!(f, "pipes/{}/{}/{}/{}", p.block.x, p.block.y, p.z, p.n),
            Key::Network(id) => write!(f, "network/{}", id.0),
        }
    }
}
impl FromStr for Key {
    type Err = &'static str;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        fn num<T: FromStr>(s: Option<&str>) -> Result<T, &'static str> {
            s.and_then(|s| s.parse().ok()).ok_or("key")
        }
        let mut it = s.split('/');
        let kind = it.next();
        let key = match kind {
            Some("world") => Key::World,
            Some("player") => Key::Player,
            Some("machine") => Key::Machine(Id(num(it.next())?)),
            Some("network") => Key::Network(Id(num(it.next())?)),
            Some("terrain") => Key::Terrain(Block {
                x: num(it.next())?,
                y: num(it.next())?,
            }),
            Some("pipes") => Key::Pipes(Page {
                block: Block {
                    x: num(it.next())?,
                    y: num(it.next())?,
                },
                z: num(it.next())?,
                n: num(it.next())?,
            }),
            _ => return Err("key"),
        };
        // One spelling per key, or two texts could name the same record.
        if key.to_string() != s {
            return Err("key");
        }
        Ok(key)
    }
}
impl Key {
    // The numbers in the key, each as whether it is below zero and how far it is from it.
    fn parts(&self) -> (u8, [(bool, u64); 4]) {
        let id = |n: Id| (false, n.0);
        let int = |n: i32| (n < 0, n.unsigned_abs() as u64);
        let no = (false, 0);
        match *self {
            Key::Machine(n) => (0, [id(n), no, no, no]),
            Key::Network(n) => (1, [id(n), no, no, no]),
            Key::Pipes(p) => {
                let Block { x, y } = p.block;
                let [z, n] = [p.z as u64, p.n as u64].map(|n| (false, n));
                (2, [int(x), int(y), z, n])
            }
            Key::Player => (3, [no; 4]),
            Key::Terrain(b) => (4, [int(b.x), int(b.y), no, no]),
            Key::World => (5, [no; 4]),
        }
    }
}
// How two numbers sort when written out. Each ends where the key ends or at a slash,
// which sorts before every digit, so a number comes before the longer ones it begins. A
// minus sign sorts before every digit too.
fn spelled(a: (bool, u64), b: (bool, u64)) -> Ordering {
    if a.0 != b.0 {
        return b.0.cmp(&a.0);
    }
    let [m, n] = [a.1, b.1].map(|n| n.checked_ilog10().unwrap_or(0));
    if m == n {
        return a.1.cmp(&b.1);
    }
    // Both as long as the longer one.
    let level = |v: u64, digits: u32| v as u128 * 10u128.pow(m.max(n) - digits);
    level(a.1, m).cmp(&level(b.1, n)).then(m.cmp(&n))
}
impl Ord for Key {
    fn cmp(&self, o: &Self) -> Ordering {
        let ((a, m), (b, n)) = (self.parts(), o.parts());
        let mut numbers = m.into_iter().zip(n).map(|(a, b)| spelled(a, b));
        a.cmp(&b)
            .then_with(|| numbers.find(|o| o.is_ne()).unwrap_or(Ordering::Equal))
    }
}
impl PartialOrd for Key {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

// Which records changed since they were last collected. `State::touch` is the only writer.
#[derive(Default)]
pub struct Log {
    pub(super) changes: Map<Key, u64>,
    // The key marked last, while nothing has been taken out of `changes` since. A round
    // marks the same record many times over: after the first only the count goes up, and
    // `behind` says that the number kept with the key is not its latest yet.
    pub(super) last: Option<Key>,
    behind: bool,
    pub(super) change: u64,
    pub(super) since: Option<u64>,
    pub(super) session: Session,
    // Only materialized for callers of the original inspection API.
    keys: OnceLock<Set<Key>>,
    // What every touched record said before, kept only while a test asks for it.
    pub(super) watch: bool,
    pub(super) was: Map<Key, Option<String>>,
}
impl Log {
    // Returns whether this is the first time since the last collection.
    pub(super) fn add(&mut self, key: Key, tick: u64) -> bool {
        self.change = self.change.checked_add(1).expect("change overflow");
        if self.last == Some(key) {
            self.behind = true;
            return false;
        }
        self.settle(self.change - 1);
        self.last = Some(key);
        self.since.get_or_insert(tick);
        let first = self.changes.insert(key, self.change).is_none();
        if first {
            if let Some(keys) = self.keys.get_mut() {
                keys.insert(key);
            }
        }
        first
    }
    // Give the key marked last the number of the last time it was marked, which is
    // `change` as long as nothing else has been marked since.
    pub(super) fn settle(&mut self, change: u64) {
        if std::mem::take(&mut self.behind) {
            self.changes.extend(self.last.map(|key| (key, change)))
        }
    }
    pub fn dirty(&self) -> &Set<Key> {
        self.keys
            .get_or_init(|| self.changes.keys().copied().collect())
    }
    pub(super) fn drain(&mut self) -> Map<Key, u64> {
        self.keys.take();
        self.was.clear();
        self.since = None;
        self.settle(self.change);
        self.last = None;
        std::mem::take(&mut self.changes)
    }
    pub(super) fn take(&mut self) -> Set<Key> {
        // Inspection must never discard a pending commit.
        if self.session.epoch != 0 {
            return self.dirty().clone();
        }
        let keys = self.keys.take();
        let changes = self.drain();
        keys.unwrap_or_else(|| changes.into_keys().collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_sort_like_their_texts_and_parse_one_way() {
        let numbers = [
            0,
            1,
            2,
            9,
            10,
            11,
            19,
            20,
            99,
            100,
            101,
            1000,
            i32::MAX as i64,
        ];
        let signed: Vec<i32> = numbers
            .iter()
            .flat_map(|&n| [n as i32, -n as i32])
            .chain([i32::MIN])
            .collect();
        let mut keys = vec![Key::World, Key::Player];
        for id in numbers
            .iter()
            .map(|&n| n as u64)
            .chain([u64::MAX, u64::MAX - 1])
        {
            keys.extend([Key::Machine(Id(id)), Key::Network(Id(id))]);
        }
        for &x in &signed {
            for &y in &signed {
                let block = Block { x, y };
                keys.push(Key::Terrain(block));
                for (z, n) in [(0, 0), (1, 15), (10, 2), (u32::MAX, 1)] {
                    keys.push(Key::Pipes(Page { block, z, n }));
                }
            }
        }
        let mut texts: Vec<_> = keys.iter().map(Key::to_string).collect();
        for (k, t) in keys.iter().zip(&texts) {
            assert_eq!(t.parse(), Ok(*k));
        }
        keys.sort();
        texts.sort();
        texts.dedup();
        keys.dedup();
        assert_eq!(keys.iter().map(Key::to_string).collect::<Vec<_>>(), texts);
        for bad in [
            "",
            "worlds",
            "world/",
            "machine",
            "machine/",
            "machine/01",
            "machine/+1",
            "machine/-1",
            "machine/1/2",
            "machine/18446744073709551616",
            "terrain/-0/1",
            "terrain/1",
            "pipes/0/0/0",
            "pipes/0/0/-1/0",
            "pipes/0/0/0/256",
            "Machine/1",
        ] {
            assert_eq!(bad.parse::<Key>(), Err("key"), "{bad}");
        }
    }
}
