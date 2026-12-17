// The unbounded world: sparse signed coordinates, stable entity ids, local logistics
// domains and records that can be committed a batch at a time. It stands beside the dense
// `World` and `Live` and shares only the content registry with them.
// Conventions every submodule relies on: docs/architecture/open-world.md.
mod change;
mod content;
mod flow;
mod freeze;
mod gen;
mod grown;
mod hash;
mod land;
mod machine;
mod play;
mod player;
mod pos;
mod record;
mod sight;
mod sim;
mod space;
mod state;
mod upgrade;
mod view;
mod write;

use change::Log;
use machine::{End, Machine};
use player::Player;
use space::{grounded, Space};
use state::{State, World};

pub use change::Key;
pub use content::{Content, Kind, PackId};
pub use flow::*;
pub use freeze::{Ack, Boundary, Chunk, Head, Identity, Raw, Status};
pub use gen::{
    Feature, Land, Natural, Palette, Rough, Wild, AREA, FLOORS, GENERATOR, GENERATOR_VERSION,
    NATURALS,
};
pub use grown::{Grown, Plot, KEPT};
pub use hash::{digest, hash, Digest, Hasher};
pub use land::Template;
pub use machine::Config;
pub use pos::*;
pub use record::{Damage, Generator, FORMAT, RULES};
pub use sight::{Next, Viewer};
pub use sim::{Edit, Harvest, Refused, Setup, Sim, Which};
pub use space::{footprint, turn, Bare, Found, Ground, Owner, Page, Terrain, Tube, PAGE};
pub use state::Mode;
pub use upgrade::{Release, Report, UpgradeError, RELEASES};
