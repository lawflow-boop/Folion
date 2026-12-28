//! Both sync and OCR must resolve the same source before reusing a local draft.
use super::{
    canonical_md_filename, file_mtime_and_size, is_usable_reusable_markdown,
    strip_markdown_frontmatter,
};
use std::collections::HashSet;
use std::fs;
use std::path::Path;

fn legacy_name(rel: &str) -> String {
    format!("{}.md", rel.replace(['/', '\\'], "__"))
}

fn legacy_key(rel: &str) -> String {
    crate::unicode_nfc(&legacy_name(rel)).to_lowercase()
}

pub(super) fn collisions<'a>(paths: impl Iterator<Item = &'a str>) -> HashSet<String> {
    let mut seen = HashSet::new();
    paths
        .map(legacy_key)
        .filter(|key| !seen.insert(key.clone()))
        .collect()
}

pub(super) struct Draft {
    pub body: String,
    // None means the mirror itself was edited or recovered. Never rewrite it.
    pub origin: Option<String>,
}

struct ParsedDraft {
    body: String,
    preferred: bool,
    mineru: bool,
    verified: bool,
    reused: bool,
    reused_from: Option<String>,
}

pub(super) struct Source<'a> {
    pub base: &'a Path,
    pub rel: &'a str,
    pub mtime: u64,
    pub hash: &'a str,
    pub target: &'a Path,
    pub collisions: &'a HashSet<String>,
}

fn reviewed(status: Option<&str>) -> bool {
    matches!(
        status,
        Some("reviewed" | "verified" | "manual" | "corrected")
    )
}

// This also protects a manual correction made while an OCR worker was running.
pub(super) fn protected(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let Ok(raw) = fs::read_to_string(path) else {
        return true;
    };
    let Some((headers, _)) = strip_markdown_frontmatter(&raw) else { return true };
    let field = |key: &str| headers.get(key).map(|v| v.trim().trim_matches(['"', '\'']));
    reviewed(field("status")) || field("engine") == Some("mineru_adopted")
}

pub(super) fn replaceable_mineru(path: &Path, rel: &str) -> bool {
    if path.is_symlink() { return false; }
    let Ok(raw) = fs::read_to_string(path) else { return false; };
    let Some((headers, _)) = strip_markdown_frontmatter(&raw) else { return false };
    let field = |key: &str| headers.get(key).map(|value| value.trim());
    field("engine") == Some("mineru_adopted") && field("status") == Some("ocr_indexed")
        && field("source") == Some(rel)
}

pub(super) fn write_mirror(path: &Path, content: &str) -> Result<(), String> {
    if protected(path) {
        return Err(format!(
            "已保留人工校正或无法读取的底稿，请重新同步：{}",
            path.display()
        ));
    }
    super::atomic_write_text(path, content)
}

