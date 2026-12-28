use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

pub(super) fn executable(path: &Path) -> bool {
    path.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

pub(crate) fn node_bins(home: &Path) -> Vec<PathBuf> {
    let mut bins = vec![home.join("Library/pnpm"), home.join(".local/share/pnpm")];
    let mut versions: Vec<_> = fs::read_dir(home.join(".nvm/versions/node"))
        .into_iter().flatten().flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let parts = name.to_str()?.strip_prefix('v')?.split('.');
            let version = parts.map(str::parse::<u32>).collect::<Result<Vec<_>, _>>().ok()?;
            let bin = entry.path().join("bin");
            bin.is_dir().then_some((version, bin))
        }).collect();
    versions.sort_by(|a, b| b.0.cmp(&a.0));
    bins.extend(versions.into_iter().map(|(_, bin)| bin));
    bins
}

pub(super) fn runtime_paths(home: &Path, exe: &Path, actual: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(modules) = actual.ancestors().find(|p| p.ends_with("node_modules")) {
        // pnpm packages resolve dependencies in sibling store entries.
        dirs.push(modules.ancestors().find(|p| p.ends_with(".pnpm")).unwrap_or(modules).to_owned());
    }
    let volta = home.join(".volta");
    if exe.starts_with(volta.join("bin")) || actual.starts_with(&volta) {
        dirs.extend([volta.join("tools"), volta.join("default.json"), volta.join("platform.json")]);
    }
    // Global pnpm wrappers are shell files outside node_modules. Only expose
    // installed package trees, never the entire pnpm home, store or user PATH.
    let mut roots = vec![home.join("Library/pnpm"), home.join(".local/share/pnpm")];
    if let Some(root) = std::env::var_os("PNPM_HOME").map(PathBuf::from).filter(|p| p.is_absolute()) {
        roots.push(root);
    }
    for root in roots {
        if exe.parent() != Some(&root) && actual.parent() != Some(&root) {
            continue;
        }
        for entry in fs::read_dir(root.join("global")).into_iter().flatten().flatten() {
            let modules = entry.path().join("node_modules");
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) && !modules.is_symlink() && modules.is_dir() {
                dirs.push(modules);
            }
        }
    }
    dirs
}

#[test]
fn nvm_orders_by_numbers_and_searches_older_versions() {
    let home = crate::app_support_dir().unwrap().join("node-test-home");
    for version in ["v9.1.0", "v22.9.0", "v22.10.0"] {
        fs::create_dir_all(home.join(".nvm/versions/node").join(version).join("bin")).unwrap();
    }
    let bins = node_bins(&home);
    assert!(bins[2].ends_with("v22.10.0/bin"));
    assert!(bins[3].ends_with("v22.9.0/bin"));
    assert!(bins[4].ends_with("v9.1.0/bin"));
}
