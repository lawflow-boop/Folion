// Keep the displayed 500-result limit identical for both search scopes.
// All paths and page references come from the owner-checked case index.
use super::{paragraph_page, read_case_index, safe_case_slug, CaseRefInput, GlobalSearchHit, KnowledgeSearchHit};
use serde::Serialize;
use std::path::Path;

pub(super) const LIMIT: usize = 500;

pub(super) fn terms(query: &str) -> Vec<String> {
    query.split_whitespace().map(str::to_lowercase).collect()
}

pub(super) fn matches(
    file: &Path, case_id: &str, terms: &[String], limit: usize,
) -> Result<Vec<KnowledgeSearchHit>, String> {
    let mut hits = Vec::new();
    if terms.is_empty() || limit == 0 {
        return Ok(hits);
    }
    for doc in read_case_index(file, case_id)?.docs {
        for (para_index, para) in doc.paragraphs.iter().enumerate() {
            let lower = para.to_lowercase();
            let Some(pos) = lower.find(&terms[0]) else { continue };
            if !terms[1..].iter().all(|term| lower.contains(term)) {
                continue;
            }
            // Lowercasing can expand a single Unicode character. Map the
            // folded byte offset back to the original before cutting text.
            let mut mapped = 0;
            let center = para.chars().take_while(|c| {
                mapped += c.to_lowercase().map(char::len_utf8).sum::<usize>();
                mapped <= pos
            }).count();
            let start = center.saturating_sub(42);
            let mut chars = para.chars().skip(start);
            let mut snippet = if start > 0 { String::from("…") } else { String::new() };
            snippet.extend(chars.by_ref().take(center - start + terms[0].chars().count() + 88));
            if chars.next().is_some() {
                snippet.push('…');
            }
            hits.push(KnowledgeSearchHit {
                rel_path: doc.rel_path.clone(),
                file_name: doc.file_name.clone(),
                para_index,
                page: paragraph_page(para),
                snippet,
            });
            if hits.len() == limit {
                return Ok(hits);
            }
        }
    }
    Ok(hits)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchReport {
    pub hits: Vec<GlobalSearchHit>,
    pub missing: usize,
    pub unreadable: usize,
}

pub(super) fn collect(root: &Path, cases: Vec<CaseRefInput>, query: &str) -> SearchReport {
    let terms = terms(query);
    let mut report = SearchReport { hits: Vec::new(), missing: 0, unreadable: 0 };
    for case in cases {
        if terms.is_empty() || report.hits.len() >= LIMIT {
            break;
        }
        let path = root.join(safe_case_slug(&case.id)).join("index.json");
        if matches!(path.try_exists(), Ok(false)) {
            report.missing += 1;
            continue;
        }
        match matches(&path, &case.id, &terms, LIMIT - report.hits.len()) {
            Ok(items) => report.hits.extend(items.into_iter().map(|hit| GlobalSearchHit {
                case_id: case.id.clone(), case_name: case.name.clone(),
                rel_path: hit.rel_path, file_name: hit.file_name,
                para_index: hit.para_index, page: hit.page, snippet: hit.snippet,
            })),
            Err(_) => report.unreadable += 1,
        }
    }
    report
}
