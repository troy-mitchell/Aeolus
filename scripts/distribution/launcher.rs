// Compiled statically. Resolve the real file so a current symlink or
// concurrent installation cannot redirect a running release's children.
use std::env;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::CommandExt;
use std::process::Command;

fn main() -> io::Result<()> {
    let exe = env::current_exe()?;
    let root = exe
        .parent()
        .and_then(|p| p.parent())
        .ok_or_else(|| io::Error::other("Cannot locate the Aeolus runtime"))?;
    if root.as_os_str().as_bytes().contains(&b':') {
        return Err(io::Error::other("A runtime path cannot contain ':'"));
    }
    let lib = root.join("runtime/lib");
    let loader = format!("ld-musl-{}.so.1", env::consts::ARCH);
    let mut node = Command::new(lib.join(loader));
    node.arg("--library-path")
        .arg(lib)
        .arg(root.join("runtime/node.bin"))
        .env_remove("LD_PRELOAD")
        .env_remove("LD_LIBRARY_PATH")
        .env_remove("NODE_PATH")
        .env_remove("NODE_OPTIONS");
    match exe.file_name().and_then(|n| n.to_str()) {
        Some("aeolus") => node.arg(root.join("app/cli/main.js")),
        Some("pi") => {
            node.arg(root.join("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"))
        }
        Some("node") => &mut node,
        _ => return Err(io::Error::other("Unknown runtime entry point")),
    };
    Err(node.args(env::args_os().skip(1)).exec())
}
