use super::{
    rand::{direction, Dice, Field, Stream},
    template::{outside, Template, NEAR, SIDE},
    Feature, Land, CLAYPIT, CLIFF, COAL, COPPER, DIRT, FIR, GRASS, GRAVEL, HILL, IRON, NATURALS,
    ROCK, RUBBER, SAND, STONE, SULFUR, TIN, TREE, WATER,
};
use crate::open::Pos;

// Lengths are in cells unless a name or a comment says otherwise; `<< 8` marks 1/256 cell.

// How far outside the cells asked for the ground matters. A spot that reaches in starts at most
// 2 cells before them, and one it competes with at most 3 before that. On the far side one
// starts in the last cell, and the other 3 cells on and is 3 wide.
const MARGIN: i64 = 5;
// Between the corners of the lattices that mountains and dunes are scattered on, and how far
// from its corner anything of a mountain, veins included, or of a dune can lie. The corner is
// not the centre: the centre is anywhere in its own square.
const RANGE: i64 = 80;
const RANGE_REACH: i64 = 88;
const DUNE: i64 = 48;
const DUNE_REACH: i64 = 40;
// What `Dome::at` gives no further out than this counts as nothing at all, so that a dome
// left out for being far away makes no difference.
const FAR: i64 = -2600;
// The highest mountain, in layers.
const TOP: i64 = 7;

// The ore veins of the start map, by number of outcrops.
const ORES: [(u8, i64); 6] = [
    (COPPER, 6),
    (TIN, 4),
    (IRON, 7),
    (COAL, 5),
    (SULFUR, 3),
    (ROCK, 3),
];

// Ways to turn the lattices of the fields, so that they do not line up with each other.
const TURNS: [[i64; 3]; 3] = [[3, 4, 5], [12, 5, 13], [8, 15, 17]];

// Floors, water and what stands on them by itself; mountains and dunes; veins. Every use of
// one splits off a stream of its own by number, and a number is never used twice.
pub struct Streams {
    ground: Stream,
    rock: Stream,
    ore: Stream,
}
impl Streams {
    pub fn new(root: Stream) -> Self {
        Self {
            ground: root.split(1),
            rock: root.split(2),
            ore: root.split(3),
        }
    }
}

// A dome with an elliptic, possibly skewed outline.
#[derive(Clone, Copy)]
struct Dome {
    // << 8
    at: [i64; 2],
    // Cells to radii, over 2^16.
    map: [i64; 4],
    top: i64,
    // It is below FAR beyond this many cells, even where the ground is warped most.
    reach: i64,
}
impl Dome {
    // Radii in 1/16 cell.
    fn new(at: [i64; 2], [rx, ry]: [i64; 2], [c, s]: [i64; 2], top: i64) -> Self {
        Self {
            at,
            map: [c * 256 / rx, s * 256 / rx, -s * 256 / ry, c * 256 / ry],
            top,
            reach: rx.max(ry) * 21 / 256 + 8,
        }
    }
    // One of the start map's, in its own terms: centre, radii, slant in percent.
    fn drawn([x, y, rx, ry, slant, top]: [i64; 6]) -> Self {
        Self {
            at: [x + NEAR, y + NEAR].map(|v| v << 8),
            map: [65536 / rx, 0, -slant * 65536 / (100 * ry), 65536 / ry],
            top,
            reach: (rx.max(ry) + rx * slant.abs() / 100) * 21 / 16 + 8,
        }
    }
    // 2^12 at the centre, 0 on the outline, and on down outside it.
    #[inline]
    fn at(&self, x: i64, y: i64) -> i64 {
        let [dx, dy] = [x - self.at[0], y - self.at[1]];
        let a = (self.map[0] * dx + self.map[1] * dy) >> 12;
        let b = (self.map[2] * dx + self.map[3] * dy) >> 12;
        4096 - ((a * a + b * b) >> 12)
    }
    fn near(&self, [x0, y0]: [i64; 2], [x1, y1]: [i64; 2]) -> bool {
        let [x, y] = self.at.map(|v| v >> 8);
        let r = self.reach;
        x + r >= x0 && x - r < x1 && y + r >= y0 && y - r < y1
    }
}

