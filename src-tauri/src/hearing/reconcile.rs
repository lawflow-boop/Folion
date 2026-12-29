//! Compare two local transcripts. Comparison keys never become transcript text.
/// Pad only the 16 kHz input for Whisper. Never alter stored or speaker audio.
pub(super) fn short_input(samples: &[f32]) -> Vec<f32> {
    const RATE: usize = 16_000;
    const LEAD: usize = RATE * 160 / 1000;
    const PROBE: usize = RATE * 80 / 1000;
    let mut audio = Vec::with_capacity(samples.len().max(RATE));
    // A capture starting mid-answer may not have the normal 160 ms pre-roll.
    // Use spare padding only, with no time stretching or extra model call.
    if samples.len() <= RATE - LEAD && !samples.is_empty() {
        let start = &samples[..samples.len().min(PROBE)];
        let energy: f32 = start.iter().map(|v| v * v).sum();
        if energy > start.len() as f32 * 0.009_f32.powi(2) {
            audio.resize(LEAD, 0.0);
        }
    }
    audio.extend_from_slice(samples);
    audio.resize(samples.len().max(RATE), 0.0);
    audio
}

// Some short positions are acoustically indistinguishable from everyday
// expressions. Never auto-correct them or use them as evidence of agreement.
pub(super) fn check_short_position(text: &str, samples: usize) -> bool {
    if samples > 16_000 * 3 { return false; }
    let clean: String = text.chars().filter(|c| c.is_alphanumeric()).map(fold).collect();
    let body = clean.strip_prefix("我方").or_else(|| clean.strip_prefix("我们")).unwrap_or(&clean);
    body.chars().count() <= 6 && ["认可", "同意", "异议", "意义", "意见", "论可", "任可"]
        .iter().any(|ending| body.ends_with(ending))
}

pub(super) struct Decision {
    pub text: String,
    pub alternative: Option<String>,
    pub additional: Option<String>,
    pub review: Option<&'static str>,
    /// Source labels correspond to the three display slots, never to a fixed model order.
    pub sources: [String; 3],
}

pub(super) fn equivalent(left: &str, right: &str) -> bool {
    let a = key(left);
    let b = key(right);
    !a.text.is_empty() && a.text == b.text && a.numbers == b.numbers
}

fn transcript(s: &str) -> &str {
    if s.chars().any(char::is_alphanumeric) { s.trim() } else { "" }
}

const POSITION: &str = "请回听核对“异议”与“意义”";
const UNIT: &str = "请回听核对金额与人数单位";

fn ambiguity(keys: &[Key; 3]) -> Option<&'static str> {
    let any = |word: &str| keys.iter().any(|k| k.text.contains(word));
    let has_meaning = any("意义") || any("意议");
    if has_meaning && (any("异议") || keys.iter().any(|k| {
        let s = k.text.as_str();
        (s.chars().count() <= 7 && (s.ends_with("意义") || s.ends_with("意议")))
            || (s.contains("意义") && ["质证", "真实性", "合法性", "关联性", "管辖权"].iter().any(|w| s.contains(w)))
    })) {
        return Some(POSITION);
    }
    // Compare units on the same numeric occurrence. A sentence may
    // legitimately mention both headcount and money.
    for k in keys {
        for (i, value) in k.numbers.iter().enumerate() {
            let Some(count) = value.strip_suffix('人') else { continue };
            let money = keys.iter().any(|other| {
                other.numbers.get(i).and_then(|u| u.strip_suffix('元')) == Some(count)
            });
            let unclear = ["收到", "支付", "借款", "货款", "欠款", "还款", "转账"]
                .iter().any(|v| k.text.contains(&format!("{v}{count}人")));
            if money || unclear { return Some(UNIT); }
        }
    }
    None
}

pub(super) fn reconcile(draft: &str, whisper: &str) -> Decision {
    with_mandarin(draft, whisper, "", false)
}

// Never splice words or infer a missing reading. Prefer agreement between
// distinct decoders, retaining the original audio alternatives for review.
fn possible_outro(raw: &str) -> bool {
    let text: String = raw.chars().filter(|c| c.is_alphanumeric()).collect();
    let markers = ["点赞", "點贊", "訂閱", "订阅", "转发", "轉發", "打赏", "打賞", "关注频道", "支持频道"];
    markers.iter().filter(|m| text.contains(**m)).count() >= 3
        && (text.contains("请不吝") || text.contains("請不吝") || text.contains("频道") || text.contains("栏目"))
}

