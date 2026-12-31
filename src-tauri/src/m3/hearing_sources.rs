//! Local hearing references. Only the owner-checked m2 index is eligible.
use crate::m2::{self, IndexedDocRecord, KnowledgeSearchHit};
use regex::Regex;
use std::os::unix::fs::MetadataExt;
use std::sync::{Arc, LazyLock, Mutex};
use std::{fs, io};

type Docs = Arc<Vec<IndexedDocRecord>>;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    dev: u64,
    ino: u64,
    len: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

fn stamp(case_id: &str) -> Result<Option<Stamp>, String> {
    let index = crate::app_support_dir()?.join("index");
    let owner = index.join(super::safe_slug(case_id));
    let file = owner.join("index.json");
    for path in [&index, &owner, &file] {
        match fs::symlink_metadata(path) {
            Ok(m) if m.is_symlink() => return Err("本案索引路径不安全".into()),
            Ok(m) if path == &file && m.is_file() => return Ok(Some(Stamp {
                dev: m.dev(), ino: m.ino(), len: m.len(),
                modified: (m.mtime(), m.mtime_nsec()), changed: (m.ctime(), m.ctime_nsec()),
            })),
            Ok(m) if m.is_dir() && path != &file => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            _ => return Err("无法读取本案索引".into()),
        }
    }
    Ok(None)
}

struct Session {
    case_id: String,
    generation: Arc<()>,
    index: Option<(Stamp, Docs)>,
}

// A session is explicitly opened by warm and dropped by clear. A slow
// loader must not repopulate a closed session or overwrite the next one.
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

pub(super) fn clear(case_id: &str) {
    let mut session = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    if session.as_ref().is_some_and(|s| s.case_id == case_id) {
        *session = None;
    }
}

pub(super) fn warm(case_id: &str) -> Result<(), String> {
    if case_id.trim().is_empty() { return Err("缺少案件编号".into()); }
    let next = Session { case_id: case_id.into(), generation: Arc::new(()), index: None };
    *SESSION.lock().map_err(|_| "无法预热本案索引")? = Some(next);
    match load(case_id)? {
        Some((_, docs)) if docs.iter().any(|d| d.paragraphs.iter().any(|p| !p.trim().is_empty())) => Ok(()),
        _ => Err("本案暂无可检索的正文".into()),
    }
}

fn load(case_id: &str) -> Result<Option<(Stamp, Docs)>, String> {
    const LIMIT: u64 = 32 * 1024 * 1024;
    let version = stamp(case_id);
    let ticket = {
        let mut session = SESSION.lock().map_err(|_| "无法读取本案索引")?;
        if let Some(s) = session.as_mut().filter(|s| s.case_id == case_id) {
            if let Some((v, docs)) = &s.index {
                if version == Ok(Some(*v)) { return Ok(Some((*v, docs.clone()))); }
                s.index = None;
            }
            Some(s.generation.clone())
        } else { None }
    };
    let Some(v) = version? else { return Ok(None) };
    // No I/O under the session lock. Large cases remain searchable on
    // demand without pinning their text in memory for the entire hearing.
    let mut records = m2::load_indexed_docs(case_id)?;
    records.retain(eligible);
    let docs = Arc::new(records);
    if stamp(case_id)? != Some(v) { return Err("本案索引已更新，请重新检索".into()); }
    if let Some(ticket) = ticket.filter(|_| v.len <= LIMIT) {
        let mut session = SESSION.lock().map_err(|_| "无法预热本案索引")?;
        if let Some(s) = session.as_mut().filter(|s| Arc::ptr_eq(&s.generation, &ticket)) {
            s.index = Some((v, docs.clone()));
        }
    }
    Ok(Some((v, docs)))
}

pub(super) fn sources(case_id: &str, text: &str) -> Result<Vec<KnowledgeSearchHit>, String> {
    if case_id.trim().is_empty() || text.trim().is_empty() { return Ok(vec![]); }
    let Some(query) = Query::new(text) else { return Ok(vec![]) };
    let Some((v, docs)) = load(case_id)? else { return Ok(vec![]) };
    let hits = search(&docs, query);
    if stamp(case_id)? != Some(v) { return Err("本案索引已更新，请重新检索".into()); }
    Ok(hits)
}