// One cell before spots are put on it.
#[derive(Clone, Copy)]
pub(super) struct Cell {
    floor: u8,
    // Layers of rock, and its kind.
    pub top: u8,
    pub rock: u8,
    // To the edge of the water, << 8; not positive in it.
    bank: i64,
    // The highest of the mountains here, as `Dome::at`.
    peak: i64,
    woods: i64,
    // Part of the template, where nothing is added.
    drawn: bool,
}
impl Cell {
    fn drawn((floor, top, rock): (u8, u8, u8)) -> Self {
        Self {
            floor,
            top,
            rock,
            bank: 0,
            peak: -4096,
            woods: 0,
            drawn: true,
        }
    }
}
// A spot that wants to be. The lower the rank, the sooner it gets its place.
struct Claim {
    rank: (u8, u64),
    x: i64,
    y: i64,
    kind: u8,
}
impl Claim {
    // Two spots leave a cell free between them, except for trees, which may touch.
    fn clash(&self, o: &Self) -> bool {
        let wood = |k: u8| matches!(k, TREE | FIR | RUBBER);
        let gap = !(wood(self.kind) && wood(o.kind)) as i64;
        let apart =
            |a: i64, n: u32, b: i64, m: u32| a + n as i64 + gap > b && b + m as i64 + gap > a;
        let ([w, h, _], [v, g, _]) = (
            NATURALS[self.kind as usize].size,
            NATURALS[o.kind as usize].size,
        );
        apart(self.x, w, o.x, v) && apart(self.y, h, o.y, g)
    }
    fn order(&self) -> ((u8, u64), i64, i64, u8) {
        (self.rank, self.y, self.x, self.kind)
    }
}

// The corners of a lattice from which something within `reach` may touch from..to.
fn corners(from: i64, to: i64, pitch: i64, reach: i64) -> std::ops::RangeInclusive<i64> {
    (from - reach - pitch + 1).div_euclid(pitch)..=(to + reach - 1).div_euclid(pitch)
}

// The middle of the start map's river, in the cells of that map, and how it goes on at both
// ends. It only has to be right near the edges: inside, the template is taken as it is.
const RIVER: [[i64; 2]; 15] = [
    [4, -100],
    [10, -62],
    [2, -34],
    [6, -12],
    [5, 0],
    [6, 24],
    [9, 37],
    [15, 45],
    [28, 50],
    [48, 54],
    [63, 59],
    [75, 64],
    [92, 66],
    [108, 78],
    [130, 84],
];
// Signed distance to it, << 8, positive to the east and north.
fn river(x: i64, y: i64) -> i64 {
    let at = [x - NEAR, y - NEAR].map(|v| v << 8);
    let mut best = (i64::MAX, 1);
    for line in RIVER.windows(2) {
        // The middle of the water is the middle of a cell.
        let [a, b] = [line[0], line[1]].map(|p| p.map(|v| (v << 8) + 128));
        let (d, p) = (
            [b[0] - a[0], b[1] - a[1]],
            [at[0] + 128 - a[0], at[1] + 128 - a[1]],
        );
        let len = d[0] * d[0] + d[1] * d[1];
        let t = (p[0] * d[0] + p[1] * d[1]).clamp(0, len);
        let off = [p[0] - d[0] * t / len, p[1] - d[1] * t / len];
        let far = off[0] * off[0] + off[1] * off[1];
        if far < best.0 {
            best = (far, if d[0] * p[1] - d[1] * p[0] < 0 { 1 } else { -1 });
        }
    }
    best.0.isqrt() * best.1
}

// The mountains and dunes of the start map, and what its mountains go on as beyond the edges
// that cut through them. Again only the ground outside is drawn from these.
const PEAKS: [[i64; 6]; 12] = [
    [36, 1, 8, 4, 18, 6],
    [46, 3, 9, 5, 24, 7],
    [56, 5, 7, 5, -32, 6],
    [61, 10, 4, 7, 30, 5],
    [61, 29, 5, 8, -48, 6],
    [59, 36, 5, 6, 32, 4],
    [40, -4, 11, 5, 10, 6],
    [50, -8, 8, 5, -15, 5],
    [57, -2, 4, 3, 0, 2],
    [67, 8, 8, 6, 20, 5],
    [68, 28, 7, 8, 25, 6],
    [66, 34, 6, 5, -20, 4],
];
const DUNES: [[i64; 6]; 7] = [
    [13, 3, 5, 4, -28, 2],
    [20, 2, 6, 3, 19, 2],
    [26, 5, 5, 3, 28, 2],
    [59, 20, 4, 3, -40, 2],
    [60, 48, 5, 5, 35, 2],
    [55, 46, 4, 3, -25, 2],
    [3, 60, 5, 5, 22, 2],
];