// A repeated clause can be a genuine statement. It is only an extra reason to
// re-listen when the streaming pass is missing or has barely decoded anything.
fn repeated_start(raw: &str) -> bool {
    let mut clauses = raw.split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty());
    let Some(first) = clauses.next() else { return false };
    let Some(next) = clauses.next() else { return false };
    let common = first.chars().zip(next.chars()).take_while(|(x,y)| x==y).count();
    common >= 3 && common * 4 >= first.chars().count() + next.chars().count()
}

fn prompt_echo(text: &str) -> bool {
    text.contains("合同效力、事实调查等内容") ||
        text.contains("中国法院民事诉讼或仲裁庭审简体中文笔录")
}

// Suppress only the extra generic flag *created by* two independent models
// agreeing on a near-identical question. Never cancel an existing risk.
pub(super) fn brief_question(text:&str)->bool {
    let item=key(text);
    (5..=16).contains(&item.text.chars().count()) && item.numbers.is_empty()
        && !item.text.contains(['不','没','否','未','无'])
        && ["谁","什么","如何","怎么","哪里","哪位","何时"].iter().any(|q|item.text.contains(q))
}

pub(super) fn safe_question_read(before:&str,after:&str)->bool {
    let (a,b)=(key(before),key(after));
    brief_question(before) && brief_question(after) && minor_question(&a,&b)
        && compare(&a,&b).is_none()
}

fn minor_question(a: &Key, b: &Key) -> bool {
    let x: Vec<_> = a.text.chars().collect();
    let y: Vec<_> = b.text.chars().collect();
    let asks = |s: &str| ["谁","什么","如何","怎么","哪里","哪位","何时"]
        .iter().any(|k| s.contains(k));
    // Even a one-character difference can switch the act under discussion.
    let actions = ["支付","交付","签收","代收","返还","退还","撤销","解除","履行","终止"];
    actions.iter().all(|verb|a.text.contains(verb)==b.text.contains(verb))
        && x.len() == y.len() && (5..=40).contains(&x.len())
        && a.numbers.is_empty() && b.numbers.is_empty()
        && asks(&a.text) && asks(&b.text)
        && x.iter().zip(&y).filter(|(l,r)| l!=r).count()==1
}

