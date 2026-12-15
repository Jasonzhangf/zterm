pub mod config;
pub mod operators;
pub mod skeleton;

fn main() {
    if let Err(err) = skeleton::run_cli(std::env::args().skip(1).collect()) {
        eprintln!("{err}");
        std::process::exit(1);
    }
}