fn eligible(doc: &IndexedDocRecord) -> bool {
    if doc.status != "indexed" || doc.ocr_error.is_some()
        || doc.rel_path.rsplit('/').next() != Some(doc.file_name.as_str())
        || doc.rel_path.contains(['\\', ':']) || doc.rel_path.chars().any(char::is_control)
    {
        return false;
    }
    doc.rel_path.split('/').all(|part| {
        !part.trim().is_empty() && !part.trim_start().starts_with(['.', '~'])
            && !matches!(part.to_ascii_lowercase().as_str(),
                "agents.md" | "claude.md" | "gemini.md" | "材料索引.md" | "材料文本"
                | "node_modules" | "旧" | "备份" | "回收站" | "废纸篓" | "临时文件")
            && !part.contains("（旧）") && !part.contains("(旧)")
    })
}

// Compare monetary values as integers in fen. Never replace text in a source.
// Currency units are required so dates and account numbers cannot match prices.
static MONEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    concat!(
        r"(?:人民币|[￥¥])[ \t　]*[0-9０-９]+(?:[,，][0-9０-９]{3})*(?:[.．][0-9０-９]+)?[ \t　]*[万萬亿億]?[元块]?",
        r"|[0-9０-９零〇一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾佰仟]",
        r"(?:[0-9０-９零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億.点．]|[,，][0-9０-９]{3})*",
        r"(?:[ \t　]*[万萬亿億])?[ \t　]*(?:元|块|万|萬|亿|億)"
    )
).unwrap());

// A bare 万/亿 is common in speech. Do not silently interpret foreign
// currency, units of goods, or a negative entry as a positive RMB amount.
fn rmb(text: &str, m: regex::Match<'_>) -> Option<i64> {
    let before = text[..m.start()].trim_end();
    let after = text[m.end()..].trim_start();
    if before.ends_with(['-', '−', '$', '＄', '€', '£'])
        || ["美元", "美金", "港币", "港元", "日元", "欧元", "英镑", "USD", "HKD", "EUR"]
            .iter().any(|unit| before.ends_with(unit) || after.starts_with(unit))
        || (m.as_str().ends_with(['万', '萬', '亿', '億'])
            && after.starts_with(['件', '人', '吨', '股', '份', '台', '张', '套', '个', '平']))
    {
        return None;
    }
    amount(m.as_str())
}

fn amount(raw: &str) -> Option<i64> {
    if raw.len() > 128 { return None; }
    let raw = raw.strip_prefix("人民币").unwrap_or(raw).trim_start_matches(['￥', '¥']);
    let mut s = String::new();
    for c in raw.chars().filter(|c| !c.is_whitespace()) {
        let c = match c {
            '０'..='９' => char::from_digit(c as u32 - '０' as u32, 10)?,
            '〇' | '零' => '0', '壹' | '一' => '1', '贰' | '二' | '两' => '2',
            '叁' | '三' => '3', '肆' | '四' => '4', '伍' | '五' => '5',
            '陆' | '六' => '6', '柒' | '七' => '7', '捌' | '八' => '8',
            '玖' | '九' => '9', '拾' => '十', '佰' => '百', '仟' => '千',
            '萬' => '万', '億' => '亿', '，' => ',', '．' | '点' => '.', _ => c,
        };
        s.push(c);
    }
    let s = s.trim_end_matches(['元', '块']);
    let (num, scale) = if let Some(n) = s.strip_suffix('万') {
        (n, 1_000_000)
    } else if let Some(n) = s.strip_suffix('亿') {
        (n, 10_000_000_000)
    } else { (s, 100) };
    if num.is_ascii() {
        let (integer, fraction) = num.split_once('.').unwrap_or((num, ""));
        let mut groups = integer.split(',');
        let head = groups.next()?;
        if integer.contains(',') && (head.len() > 3 || groups.any(|group| group.len() != 3)) {
            return None;
        }
        let digits = format!("{}{fraction}", integer.replace(',', "")).parse::<i64>().ok()?;
        let divisor = 10_i64.checked_pow(fraction.len() as u32)?;
        let fen = digits.checked_mul(scale)?;
        return (fen % divisor == 0).then_some(fen / divisor);
    }
    let mut total = 0_i64;
    let mut section = 0_i64;
    let mut number = 0_i64;
    for c in num.chars() {
        match c {
            '十' | '百' | '千' => {
                let multiplier = match c { '十' => 10, '百' => 100, _ => 1000 };
                section = section.checked_add(number.max(1).checked_mul(multiplier)?)?;
                number = 0;
            }
            '万' | '亿' => {
                let multiplier = if c == '万' { 10_000 } else { 100_000_000 };
                total = total.checked_add(section.checked_add(number)?.checked_mul(multiplier)?)?;
                section = 0;
                number = 0;
            }
            _ => number = number.checked_mul(10)?.checked_add(c.to_digit(10)? as i64)?,
        }
    }
    total.checked_add(section)?.checked_add(number)?.checked_mul(scale)
}

