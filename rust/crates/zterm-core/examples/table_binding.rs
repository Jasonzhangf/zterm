//! Synchronous binding for JS tables containing typed guard and action functions.
//! Row indexes are opaque handles. Only AppSDK enumerates and chooses rows.
use appsdk_table_engine::{authorize, decide, Mode};

#[link(wasm_import_module = "facts")]
extern "C" {
    fn state(row: usize) -> bool;
    fn event(row: usize) -> bool;
    fn guard(row: usize) -> bool;
    fn operation(row: usize, requested: usize) -> bool;
}

#[no_mangle]
pub extern "C" fn select_rule(count: usize, ordered: bool) -> i32 {
    let rows: Vec<_> = (0..count).collect();
    let mode = if ordered { Mode::Ordered } else { Mode::Unique };
    match decide(
        &rows,
        mode,
        // SAFETY: imported predicates receive only in-range indexes of this call.
        |&i| unsafe { state(i) && event(i) && guard(i) },
        |&i| Ok(i as i32),
    ) {
        Ok(plan) => plan[0],
        Err("TABLE_NO_MATCH") => -1,
        Err("TABLE_RULE_AMBIGUOUS") => -2,
        Err(_) => unreachable!(),
    }
}

#[no_mangle]
pub extern "C" fn enabled(count: usize, requested: usize) -> i32 {
    let rows: Vec<_> = (0..count).collect();
    // SAFETY: requested and each candidate refer to the same live table.
    match authorize(
        &rows,
        |&i| unsafe { operation(i, requested) },
        |&i| unsafe { state(i) && guard(i) },
        "DENIED",
        |_| Ok(()),
    ) {
        Ok(_) => 1,
        Err("DENIED") => 0,
        Err("TABLE_RULE_AMBIGUOUS") => -2,
        Err(_) => unreachable!(),
    }
}
