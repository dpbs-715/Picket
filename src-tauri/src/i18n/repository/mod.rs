//! Repository domain localization (re-exported under `i18n::repository::*`).

mod ai_context;
mod branches;
mod commit;
mod core;
mod editor;
mod history;
mod remote;

pub use ai_context::*;
pub use branches::*;
pub use commit::*;
pub use core::*;
pub use editor::*;
pub use history::*;
pub use remote::*;