// Keep the original byte range. Only a complete date can be an anchor,
// and it must be valid on the Gregorian calendar. Do not interpret bare
// eight-digit amounts, partial dates or the suffix of a longer identifier.
static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(concat!(
    r"([0-9０-９零〇○一二三四五六七八九]{4})[ \t　]*([年./．／－-])[ \t　]*",
    r"([0-9０-９零〇一二三四五六七八九十]{1,3})[ \t　]*([月./．／－-])[ \t　]*",
    r"([0-9０-９零〇一二三四五六七八九十]{1,3})(?:[ \t　]*([日号號]))?"
)).unwrap());

fn date_value(text: &str, cap: &regex::Captures<'_>) -> Option<chrono::NaiveDate> {
    let full = cap.get(0)?;
    let numeric = |c: char| c.is_numeric() || "〇○零一二三四五六七八九十百千万亿".contains(c);
    if text[..full.start()].ends_with(numeric) { return None; }
    if &cap[2] == "年" {
        if &cap[4] != "月" || cap.get(6).is_none() { return None; }
    } else {
        let tail = &text[full.end()..];
        if cap[2] != cap[4] || (cap.get(6).is_none() && tail.starts_with(numeric))
            || tail.trim_start().starts_with(['元', '角', '分', '块', '%', '％', '万', '亿'])
        {
            return None;
        }
    }
    fn number(token: &str, year: bool) -> Option<u32> {
        let mut digits = String::new();
        for c in token.chars() {
            digits.push(match c {
                '０'..='９' => char::from_digit(c as u32 - '０' as u32, 10)?,
                '〇' | '○' | '零' => '0',
                '十' | '0'..='9' => c,
                _ => char::from_digit("一二三四五六七八九".chars().position(|v| v == c)? as u32 + 1, 10)?,
            });
        }
        if let Some((tens, ones)) = digits.split_once('十') {
            let tens = match tens { "" => 1, "2" => 2, "3" => 3, _ => return None };
            let ones = match ones { "" => 0, s if s.len() == 1 && s != "0" => s.parse::<u32>().ok()?, _ => return None };
            Some(tens * 10 + ones)
        } else if year || digits.len() <= 2 {
            digits.parse().ok()
        } else { None }
    }
    let year = number(&cap[1], true)?;
    if year < 1000 { return None; }
    chrono::NaiveDate::from_ymd_opt(year as i32, number(&cap[3], false)?, number(&cap[5], false)?)
}

pub(super) fn rmb_spans(text: &str) -> Vec<(std::ops::Range<usize>, i64)> {
    MONEY.find_iter(text).filter_map(|m| rmb(text, m).map(|v| (m.range(), v))).collect()
}

pub(super) fn date_spans(text: &str) -> Vec<(std::ops::Range<usize>, chrono::NaiveDate)> {
    DATE.captures_iter(text)
        .filter_map(|cap| Some((cap.get(0)?.range(), date_value(text, &cap)?)))
        .collect()
}