pub(super) fn with_mandarin(draft: &str, whisper: &str, candidate: &str, short: bool) -> Decision {
    let d = transcript(draft);
    let w = transcript(whisper);
    let s = if w.is_empty() && d.is_empty() { "" } else { transcript(candidate) };
    let keys = [key(w), key(s), key(d)];
    let risk = ambiguity(&keys);
    let base = if w.is_empty() { d } else { w };
    let mut review = if w.is_empty() {
        (!d.is_empty()).then_some("仅实时转写")
    } else if d.is_empty() { None } else { compare(&keys[2], &keys[0]) };
    let mut primary = base;
    if !s.is_empty() && !equivalent(s, base) {
        let conflict = compare(&keys[if w.is_empty() { 2 } else { 0 }], &keys[1]);
        let agrees_live = equivalent(d, s);
        if short || agrees_live || conflict.is_some() {
            if short || !agrees_live || conflict.is_some() || !minor_question(&keys[0], &keys[1]) {
                review = review.or(conflict).or(Some("普通话复核有分歧"));
            }
            // Never break a two-model agreement. An isolated homophone or
            // unit change is insufficient to promote a conflicting reading.
            if agrees_live || (short && risk.is_none() && !equivalent(d, w)) {
                primary = s;
            }
        }
    }
    // A fluent-sounding alternative must not turn a looping transcript into
    // an assertion about an act or its denial. Keep both original readings.
    if !s.is_empty() && (repeated_start(w) || prompt_echo(w)) &&
        !equivalent(w, s) && !equivalent(d, s) && denial_scope(&keys[0].text) != denial_scope(&keys[1].text) {
        primary = w;
        review = Some("转写疑似重复或串词，请回听核对否定表述");
    }
    // Three different reads of a short utterance merit inspection even
    // when no keyword triggered the numeric or stance-specific checks.
    if review.is_none() && !d.is_empty() && !s.is_empty() && !w.is_empty()
        && !equivalent(d,w) && !equivalent(w,s) && !equivalent(d,s)
    {
        let length = keys[0].text.chars().count().max(keys[1].text.chars().count());
        if length <= 64 {
            let edits = distance(&keys[0].text.chars().collect::<Vec<_>>(), &keys[1].text.chars().collect::<Vec<_>>());
            if edits >= 2 && edits * 5 >= length { review = Some("三次识别有分歧，请核对原声"); }
        }
    }
    if d.is_empty() && prompt_echo(w) && denial_scope(&keys[0].text) == denial_scope(&keys[1].text) {
        review = Some("可能混入转写提示词，请核对原声");
        if !s.is_empty() && !prompt_echo(s) && !possible_outro(s) && !critical_change(&keys[0], &keys[1]) {
            primary = s;
        }
    }
    // Repetitive video outros are a known decoder failure on faint speech.
    // Preserve the original as a review candidate, including genuine quotes.
    if possible_outro(w) {
        review = Some("可能混入无关字幕，请回听核对");
        if !d.is_empty() && !possible_outro(d) { primary = d; }
        else if !s.is_empty() && !possible_outro(s) { primary = s; }
    }
    let review = risk.or(review);
    let mut decision = Decision {
        text: primary.to_owned(), alternative: None, additional: None, review,
        sources: Default::default(),
    };
    for (text, label) in [(w, "Whisper"), (s, "SenseVoice"), (d, "实时字幕")] {
        if text.is_empty() { continue; }
        let slot = if equivalent(text, primary) {
            0
        } else if review.is_none() {
            continue;
        } else if decision.alternative.as_deref().is_none_or(|other| equivalent(text, other)) {
            decision.alternative.get_or_insert_with(|| text.to_owned());
            1
        } else {
            decision.additional = Some(text.to_owned());
            2
        };
        let source = &mut decision.sources[slot];
        if !source.is_empty() { source.push('、'); }
        source.push_str(label);
    }
    decision
}

impl Decision {
    pub(super) fn needs_edge_check(&self) -> bool {
        matches!(self.review, Some(POSITION | UNIT)) && self.additional.is_some()
    }

    /// An alternate framing of the same audio is not a fourth vote. It may
    /// corroborate a complete existing transcript from an independent engine.
    pub(super) fn check_edges(&mut self, trimmed: &str) {
        if !self.needs_edge_check() { return; }
        let slots = [Some(self.text.as_str()), self.alternative.as_deref(), self.additional.as_deref()];
        let Some(i) = slots.iter().position(|s| s.is_some_and(|v| equivalent(v, trimmed))) else {
            return;
        };
        if self.sources[i].contains("SenseVoice") { return; }
        self.sources[i].push_str("、SenseVoice（复听）");
        if i > 0 {
            let slot = if i == 1 { &mut self.alternative } else { &mut self.additional };
            if let Some(other) = slot {
                std::mem::swap(&mut self.text, other);
                self.sources.swap(0, i);
            }
        }
    }
}

fn fold(c: char) -> char {
    match c {
        '０'..='９' => (b'0' + (c as u32 - '０' as u32) as u8) as char,
        '〇' | '零' | '○' => '0',
        '一' | '壹' => '1',
        '二' | '两' | '兩' | '贰' | '貳' => '2',
        '三' | '叁' => '3',
        '四' | '肆' => '4',
        '五' | '伍' => '5',
        '六' | '陆' | '陸' => '6',
        '七' | '柒' => '7',
        '八' | '捌' => '8',
        '九' | '玖' => '9',
        '拾' => '十',
        '佰' => '百',
        '仟' => '千',
        '萬' => '万',
        '億' => '亿',
        '點' | '．' => '点',
        '圓' | '圆' => '元',
        '號' => '号',
        '沒' => '没',
        '無' => '无',
        '參' => '参',
        '確' => '确',
        '棄' => '弃',
        '駁' => '驳',
        '幣' => '币',
        '負' => '负',
        '歐' => '欧',
        '編' => '编',
        '簽' => '签',
        '賬' => '账',
        '發' => '发',
        '給' => '给',
        '過' => '过',
        '時' => '时',
        '歲' => '岁',
        '調' => '调',
        '見' => '见',
        '說' => '说',
        '權' => '权',
        '責' => '责',
        '務' => '务',
        '債' => '债',
        '應' => '应',
        '認' => '认',
        '異' => '异',
        '議' => '议',
        '義' => '义',
        '實' => '实',
        '屬' => '属',
        '願' => '愿',
        '證' => '证',
        '據' => '据',
        '對' => '对',
        '訴' => '诉',
        '請' => '请',
        '償' => '偿',
        '還' => '还',
        '經' => '经',
        '於' => '于',
        '轉' => '转',
        '帳' => '账',
        '為' => '为',
        '這' => '这',
        '個' => '个',
        '％' => '%',
        _ => c.to_ascii_lowercase(),
    }
}

