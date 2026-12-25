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