const TOPICS: &[&[&str]] = &[
    &["货款", "货物价款"], &["支付", "付款", "汇款", "转账", "打款", "汇入"],
    &["收款", "收到", "收讫", "到账", "入账"], &["借款", "借条", "借贷"],
    &["偿还", "归还", "还款", "清偿"], &["欠款", "尚欠", "未付"],
    &["利息", "计息", "利率"], &["违约金", "滞纳金"], &["签名", "签字", "签署"],
    &["盖章", "印章", "公章"], &["交付", "交货", "送货"],
    &["解除", "解约"], &["发票", "开票"], &["催款", "催收", "催告"],
    &["对账", "结算"], &["委托", "授权"], &["担保", "保证人"],
    &["合同", "协议"], &["损失", "赔偿"], &["验收", "验货"],
];
// A single concrete subject can be useful even in a two-character question.
// Procedural roles and generic words such as "仲裁" alone are not subjects.
const SPECIFIC: &[&[&str]] = &[
    &["工资", "薪资", "薪酬", "劳动报酬", "发薪", "欠薪"],
    &["社保", "社会保险", "养老保险", "医疗保险", "工伤保险"],
    &["加班", "延长工作时间", "延时工作"], &["考勤", "打卡", "出勤记录", "排班表"],
    &["劳动关系", "用工关系"], &["经济补偿金", "解除劳动合同补偿"],
    &["签收", "收货", "签收单", "妥投", "收件回执"], &["送达回证", "送达回执"],
    &["鉴定", "鉴定意见", "鉴定报告", "检验报告"], &["笔迹", "字迹"],
    &["供述", "口供", "供认"], &["讯问", "审讯"], &["询问笔录", "询问记录"],
    &["证言", "证人证言"], &["辨认笔录", "辨认记录"], &["搜查", "搜查笔录"],
    &["扣押", "扣押清单"], &["认罪认罚", "具结书"], &["量刑", "量刑建议"],
    &["自首", "投案"], &["退赃", "退赔"], &["刑事拘留", "刑拘"], &["取保候审", "取保"],
    &["仲裁条款", "仲裁协议", "仲裁约定"], &["仲裁申请书", "仲裁请求"],
    &["仲裁裁决", "裁决书"], &["仲裁通知", "仲裁受理通知书"], &["管辖权异议", "管辖异议"],
];
static PARTICIPANTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(concat!(
    "性别|男性|女性|男方|女方|先生|女士|性別|原审|共同|反诉|再审被?申请人|被?申请人|被?上诉人|",
    "被执行人|申请执行人|附带民事诉讼|附带民事|法定代表人|诉讼代表人|法定代理人|第三方|当事人|",
    "原告人?|被告人?|第三人|案外人|劳动者|用人单位|公诉人|自诉人|被害人|犯罪嫌疑人|辩护人|",
    "审判长|审判员|陪审员|书记员|法官|检察员|检察官|首席仲裁员|仲裁员|仲裁庭|鉴定人|",
    "诉讼代理人|委托代理人|代理人|证人|律师|说话人|发言人"
)).unwrap());

const ROLES: &[&str] = &["原告", "被告", "被申请人", "申请人", "被上诉人", "上诉人", "第三人"];
static NOISE: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    "原告|被告|被?申请人|被?上诉人|第三人|审判长|仲裁员|法官|代理人|请问|是否|有没有|已经|说明|为何|什么|怎么|认为|认可|我们|你们|我方|对方|本案|证据|材料|情况|事实|关于|这份|这个|以及|可以|需要|[的一二两三四五六七八九十百千万亿零元吗呢了与和请在将把]"
).unwrap());

fn has_role(text: &str, role: &str) -> bool {
    text.match_indices(role).any(|(i, _)| !text[..i].ends_with('被'))
}

struct Query {
    money: Vec<i64>,
    dates: Vec<chrono::NaiveDate>,
    roles: Vec<&'static str>,
    topics: Vec<&'static [&'static str]>,
    specific: Vec<&'static [&'static str]>,
    pairs: Vec<String>,
    anchors: Regex,
}

impl Query {
    fn new(text: &str) -> Option<Self> {
        let text: String = text.chars().take(384).collect();
        let money: Vec<_> = MONEY.find_iter(&text).filter_map(|m| rmb(&text, m)).collect();
        if money.is_empty() && MONEY.is_match(&text) { return None; }
        let dates: Vec<_> = DATE.captures_iter(&text).filter_map(|cap| date_value(&text, &cap)).collect();
        let roles = ROLES.iter().copied().filter(|r| has_role(&text, r)).collect();
        let words = DATE.replace_all(&text, " ");
        let words = PARTICIPANTS.replace_all(&words, " ");
        let mentions = |group: &&[&str]| group.iter().any(|term| words.contains(term));
        let topics: Vec<_> = TOPICS.iter().copied().filter(mentions).collect();
        let specific: Vec<_> = SPECIFIC.iter().copied().filter(mentions).collect();
        let mut pairs = Vec::new();
        for word in NOISE.replace_all(&words, " ").split(|c: char| !matches!(c, '一'..='鿿')) {
            for pair in word.chars().collect::<Vec<_>>().windows(2) {
                let value: String = pair.iter().collect();
                if !pairs.contains(&value) { pairs.push(value); }
            }
        }
        if money.is_empty() && dates.is_empty() && specific.is_empty() && pairs.len() < 2 && topics.len() < 2 {
            return None;
        }
        let anchors = if money.is_empty() {
            let mut terms = pairs.clone();
            terms.extend(topics.iter().chain(&specific).flat_map(|g| g.iter().map(|s| s.to_string())));
            if !dates.is_empty() { terms.insert(0, DATE.as_str().to_owned()); }
            Regex::new(&terms.join("|")).ok()?
        } else { MONEY.clone() };
        Some(Self { money, dates, roles, topics, specific, pairs, anchors })
    }

