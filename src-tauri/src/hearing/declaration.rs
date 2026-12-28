// A declaration can relabel earlier turns. Questions qualify the declaration
// they belong to. Closed rule (ADR-005): a change word withholds the
// automatic label when its clause concerns a mandate or the word has no
// other object. Negation is not analysed: "并未解除委托" also goes to manual
// labelling. A wrong refusal costs one manual label; a wrong label does not
// announce itself.
const CHANGE_WORDS: [&str; 14] = [
    "撤销", "撤回", "解除", "终止", "取消", "辞去", "不再", "解聘", "结束", "届满", "到期",
    "改由", "转由", "另行委托",
];
const MANDATE_WORDS: [&str; 7] = ["委托", "代理", "授权", "聘", "律师", "出庭", "代表"];

pub(super) fn ambiguous_declaration(text: &str) -> bool {
    let compact: String = text.chars().filter(|c| *c == '\n' || !c.is_whitespace()).collect();
    let mut clauses = compact.split(['，', ',', '。', '！', '!', '；', ';', '\n']);
    let first = clauses.next().unwrap_or_default().trim();
    let question = |s: &str| {
        s.contains(['?', '？'])
            || s.ends_with(['吗', '么'])
            || s.contains("是否")
            || s.contains("是不是")
    };
    if question(first) {
        return true;
    }
    let mandate = first.contains("委托") || first.contains("代理") || first.contains("代表");
    let opposite = [
        ("再审申请人", "再审被申请人"), ("申请执行人", "被执行人"),
        ("上诉人", "被上诉人"), ("申请人", "被申请人"), ("原告", "被告"),
    ].into_iter().find_map(|(a,b)| {
        if first.contains(b) { Some(a) } else if first.contains(a) { Some(b) } else { None }
    });
    for clause in std::iter::once(first).chain(clauses.map(str::trim)) {
        let has = |terms: &[&str]| terms.iter().any(|word| clause.contains(word));
        if has(&["还是原告", "还是被告", "代为转述"])
            || (has(&["出庭", "代表", "代理", "委托"])
                && has(&["不是我", "并非我", "不是本人", "并非本人", "另有其人", "由他出庭",
                         "由她出庭", "的是他", "的是她", "的是其他", "的是另", "出庭的是",
                         "代理人是他", "代理人是她"]))
            || matches!(clause, "不是我" | "并非我" | "并非本人" | "不是本人" | "另有其人")
        {
            return true;
        }
        if !mandate {
            continue;
        }
        // A clause whose subject is the other side, without 我 or 本人,
        // discusses that party's mandate rather than the speaker's own.
        if !has(&["我", "本人"]) && (clause.starts_with("对方")
            || opposite.is_some_and(|role| clause.starts_with(role)))
        {
            continue;
        }
        if has(&["代理", "委托", "授权", "担任", "聘用"]) && question(clause) {
            return true;
        }
        // The declaration's own 委托 is not the object of a later change word.
        // In an identity description, a change may precede the role itself.
        // Only skip the introduction in an acceptance or representation.
        let body = if std::ptr::eq(clause, first) && !first.starts_with("我是") && !first.starts_with("本人是") {
            ["委托", "代理", "代表"].iter().filter_map(|w| clause.find(w).map(|at| at + w.len()))
                .min().map_or(clause, |at| &clause[at..])
        } else {
            clause
        };
        // "现已撤销" has no object, so it refers to the mandate just declared.
        // Only adverbs and particles may precede such a bare change word.
        let tail = body.trim_end_matches(['了', '。', ' ']);
        let bare = CHANGE_WORDS.iter().any(|w| tail.strip_suffix(w).is_some_and(|before|
            before.chars().all(|c| "但现已经后来又再均都也我本人被".contains(c))));
        let reassigned = ["改由", "转由"].iter().any(|word| body.split_once(word)
            .is_some_and(|(prefix, _)| prefix.chars().all(|c| "但现已经后来又再均都也我本人被".contains(c))));
        if reassigned || CHANGE_WORDS.iter().any(|w| body.contains(w))
            && (bare || MANDATE_WORDS.iter().any(|w| body.contains(w)))
        {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod checks {
    use super::ambiguous_declaration;

    #[test]
    fn any_change_word_about_the_speaker_withholds_the_label() {
        for side in ["原告", "被告"] {
            let other = if side == "原告" { "被告" } else { "原告" };
            for tail in [
                "委托关系已经结束。".to_owned(),
                "此前的委托已经终止。".to_owned(),
                "委托关系已被解除。".to_owned(),
                format!("目前已解除与{side}的委托关系。"),
                format!("但{side}已撤销对我的授权。"),
                "我已被解聘。".to_owned(),
                "已改由其他律师出庭。".to_owned(),
                "委托关系起初未解除但现已解除。".to_owned(),
                "现已撤销。".to_owned(),
                // Negated changes also go to manual labelling.
                "委托关系并未被解除。".to_owned(),
                "我并未被解聘。".to_owned(),
                "尚未另行委托律师。".to_owned(),
            ] {
                let text = format!("我接受{side}委托出庭，{tail}");
                assert!(ambiguous_declaration(&text), "{text}");
            }
            for tail in [
                format!("{other}改由另一律师代理。"),
                format!("{other}已另行委托律师。"),
                "对方已解除委托。".to_owned(),
                "今天提交了证据。".to_owned(),
                // A change word whose object is not the mandate.
                "双方的合同已经解除。".to_owned(),
                format!("但{side}已撤销对我的起诉。"),
                "申请撤销原判。".to_owned(),
                format!("目前已解除与{side}的买卖合同。"),
            ] {
                let text = format!("我接受{side}委托出庭，{tail}");
                assert!(!ambiguous_declaration(&text), "{text}");
            }
        }
    }

    #[test]
    fn plain_declarations_keep_the_automatic_label() {
        for text in ["我接受被告委托出庭。", "本人接受原告委托，代理本案。", "我代表原告发表意见。",
                     "受被告委托申请撤销原判。", "我接受被告委托出庭，请求撤销原判。"] {
            assert!(!ambiguous_declaration(text), "{text}");
        }
        for text in ["我接受被告委托吗？", "我是原告还是被告的代理人", "出庭的是他，不是我"] {
            assert!(ambiguous_declaration(text), "{text}");
        }
    }
}