fn unit(c: char) -> Option<u64> {
    match c {
        '十' => Some(10),
        '百' => Some(100),
        '千' => Some(1000),
        '万' => Some(10_000),
        '亿' => Some(100_000_000),
        _ => None,
    }
}

// Keep serial numbers (including leading zeros) and uncertain readings such as
// 三千五 literal. Only collapse explicit, descending place values.
fn integer(raw: &[char]) -> Option<String> {
    let mut total = 0u64;
    let mut group = 0u64;
    let mut digits = String::new();
    let mut previous = u64::MAX;
    let mut large = u64::MAX;
    for (i, &c) in raw.iter().enumerate() {
        if c.is_ascii_digit() {
            digits.push(c);
            continue;
        }
        let scale = unit(c)?;
        if scale >= 10_000 {
            if scale >= large { return None; }
            group = group.checked_add(if digits.is_empty() { 0 } else { digits.parse().ok()? })?;
            if group == 0 { return None; }
            total = total.checked_add(group.checked_mul(scale)?)?;
            group = 0;
            large = scale;
            previous = u64::MAX;
        } else {
            if scale >= previous { return None; }
            let n: u64 = if i == 0 && scale == 10 { 1 } else { digits.parse().ok()? };
            group = group.checked_add(n.checked_mul(scale)?)?;
            previous = scale;
        }
        digits.clear();
    }
    if previous == u64::MAX && large == u64::MAX { return Some(digits); }
    if digits.len() == 1 && previous != 10 { return None; }
    let rest = if digits.is_empty() { 0 } else { digits.parse().ok()? };
    Some(total.checked_add(group)?.checked_add(rest)?.to_string())
}

#[derive(Default)]
struct Key {
    text: String,
    numbers: Vec<String>,
}

fn key(input: &str) -> Key {
    let chars: Vec<_> = input.chars().filter(|c| !c.is_whitespace()).map(fold).collect();
    let mut result = Key::default();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if matches!(c, '负' | '-' | '−' | '－')
            && chars.get(i + 1).is_some_and(|n| n.is_ascii_digit() || *n == '十')
        {
            result.numbers.push("-".into());
            result.text.push('负');
            i += 1;
            continue;
        }
        if !c.is_ascii_digit() && unit(c).is_none() {
            if c.is_alphanumeric() { result.text.push(c); }
            i += 1;
            continue;
        }
        let mut raw = Vec::new();
        while i < chars.len() {
            let ch = chars[i];
            if ch.is_ascii_digit() || unit(ch).is_some() {
                raw.push(ch);
            } else if matches!(ch, '.' | '点') && chars.get(i + 1).is_some_and(char::is_ascii_digit) {
                raw.push('.');
            } else if !matches!(ch, ',' | '，')
                || chars[i + 1..].iter().take(4).take_while(|c| c.is_ascii_digit()).count() != 3
            {
                break;
            }
            i += 1;
        }
        let mut value = integer(&raw).unwrap_or_else(|| raw.iter().collect());
        result.text.push_str(&value);
        match chars.get(i) {
            Some('日' | '号') => { value.push('日'); result.text.push('日'); i += 1; }
            Some(&u @ ('年' | '月' | '元' | '人' | '角' | '分' | '%' | '天' | '期' | '倍' | '岁' | '点' | '时')) => value.push(u),
            _ => {}
        }
        result.numbers.push(value);
    }
    result
}

fn denial_scope(s: &str) -> Vec<String> {
    s.match_indices(|c: char| "不没未无否非勿莫".contains(c))
        .map(|(i, _)| s[i..].chars().take(3).collect())
        .collect()
}

