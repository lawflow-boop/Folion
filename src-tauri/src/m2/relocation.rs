// Match only one-to-one identities within this case. Duplicate contents and
// similar names are insufficient evidence, even with exactly one search hit.
use super::{canonical_md_filename, drafts, IndexedDocRecord};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

pub(super) struct Moves<'a> {
    by_id: HashMap<String, &'a IndexedDocRecord>,
    // Capture only mirrors whose old path is already occupied by another
    // file. A name swap must not destroy the second source mid-scan.
    staged: HashMap<String, String>,
}

impl<'a> Moves<'a> {
    pub fn new(
        files: &[(PathBuf, String)], previous: impl Iterator<Item=&'a IndexedDocRecord>,
        base: &Path, index: &Path, collisions: &HashSet<String>,
    ) -> Self {
        let mut by_id = HashMap::new();
        let mut ambiguous = HashSet::new();
        for doc in previous.filter(|d| !d.file_identity.is_empty()) {
            if by_id.insert(doc.file_identity.clone(), doc).is_some() {
                ambiguous.insert(doc.file_identity.clone());
            }
        }
        let mut seen = HashSet::new();
        let mut moved = Vec::new();
        if !by_id.is_empty() {
            for (path, rel) in files {
                let Ok(meta) = fs::symlink_metadata(path) else { continue };
                let key = crate::file_identity(&meta);
                if let Some(old) = by_id.get(&key) {
                    if old.rel_path != *rel && old.status == "indexed" && old.size == meta.len() {
                        moved.push((key.clone(), rel, path));
                    }
                }
                if !seen.insert(key.clone()) { ambiguous.insert(key); }
            }
        }
        by_id.retain(|id, _| !ambiguous.contains(id));
        let mut staged = HashMap::new();
        for (key, rel, path) in moved {
            let Some(old) = by_id.get(&key) else { continue };
            if old.content_hash.len() != 16 || !old.content_hash.bytes().all(|b| b.is_ascii_hexdigit()) { continue; }
            if files.binary_search_by(|(_,r)| r.cmp(&old.rel_path)).is_ok() {
                let (mtime, size) = super::file_mtime_and_size(path);
                if let Some(raw) = relocated_mirror(old, base, index, rel, &old.content_hash, mtime, size, collisions) {
                    staged.insert(key, raw);
                }
            }
        }
        Self { by_id, staged }
    }

    pub fn staged(&self, id: &str) -> Option<String> {
        self.staged.get(id).cloned()
    }

    pub fn previous(&self, id: &str, rel: &str, hash: &str, size: u64) -> Option<&IndexedDocRecord> {
        let old = *self.by_id.get(id)?;
        (old.rel_path != rel && old.content_hash == hash && old.size == size).then_some(old)
    }
}

// Same bytes do not imply the same human corrections. If both locations
// have verified but conflicting drafts, retain the destination as-is.
pub(super) fn private_dir(index: &Path, hash: &str, id: &str) -> PathBuf {
    index.join("versions").join(hash).join(crate::sha256_hex(id.as_bytes()))
}

// Conflicting corrections can exist for the same file at several former
// names. Only accept our exact private layout, never a free-form index path.
pub(super) fn private_mirror(index: &Path, hash: &str, id: &str, name: &str, path: &Path) -> bool {
    let root = private_dir(index, hash, id);
    let Some(parent) = path.parent() else { return false };
    if path != parent.join(name) || path.is_symlink() || parent.is_symlink() || root.is_symlink() {
        return false;
    }
    parent == root || (parent.parent() == Some(root.as_path()) &&
        parent.file_name().and_then(|s| s.to_str()).is_some_and(|s| uuid::Uuid::parse_str(s).is_ok()))
}

// Only consult an index-owned mirror, never an arbitrary path from JSON.
// Reuse the actual body (including manual corrections), not flattened
// paragraphs. Keep the old mirror intact and retarget just the new copy.
pub(super) fn relocated_mirror(
    old: &IndexedDocRecord, base: &Path, index: &Path, rel: &str, hash: &str,
    mtime: u64, size: u64, collisions: &HashSet<String>,
) -> Option<String> {
    if rel.contains(['\n','\r']) { return None; }
    let name = canonical_md_filename(&old.rel_path);
    let previous = Path::new(&old.md_path);
    let roots = [base.join(".clearfolio-md"), index.join("md"), index.join("versions").join(hash)];
    let dir = previous.parent()?;
    if dir.is_symlink() || previous.is_symlink() { return None; }
    if !roots.iter().any(|dir| dir.join(&name) == previous)
        && !private_mirror(index, hash, &old.file_identity, &name, previous) { return None; }
    let allowed = if dir.starts_with(index) { index } else { base };
    if !previous.canonicalize().ok()?.starts_with(allowed.canonicalize().ok()?) { return None; }
    let source = drafts::Source {
        base, rel: &old.rel_path, mtime: old.mtime, hash, target: previous, collisions,
    };
    let (body, reviewed, mineru) = source.moved_body(rel)?;
    let status = if mineru { "ocr_indexed\nengine: mineru_adopted" }
        else if reviewed { "reviewed" } else { "indexed" };
    Some(format!("---\nsource: {rel}\nmtime: {mtime}\nsize: {size}\ncontent_hash: {hash}\nstatus: {status}\nsynced_at: {}\n---\n\n{body}\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")))
}

// Only location and verification metadata survives a transient disappearance.
// Absent files must not appear in search results, AI context or OCR queues.
pub(super) fn remember_missing(
    missing: &mut Vec<IndexedDocRecord>, prior: impl Iterator<Item=IndexedDocRecord>,
    current: &[IndexedDocRecord],
) {
    let active: HashSet<_> = current.iter().map(|d| d.file_identity.as_str()).collect();
    missing.extend(prior.filter(|d| !d.file_identity.is_empty() && !active.contains(d.file_identity.as_str())));
    missing.retain(|d| !active.contains(d.file_identity.as_str()));
    for doc in missing.iter_mut() {
        doc.paragraphs = Vec::new();
        doc.ocr_error = None;
    }
}
