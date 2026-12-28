use serde::{Deserialize, Serialize};
use std::path::{Component, Path};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceVersion {
    pub rel_path: String,
    pub file_revision: String,
}

const CHANGED: &str = "原件或汇编已变化，请重新汇编";

impl EvidenceVersion {
    pub(super) fn capture(root: &Path, rel: &str) -> Result<Self, String> {
        if !Path::new(rel).components().all(|c| matches!(c, Component::Normal(_))) {
            return Err("证据路径无效".into());
        }
        let path = root.join(rel);
        let meta = path.symlink_metadata().map_err(|_| CHANGED)?;
        if !meta.is_file() || !path.canonicalize().map_err(|_| CHANGED)?.starts_with(root) {
            return Err(CHANGED.into());
        }
        Ok(Self {
            rel_path: rel.to_owned(),
            file_revision: crate::file_revision(&meta),
        })
    }

    pub(super) fn for_input(root: &Path, input: &super::MergePdfInputItem) -> Result<Self, String> {
        let version = Self::capture(root, &input.rel_path)?;
        let actual = crate::expand_tilde(&input.path).canonicalize().map_err(|_| CHANGED)?;
        if actual != root.join(&input.rel_path).canonicalize().map_err(|_| CHANGED)?
            || input.file_revision.as_ref().is_some_and(|v| v != &version.file_revision)
        {
            return Err(CHANGED.into());
        }
        Ok(version)
    }

    pub(super) fn verify(root: &Path, versions: &[Self]) -> Result<(), String> {
        for v in versions {
            if Self::capture(root, &v.rel_path)?.file_revision != v.file_revision {
                return Err(CHANGED.into());
            }
        }
        Ok(())
    }
}

#[test]
fn r19_evidence_receipt_tracks_both_original_and_compilation() {
    use std::fs;
    let dir = crate::app_support_dir().unwrap().join("fictional/receipt");
    fs::create_dir_all(&dir).unwrap();
    let root = dir.canonicalize().unwrap();
    let mut versions = Vec::new();
    for rel in ["source.pdf", "book.pdf"] {
        fs::write(root.join(rel), "old").unwrap();
        versions.push(EvidenceVersion::capture(&root, rel).unwrap());
    }
    EvidenceVersion::verify(&root, &versions).unwrap();
    for i in [1, 0] {
        let path = root.join(&versions[i].rel_path);
        let time = path.metadata().unwrap().modified().unwrap();
        let replacement = root.join("replacement.pdf");
        fs::write(&replacement, "new").unwrap();
        fs::File::open(&replacement).unwrap().set_modified(time).unwrap();
        fs::rename(&replacement, &path).unwrap();
        assert!(EvidenceVersion::verify(&root, &versions).is_err());
        versions[i] = EvidenceVersion::capture(&root, &versions[i].rel_path).unwrap();
        EvidenceVersion::verify(&root, &versions).unwrap();
    }
    assert!(EvidenceVersion::capture(&root, "../book.pdf").is_err());
    assert!(EvidenceVersion::capture(&root, "missing.pdf").is_err());
}