fn positions(s: &str) -> Vec<&'static str> {
    let mut terms = Vec::new();
    for word in [
        "认可", "承认", "确认", "同意", "反对", "异议", "属实", "接受", "拒绝",
        "撤回", "撤诉", "放弃", "坚持", "支持", "驳回", "原告", "被告", "申请人",
        "被申请人", "不同意", "不认可", "不接受", "美元", "欧元", "人民币", "港元", "美金", "英镑", "港币", "日元", "签字", "签名", "证实",
        "付款", "收款", "借入", "借出", "以上", "以下", "超过", "少于", "多于",
    ] {
        terms.extend(s.match_indices(word).map(|(i, _)| (i, word)));
    }
    terms.sort_unstable();
    terms.into_iter().map(|(_, word)| word).collect::<Vec<_>>()
}

fn critical_change(a: &Key, b: &Key) -> bool {
    a.numbers != b.numbers || denial_scope(&a.text) != denial_scope(&b.text)
        || positions(&a.text) != positions(&b.text)
}

fn compare(a: &Key, b: &Key) -> Option<&'static str> {
    if a.numbers != b.numbers { return Some("金额、日期或数字不一致"); }
    if a.text == b.text { return None; }
    // Preserve ordering and the scope of a denial. Counting 不 alone misses
    // “原告同意，被告不同意” versus “原告不同意，被告同意”.
    if denial_scope(&a.text) != denial_scope(&b.text) {
        return Some("否定表述不一致");
    }
    if positions(&a.text) != positions(&b.text) {
        return Some("当事人、立场或关键表述不一致");
    }
    let x: Vec<_> = a.text.chars().collect();
    let y: Vec<_> = b.text.chars().collect();
    let longest = x.len().max(y.len());
    let gap = x.len().abs_diff(y.len());
    if longest <= 4 { return Some("短答内容不一致"); }
    if gap >= 6 || gap * 2 >= longest { return Some("两次转写长度差异较大，可能漏句"); }
    // Bound work on unexpected decoder output. Normal live turns are short.
    if longest > 512 { return Some("长段转写不一致"); }
    (distance(&x, &y) * 2 >= longest).then_some("两次转写内容差异较大")
}

fn distance(x: &[char], y: &[char]) -> usize {
    let mut row: Vec<_> = (0..=y.len()).collect();
    for (i, cx) in x.iter().enumerate() {
        let mut diagonal = i;
        row[0] = i + 1;
        for (j, cy) in y.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = (diagonal + usize::from(cx != cy)).min(1 + row[j].min(above));
            diagonal = above;
        }
    }
    row[y.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_audio_retains_every_input_sample() {
        for n in [0, 1, 8000, 13440, 13441, 15999, 16000, 21000] {
            let samples = vec![0.125; n];
            let audio = short_input(&samples);
            let start = if n > 0 && n <= 13440 { 2560 } else { 0 };
            assert_eq!(audio.len(), n.max(16000));
            assert!(audio[..start].iter().all(|x| *x == 0.0));
            assert_eq!(&audio[start..start + n], &samples);
            assert!(audio[start + n..].iter().all(|x| *x == 0.0));
        }
        let with_pre_roll = [vec![0.001; 2560], vec![0.1; 7000]].concat();
        assert_eq!(&short_input(&with_pre_roll)[..with_pre_roll.len()], &with_pre_roll);
    }

    #[test]
    fn single_pass_and_empty() {
        assert_eq!(reconcile("我方同意", "").review, Some("仅实时转写"));
        assert_eq!(reconcile(" 我方同意 ", " ").text, "我方同意");
        assert_eq!(reconcile("", "同意。").review, None);
        assert_eq!(reconcile("", "").text, "");
        assert_eq!(reconcile("有异议", "。").text, "有异议");
        assert_eq!(reconcile("有异议", "。").review, Some("仅实时转写"));
        assert_eq!(reconcile("", "。").text, "");
    }

    #[test]
    fn equivalent_numbers_and_script_keep_whisper_verbatim() {
        for (draft, final_text) in [
            ("二〇二五年十二月三十一日支付三十万元", "2025年12月31號，支付30萬元。"),
            ("已付三十万元", "已付300,000元。"),
            ("我方没有异议", "我方沒有異議。"),
            ("两万三千五百元", "２３５００元"),
            ("三点五万元", "3.5萬元"),
            ("编号零零三", "編號003"),
            ("不同意调解", "不同意調解。"),
            ("三十万元", "300，000元"),
            ("负三万元", "-30,000元"),
        ] {
            let d = reconcile(draft, final_text);
            assert_eq!(d.text, final_text);
            assert_eq!(d.review, None, "{draft}");
            assert_eq!(d.alternative, None);
        }
    }

    #[test]
    fn preserve_both_for_substantive_differences() {
        for (draft, final_text) in [
            ("原告同意，被告不同意", "原告不同意，被告同意"),
            ("账户余额负三万元", "账户余额三万元"),
            ("款项合计超过三十万元", "款项合计三十万元"),
            ("我方已付款", "我方已收款"),
            ("有异议", "有意义"),
            ("已经支付三十万美元", "已经支付30万欧元"),
            ("我方不同意调解", "我方同意调解"),
            ("申请人认可该证据", "申请人否认该证据"),
            ("原告陈述如下", "被告陈述如下"),
            ("我方坚持全部诉讼请求", "我方撤回全部诉讼请求"),
            ("已还三十万元", "已还30元"),
            ("定于三月十五日", "定于3月16日"),
            ("付款期限为三年", "付款期限為3月"),
            ("已经支付三点五万元", "已经支付35万元"),
            ("账号尾号零零三", "账号尾号3"),
            ("我们已经提交书面意见请法庭核对附件", "我们已经提交书面意见"),
            ("现在休庭", "继续举证"),
        ] {
            let d = reconcile(draft, final_text);
            assert!(d.review.is_some(), "{draft}");
            assert_eq!(d.alternative.as_deref(), Some(draft));
            assert_eq!(d.text, final_text);
        }
    }
}

