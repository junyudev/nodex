//! What a picture says. Recognizing its lines belongs to the platform. The
//! order they are read in, and which of them are one sentence, is decided here
//! for every device.

/// A line of text in a picture. Distances run from the top left corner in one
/// unit, such as pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct TextLine {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl TextLine {
    fn right(&self) -> f64 {
        self.x + self.width
    }

    fn bottom(&self) -> f64 {
        self.y + self.height
    }

    /// Lines that share most of their height are in one row.
    fn beside(&self, other: &Self) -> bool {
        let shared = self.bottom().min(other.bottom()) - self.y.max(other.y);
        shared > 0.6 * self.height.min(other.height)
    }
}

/// The text of a picture in reading order, with a line for each paragraph or
/// row. A sentence that wraps in the picture is whole here, so searching for
/// words on both sides of the break finds it.
pub fn reading(lines: Vec<TextLine>) -> String {
    let lines = sorted(lines);
    let mut text = String::new();
    let mut widest = 0f64;
    for (i, line) in lines.iter().enumerate() {
        let words = line.text.trim();
        let Some(last) = i.checked_sub(1).map(|i| &lines[i]) else {
            text.push_str(words);
            widest = line.width;
            continue;
        };
        if last.beside(line) && line.x > last.x {
            text.push(' ');
        } else if continues(last, line, widest) {
            if !joins(last.text.trim(), words) {
                text.push(' ');
            }
            widest = widest.max(line.width);
        } else {
            text.push('\n');
            widest = line.width;
        }
        text.push_str(words);
    }
    text
}

/// Space between columns, compared with the height of the text.
const GUTTER: f64 = 1.5;

/// Columns go one after the other, but a table goes row by row.
fn sorted(mut lines: Vec<TextLine>) -> Vec<TextLine> {
    if lines.len() < 2 {
        return lines;
    }
    if let Some((left, right)) = columns(&mut lines).or_else(|| bands(&mut lines)) {
        return [sorted(left), sorted(right)].concat();
    }
    let mut rows: Vec<Vec<TextLine>> = vec![];
    for line in lines {
        match rows.iter_mut().rev().find(|row| row[0].beside(&line)) {
            Some(row) => row.push(line),
            None => rows.push(vec![line]),
        }
    }
    for row in &mut rows {
        row.sort_by(|a, b| a.x.total_cmp(&b.x));
    }
    rows.concat()
}

fn typical_height(lines: &[TextLine]) -> f64 {
    let mut heights: Vec<_> = lines.iter().map(|line| line.height).collect();
    heights.sort_by(f64::total_cmp);
    heights[heights.len() / 2]
}

/// The widest empty strip across lines sorted by where they start: how many of
/// them come before it, and its width.
fn widest_gap(
    lines: &[TextLine],
    start: fn(&TextLine) -> f64,
    end: fn(&TextLine) -> f64,
) -> Option<(usize, f64)> {
    let mut reach = end(&lines[0]);
    let mut widest = None::<(usize, f64)>;
    for (i, line) in lines.iter().enumerate().skip(1) {
        let gap = start(line) - reach;
        if gap > widest.map_or(0., |(_, width)| width) {
            widest = Some((i, gap));
        }
        reach = reach.max(end(line));
    }
    widest
}

type Halves = (Vec<TextLine>, Vec<TextLine>);

fn columns(lines: &mut Vec<TextLine>) -> Option<Halves> {
    lines.sort_by(|a, b| a.x.total_cmp(&b.x));
    let (at, gap) = widest_gap(lines, |l| l.x, TextLine::right)?;
    let (left, right) = lines.split_at(at);
    let (few, many) = if left.len() < right.len() {
        (left, right)
    } else {
        (right, left)
    };
    if gap < GUTTER * typical_height(lines) || few.len() < 2 {
        return None;
    }
    // Rows that go on across the gap make a table.
    let paired = few
        .iter()
        .filter(|a| many.iter().any(|b| a.beside(b)))
        .count();
    if paired * 10 > few.len() * 7 {
        return None;
    }
    let right = lines.split_off(at);
    Some((std::mem::take(lines), right))
}

fn bands(lines: &mut Vec<TextLine>) -> Option<Halves> {
    lines.sort_by(|a, b| a.y.total_cmp(&b.y));
    let (at, gap) = widest_gap(lines, |l| l.y, TextLine::bottom)?;
    if gap < 0.8 * typical_height(lines) {
        return None;
    }
    let below = lines.split_off(at);
    Some((std::mem::take(lines), below))
}

