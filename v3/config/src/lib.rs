//! Canonical zterm v3 declarative configuration & ontology tables (Single Source of Truth).
//!
//! Ownership boundaries:
//! - `ontology`: single authoritative `@table:objects` and `@table:relations`.
//! - `governance`: canonical `@table:permissions` and `@table:protocols` (including prefix/API routes).
//! - `registry`: single authoritative `@table:chips` (maintained in `registry.rs`).

pub mod governance;
pub mod ontology;
pub mod registry;