#[test]
fn never_treat_a_homophone_as_a_confirmed_position() {
    for line in ["我方有意义。","无异议。","同意","不認可","没有异议。","不同意。"] {
        assert!(check_short_position(line, 32_000), "{line}");
    }
    assert!(!check_short_position("同意先核对原件再发表意见。", 30_000));
    assert!(!check_short_position("有意义。", 64_000));
}

#[test]
fn third_candidate_cannot_turn_a_dispute_into_an_assumed_fact() {
    let reply = with_mandarin("图认可", "无论可", "不认可。", true);
    assert_eq!(reply.text, "不认可。");
    assert!(reply.review.is_some());
    assert_eq!(reply.alternative.as_deref(), Some("无论可"));
    assert_eq!(reply.additional.as_deref(), Some("图认可"));
    let value = with_mandarin("已收三十万元", "已收13万元", "已收30万元。", false);
    assert_eq!(value.text, "已收30万元。");
    assert_eq!(value.alternative.as_deref(), Some("已收13万元"));
    assert!(value.review.is_some());
    assert!(value.additional.is_none());
    let same = with_mandarin("已收三十万元", "已收30万元。", "已收30万美元", false);
    assert_eq!(same.text, "已收30万元。");
    assert!(same.review.is_some());
    assert!(with_mandarin("", "", "嗯。", true).text.is_empty());
    assert!(with_mandarin("没有", "没有。", "没有", true).additional.is_none());
}

#[test]
fn homophones_are_never_inferred_from_the_setting() {
    let mut same = with_mandarin("有意义", "有意义。", "有異議。", true);
    assert_eq!(same.review, Some(POSITION));
    assert_eq!(same.text, "有意义。");
    assert_eq!(same.alternative.as_deref(), Some("有異議。"));
    assert_eq!(same.sources, ["Whisper、实时字幕", "SenseVoice", ""]);
    same.check_edges("有异议");
    assert_eq!(same.text, "有意义。");
    let only = reconcile("", "這個沒有意義。");
    assert_eq!(only.review, Some(POSITION));
    assert_eq!(only.alternative, None);
    assert_eq!(only.sources, ["Whisper", "", ""]);
    assert!(reconcile("这对双方都有实际意义", "这对双方都有实际意义。").review.is_none());
}