// A chain of peaks.
struct Range {
    peaks: Vec<Dome>,
    along: i64,
}
fn range(streams: &Streams, upland: &mut Field, i: i64, j: i64) -> Option<Range> {
    let mut dice = streams.rock.split(1).at(i, j);
    let [x, y] = [i, j].map(|v| v * RANGE + dice.below(RANGE as u32));
    // Mountains come in groups, with plains between them.
    let chance = 760 + upland.at(x, y) / 14;
    if !dice.permille(chance.clamp(60, 960)) {
        return None;
    }
    let count = 2 + dice.below(3) + dice.below(3);
    let along = dice.below(32);
    let bend = dice.within(-2, 2);
    // Radii over 16, so that some ranges are mere crags and others massifs.
    let scale = dice.within(11, 22);
    let mut peaks = vec![];
    let mut peak = |dice: &mut Dice, at: [i64; 2], k: i64, height: i64| {
        let radii = [dice.within(88, 168), dice.within(72, 128)].map(|r| r * scale >> 4);
        peaks.push(Dome::new(at, radii, direction(k), height));
        // A lower shoulder to one side of it.
        if dice.below(2) == 0 {
            // Most of the way to the edge: 7/8 of the radius.
            let ([c, s], out) = (direction(k + 8 + 16 * dice.below(2)), radii[1] * 14);
            let at = [at[0] + (c * out >> 12), at[1] + (s * out >> 12)];
            let radii = radii.map(|r| r * dice.within(10, 15) >> 4);
            peaks.push(Dome::new(
                at,
                radii,
                direction(k + dice.within(-5, 5)),
                height - 2,
            ));
        }
    };
    let height = dice.within(TOP - 2, TOP) - (scale < 14) as i64;
    peak(&mut dice, [x << 8, y << 8], along, height);
    // It grows from its middle towards both ends in turn, at most three peaks one way and two
    // the other.
    let mut ends = [([x << 8, y << 8], along), ([x << 8, y << 8], along + 16)];
    for n in 1..count {
        let (at, k) = &mut ends[(n % 2) as usize];
        *k += bend;
        let ([c, s], step) = (direction(*k), dice.within(8, 11) * scale << 4);
        let aside = dice.within(-600, 600);
        at[0] += (c * step - s * aside) >> 12;
        at[1] += (s * step + c * aside) >> 12;
        let height = dice.within(3, TOP - 1);
        peak(&mut dice, *at, *k, height);
    }
    Some(Range { peaks, along })
}
fn dunes(streams: &Streams, dry: &mut Field, i: i64, j: i64) -> Vec<Dome> {
    let mut dice = streams.rock.split(2).at(i, j);
    let [x, y] = [i, j].map(|v| v * DUNE + dice.below(DUNE as u32));
    if !dice.permille((700 + dry.at(x, y) / 12).clamp(60, 950)) {
        return vec![];
    }
    let along = dice.below(32);
    let mut at = [x << 8, y << 8];
    let mut list = vec![];
    for _ in 0..dice.within(1, 4) {
        let radii = [dice.within(56, 120), dice.within(48, 88)];
        list.push(Dome::new(at, radii, direction(along), 2));
        let ([c, s], step) = (
            direction(along + dice.within(-4, 4)),
            dice.within(5, 7) << 8,
        );
        at[0] += (c * step) >> 12;
        at[1] += (s * step) >> 12;
    }
    list
}
// How many outcrops a vein has on top of the usual: one more each time the way from the
// start doubles.
fn bonus(x: i64, y: i64) -> i64 {
    let far = x.abs().max(y.abs());
    (far / 128 + 1).ilog2().min(6) as i64
}
// The outcrops of the veins in one mountain. They zigzag along its flank or straight out of
// it, so some lie inside the rock and some in the open.
fn veins(streams: &Streams, range: &Range, i: i64, j: i64, claims: &mut Vec<Claim>) {
    let mut dice = streams.ore.split(1).at(i, j);
    let count = range.peaks.len() as i64;
    for _ in 0..1 + (count + dice.below(3)) / 3 {
        let mut pick = dice.below(ORES.iter().map(|o| o.1).sum::<i64>() as u32);
        let kind = ORES.iter().find(|o| {
            pick -= o.1;
            pick < 0
        });
        let peak = &range.peaks[dice.below(count as u32) as usize];
        // Out from the middle of a peak to about its edge, on either side.
        let side = range.along + 8 + 16 * dice.below(2);
        let ([c, s], out) = (direction(side), dice.within(4, 10) << 8);
        let [x, y] = [peak.at[0] + (c * out >> 12), peak.at[1] + (s * out >> 12)];
        let along = side + if dice.below(2) == 0 { 8 } else { 0 } + dice.within(-3, 3);
        let [c, s] = direction(along);
        let members = dice.within(4, 7) + bonus(x >> 8, y >> 8);
        for n in 0..members {
            let forth = (2 * n - members + 1) * 320 + dice.within(-96, 96);
            let aside = (2 * (n % 2) - 1) * 420 + dice.within(-160, 160);
            claims.push(Claim {
                rank: (0, dice.next()),
                x: (x + ((c * forth - s * aside) >> 12)) >> 8,
                y: (y + ((s * forth + c * aside) >> 12)) >> 8,
                kind: kind.unwrap().0,
            });
        }
    }
}