    fn score(&self, source: &str, same_day: bool) -> Option<usize> {
        let topics = self.topics.iter().filter(|g| g.iter().any(|s| source.contains(s))).count();
        let specific = if self.specific.is_empty() { 0 } else {
            let content = PARTICIPANTS.replace_all(source, " ");
            self.specific.iter().filter(|g| g.iter().any(|s| content.contains(s))).count()
        };
        let pairs = self.pairs.iter().filter(|p| source.contains(p.as_str())).count();
        let roles = self.roles.iter().filter(|r| has_role(source, r)).count();
        if !same_day && specific == 0 {
            if self.money.is_empty() && topics < 2 && pairs < 2 { return None; }
            if !self.money.is_empty() && (!self.topics.is_empty() || !self.specific.is_empty())
                && topics == 0 && pairs == 0
                && !["金额", "交易流水", "转账凭证"].iter().any(|s| source.contains(s))
            {
                return None;
            }
        }
        // Date agreement outranks any number of ordinary keyword matches.
        Some(usize::from(same_day) * 10_000 + specific * 8 + topics * 6 + pairs * 3 + roles * 4)
    }

    fn best<'a>(&self, body: &'a str) -> Option<(usize, &'a str)> {
        let mut best = None;
        let mut until = 0;
        let mut matches = Vec::new();
        if !self.dates.is_empty() {
            for cap in DATE.captures_iter(body) {
                let span = cap.get(0)?;
                let same = date_value(body, &cap).is_some_and(|d| self.dates.contains(&d));
                matches.push((span.start(), span.end(), same));
            }
        }
        for m in self.anchors.find_iter(body) {
            let has_money = !self.money.is_empty();
            if has_money && !rmb(body, m).is_some_and(|v| self.money.contains(&v)) {
                continue;
            }
            let next = matches.partition_point(|&(_, b, _)| b <= m.start());
            let on_date = matches.get(next).is_some_and(|&(a, _, _)| a == m.start());
            if !has_money && !on_date && m.start() < until { continue; }

            // Prefer the preceding date in this transaction. Do not borrow
            // another row's date merely because both fit in the preview.
            let separate = ['。', '；', ';', '\n', '\r', '！', '？'];
            let linked = if has_money && !matches.is_empty() {
                let before = next.checked_sub(1).map(|i| matches[i])
                    .filter(|&(_, b, _)| m.start() - b <= 480 && !body[b..m.start()].contains(separate));
                before.or_else(|| matches.get(next).copied().filter(|&(a, _, _)|
                    a >= m.end() && a - m.end() <= 480 && !body[m.end()..a].contains(separate)))
            } else if on_date { Some(matches[next]) } else { None };
            if matches!(linked, Some((_, _, false))) { continue; }

            // Score only the literal original excerpt. Shift the window if
            // needed to show both anchors without losing the amount.
            let normal = body[..m.start()].char_indices().rev().nth(47).map_or(0, |(i, _)| i);
            let together = linked.map(|(a, _, _)| a.min(m.start())).filter(|&a| a != normal);
            for left in std::iter::once(normal).chain(together) {
                let right = body[left..].char_indices().nth(120).map_or(body.len(), |(i, _)| left + i);
                if right < m.end() { continue; }
                let same = linked.is_some_and(|(a, b, ok)| ok && left <= a && b <= right);
                if !same {
                    let from = matches.partition_point(|&(_, b, _)| b <= left);
                    if matches.get(from).is_some_and(|&(a, _, _)| a < right) { continue; }
                }
                let snippet = body[left..right].trim();
                if let Some(score) = self.score(snippet, same) {
                    if best.is_none_or(|(previous, _)| previous < score) {
                        best = Some((score, snippet));
                    }
                }
            }
            if !has_money { until = m.end() + 24; }
        }
        best
    }
}