#[test]
fn a_recheck_can_support_an_independent_complete_answer_only() {
    let mut d = with_mandarin("无异议", "喂", "无意义。", true);
    assert!(d.needs_edge_check());
    d.check_edges("无意义");
    assert_eq!(d.text, "喂");
    d.check_edges("有异议");
    assert_eq!(d.text, "喂");
    d.check_edges("無異議。");
    assert_eq!(d.text, "无异议");
    assert_eq!(d.sources, ["实时字幕、SenseVoice（复听）", "SenseVoice", "Whisper"]);
    assert_eq!(d.alternative.as_deref(), Some("无意义。"));
    assert_eq!(d.additional.as_deref(), Some("喂"));
    assert_eq!(d.review, Some(POSITION));
}

#[test]
fn yuan_and_people_do_not_override_evidence_in_either_direction() {
    let live = "没有收到三十万元只收到十三万元";
    let whisper = "没有收到30万人,只收到13万人。";
    let mixed = "没有收到30万人，只收到13万元。";
    let mut d = with_mandarin(live, whisper, mixed, false);
    assert_eq!(d.review, Some(UNIT));
    assert_eq!(d.text, whisper);
    d.check_edges("没有收到30万元，只收到13万元。");
    assert_eq!(d.text, live);
    assert_eq!(d.review, Some(UNIT));
    assert_eq!(d.additional.as_deref(), Some(whisper));
    let mut crowd = with_mandarin("到场三万人", "到场3万元", "到场三万名", false);
    crowd.check_edges("到场3万人");
    assert_eq!(crowd.text, "到场三万人");
    assert_eq!(crowd.review, Some(UNIT));
    let normal = reconcile("会场有三万人", "会场有3万人。");
    assert!(normal.review.is_none());
    assert_eq!(normal.text, "会场有3万人。");
    assert_eq!(normal.sources, ["Whisper、实时字幕", "", ""]);
    assert!(reconcile("三人共支付五万元", "3人共支付5万元").review.is_none());
    let no_other = reconcile("收到三十万人", "收到30万人");
    assert_eq!(no_other.review, Some(UNIT));
    assert!(no_other.alternative.is_none());
}

#[test]
fn unrelated_outro_never_becomes_a_verified_statement() {
    let stray = "请不吝点赞、订阅、转发、打赏支持某栏目";
    let alt = with_mandarin("请核对回单",stray,"请核对银行回单",false);
    assert!(alt.review.is_some());
    assert_eq!(alt.text,"请核对回单");
    assert_eq!(alt.alternative.as_deref(),Some(stray));
    assert!(reconcile("",stray).review.is_some());
    assert!(!possible_outro("原告转发了订阅号的内容，请问对方是否点赞？"));
}

#[test]
fn partial_prompt_and_three_way_disagreement_are_not_facts() {
    let risk = with_mandarin("交给仓库的表单", "交给仓库的保单", "交给仓库的回执", false);
    assert_eq!(risk.review,Some("三次识别有分歧，请核对原声"));
    assert!(risk.alternative.is_some() && risk.additional.is_some());
    assert!(reconcile("","合同效力、事实调查等内容。").review.is_some());
    assert!(reconcile("本案由双方签订合同","本案由双方签订合同。").review.is_none());
}

impl Decision {
    // A second framing is a stability check, not another independent vote.
    pub(super) fn needs_stability_check(&self, score: Option<f32>) -> bool {
        if self.review.is_none() || self.sources[0] != "Whisper" || self.sources[1] != "SenseVoice"
            || self.needs_edge_check() || !score.is_some_and(|p| (0.0..0.84).contains(&p)) {
            return false;
        }
        let Some(other) = &self.alternative else { return false };
        let Some(draft) = &self.additional else { return false };
        if !(6..=64).contains(&other.chars().count()) || possible_outro(other) || prompt_echo(other) {
            return false;
        }
        let a = key(&self.text);
        let b = key(other);
        if !a.numbers.is_empty() || !b.numbers.is_empty() || critical_change(&a, &b) { return false; }
        // Require the live signal to support at least as much of this
        // candidate as it does the primary. No synthetic text is assembled.
        let chars = |s: &str| s.chars().take(128).collect::<Vec<_>>();
        let z = chars(&key(draft).text);
        z.len() >= 4 && distance(&z, &chars(&b.text)) <= distance(&z, &chars(&a.text))
    }