impl Source<'_> {
    fn read(&self, path: &Path, require_source: bool, mirror: bool) -> Option<ParsedDraft> {
        self.read_for(path, require_source, mirror, self.rel)
    }

    pub(super) fn direct(&self) -> Option<Draft> {
        self.read(self.target, true, true).map(|m| Draft { body: m.body, origin: None })
    }

    pub(super) fn moved_body(&self, new_rel: &str) -> Option<(String, bool, bool)> {
        let parsed = self.read_for(self.target, true, true, new_rel)?;
        Some((parsed.body, parsed.preferred, parsed.mineru))
    }

    fn read_for(&self, path: &Path, require_source: bool, mirror: bool, physical_rel: &str) -> Option<ParsedDraft> {
        if !path.is_file() {
            return None;
        }
        let raw = fs::read_to_string(path).ok()?;
        let (headers, body) = strip_markdown_frontmatter(&raw)?;
        let field = |name: &str| {
            headers
                .get(name)
                .map(|v| v.trim().trim_matches(['"', '\'']))
                .filter(|v| !v.is_empty())
        };
        if let Some(source) = field("source") {
            let source = source.strip_prefix("./").unwrap_or(source);
            if crate::unicode_nfc(&source.replace('\\', "/")) != crate::unicode_nfc(self.rel) {
                return None;
            }
        } else if require_source {
            return None;
        }
        // Legacy drafts may declare a 16-digit prefix or an entire SHA-256.
        // All declarations must agree, including the tail of a full hash.
        let mut verified = false;
        let mut full = None;
        for hash in ["content_hash", "sha256", "source_sha256"].into_iter().filter_map(field) {
            if self.hash.is_empty() { return None; }
            let matches = match hash.len() {
                16 => hash.eq_ignore_ascii_case(self.hash),
                64 => {
                    let digest = full.get_or_insert_with(|| {
                        crate::toolkit::sha256_file(&self.base.join(physical_rel)).unwrap_or_default()
                    });
                    hash.eq_ignore_ascii_case(digest) && digest.get(..16) == Some(self.hash)
                }
                _ => false,
            };
            if !matches { return None; }
            verified = true;
        }
        if !verified && (mirror || file_mtime_and_size(path).0.saturating_add(2) < self.mtime) {
            return None;
        }
        let preferred = field("engine") == Some("mineru_adopted") || reviewed(field("status"));
        let reused = field("status") == Some("reused_local_md");
        if mirror {
            if !preferred && !reused && !matches!(field("status"), Some("ocr_indexed" | "indexed"))
            {
                return None;
            }
        } else if matches!(
            field("status"),
            Some("pending_local_ocr" | "ocr_failed" | "ocr_empty" | "ocr_ignored")
        ) || !is_usable_reusable_markdown(&body, verified)
        {
            return None;
        }
        // Only strip a filename heading generated by Folion itself. User
        // headings are evidence text and must survive subsequent syncs.
        let body = if mirror && !preferred && !reused {
            let name = Path::new(self.rel).file_name()?.to_str()?;
            let prefix = format!("# {name}");
            if body == prefix { return None; }
            if let Some(rest) = body.strip_prefix(&prefix)
                .and_then(|s| s.strip_prefix("\n\n").or_else(|| s.strip_prefix("\r\n\r\n"))) {
                rest.to_owned()
            } else {
                body
            }
        } else {
            body
        };
        if body.is_empty() { return None; }
        Some(ParsedDraft {
            body,
            preferred,
            mineru: field("engine") == Some("mineru_adopted"),
            verified,
            reused,
            reused_from: field("reused_from").map(str::to_owned),
        })
    }

    pub fn resolve(&self) -> Option<Draft> {
        let ambiguous = self.collisions.contains(&legacy_key(self.rel));
        let mirror = self.read(self.target, true, true);
        // An explicitly adopted MinerU result takes precedence over older sidecars.
        if let Some(draft) = &mirror {
            let in_case = self.target.parent() == Some(self.base.join(".clearfolio-md").as_path());
            if draft.preferred || (in_case && !draft.reused) {
                return mirror.map(|m| Draft {
                    body: m.body,
                    origin: None,
                });
            }
        }
        // A hashless legacy draft is only a fallback. Its mtime tolerance cannot
        // establish ownership over a matching OCR result or a verified sidecar.
        let mut fallback = None;
        let original = self.base.join(self.rel);
        let ext = original
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or_default();
        if !ext.eq_ignore_ascii_case("md") && !ext.eq_ignore_ascii_case("txt") {
            let safe = canonical_md_filename(self.rel);
            let legacy = legacy_name(self.rel);
            for (label, require_source) in [
                (format!(".clearfolio-md/{safe}"), false),
                (format!(".clearfolio-md/{legacy}"), ambiguous),
                (format!("材料文本/{}.md", self.rel), false),
                (format!("{}.md", self.rel), false),
            ] {
                let candidate = self.base.join(&label);
                if candidate == self.target {
                    continue;
                }
                if let Some(external) = self.read(&candidate, require_source, false) {
                    if !external.verified {
                        if mirror
                            .as_ref()
                            .is_none_or(|m| m.reused && m.reused_from.as_deref() == Some(&label))
                        {
                            fallback.get_or_insert(Draft {
                                body: external.body,
                                origin: Some(label),
                            });
                        }
                        continue;
                    }
                    if mirror.as_ref().is_some_and(|m| !m.reused) && !external.preferred {
                        let modified = |p: &Path| fs::metadata(p).ok()?.modified().ok();
                        if !matches!((modified(&candidate), modified(self.target)), (Some(c), Some(t)) if c > t)
                        {
                            continue;
                        }
                    }
                    return Some(Draft {
                        body: external.body,
                        origin: Some(label),
                    });
                }
            }
        }
        if fallback.is_some() {
            return fallback;
        }
        // Old versions could copy an ambiguous flattened draft into both mirrors.
        // Never restore one of those copies without verifying its source again.
        let mirror = mirror?;
        if mirror.reused
            && (ambiguous
                || mirror
                    .reused_from
                    .as_deref()
                    .is_some_and(|label| self.base.join(label).is_file()))
        {
            // If an existing sidecar failed validation, its cached copy is stale too.
            return None;
        }
        Some(Draft {
            body: mirror.body,
            origin: None,
        })
    }
}
