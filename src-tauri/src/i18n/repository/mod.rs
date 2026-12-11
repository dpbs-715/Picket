//! Repository domain localization (re-exported under `i18n::repository::*`).

mod ai_context;
mod branches;
mod clone_remote;
mod commit;
mod core;
mod editor;
mod history;
pub(crate) mod local_git;
mod remote;

pub use ai_context::*;
pub use branches::*;
pub(crate) use clone_remote::*;
pub use commit::*;
pub use core::*;
pub use editor::*;
pub use history::*;
pub use remote::*;