    pub(super) fn check_stability(&mut self, repeated: &str, score: Option<f32>) {
        if !self.needs_stability_check(score) { return; }
        if let Some(next) = self.alternative.as_mut().filter(|s| equivalent(s, repeated)) {
            std::mem::swap(&mut self.text, next);
            self.sources.swap(0, 1);
            self.sources[0] = "SenseVoice（复听一致）".into();
        }
    }

    // Only change the ordering of verbatim, already flagged alternatives.
    // A weak decoder must never erase a denial, introduce an unsupported
    // financial unit, or silently accept a change of legal position.
    pub(super) fn rank_uncertain(&mut self, draft:&str, whisper:&str, candidate:&str, score:Option<f32>) {
        if self.review.is_none() || self.needs_edge_check() || equivalent(draft,whisper)
            || equivalent(whisper,candidate) || !equivalent(&self.text,whisper)
            || !score.is_some_and(|p| p < 0.84) { return; }
        let Some(other) = self.alternative.as_ref() else { return; };
        if !equivalent(other,candidate) || possible_outro(candidate) { return; }
        let original = key(whisper);
        let alt = key(candidate);
        let count = alt.text.chars().count();
        if !(6..=60).contains(&count) || key(draft).text.chars().count()*2 > count { return; }
        if critical_change(&original, &alt) { return; }
        if let Some(next)=self.alternative.as_mut() {
            std::mem::swap(&mut self.text,next);
            self.sources.swap(0,1);
        }
    }
}

#[test]
fn acoustic_score_can_only_reorder_safe_pending_candidates() {
    for (w,s) in [("这笔货款已经收到。","这笔货款没有收到。"),
        ("已经收取三十万元。","已经收取三十万美元。"),("同意调解。","不同意调解。"),
        ("收到三十万元。","收到十三万元。")] {
        let mut d=with_mandarin("",w,s,false);
        d.rank_uncertain("",w,s,Some(0.35));
        assert_eq!(d.text,w);
        assert!(d.review.is_some());
    }
    let (w,s)=("合同明天由车站送达。","请提供完整的银行流水。");
    let mut d=with_mandarin("",w,s,false);
    d.rank_uncertain("",w,s,Some(0.95));
    assert_eq!(d.text,w);
    d.rank_uncertain("",w,s,Some(0.51));
    assert_eq!(d.text,s);
    assert!(d.review.is_some());
    assert_eq!(d.alternative.as_deref(),Some(w));
    assert_eq!(d.sources[0],"SenseVoice");
}

#[test]
fn loop_or_prompt_never_promotes_an_unsupported_denial() {
    for text in ["今天上午、今天上午", "合同效力、事实调查等内容。"] {
        let s = "原件没有签字。";
        let mut d = with_mandarin("", text, s, false);
        d.rank_uncertain("", text, s, Some(0.35));
        d.check_stability(s, Some(0.35));
        assert_eq!(d.text, text);
        assert_eq!(d.alternative.as_deref(), Some(s));
        assert!(d.review.unwrap().contains("否定"));
    }
    let d = with_mandarin("", "合同效力、事实调查等内容。", "请核对实际交付记录。", false);
    assert_eq!(d.text, "请核对实际交付记录。");
    assert!(d.review.is_some());
    assert_eq!(d.sources[1], "Whisper");
}

#[test]
fn near_identical_questions_still_require_review_on_substantive_changes() {
    let d = with_mandarin("由谁负责收货", "由谁负责收获", "由谁负责收货？", false);
    assert!(d.review.is_none());
    assert_eq!(d.text, "由谁负责收货？");
    for (a,b) in [
        ("由谁支付三万元","由谁支付五万元"), ("谁同意调解","谁反对调解"),
        ("谁没有收货","谁没有收款"), ("谁收取了美元","谁收取了欧元"),
        ("谁在原件签名", "谁在原件签字"),
    ] {
        assert!(with_mandarin(a,b,a,false).review.is_some());
    }
}

#[test]
fn isolated_question_reread_never_changes_units_or_stance() {
    assert!(safe_question_read("由谁负责收获","由谁负责收货"));
    assert!(!safe_question_read("请问谁付款三万元","请问谁付款五万元"));
    assert!(!safe_question_read("请问谁不同意","请问谁都同意"));
    assert!(!safe_question_read("一会开始宣读","一会开始宣讲"));
    assert!(!safe_question_read("何时完成交付","何时完成支付"));
}