// The cells of a window from `low` up to `high`, with the order of asking left open. None
// outside it.
pub(super) trait Cells {
    fn get(&mut self, x: i64, y: i64) -> Option<Cell>;
    // The floor once spots and neighbours have had their say. A lone cell of one floor reads
    // as a broken texture where the corners are cut, so it joins what lies around it. Only
    // cells that have all four neighbours in the window can be asked about.
    fn floor(&mut self, x: i64, y: i64) -> u8 {
        let c = self.get(x, y).unwrap();
        if c.drawn || c.top != 0 || c.floor == WATER {
            return c.floor;
        }
        let mut round = [WATER; 4];
        for (to, [a, b]) in round.iter_mut().zip([[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            *to = self.get(x + a, y + b).unwrap().floor;
            if *to == c.floor {
                return c.floor;
            }
        }
        let count = |f: u8| round.iter().filter(|&&o| o == f).count();
        let others = round.iter().copied().filter(|&f| f != WATER);
        others.max_by_key(|&f| (count(f), f)).unwrap_or(c.floor)
    }
}
// Every cell of the window, worked out in one go.
struct All {
    cells: Vec<Cell>,
    low: [i64; 2],
    size: [i64; 2],
}
impl Cells for All {
    fn get(&mut self, x: i64, y: i64) -> Option<Cell> {
        let [x, y] = [x - self.low[0], y - self.low[1]];
        let [w, h] = self.size;
        ((0..w).contains(&x) && (0..h).contains(&y)).then(|| self.cells[(x + w * y) as usize])
    }
}

// Everything within from..from+size. The caller has made sure all of it has coordinates.
pub fn land(streams: &Streams, template: &Template, from: [i64; 2], size: [i64; 2]) -> Land {
    let low = from.map(|v| v - MARGIN);
    let high = [0, 1].map(|k| from[k] + size[k] + MARGIN);
    let mut claims = vec![];
    let mut shape = Shape::new(streams, template, low, high, &mut claims);
    let mut cells = All {
        cells: shape.all(low, high),
        low,
        size: size.map(|v| v + 2 * MARGIN),
    };
    let spots = spots(streams, template, &mut cells, [low, high], claims);
    let mut land = Land::new(from, size);
    for y in from[1]..from[1] + size[1] {
        for x in from[0]..from[0] + size[0] {
            let c = cells.get(x, y).unwrap();
            land.lay(cells.floor(x, y), c.top, c.rock);
        }
    }
    spots.into_iter().for_each(|s| land.stand(s));
    land
}
// The same land for whoever asks about few of its cells: each is worked out when it is
// asked for, and what stands on them at once, which takes a small part of them.
pub struct Sparse<'a> {
    shape: Shape<'a>,
    low: [i64; 2],
    size: [i64; 2],
    // The flow has a cell more on every side.
    flow: Vec<i64>,
    cells: Vec<Option<Cell>>,
    // The mountains and dunes near each square of NEARBY cells.
    domes: Vec<Option<[Vec<Dome>; 2]>>,
}
const NEARBY: i64 = 16;
const DRY: i64 = i64::MIN;
impl<'a> Sparse<'a> {
    // With everything that stands in from..from+size, and perhaps some beside it, in order.
    pub fn new(
        streams: &Streams,
        template: &'a Template,
        from: [i64; 2],
        size: [i64; 2],
    ) -> (Self, Vec<Feature>) {
        let low = from.map(|v| v - MARGIN);
        let high = [0, 1].map(|k| from[k] + size[k] + MARGIN);
        let size = size.map(|v| v + 2 * MARGIN);
        let mut claims = vec![];
        let squares = size.map(|v| (v + NEARBY - 1) / NEARBY);
        let mut all = Self {
            shape: Shape::new(streams, template, low, high, &mut claims),
            low,
            size,
            flow: vec![DRY; ((size[0] + 2) * (size[1] + 2)) as usize],
            cells: vec![None; (size[0] * size[1]) as usize],
            domes: vec![None; (squares[0] * squares[1]) as usize],
        };
        let spots = spots(streams, template, &mut all, [low, high], claims);
        (all, spots)
    }
    fn flow(&mut self, x: i64, y: i64) -> i64 {
        let i = (x - self.low[0] + 1) + (self.size[0] + 2) * (y - self.low[1] + 1);
        let flow = &mut self.flow[i as usize];
        if *flow == DRY {
            *flow = self.shape.flow(x, y)
        }
        *flow
    }
}
impl Cells for Sparse<'_> {
    fn get(&mut self, x: i64, y: i64) -> Option<Cell> {
        let [u, v] = [x - self.low[0], y - self.low[1]];
        let [w, h] = self.size;
        if !(0..w).contains(&u) || !(0..h).contains(&v) {
            return None;
        }
        let i = (u + w * v) as usize;
        if self.cells[i].is_none() {
            let round = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
            // The template is taken as it is.
            let flow = match outside(x, y) {
                0 => [0; 5],
                _ => round.map(|[a, b]| self.flow(x + a, y + b)),
            };
            let [p, q] = [u / NEARBY, v / NEARBY];
            let square = (p + (w + NEARBY - 1) / NEARBY * q) as usize;
            let shape = &mut self.shape;
            let domes = self.domes[square].get_or_insert_with(|| {
                let from = [self.low[0] + p * NEARBY, self.low[1] + q * NEARBY];
                shape.near(from, from.map(|v| v + NEARBY))
            });
            self.cells[i] = Some(shape.cell(x, y, flow, domes))
        }
        self.cells[i]
    }
}