/// Whether the next line goes on with the sentence of the last one, in a
/// paragraph that is `widest` so far.
fn continues(last: &TextLine, next: &TextLine, widest: f64) -> bool {
    let h = last.height;
    let (above, below) = (h / extent(&last.text), next.height / extent(&next.text));
    let alike = (above - below).abs() < 0.22 * above;
    let center = |line: &TextLine| line.x + line.width / 2.;
    let aligned =
        (last.x - next.x).abs() < 0.4 * h || (center(last) - center(next)).abs() < 0.4 * h;
    let gap = next.y - last.bottom();
    if !alike || !aligned || gap < -0.4 * h || gap > 0.9 * h || listed(&next.text) {
        return false;
    }
    // A line only ends where the next word has no more room.
    let word = next.width * share_of_first_word(&next.text);
    if last.width + word + 0.2 * h < widest.max(next.width) {
        return false;
    }
    // Entries of a list can fill it by chance too.
    let long = |heights: f64| last.width > heights * h;
    let first = next.text.trim_start().chars().next();
    if first.is_some_and(char::is_lowercase) {
        return true;
    }
    if first.is_some_and(unspaced) || last.text.trim_end().ends_with(unspaced) {
        return long(8.);
    }
    long(24.) || (last.text.ends_with(['.', ',', ';', ':', '!', '?', ')']) && long(12.))
}

/// Whether two parts of a sentence go together without a space.
fn joins(last: &str, next: &str) -> bool {
    last.ends_with(|c| unspaced(c) || matches!(c, '-' | '/')) || next.starts_with(unspaced)
}

/// How much of a line's height its letters fill. A box around "continue."
/// ends at the baseline.
fn extent(text: &str) -> f64 {
    let whole = |c: char| "gjpqyQ,;()[]{}|/".contains(c) || unspaced(c);
    if text.chars().any(whole) { 1. } else { 0.8 }
}

/// An entry of a list, by the mark before it.
fn listed(text: &str) -> bool {
    let text = text.trim_start();
    let number = text.trim_start_matches(|c: char| c.is_ascii_digit());
    text.starts_with([
        '•', '·', '●', '○', '▪', '◦', '–', '—', '*', '✓', '✗', '☐', '☑',
    ]) || text.starts_with("- ")
        || (number.len() < text.len() && number.starts_with(['.', ')', '、']))
}

/// Roughly how much of the line its first word takes up.
fn share_of_first_word(text: &str) -> f64 {
    let text = text.trim();
    let wide = |c: char| if unspaced(c) { 2. } else { 1. };
    let whole: f64 = text.chars().map(wide).sum();
    if text.starts_with(unspaced) {
        return 2. / whole;
    }
    let word = text.chars().take_while(|c| !c.is_whitespace());
    word.map(wide).sum::<f64>() / whole.max(1.)
}

/// Chinese and Japanese go without spaces and can break anywhere.
fn unspaced(c: char) -> bool {
    matches!(c, '\u{2e80}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}'
        | '\u{ff00}'..='\u{ff9f}' | '\u{20000}'..='\u{3ffff}')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Letters are half as wide as they are tall, and Chinese ones square.
    fn line(text: &str, x: f64, y: f64) -> TextLine {
        let units = text.chars().map(|c| if unspaced(c) { 20. } else { 10. });
        TextLine {
            text: text.into(),
            x,
            y,
            width: units.sum(),
            height: 20. * extent(text),
        }
    }

    #[test]
    fn a_wrapped_sentence_is_whole_and_separate_lines_stay_apart() {
        let wrapped = [
            line("识别图片里的文字以后就可以在", 0., 0.),
            line("搜索里找到它们", 0., 28.),
            line("Vision finds the words in a picture and", 0., 80.),
            line("keeps their places", 0., 108.),
        ];
        assert_eq!(
            reading(wrapped.into()),
            "识别图片里的文字以后就可以在搜索里找到它们\n\
            Vision finds the words in a picture and keeps their places"
        );
        let menu = ["复制", "粘贴", "搜索历史记录", "Settings…", "Quit"];
        let entries = menu.iter().enumerate();
        let entries = entries.map(|(i, text)| line(text, 0., 28. * i as f64));
        assert_eq!(reading(entries.collect()), menu.join("\n"));
        let list = [
            line("1. Read every picture in the library once", 0., 0.),
            line("2. keep what it says", 0., 28.),
        ];
        assert_eq!(reading(list.into()).lines().count(), 2);
    }

    #[test]
    fn columns_read_one_after_the_other_and_tables_row_by_row() {
        let columns = [
            line("North", 0., 0.),
            line("East", 300., 12.),
            line("South", 0., 28.),
            line("West", 300., 40.),
        ];
        assert_eq!(reading(columns.into()), "North\nSouth\nEast\nWest");
        let receipt = [
            line("¥128.00", 300., 28.),
            line("Coffee", 0., 0.),
            line("Total", 0., 28.),
            line("¥28.00", 300., 0.),
        ];
        assert_eq!(reading(receipt.into()), "Coffee ¥28.00\nTotal ¥128.00");
        assert_eq!(reading(vec![]), "");
    }
}
