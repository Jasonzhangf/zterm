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

/// Compact `StaticChain::bind_chips` wiring for the common two-stage linear
/// pure chip path (`classify -> decide`). Equivalent to `zterm_chips_chain!`
/// with two ordered stages, but keeps the chain ids and both stage pairs on
/// single lines so repeated pure adapters stay declarative.
#[macro_export]
macro_rules! zterm_chips_linear {
    (
        $vis:vis $name:ident $(<$lt:lifetime>)?,
        $ret:path,
        $(pre { $($pre:tt)* },)?
        $chain_id:tt, $chain_in:tt, $chain_mid:tt, $chain_out:tt,
        ($stage1:tt, $fn1:path), ($stage2:tt, $fn2:path) $(,)?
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
                    Chip::new($stage1, $chain_in, $chain_mid, Effect::Pure, $fn1),
                    Chip::new($stage2, $chain_mid, $chain_out, Effect::Pure, $fn2),
                ],
            )
        );
    };
}

/// General compact `StaticChain::bind_chips` wiring for typed pure/read/write/
/// external multi-stage circuits, including optional `pre` assertions and
/// closure stage expressions.
#[macro_export]
macro_rules! zterm_chips_stages {
    (
        $vis:vis $name:ident $(<$lt:lifetime>)?,
        $ret:path,
        $(pre { $($pre:tt)* },)?
        chain $chain_id:tt, $chain_in:tt, $chain_out:tt,
        [
            $( ( $stage_name:tt, $stage_in:tt, $stage_out:tt, $effect:path, $stage_fn:path ) ),* $(,)?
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
                        $effect,
                        $stage_fn,
                    ) ),*
                ],
            )
        );
    };
}
