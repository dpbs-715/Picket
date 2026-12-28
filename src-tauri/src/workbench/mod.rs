//! Application-level composition of repository snapshots, local preferences and action sessions.
mod bootstrap;
pub(crate) mod cleanup;
pub(crate) mod persistence;
pub(crate) mod types;

pub(crate) use bootstrap::WorkbenchBootstrap;
pub(crate) use persistence::WorkbenchPersistence;

#[cfg(test)]
mod persistence_tests;
#[cfg(test)]
mod removal_tests;
#[cfg(test)]
mod startup_tests;
