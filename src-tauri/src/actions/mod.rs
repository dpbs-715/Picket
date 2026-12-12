pub mod cli_env;
pub mod coordinator;
pub mod executor;
mod lifecycle;
pub mod message_user;
pub mod policy;
pub mod profile;
pub mod session_store;
pub mod submit_cleanup;
pub mod submit_worktree;
pub mod types;

#[cfg(test)]
mod cpush_tests;
#[cfg(test)]
mod m5_tests;
#[cfg(test)]
mod remote_binding_tests;
#[cfg(test)]
mod submit_tests;

pub use coordinator::CustomActionCoordinator;
