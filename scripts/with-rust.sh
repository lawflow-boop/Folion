#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Keep local checkout and dependency paths out of distributed Rust diagnostics.
if [[ "${1:-}" == "tauri" && "${2:-}" == "build" && -z "${CARGO_ENCODED_RUSTFLAGS:-}" && "${HOME}" != *" "* ]]; then
  export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=${HOME}=/build"
fi

# 1. Respect existing cargo in PATH or standard ~/.cargo/bin
if command -v cargo >/dev/null 2>&1 && command -v rustc >/dev/null 2>&1; then
  exec "$@"
fi

if [[ -x "${HOME}/.cargo/bin/cargo" ]]; then
  export PATH="${HOME}/.cargo/bin:${PATH}"
  exec "$@"
fi

# 2. Check optional project-configured or fallback local toolchain
CANDIDATE_ROOTS=()
if [[ -n "${FOLION_RUST_ROOT:-}" ]]; then
  CANDIDATE_ROOTS+=("${FOLION_RUST_ROOT}")
fi
BASES=("${ROOT_DIR}/.m0-tools")

# A linked worktree may be far from the main checkout. Locate the
# existing toolchain there, keeping Cargo's writable cache in this tree.
common_dir="$(git -C "${ROOT_DIR}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
if [[ "${common_dir}" == */.git && "${common_dir%/.git}" != "${ROOT_DIR}" ]]; then
  BASES+=("${common_dir%/.git}/.m0-tools")
fi
for base in "${BASES[@]}"; do
  for d in "${base}"/rust-*; do
    [[ -d "${d}/cargo/bin" ]] && CANDIDATE_ROOTS+=("${d}")
  done
done

for root in ${CANDIDATE_ROOTS[@]+"${CANDIDATE_ROOTS[@]}"}; do
  if [[ -x "${root}/cargo/bin/cargo" ]]; then
    export CARGO_HOME="${CARGO_HOME:-${ROOT_DIR}/.cargo-home}"
    if [[ -d "${root}/rustup" ]]; then
      export RUSTUP_HOME="${RUSTUP_HOME:-${root}/rustup}"
    fi
    export PATH="${root}/cargo/bin:${PATH}"
    exec "$@"
  fi
done

echo "Error: cargo/rustc not found in PATH, ~/.cargo/bin, or FOLION_RUST_ROOT." >&2
echo "Install Rust via https://rustup.rs or set FOLION_RUST_ROOT to a local toolchain directory." >&2
exit 127
