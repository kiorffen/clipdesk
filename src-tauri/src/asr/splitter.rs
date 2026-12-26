use crate::ffmpeg::SubtitleItem;
use uuid::Uuid;

/// 单个词/字及其毫秒级时间戳
#[derive(Debug, Clone)]
pub struct TimedWord {
    pub text: String,
    pub punctuation: String,
    pub start_ms: f64,
    pub end_ms: f64,
}

const STRONG_PUNCT: &[char] = &['。', '！', '？', '!', '?', '；', ';', '\n'];
const SOFT_PUNCT: &[char] = &['，', ',', '、', '：', ':'];
/// 单条字幕最佳视觉长度（中文字数）
const MAX_LINE_CHARS: usize = 16;
const MIN_SOFT_BREAK_CHARS: usize = 5;
const PAUSE_BREAK_MS: f64 = 380.0;

fn visual_char_len(s: &str) -> usize {
    s.chars().filter(|c| !c.is_whitespace()).count()
}

/// 清理剪映/抖音风格字幕末尾的逗号和句号（保留问号与感叹号更有表现力）
fn clean_caption_text(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    while let Some(ch) = s.chars().last() {
        if matches!(ch, '，' | ',' | '。' | '、' | '；' | ';' | '：' | ':') {
            s.pop();
        } else {
            break;
        }
    }
    s.trim().to_string()
}

fn push_item(out: &mut Vec<SubtitleItem>, start_ms: f64, end_ms: f64, raw_text: &str) {
    let text = clean_caption_text(raw_text);
    if text.is_empty() {
        return;
    }
    let start = (start_ms.max(0.0) / 1000.0 * 100.0).round() / 100.0;
    let end = (end_ms.max(start_ms + 250.0) / 1000.0 * 100.0).round() / 100.0;
    out.push(SubtitleItem {
        id: Uuid::new_v4().simple().to_string(),
        start,
        end,
        text,
    });
}

/// 优先基于云端返回的词级时间戳 `words` 精准切分单行短句字幕
pub fn split_from_words(words: &[TimedWord]) -> Vec<SubtitleItem> {
    let mut out = Vec::new();
    if words.is_empty() {
        return out;
    }

    let mut buf = String::new();
    let mut seg_start_ms: Option<f64> = None;
    let mut seg_end_ms: f64 = 0.0;
    let mut prev_end_ms: Option<f64> = None;

    for w in words {
        let token = format!("{}{}", w.text, w.punctuation);
        if token.trim().is_empty() {
            continue;
        }

        // 若与上一个词之间停顿 >= 380ms，且当前缓冲已有内容，先切句
        if let (Some(prev_end), Some(st)) = (prev_end_ms, seg_start_ms) {
            if w.start_ms - prev_end >= PAUSE_BREAK_MS && visual_char_len(&buf) >= 3 {
                push_item(&mut out, st, seg_end_ms, &buf);
                buf.clear();
                seg_start_ms = None;
            }
        }

        // 若追加当前词后超出单行最佳字数，先在词边界切句
        let cur_len = visual_char_len(&buf);
        let tok_len = visual_char_len(&w.text);
        if cur_len > 0 && cur_len + tok_len > MAX_LINE_CHARS {
            if let Some(st) = seg_start_ms {
                push_item(&mut out, st, seg_end_ms, &buf);
            }
            buf.clear();
            seg_start_ms = None;
        }

        if seg_start_ms.is_none() {
            seg_start_ms = Some(w.start_ms);
        }
        buf.push_str(&token);
        seg_end_ms = w.end_ms.max(w.start_ms + 80.0);
        prev_end_ms = Some(seg_end_ms);

        let last_char = token.trim_end().chars().last();
        let hit_strong = last_char.map(|c| STRONG_PUNCT.contains(&c)).unwrap_or(false);
        let hit_soft = last_char.map(|c| SOFT_PUNCT.contains(&c)).unwrap_or(false);
        let now_len = visual_char_len(&buf);

        if hit_strong || (hit_soft && now_len >= MIN_SOFT_BREAK_CHARS) || now_len >= MAX_LINE_CHARS {
            if let Some(st) = seg_start_ms {
                push_item(&mut out, st, seg_end_ms, &buf);
            }
            buf.clear();
            seg_start_ms = None;
        }
    }

    if let Some(st) = seg_start_ms {
        push_item(&mut out, st, seg_end_ms, &buf);
    }

    out
}