// What stands in the window besides rock, in order. Only what reaches MARGIN cells or more
// into it is certain to be there and to stand alone.
fn spots(
    streams: &Streams,
    template: &Template,
    cells: &mut impl Cells,
    [low, high]: [[i64; 2]; 2],
    mut claims: Vec<Claim>,
) -> Vec<Feature> {
    scatter(streams, cells, low, high, &mut claims);
    claims.retain(|c| fits(c, cells, low, high));
    claims.sort_unstable_by_key(|c| (c.y, c.x, c.rank, c.kind));
    // A spot stands where nothing that wants the place comes before it, whether or not that
    // one gets to stand itself. So the answer depends on the next spots alone and never on
    // those further off.
    let beaten = |n: usize| {
        let c = &claims[n];
        let near = |o: &&Claim| (o.y - c.y).abs() <= 4;
        let before = claims[..n].iter().rev().take_while(near);
        let after = claims[n + 1..].iter().take_while(near);
        let mut rivals = before.chain(after);
        rivals.any(|o| o.order() < c.order() && o.clash(c))
    };
    let mut spots: Vec<Feature> = (0..claims.len())
        .filter(|&n| !beaten(n))
        .map(|n| Feature {
            origin: Pos::new(claims[n].x as i32, claims[n].y as i32, 0),
            kind: claims[n].kind,
        })
        .collect();
    spots.extend_from_slice(&template.spots);
    spots.sort_unstable();
    spots
}
fn fits(c: &Claim, cells: &mut impl Cells, low: [i64; 2], high: [i64; 2]) -> bool {
    let [sx, sy, _] = NATURALS[c.kind as usize].size.map(|v| v as i64);
    if c.x < low[0] || c.y < low[1] || c.x + sx > high[0] || c.y + sy > high[1] {
        return false;
    }
    // At the end of the coordinates only whole spots.
    if [c.x, c.y, c.x + sx - 1, c.y + sy - 1]
        .iter()
        .any(|&v| i32::try_from(v).is_err())
    {
        return false;
    }
    (c.y..c.y + sy).all(|y| {
        (c.x..c.x + sx).all(|x| {
            let cell = cells.get(x, y).unwrap();
            let open = cell.top == 0 && !cell.drawn && cell.floor != WATER;
            match c.kind {
                GRAVEL | CLAYPIT => open && cell.floor == SAND && cell.bank < 5 << 8,
                TREE | FIR | RUBBER => open && matches!(cell.floor, GRASS | DIRT),
                ROCK if c.rank.0 > 0 => open && cell.peak > -2400,
                _ => !cell.drawn && cell.floor != WATER,
            }
        })
    })
}