// Search only the live quote/question, excluding template instructions. Each
// reference retains the original paragraph position and explicit page marker.
pub(super) fn for_reply(docs: &[IndexedDocRecord], prompt: &str) -> Vec<KnowledgeSearchHit> {
    let text = prompt.split_once("的发言：「")
        .and_then(|(_, rest)| rest.rsplit_once("」。请根据发言").map(|(quote, _)| quote))
        .or_else(|| prompt.rsplit_once("【我方律师提问】").map(|(_, rest)| rest.lines().next().unwrap_or("")))
        .unwrap_or(prompt);
    Query::new(text).map(|q| search(docs, q)).unwrap_or_default()
}

fn search(docs: &[IndexedDocRecord], q: Query) -> Vec<KnowledgeSearchHit> {
    let mut top: Vec<(usize, KnowledgeSearchHit)> = Vec::new();
    for doc in docs.iter().filter(|d| eligible(d)) {
        for (para_index, para) in doc.paragraphs.iter().enumerate() {
            let page = m2::paragraph_page(para);
            let body = if page.is_some() {
                para.split_once("页]").map_or(para.as_str(), |(_, content)| content)
            } else { para };
            let Some((score, snippet)) = q.best(body) else { continue };
            if top.iter().any(|(_, hit)| hit.snippet == snippet) { continue; }
            let pos = top.partition_point(|(s, _)| *s >= score);
            if pos >= 3 { continue; }
            top.insert(pos, (score, KnowledgeSearchHit {
                rel_path: doc.rel_path.clone(), file_name: doc.file_name.clone(),
                para_index, page, snippet: snippet.to_owned(),
            }));
            top.truncate(3);
        }
    }
    top.into_iter().map(|(_, hit)| hit).collect()
}
#[cfg(test)]
mod tests {
    use super::*;

    fn rank(docs: &[IndexedDocRecord], text: &str) -> Vec<KnowledgeSearchHit> {
        let Some(query) = Query::new(text) else { return vec![] };
        let usable: Vec<_> = docs.iter().filter(|doc| eligible(doc)).cloned().collect();
        search(&usable, query)
    }

    fn doc(path: &str, paragraphs: &[&str]) -> IndexedDocRecord {
        serde_json::from_value(serde_json::json!({
            "relPath": path,
            "fileName": path.rsplit('/').next().unwrap(),
            "mdPath": "",
            "status": "indexed",
            "paragraphs": paragraphs
        })).unwrap()
    }

    #[test]
    fn currency_is_exact_and_page_is_only_an_explicit_marker() {
        let docs = vec![
            doc("银行回单.pdf", &["[第 4 页] 原告支付货款130万元。", "原告收到货款30万元。"]),
            doc("付款凭证.pdf", &["[第 9 页] 被告收到货款300,000.00元。"]),
            doc("另一份.pdf", &["被告收讫货款叁拾万元整。"]),
            doc("利息计算.pdf", &["违约金30万元另计。"]),
        ];
        let hits = rank(&docs, "请问被告是否收到三十万元货款？");
        assert_eq!(hits.len(), 3);
        assert_eq!(hits[0].page, Some(9));
        assert_eq!(hits[0].snippet, "被告收到货款300,000.00元。");
        let other = hits.iter().find(|h| h.rel_path == "银行回单.pdf").unwrap();
        assert_eq!(other.para_index, 1);
        assert_eq!(other.page, None);
        assert_eq!(amount("１２．５万元"), amount("壹拾贰万伍仟元"));
        assert_eq!(amount("1,200.50元"), Some(120050));
        assert_ne!(amount("三十万元"), amount("十三万元"));
        assert!(amount("1,20元").is_none());
        let receipt = doc("银行回单.pdf", &["交易金额：人民币 125,000.00"]);
        assert_eq!(rank(&[receipt], "支付12.5万元货款").len(), 1);
        assert_eq!(amount("三点五万元"), amount("35000元"));
        let foreign = doc("外币回单.pdf", &["被告支付货款30万美元。", "支付货款-300,000元。"]);
        assert!(rank(&[foreign], "支付三十万元货款").is_empty());
    }

