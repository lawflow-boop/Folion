// Keep the original header as text. Only replace a top-level field the editor changed.
fn parts(raw: &str) -> Option<(&str, &str)> {
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let (first, rest) = text.split_once('\n')?;
    if first.trim_end() != "---" { return None; }
    let mut end = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            return Some((&rest[..end], &rest[end + line.len()..]));
        }
        end += line.len();
    }
    None
}

fn field(header: &str, key: &str) -> Option<(std::ops::Range<usize>, String)> {
    let mut start = 0;
    let mut lines = header.split_inclusive('\n');
    while let Some(line) = lines.next() {
        if let Some(value) = line.strip_prefix(key) {
            let value = value.trim();
            let mut end = start + line.len();
            let parsed = if value.starts_with(['|', '>']) {
                let mut body = Vec::new();
                for next in lines {
                    if !next.starts_with([' ', '\t']) && !next.trim().is_empty() { break; }
                    end += next.len();
                    body.push(next.trim());
                }
                body.join(if value.starts_with('>') { " " } else { "\n" }).trim().to_owned()
            } else {
                serde_json::from_str::<String>(value)
                    .unwrap_or_else(|_| value.trim_matches('\'').to_owned())
            };
            return Some((start..end, parsed));
        }
        start += line.len();
    }
    None
}

pub(super) fn parse_skill_md(raw: &str, fallback: &str) -> (String, String, String) {
    let (header, body) = parts(raw).unwrap_or(("", raw));
    let name = field(header, "name:").map(|f| f.1).filter(|v| !v.is_empty())
        .unwrap_or_else(|| fallback.to_owned());
    let description = field(header, "description:").map(|f| f.1).unwrap_or_default();
    (name, description, body.trim().to_owned())
}

pub(super) fn render_skill(raw: &str, fallback: &str, name: &str, description: &str, content: &str) -> String {
    let (old_name, old_desc, old_content) = parse_skill_md(raw, fallback);
    let existing = parts(raw);
    let (header, body) = existing.unwrap_or(("", raw));
    let mut header = header.to_owned();
    let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    for (key, before, after) in [("name:", old_name, name), ("description:", old_desc, description)] {
        if existing.is_some() && before == after { continue; }
        let line = format!("{key} {}{nl}", serde_json::Value::String(after.to_owned()));
        if let Some((range, _)) = field(&header, key) {
            header.replace_range(range, &line);
        } else {
            header.push_str(&line);
        }
    }
    let body = if existing.is_some() && old_content == content.trim() {
        body.to_owned()
    } else {
        format!("{nl}{}{nl}", content.trim())
    };
    let bom = if raw.starts_with('\u{feff}') { "\u{feff}" } else { "" };
    format!("{bom}---{nl}{header}---{nl}{body}")
}

#[test]
fn only_changed_top_level_field_is_replaced() {
    let raw = "---\r\nname: '示例'\r\ndescription: >\r\n  甲\r\n  乙\r\nmetadata:\r\n  name: 副本\r\n---\r\n内容";
    assert_eq!(parse_skill_md(raw, "").1, "甲 乙");
    assert_eq!(render_skill(raw, "", "示例", "甲 乙", "内容"), raw);
    let edited = render_skill(raw, "", "示例", "新: 描述", "内容");
    assert_eq!(parse_skill_md(&edited, "").1, "新: 描述");
    assert!(edited.ends_with("metadata:\r\n  name: 副本\r\n---\r\n内容"));
}
