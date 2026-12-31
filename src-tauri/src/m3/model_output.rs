// A model response is not evidence of source verification. Keep the docket
// allowlist separate from the prompt, excerpts, model text and tool output.
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

static DOCKET: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    r"\([0-9零〇一二三四五六七八九]{4}\)[\x{3400}-\x{9fff}0-9a-z〇·之\-]{1,42}?号"
).unwrap());
static AUTHORITY: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    r"(?:指导性?|公报|典型)案例[:：]?\(?第?[零〇一二三四五六七八九十百千万0-9]+|(?:《[^《》]{1,120}?(?:法典|法|条例|解释|办法|规定|细则|规章|规则|决定)》|民法典|[\x{3400}-\x{9fff}]{1,24}法)第[零〇一二三四五六七八九十百千万两0-9]+条"
).unwrap());

fn visible(c: &char) -> bool {
    !c.is_whitespace() && !c.is_control() &&
        !matches!(c, '*' | '_' | '`' | '\u{ad}' | '\u{200b}'..='\u{200f}' |
            '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
}

pub(super) fn compact(text: &str) -> String {
    text.chars().filter(visible)
        .map(|c| match c {
            '（' => '(', '）' => ')',
            '０'..='９' => (b'0'+(c as u32 - '０' as u32) as u8) as char,
            _ => c.to_ascii_lowercase(),
        }).collect()
}

// Keep separators outside docket numbers intact so adjacent amounts cannot
// become one number. Map normalized matches back to original byte boundaries.
pub(super) fn without_own_dockets(text: &str, own: &[String]) -> String {
    if own.is_empty() || !text.contains(['(', '（']) {
        return text.to_owned();
    }
    let value = compact(text);
    let offsets: Vec<_> = text.char_indices()
        .filter(|(_, c)| visible(c))
        .map(|(i, c)| i..i + c.len_utf8())
        .collect();
    let mut result = String::new();
    let mut start = 0;
    for hit in DOCKET.find_iter(&value) {
        if !own.iter().any(|id| compact(id) == hit.as_str()) {
            continue;
        }
        let begin = offsets[value[..hit.start()].chars().count()].start;
        let end = offsets[value[..hit.end()].chars().count() - 1].end;
        result.push_str(&text[start..begin]);
        result.push(' ');
        start = end;
    }
    result.push_str(&text[start..]);
    result
}

pub(super) fn review(text: &str, own: &[String]) -> Result<(), String> {
    let value = compact(text);
    let external = DOCKET.find_iter(&value).find(|m| {
        let suffix = m.as_str().split_once(')').unwrap().1;
        let numeric = |c: char| c.is_ascii_digit() || "零〇一二三四五六七八九十百千万两".contains(c);
        suffix.chars().any(numeric) &&
        suffix.chars().any(|c| c.is_alphabetic() && c != '号' && !numeric(c)) &&
        !own.iter().any(|id| compact(id) == m.as_str())
    });
    if let Some(hit) = external.or_else(|| AUTHORITY.find(&value)) {
        return Err(format!("检测到尚未核验的引用「{}」。未保存为正式答复或生成 Word，请核对原文后重试。",hit.as_str()));
    }
    Ok(())
}

const INCOMPLETE: &str = "模型输出不完整，未保存为答复或生成文书，请重试";

pub(super) fn check_stop(value: &Value) -> Result<bool, String> {
    let reason = value["choices"][0]["finish_reason"].as_str()
        .or_else(|| value["stop_reason"].as_str())
        .or_else(|| value["delta"]["stop_reason"].as_str());
    match reason {
        Some("stop" | "end_turn" | "stop_sequence") => Ok(true),
        None | Some("") => Ok(false),
        // An error or an unknown provider stop is not superseded by [DONE].
        Some(_) => Err(INCOMPLETE.into()),
    }
}

// The preview cursor is independent of the full buffer used for final review.
#[derive(Default)]
pub(super) struct Stream {
    text: String,
    sent: usize,
    hidden: bool,
    plain: String,
    finished: bool,
    saw_data: bool,
}

impl Stream {
    pub fn preview_delta(&mut self, redline: bool) -> &str {
        if self.hidden { return ""; }
        let unsent = &self.text[self.sent..];
        // Redline requests end with a machine-readable block. Even when
        // its delimiter spans frames, only prose belongs in the preview.
        let visible = if redline {
            const MARKER: &str = "<<<REDLINE_EDITS>>>";
            if let Some((prefix, _)) = unsent.split_once(MARKER) {
                self.hidden = true;
                prefix
            } else {
                let held = (1..MARKER.len()).rev()
                    .find(|&n| unsent.ends_with(&MARKER[..n])).unwrap_or(0);
                &unsent[..unsent.len() - held]
            }
        } else { unsent };
        self.sent += visible.len();
        visible
    }

    pub fn line(&mut self, line: &str, anthropic: bool) -> Result<(), String> {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with([':', '#']) ||
            line.starts_with("event:") || line.starts_with("id:") || line.starts_with("retry:") {
            return Ok(());
        }
        let Some(data) = line.strip_prefix("data:").map(str::trim) else {
            self.plain.push_str(line);
            return Ok(());
        };
        if data.is_empty() { return Ok(()); }
        self.saw_data = true;
        if data == "[DONE]" {
            self.finished = true;
            return Ok(());
        }
        let value: Value = serde_json::from_str(data).map_err(|_| INCOMPLETE.to_string())?;
        if let Some(error) = super::ai_runtime::model_response_error(&value) { return Err(error); }
        let stop = check_stop(&value)?;
        let content = &value["choices"][0]["delta"]["content"];
        if !anthropic && !content.is_null() && !content.is_string() {
            return Err(INCOMPLETE.into());
        }
        let delta = if anthropic {
            value["delta"]["text"].as_str().or_else(|| value["content_block"]["text"].as_str())
        } else {
            value["choices"][0]["delta"]["content"].as_str()
        };
        if let Some(chunk) = delta.filter(|s| !s.is_empty()) {
            if self.finished { return Err(INCOMPLETE.into()); }
            self.text.push_str(chunk);
        }
        self.finished |= stop || value["type"] == "message_stop";
        Ok(())
    }

    pub fn finish(self, success: bool, anthropic: bool) -> Result<String, String> {
        if !success { return Err(INCOMPLETE.into()); }
        if !self.saw_data && !self.plain.is_empty() {
            return super::ai_runtime::parse_model_response(&self.plain, anthropic);
        }
        if !self.finished || self.text.trim().is_empty() || !self.plain.is_empty() {
            return Err(INCOMPLETE.into());
        }
        Ok(self.text.trim().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SAMPLE: &str = r#"data: {"choices":[{"delta":{"content":"模拟正文"}}]}"#;

    #[test]
    fn gate28_split_citations_and_own_number() {
        let own = vec!["(2099)示初1号".into()];
        assert!(review("本案（２０９９）示初1号", &own).is_ok());
        assert!(review("本案（２０９９）示初1号，另案（2099）示\n初2号", &own).is_err());
        assert!(review("指**导**案例第９９９号", &own).is_err());
        assert!(review("《虚构示例法》 第\u{200b}十条", &own).is_err());
        assert!(review("《虚构示例合同》第十条", &own).is_ok());
    }

    #[test]
    fn gate28_transport_and_finish_are_both_required() {
        for (ok, end) in [(false,true),(true,false),(true,true)] {
            let mut s=Stream::default();
            s.line(SAMPLE,false).unwrap();
            if end {s.line("data: [DONE]",false).unwrap();}
            assert_eq!(s.finish(ok,false).is_ok(),ok && end);
        }
        let mut s=Stream::default();
        s.line(SAMPLE,false).unwrap();
        assert!(s.line(r#"data: {"choices":[{"finish_reason":"length"}]}"#,false).is_err());
        assert!(s.line("data: {bad",false).is_err());
        let mut alt=Stream::default();
        alt.line(r#"data: {"type":"content_block_delta","delta":{"text":"模拟"}}"#,true).unwrap();
        alt.line(r#"data: {"type":"message_stop"}"#,true).unwrap();
        assert_eq!(alt.finish(true,true).unwrap(),"模拟");
    }
}

#[cfg(test)]
mod stream_regressions {
    use super::*;
    #[test]
    fn u014_preview_is_incremental_and_redline_payload_stays_private() {
        for redline in [false, true] {
            let mut s = Stream::default();
            let parts = ["第一段", "。\n第二段", "说明<", "<<REDLINE_", "EDITS>>>[]"];
            let mut preview = String::new();
            for (i, part) in parts.iter().enumerate() {
                let frame = serde_json::json!({"choices":[{"delta":{"content":part}}]});
                s.line(&format!("data: {frame}"), false).unwrap();
                preview.push_str(s.preview_delta(redline));
                assert_eq!(s.preview_delta(redline), "");
                if i == 0 { assert_eq!(preview, "第一段"); }
            }
            assert_eq!(preview, if redline { "第一段。\n第二段说明".to_string() } else { parts.concat() });
            s.line("data: [DONE]", false).unwrap();
            assert_eq!(s.finish(true, false).unwrap(), parts.concat());
        }
        let mut s = Stream::default();
        s.line(r#"data: {"type":"content_block_delta","delta":{"text":"模拟"}}"#, true).unwrap();
        assert_eq!(s.preview_delta(false), "模拟");
        assert!(s.finish(false,true).is_err());
    }

    #[test]
    fn u014_literal_comparison_does_not_stop_redline_prose() {
        let mut s = Stream::default();
        let mut visible = String::new();
        for part in ["期限 < 30 天", "，应核对。<<", "<REDLINE_EDITS>>>[]"] {
            let frame = serde_json::json!({"choices":[{"delta":{"content":part}}]});
            s.line(&format!("data: {frame}"), false).unwrap();
            visible.push_str(s.preview_delta(true));
        }
        assert_eq!(visible, "期限 < 30 天，应核对。");
    }

    #[test]
    fn u015_error_reason_with_done_is_not_a_completed_answer() {
        let mut stream = Stream::default();
        stream.line(r#"data: {"choices":[{"delta":{"content":"半句"}}]}"#, false).unwrap();
        let result = stream.line(r#"data: {"choices":[{"finish_reason":"error"}]}"#,false)
            .and_then(|_|stream.line("data: [DONE]",false))
            .and_then(|_|stream.finish(true,false));
        assert!(result.is_err());
    }
    #[test]
    fn u016_chinese_serial_is_not_exempt_from_citation_review() {
        assert!(review("援引（2099）示民初一二三号", &[]).is_err());
        assert!(review("模拟合同（2099）1号仓库", &[]).is_ok());
        assert!(review("（二〇九九）示民初一〇二号", &[]).is_err());
    }
}
