//! Shared `macro_rules!` wrapper for compile-time `StaticChain::bind_chips`
//! typed circuits. Keeps per-policy wrapper signatures declarative while the
//! expanded item remains a normal `#[compile_chips(typed)]` function.

#[macro_export]
macro_rules! zterm_chips_typed {
    (
        $vis:vis $name:ident < $lt:lifetime >,
        $ret:path,
        pre { $($pre:tt)* },
        $($body:tt)*
    ) => {
        #[appsdk_chip_compiler::compile_chips(typed)]
        $vis fn $name<$lt>() -> impl $ret {
            $($pre)*
            $($body)*
        }
    };
    (
        $vis:vis $name:ident,
        $ret:path,
        pre { $($pre:tt)* },
        $($body:tt)*
    ) => {
        #[appsdk_chip_compiler::compile_chips(typed)]
        $vis fn $name() -> impl $ret {
            $($pre)*
            $($body)*
        }
    };
    (
        $vis:vis $name:ident < $lt:lifetime >,
        $ret:path,
        $($body:tt)*
    ) => {
        #[appsdk_chip_compiler::compile_chips(typed)]
        $vis fn $name<$lt>() -> impl $ret {
            $($body)*
        }
    };
    (
        $vis:vis $name:ident,
        $ret:path,
        $($body:tt)*
    ) => {
        #[appsdk_chip_compiler::compile_chips(typed)]
        $vis fn $name() -> impl $ret {
            $($body)*
        }
    };
}

/// Declarative `StaticChain::bind_chips` wiring for multi-stage pure chips.
///
/// Keeps every chip's node names, wiring ids, and stage order visible in one
/// compact call while the expansion still emits the exact typed circuit macro.
#[macro_export]
macro_rules! zterm_chips_chain {
    (
        $vis:vis $name:ident $(<$lt:lifetime>)?,
        $ret:path,
        $(pre { $($pre:tt)* },)?
        chain $chain_id:tt, $chain_in:tt, $chain_out:tt,
        stages [
            $( ( $stage_name:tt, $stage_in:tt, $stage_out:tt, $stage_fn:path ) ),* $(,)?
        ] $(,)?
    ) => {
        $crate::zterm_chips_typed!(
            $vis $name $(<$lt>)?,
            $ret,
            $(pre { $($pre)* },)?
            StaticChain::bind_chips(
                $chain_id,
                $chain_in,
                $chain_out,
                [
                    $( Chip::new(
                        $stage_name,
                        $stage_in,
                        $stage_out,
                        Effect::Pure,
                        $stage_fn,
                    ) ),*
                ],
            )
        );
    };
}