// What floors and rock are made of: the fields, and the mountains and dunes near a window.
struct Shape<'a> {
    template: &'a Template,
    broad: Field,
    meander: Field,
    ripple: Field,
    width: Field,
    grain: Field,
    wash: Field,
    wood: Field,
    grove: Field,
    arid: Field,
    east: Field,
    south: Field,
    crag: Field,
    // Mountains, then dunes.
    domes: [Vec<Dome>; 2],
}
impl<'a> Shape<'a> {
    // Claims get the veins that come with the mountains.
    fn new(
        streams: &Streams,
        template: &'a Template,
        low: [i64; 2],
        high: [i64; 2],
        claims: &mut Vec<Claim>,
    ) -> Self {
        let ground =
            |n: u64, turn: usize, pitch| Field::new(streams.ground.split(n), TURNS[turn], pitch);
        let rock =
            |n: u64, turn: usize, pitch| Field::new(streams.rock.split(n), TURNS[turn], pitch);
        let mut upland = rock(3, 1, 260);
        let mut dry = rock(4, 2, 170);
        let mut peaks: Vec<Dome> = PEAKS.map(Dome::drawn).into();
        let mut mounds: Vec<Dome> = DUNES.map(Dome::drawn).into();
        // Nothing else may come near enough to be cut off by the edge of the template.
        let clear = |d: &[Dome]| {
            let edge = [[NEAR - 4; 2], [NEAR + SIDE + 4; 2]];
            d.iter().all(|d| !d.near(edge[0], edge[1]))
        };
        for j in corners(low[1], high[1], RANGE, RANGE_REACH) {
            for i in corners(low[0], high[0], RANGE, RANGE_REACH) {
                let Some(r) = range(streams, &mut upland, i, j) else {
                    continue;
                };
                if clear(&r.peaks) {
                    veins(streams, &r, i, j, claims);
                    peaks.extend(r.peaks)
                }
            }
        }
        for j in corners(low[1], high[1], DUNE, DUNE_REACH) {
            for i in corners(low[0], high[0], DUNE, DUNE_REACH) {
                let d = dunes(streams, &mut dry, i, j);
                if clear(&d) {
                    mounds.extend(d)
                }
            }
        }
        peaks.retain(|d| d.near(low, high));
        mounds.retain(|d| d.near(low, high));
        Self {
            template,
            broad: ground(1, 0, 130),
            meander: ground(2, 1, 34),
            ripple: ground(3, 0, 11),
            width: ground(4, 2, 70),
            grain: ground(5, 2, 3),
            wash: ground(6, 2, 13),
            wood: ground(7, 1, 64),
            grove: ground(8, 0, 20),
            arid: ground(9, 1, 110),
            east: rock(5, 0, 9),
            south: rock(6, 1, 9),
            crag: rock(7, 2, 3),
            domes: [peaks, mounds],
        }
    }
    // Those that matter in from..to.
    fn near(&self, from: [i64; 2], to: [i64; 2]) -> [Vec<Dome>; 2] {
        let near = |d: &&Dome| d.near(from, to);
        [0, 1].map(|k| self.domes[k].iter().filter(near).copied().collect())
    }
    fn all(&mut self, low: [i64; 2], high: [i64; 2]) -> Vec<Cell> {
        let [w, h] = [high[0] - low[0], high[1] - low[1]];
        let mut flow = Vec::with_capacity(((w + 2) * (h + 2)) as usize);
        for y in low[1] - 1..=high[1] {
            for x in low[0] - 1..=high[0] {
                flow.push(self.flow(x, y));
            }
        }
        let mut cells = Vec::with_capacity((w * h) as usize);
        for y in low[1]..high[1] {
            let domes = self.near([low[0], y], [high[0], y + 1]);
            for x in low[0]..high[0] {
                let at = ((x - low[0] + 1) + (w + 2) * (y - low[1] + 1)) as usize;
                let row = w as usize + 2;
                let flow = [at, at + 1, at - 1, at + row, at - row].map(|i| flow[i]);
                cells.push(self.cell(x, y, flow, &domes));
            }
        }
        cells
    }
    // The river runs where a field changes sign, so it never ends. Near the template the
    // field gives way to one that changes sign along the template's own river.
    #[inline]
    fn flow(&mut self, x: i64, y: i64) -> i64 {
        let out = outside(x, y);
        let mix = blend(out);
        let [bend, fray] = [self.meander.at(x, y), self.ripple.at(x, y)];
        let mut v = 0;
        if mix < 256 {
            v = (self.broad.at(x, y) + bend / 3 + fray / 24) * (256 - mix)
        }
        if mix > 0 {
            // It starts to wind as it leaves the template.
            let off = (out.min(40 << 8) * bend / 1200 + out.min(6 << 8) * fray / 400) >> 8;
            v += ((river(x, y) + off) * 110 >> 8).clamp(-9000, 9000) * mix
        }
        v >> 8
    }
    // One cell from the flow in it and to the east, west, south and north of it, and the
    // domes that are near.
    #[inline]
    fn cell(
        &mut self,
        x: i64,
        y: i64,
        [flow, e, w, s, n]: [i64; 5],
        [tall, flat]: &[Vec<Dome>; 2],
    ) -> Cell {
        let out = outside(x, y);
        if out == 0 {
            return Cell::drawn(self.template.at(x, y));
        }
        let grain = self.grain.at(x, y);
        // Distance to the water: the value over its slope. Where the field is level the
        // water spreads into a lake.
        let [gx, gy] = [e - w, s - n];
        let slope = (gx * gx + gy * gy).isqrt().max(90);
        let mix = blend(out);
        let own = (760 + self.width.at(x, y) / 16).clamp(430, 1900);
        let drawn = if y < 0 { 420 } else { 540 };
        let half = (own * (256 - mix) + drawn * mix) >> 8;
        let bank = flow.abs() * 512 / slope - half + grain / 100;

        // Outlines are drawn on warped ground, though not right at the template, where they
        // have to meet its own.
        let warp = out.min(10 << 8);
        let u = (x << 8) + (self.east.at(x, y) * warp >> 8) / 200;
        let v = (y << 8) + (self.south.at(x, y) * warp >> 8) / 200;
        let (mut peak, mut crest, mut mound) = (-4096, 0, -4096);
        for d in tall {
            let e = d.at(u, v);
            if e <= FAR {
                continue;
            }
            // Domes that meet grow together. The result depends on their order, which
            // is that of the lattice.
            let close = (1800 - (peak - e).abs()).max(0);
            peak = peak.max(e) + close * close / 7200;
            crest = crest.max(e * d.top);
        }
        for d in flat {
            mound = mound.max(d.at(u, v));
        }
        let wash = self.wash.at(x, y);
        let rough = wash.clamp(-9000, 9000) + grain / 2;
        let woods = (self.wood.at(x, y) + self.grove.at(x, y)) / 2;
        let (mut top, mut rock) = (0, CLIFF);
        // Rock keeps off the water and steps down towards it.
        let room = (bank - 500) >> 7;
        if room > 0 {
            // It can do no more than this, so most of the plain never asks for it.
            let crag = if peak > -900 { self.crag.at(x, y) } else { 0 };
            if peak + crag / 24 > 500 {
                top = 1 + ((crest + crag / 12) >> 12).clamp(0, TOP - 1).min(room - 1);
            } else if mound > 290 {
                (top, rock) = (1 + (mound > 3000 && room > 1) as i64, HILL);
            }
        }
        // Patches of their own keep clear of the edge of the template, which would cut them.
        let hush = (3584 - out).max(0) * 6;
        let floor = if bank <= 0 {
            WATER
        } else if top > 0 {
            if rock == HILL {
                SAND
            } else {
                STONE
            }
        } else if bank < 720 + rough / 16 {
            SAND
        } else if peak > (-300 + rough / 8).max(FAR) {
            STONE
        } else if mound > (-1800 + rough / 6).max(FAR) {
            SAND
        } else if let Some(f) = fringe(self.template, [x, y], out, [woods, wash + grain / 2]) {
            f
        } else if woods > 8200 + rough / 3 + hush {
            DIRT
        } else if self.arid.at(x, y) + wash / 2 + grain / 6 > 15000 + hush {
            SAND
        } else {
            GRASS
        };
        Cell {
            floor,
            top: top as u8,
            rock,
            bank,
            peak,
            woods,
            drawn: false,
        }
    }
}
// The sand and soil along the edge of the template reach out in tongues, so that no patch
// ends in a straight line. Stone comes with its mountains.
fn fringe(template: &Template, [x, y]: [i64; 2], out: i64, [bend, noise]: [i64; 2]) -> Option<u8> {
    if out > 10 << 8 || out * 8 + noise > 9000 {
        return None;
    }
    let off = (out * bend) >> 21;
    let floor = template.edge(x + off, y + off);
    (floor == SAND || floor == DIRT).then_some(floor)
}
// How much the template's river counts for, over 256, at `out` from the template: alone up to
// 4 cells away, not at all from 104.
fn blend(out: i64) -> i64 {
    let t = (((104 << 8) - out) / 100).clamp(0, 256);
    (t * t * (768 - 2 * t)) >> 16
}