    #[test]
    fn filters_unsafe_or_unrecognized_material_and_never_quotes_metadata() {
        let mut docs = vec![];
        let text = "对账单签名并加盖公章。";
        for path in ["/证据.pdf", "../证据.pdf", "证据/../回单.pdf", "证据\\其他案.pdf",
            "（旧）原件/回单.pdf", ".clearfolio-md/证据.md", "AGENTS.md", "材料文本/合同.md"] {
            docs.push(doc(path, &[text]));
        }
        let mut failed = doc("识别失败.pdf", &[text]);
        failed.status = "ocr_failed".into();
        docs.push(failed);
        docs.push(doc("对账单签名并加盖公章.pdf", &["原告对本案证据有异议。"]));
        assert!(rank(&docs, "对账单签字盖章").is_empty());
        assert!(rank(&docs, "请被告说明是否认可这份证据").is_empty());
        assert!(rank(&docs, "原告").is_empty());
    }

    #[test]
    fn equivalent_terms_and_bigrams_recover_compact_verbatim_text() {
        let long = format!("{}被申请人在协议签名处加盖公章。{}", "甲".repeat(300), "乙".repeat(300));
        let docs = vec![doc("协议.pdf", &[&long, "较早记录另列紫杉仓库租金。"])];
        let hits = rank(&docs, "被申请人是否在合同签字盖章？");
        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.chars().count() <= 120);
        assert!(long.contains(&hits[0].snippet));
        assert!(hits[0].snippet.contains("被申请人"));
        assert_eq!(rank(&docs, "紫杉仓库的租金")[0].para_index, 1);
        assert!(!has_role("被申请人", "申请人"));
    }

    #[test]
    fn bounded_results_quote_near_the_amount_even_on_long_pages() {
        let mut docs = Vec::new();
        for i in 0..8 {
            let body = format!("[第 2 页] {}被告支付第{i}笔货款30万元。", "续".repeat(2_000));
            docs.push(doc(&format!("{i}.pdf"), &[&body]));
        }
        let hits = rank(&docs, "被告支付了三十万元货款");
        assert_eq!(hits.len(), 3);
        assert!(hits.iter().all(|h| h.page == Some(2) && h.snippet.contains("货款30万元")));
    }

    #[test]
    fn warmed_index_does_not_survive_replacement_corruption_or_another_owner() {
        let case = uuid::Uuid::new_v4().to_string();
        let file = crate::app_support_dir().unwrap().join("index")
            .join(super::super::safe_slug(&case)).join("index.json");
        let write = |owner: &str, text: &str| {
            let raw = serde_json::json!({
                "summary": {"caseId":owner,"indexedCount":1,"pendingOcrCount":0,
                    "linkCount":0,"links":[],"updatedAt":"fixture"},
                "docs": [doc("回单.pdf", &[text])]
            });
            m2::atomic_write_text(&file, &raw.to_string()).unwrap();
        };
        let q = "支付货款30万元";
        assert!(warm(&case).is_err());
        assert!(sources(&case, q).unwrap().is_empty());
        write(&case, "支付货款30万元。");
        warm(&case).unwrap();
        assert_eq!(sources(&case, q).unwrap().len(), 1);
        write(&case, "支付货款13万元。");
        assert!(sources(&case, q).unwrap().is_empty());
        fs::write(&file, b"{").unwrap();
        assert!(sources(&case, q).is_err());
        write("unrelated", "支付货款30万元。");
        assert!(sources(&case, q).is_err());
        clear(&case);
    }

    #[test]
    fn dates_require_a_complete_calendar_day_and_never_read_an_amount_as_a_date() {
        let docs = vec![doc("查验记录.pdf", &[
            "[第 2 页] 2024年2月", "2月29日", "2024年2月28日", "2023年2月29日",
            "2020年2月29日", "12024-02-29", "2024/02/290", "2024.02.29万元",
            "人民币20240229元", "2024/2-29", "2024年2月29", "2024-2-29元",
            "[第 31 页] 核验日期为二〇二四年二月二十九日。",
        ])];
        for query in ["二零二四年二月二十九号", "２０２４年０２月２９日", "2024-02-29", "2024/2/29", "2024.2.29"] {
            let hits = rank(&docs, query);
            assert_eq!(hits.len(), 1, "{query}");
            assert_eq!(hits[0].page, Some(31));
            assert_eq!(hits[0].para_index, 12);
            assert_eq!(hits[0].snippet, "核验日期为二〇二四年二月二十九日。");
        }
        for invalid in ["2023年2月29日", "二〇二五年四月三十一日", "二月二十九日", "2024年2月",
            "2024年2月29", "2024-02-290", "2024/02/29元", "2024-2-0", "2024-13-1"] {
            assert!(rank(&docs, invalid).is_empty(), "{invalid}");
        }
    }

    #[test]
    fn rank_same_amount_and_day_first_and_keep_undated_receipts() {
        let docs = vec![
            doc("日期不同.pdf", &["2024年3月15日支付工资30万元。"]),
            doc("金额不同.pdf", &["2025/03/15支付工资130万元。"]),
            doc("金额相同.pdf", &["被申请人汇款30万元，摘要为工资。"]),
            doc("同日.pdf", &["[第 7 页] ２０２５－０３－１５ 交易金额：300,000.00元。"]),
        ];
        let hits = rank(&docs,"请问被申请人二〇二五年三月十五日是否支付三十万元工资？");
        assert_eq!(hits.iter().map(|h| h.file_name.as_str()).collect::<Vec<_>>(), ["同日.pdf","金额相同.pdf"]);
        assert_eq!(hits[0].page, Some(7));
        assert_eq!(hits[0].snippet, "２０２５－０３－１５ 交易金额：300,000.00元。");
    }

    #[test]
    fn both_anchors_must_be_visible_together_for_a_date_bonus() {
        for (a, b) in [("2025年12月31日", "两万元"), ("两万元", "2025年12月31日")] {
            let p = format!("{}{}{}{}{}", "甲".repeat(330), a, "乙".repeat(90), b, "丙".repeat(200));
            let docs = [doc("补充凭证.pdf", &[&p])];
            let hits = rank(&docs, "二〇二五年十二月三十一日2万元");
            assert_eq!(hits.len(), 1);
            let ref_text = &hits[0].snippet;
            assert!(p.contains(ref_text) && ref_text.contains(a) && ref_text.contains(b));
            assert!(ref_text.chars().count() <= 120);
        }
    }

    #[test]
    fn a_later_transaction_does_not_supply_an_earlier_amount_with_a_date() {
        let docs = [
            doc("流水甲.pdf", &["2024-03-15 300,000.00元；2025-03-15 130,000.00元"]),
            doc("流水乙.pdf", &["2024-03-15 130,000.00元；2025-03-15 300,000.00元"]),
        ];
        let hits = rank(&docs, "二零二五年三月十五日三十万元");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].file_name, "流水乙.pdf");
        assert!(rank(&docs, "二零二三年三月十五日三十万元").is_empty());
        assert!(rank(&[doc("信息表.pdf", &["鉴定人：某某"])], "鉴定").is_empty());
    }

    #[test]
    fn substantive_topics_can_match_without_role_or_gender() {
        for (quote, source) in [
            ("工资", "本月应发劳动报酬另附。"),
            ("社保", "社会保险缴费明细如下。"),
            ("是否安排了加班", "延长工作时间另行结算。"),
            ("考勤", "打卡记录附后。"),
            ("被告人的口供", "下列供述须核对。"),
            ("刑拘", "刑事拘留通知书。"),
            ("认罪认罚", "签署具结书。"),
            ("签收", "邮件妥投回执。"),
            ("笔迹鉴定", "字迹检验报告。"),
            ("仲裁协议", "合同中载有仲裁条款。"),
            ("仲裁裁决", "送交裁决书。"),
        ] {
            let docs = [doc("材料.pdf", &["男，原告。女，被申请人。",source])];
            let hits = rank(&docs, quote);
            assert_eq!(hits.len(),1,"{quote}");
            assert_eq!(hits[0].snippet,source);
        }
        for label in ["性别男", "男性被告人", "女方代理人", "劳动者、用人单位", "鉴定人", "首席仲裁员",
            "被申请人", "刑事被告人", "原审原告", "申请执行人", "刑事附带民事诉讼原告人", "公诉人、辩护人、证人"] {
            assert!(rank(&[doc("登记表.pdf", &[label])], label).is_empty(), "{label}");
        }
    }
}
