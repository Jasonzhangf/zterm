mod config;
mod operators;
mod skeleton;

fn main() {
    if let Err(err) = skeleton::dispatch(std::env::args().skip(1).collect()) {
        eprintln!("{err}");
        std::process::exit(1);
    }
}