// Spots that stand on their own: what washes up on banks, loose rock below mountains, trees.
fn scatter(
    streams: &Streams,
    cells: &mut impl Cells,
    low: [i64; 2],
    high: [i64; 2],
    claims: &mut Vec<Claim>,
) {
    // Each is first asked with the dice alone, so that most places are given up before
    // anybody works out the ground there. `most` is the best chance a place has, in
    // thousandths, and `pick` gets the number that was thrown.
    type Pick<'a> = &'a mut dyn FnMut(&mut Dice, i64, Cell, [i64; 2]) -> Option<u8>;
    let mut each = |n: u64, pitch: i64, most: i64, pick: Pick| {
        let stream = streams.ground.split(20 + n);
        for j in corners(low[1], high[1], pitch, 0) {
            for i in corners(low[0], high[0], pitch, 0) {
                let mut dice = stream.at(i, j);
                let [x, y] = [i, j].map(|v| v * pitch + dice.below(pitch as u32));
                let thrown = dice.below(1000);
                if thrown >= most {
                    continue;
                }
                let Some(c) = cells.get(x, y) else { continue };
                if let Some(kind) = pick(&mut dice, thrown, c, [x, y]) {
                    claims.push(Claim {
                        rank: (n as u8, dice.next()),
                        x,
                        y,
                        kind,
                    });
                }
            }
        }
    };
    each(1, 5, 800, &mut |dice, _, c, _| {
        (c.floor == SAND && c.bank < 5 << 8).then(|| [GRAVEL, CLAYPIT][dice.below(2) as usize])
    });
    each(2, 8, 300, &mut |_, _, c, _| {
        (c.peak > -2400).then_some(ROCK)
    });
    let mut stand = Field::new(streams.ground.split(10), TURNS[2], 30);
    let mut resin = Field::new(streams.ground.split(11), TURNS[0], 36);
    let chance = |woods: i64| 12 + (woods - 2600).clamp(0, 6500) / 14;
    each(
        3,
        3,
        chance(i64::MAX / 2),
        &mut |dice, thrown, c, [x, y]| {
            if thrown >= chance(c.woods) {
                return None;
            }
            let firs = 450 + stand.at(x, y) / 24;
            Some(
                if resin.at(x, y) > 11000 && c.woods > 2600 && dice.permille(550) {
                    RUBBER
                } else if dice.permille(firs) {
                    FIR
                } else {
                    TREE
                },
            )
        },
    );
}

#[cfg(test)]
mod tests {
    use super::super::{Wild, GENERATOR, GENERATOR_VERSION, NATURALS};
    use super::*;