/// 兜底：当接口仅返回整段文本与起止时间（无词级时间戳）时，按标点与字数智能切句并按字数权重分配时间戳
pub fn split_from_sentence_text(text: &str, begin_ms: f64, end_ms: f64) -> Vec<SubtitleItem> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    // 第一步：按标点先拆成自然语义分句
    let mut raw_clauses: Vec<String> = Vec::new();
    let mut cur = String::new();
    for ch in trimmed.chars() {
        cur.push(ch);
        let is_strong = STRONG_PUNCT.contains(&ch);
        let is_soft = SOFT_PUNCT.contains(&ch);
        if is_strong || (is_soft && visual_char_len(&cur) >= MIN_SOFT_BREAK_CHARS) {
            let cleaned = clean_caption_text(&cur);
            if !cleaned.is_empty() {
                raw_clauses.push(cleaned);
            }
            cur.clear();
        }
    }
    let tail = clean_caption_text(&cur);
    if !tail.is_empty() {
        raw_clauses.push(tail);
    }

    // 第二步：过长分句按 MAX_LINE_CHARS 再次均匀拆分
    let mut clauses: Vec<String> = Vec::new();
    for clause in raw_clauses {
        let chars: Vec<char> = clause.chars().collect();
        if chars.len() <= MAX_LINE_CHARS + 2 {
            clauses.push(clause);
        } else {
            let parts = (chars.len() + MAX_LINE_CHARS - 1) / MAX_LINE_CHARS;
            let chunk_size = (chars.len() + parts - 1) / parts;
            for chunk in chars.chunks(chunk_size) {
                let s: String = chunk.iter().collect();
                let cleaned = clean_caption_text(&s);
                if !cleaned.is_empty() {
                    clauses.push(cleaned);
                }
            }
        }
    }

    if clauses.is_empty() {
        return Vec::new();
    }

    // 第三步：按每句字符权重分配精确时间区间
    let total_chars: usize = clauses.iter().map(|c| visual_char_len(c).max(1)).sum();
    let total_span = (end_ms - begin_ms).max(300.0);
    let mut cursor_ms = begin_ms;
    let mut out = Vec::with_capacity(clauses.len());

    for (idx, clause) in clauses.iter().enumerate() {
        let w = visual_char_len(clause).max(1) as f64;
        let next_ms = if idx + 1 == clauses.len() {
            end_ms.max(cursor_ms + 250.0)
        } else {
            cursor_ms + total_span * (w / total_chars as f64)
        };
        push_item(&mut out, cursor_ms, next_ms, clause);
        cursor_ms = next_ms;
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_long_paragraph_splits_into_short_synced_captions() {
        let sample = "战国有个怪现象，魏国出品必属精品，可惜全用在了别人家。吴起在魏国练出魏武卒，压的秦国几十年抬不起头，新君一猜忌，他转身去楚国变了法。商鞅在魏国熬了半辈子，相国临死劝魏惠王要么重用，要么杀掉，惠王没听他去秦国变法。";
        let items = split_from_sentence_text(sample, 0.0, 22000.0);
        assert!(items.len() >= 8, "期望切成至少 8 条短字幕，实际: {}", items.len());
        for item in &items {
            assert!(
                item.text.chars().count() <= MAX_LINE_CHARS + 2,
                "单条字幕过长: {}",
                item.text
            );
            assert!(item.end > item.start);
        }
        assert!((items.last().unwrap().end - 22.0).abs() < 0.05);
    }

    #[test]
    fn test_word_level_timestamps_split_accurately() {
        let words = vec![
            TimedWord { text: "战国".into(), punctuation: "".into(), start_ms: 100.0, end_ms: 500.0 },
            TimedWord { text: "有个".into(), punctuation: "".into(), start_ms: 500.0, end_ms: 900.0 },
            TimedWord { text: "怪现象".into(), punctuation: "，".into(), start_ms: 900.0, end_ms: 1600.0 },
            TimedWord { text: "魏国".into(), punctuation: "".into(), start_ms: 1650.0, end_ms: 2100.0 },
            TimedWord { text: "出品".into(), punctuation: "".into(), start_ms: 2100.0, end_ms: 2600.0 },
            TimedWord { text: "必属精品".into(), punctuation: "。".into(), start_ms: 2600.0, end_ms: 3400.0 },
        ];
        let items = split_from_words(&words);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].text, "战国有个怪现象");
        assert!((items[0].start - 0.1).abs() < 0.02);
        assert!((items[0].end - 1.6).abs() < 0.02);
        assert_eq!(items[1].text, "魏国出品必属精品");
        assert!((items[1].start - 1.65).abs() < 0.02);
        assert!((items[1].end - 3.4).abs() < 0.02);
    }
}