    fn streams() -> Streams {
        let wild = Wild::new(GENERATOR, GENERATOR_VERSION, 9, &Wild::params());
        wild.ok().unwrap().streams
    }
    // What is too far away to be looked up must not matter, or a block would depend on which
    // block it is asked from.
    #[test]
    fn nothing_reaches_further_than_it_is_looked_for() {
        let s = streams();
        let [mut upland, mut dry] =
            [(3, 1, 260), (4, 2, 170)].map(|(n, turn, pitch): (u64, usize, i64)| {
                Field::new(s.rock.split(n), TURNS[turn], pitch)
            });
        // The furthest from the square its middle lies in.
        let far = |at: i64, corner: i64, pitch: i64| (corner - at).max(at - (corner + pitch - 1));
        let [mut ranges, mut veined, mut mounds] = [0; 3];
        for n in 0..40000 {
            // Near the start and far off, where veins are longest.
            let (i, j) = (n % 200 * 101 - 9000, n / 200 * 103 - 9000);
            let dome = |d: &Dome, i: i64, j: i64, pitch: i64| {
                let [x, y] = d.at.map(|v| v >> 8);
                far(x, i * pitch, pitch).max(far(y, j * pitch, pitch)) + d.reach
            };
            if let Some(r) = range(&s, &mut upland, i, j) {
                ranges = r
                    .peaks
                    .iter()
                    .map(|d| dome(d, i, j, RANGE))
                    .fold(ranges, i64::max);
                let mut claims = vec![];
                veins(&s, &r, i, j, &mut claims);
                for c in claims {
                    // Its own two cells, the one it keeps free and the rival beyond that.
                    let d = far(c.x, i * RANGE, RANGE).max(far(c.y, j * RANGE, RANGE)) + 5;
                    veined = veined.max(d);
                }
            }
            for d in dunes(&s, &mut dry, i, j) {
                mounds = mounds.max(dome(&d, i, j, DUNE));
            }
        }
        assert!(ranges <= RANGE_REACH && veined <= RANGE_REACH && mounds <= DUNE_REACH);
        // The limits are for the unluckiest of dice; the test still has to see some come near.
        assert!(ranges > RANGE_REACH / 2 && mounds > DUNE_REACH / 2);
    }
    #[test]
    fn domes_count_for_nothing_beyond_their_reach() {
        let s = streams();
        let mut upland = Field::new(s.rock.split(3), TURNS[1], 260);
        let mut domes: Vec<Dome> = PEAKS.into_iter().chain(DUNES).map(Dome::drawn).collect();
        for i in 0..300 {
            domes.extend(
                range(&s, &mut upland, i, -i)
                    .into_iter()
                    .flat_map(|r| r.peaks),
            )
        }
        // The most `east` and `south` can move a cell.
        let warp = (1 << 15) / 20 + 1;
        for d in domes {
            let [x, y] = d.at.map(|v| v >> 8);
            for n in -d.reach - 1..=d.reach + 1 {
                for [a, b] in [
                    [n, d.reach + 1],
                    [n, -d.reach - 1],
                    [d.reach + 1, n],
                    [-d.reach - 1, n],
                ] {
                    assert!(!d.near([x + a, y + b], [x + a + 1, y + b + 1]));
                    for [u, v] in [[-warp, -warp], [-warp, warp], [warp, -warp], [warp, warp]] {
                        assert!(d.at(((x + a) << 8) + u, ((y + b) << 8) + v) <= FAR);
                    }
                }
            }
        }
    }
    // How much there is to look at for one block is bounded, wherever it lies.
    #[test]
    fn candidates_per_block_are_bounded() {
        let side = 32 + 2 * MARGIN;
        let most = |pitch: i64, reach: i64| {
            let count = |x: i64| corners(x, x + side, pitch, reach).count();
            (-200..200)
                .map(|b| count(b * 32 - MARGIN))
                .max()
                .unwrap()
                .pow(2)
        };
        assert_eq!(most(RANGE, RANGE_REACH), 25);
        assert_eq!(most(DUNE, DUNE_REACH), 25);
        assert_eq!([5, 8, 3].map(|pitch| most(pitch, 0)), [100, 49, 256]);
    }
    // A spot looks no further than MARGIN for its rivals.
    #[test]
    fn rivals_lie_within_the_margin() {
        let claim = |x: i64, y: i64, kind: usize| Claim {
            rank: (0, 0),
            x,
            y,
            kind: kind as u8,
        };
        let spots = || (0..NATURALS.len()).filter(|&k| !NATURALS[k].rock);
        for k in spots() {
            let size = |k: usize| NATURALS[k].size.map(i64::from);
            // The first and the last place from which it still reaches into 0..1.
            for at in [1 - size(k)[0], 0] {
                for o in spots() {
                    for x in -20..20 {
                        if claim(at, 0, k).clash(&claim(x, 0, o)) {
                            assert!(x >= -MARGIN && x + size(o)[0] <= 1 + MARGIN);
                        }
                    }
                }
            }
        }
    }
}
