//! Table-driven ANSI SGR parser and CJK/wide-glyph width mapper aligned with
//! `@zterm/shared`'s terminal cell contract (`color.ts`, `renderer.ts`, `terminal-buffer.ts`).

use crate::operators::pty::CompactIndexedLine;
use pipeline_runtime::operators::lut;

pub const DEFAULT_TERMINAL_COLOR: u32 = 256;
pub const TRUECOLOR_COLOR_FLAG: u32 = 0x0100_0000;

pub const FLAG_BOLD: u16 = 0x01;
pub const FLAG_DIM: u16 = 0x02;
pub const FLAG_ITALIC: u16 = 0x04;
pub const FLAG_UNDERLINE: u16 = 0x08;
pub const FLAG_REVERSE: u16 = 0x20;
pub const FLAG_INVISIBLE: u16 = 0x40;
pub const FLAG_STRIKETHROUGH: u16 = 0x80;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AnsiStyleState {
    pub fg: u32,
    pub bg: u32,
    pub flags: u16,
}

impl Default for AnsiStyleState {
    fn default() -> Self {
        Self {
            fg: DEFAULT_TERMINAL_COLOR,
            bg: DEFAULT_TERMINAL_COLOR,
            flags: 0,
        }
    }
}

pub const fn encode_truecolor(r: u8, g: u8, b: u8) -> u32 {
    TRUECOLOR_COLOR_FLAG | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

const SGR_SET_FLAGS: &[(u16, u16)] = &[
    (1, FLAG_BOLD),
    (2, FLAG_DIM),
    (3, FLAG_ITALIC),
    (4, FLAG_UNDERLINE),
    (7, FLAG_REVERSE),
    (8, FLAG_INVISIBLE),
    (9, FLAG_STRIKETHROUGH),
];

const SGR_CLEAR_FLAGS: &[(u16, u16)] = &[
    (22, FLAG_BOLD | FLAG_DIM),
    (23, FLAG_ITALIC),
    (24, FLAG_UNDERLINE),
    (27, FLAG_REVERSE),
    (28, FLAG_INVISIBLE),
    (29, FLAG_STRIKETHROUGH),
];

#[derive(Clone, Copy)]
enum ColorTarget {
    Fg,
    Bg,
}

const SGR_COLOR_RANGES: &[(u16, u16, ColorTarget, u32)] = &[
    (30, 37, ColorTarget::Fg, 0),
    (40, 47, ColorTarget::Bg, 0),
    (90, 97, ColorTarget::Fg, 8),
    (100, 107, ColorTarget::Bg, 8),
];

pub fn is_wide_codepoint(cp: u32) -> bool {
    cp >= 0x1100
        && (cp <= 0x115F
            || cp == 0x2329
            || cp == 0x232A
            || (0x2E80..=0xA4CF).contains(&cp) && cp != 0x303F
            || (0xAC00..=0xD7A3).contains(&cp)
            || (0xF900..=0xFAFF).contains(&cp)
            || (0xFE10..=0xFE19).contains(&cp)
            || (0xFE30..=0xFE6F).contains(&cp)
            || (0xFF00..=0xFF60).contains(&cp)
            || (0xFFE0..=0xFFE6).contains(&cp)
            || (0x1F300..=0x1F64F).contains(&cp)
            || (0x1F680..=0x1F6FF).contains(&cp)
            || (0x1F900..=0x1F9FF).contains(&cp)
            || (0x1FA70..=0x1FAFF).contains(&cp)
            || (0x20000..=0x3FFFD).contains(&cp))
}

pub fn is_zero_width_codepoint(cp: u32) -> bool {
    cp < 0x20
        || (0x7F..=0x9F).contains(&cp)
        || (0x0300..=0x036F).contains(&cp)
        || (0x1AB0..=0x1AFF).contains(&cp)
        || (0x1DC0..=0x1DFF).contains(&cp)
        || (0x200B..=0x200F).contains(&cp)
        || (0x202A..=0x202E).contains(&cp)
        || (0x2060..=0x206F).contains(&cp)
        || (0x20D0..=0x20FF).contains(&cp)
        || (0xFE00..=0xFE0F).contains(&cp)
        || (0xFE20..=0xFE2F).contains(&cp)
        || cp == 0xFEFF
        || (0xE0100..=0xE01EF).contains(&cp)
}

fn set_target_color(style: &mut AnsiStyleState, target: ColorTarget, color: u32) {
    match target {
        ColorTarget::Fg => style.fg = color,
        ColorTarget::Bg => style.bg = color,
    }
}

fn apply_extended_colon_sgr(style: &mut AnsiStyleState, target: ColorTarget, parts: &[u16]) {
    match parts {
        [5, idx, ..] => {
            set_target_color(style, target, (*idx as u32).min(255));
        }
        // 38:2::R:G:B or 38:2:colorspace:R:G:B (empty slots parsed as 0 or skipped via Option later; handle both 5 and 4 subparams)
        [2, _cs, r, g, b, ..] => {
            set_target_color(
                style,
                target,
                encode_truecolor((*r).min(255) as u8, (*g).min(255) as u8, (*b).min(255) as u8),
            );
        }
        [2, r, g, b] => {
            set_target_color(
                style,
                target,
                encode_truecolor((*r).min(255) as u8, (*g).min(255) as u8, (*b).min(255) as u8),
            );
        }
        _ => {}
    }
}

fn apply_sgr_params(style: &mut AnsiStyleState, raw: &str) {
    if raw.is_empty() {
        *style = AnsiStyleState::default();
        return;
    }
    let tokens: Vec<&str> = raw.split(';').collect();
    let mut i = 0usize;
    while i < tokens.len() {
        let token = tokens[i];
        if token.contains(':') {
            let sub: Vec<u16> = token
                .split(':')
                .map(|s| s.parse::<u16>().unwrap_or(0))
                .collect();
            if let Some((&head, rest)) = sub.split_first() {
                match head {
                    38 => apply_extended_colon_sgr(style, ColorTarget::Fg, rest),
                    48 => apply_extended_colon_sgr(style, ColorTarget::Bg, rest),
                    _ => {}
                }
            }
            i += 1;
            continue;
        }
        let code = if token.is_empty() {
            0
        } else {
            match token.parse::<u16>() {
                Ok(v) => v,
                Err(_) => {
                    i += 1;
                    continue;
                }
            }
        };
        if code == 0 {
            *style = AnsiStyleState::default();
            i += 1;
            continue;
        }
        if code == 38 || code == 48 {
            let target = if code == 38 {
                ColorTarget::Fg
            } else {
                ColorTarget::Bg
            };
            let mode = tokens.get(i + 1).and_then(|s| s.parse::<u16>().ok());
            match mode {
                Some(5) => {
                    if let Some(idx) = tokens.get(i + 2).and_then(|s| s.parse::<u32>().ok()) {
                        set_target_color(style, target, idx.min(255));
                    }
                    i += 3;
                    continue;
                }
                Some(2) => {
                    let r = tokens
                        .get(i + 2)
                        .and_then(|s| s.parse::<u16>().ok())
                        .unwrap_or(0)
                        .min(255) as u8;
                    let g = tokens
                        .get(i + 3)
                        .and_then(|s| s.parse::<u16>().ok())
                        .unwrap_or(0)
                        .min(255) as u8;
                    let b = tokens
                        .get(i + 4)
                        .and_then(|s| s.parse::<u16>().ok())
                        .unwrap_or(0)
                        .min(255) as u8;
                    set_target_color(style, target, encode_truecolor(r, g, b));
                    i += 5;
                    continue;
                }
                _ => {
                    i += 1;
                    continue;
                }
            }
        }
        if code == 39 {
            style.fg = DEFAULT_TERMINAL_COLOR;
            i += 1;
            continue;
        }
        if code == 49 {
            style.bg = DEFAULT_TERMINAL_COLOR;
            i += 1;
            continue;
        }
        if let Some(mask) = lut::lookup_value(SGR_SET_FLAGS, &code).ok().flatten() {
            style.flags |= mask;
            i += 1;
            continue;
        }
        if let Some(mask) = lut::lookup_value(SGR_CLEAR_FLAGS, &code).ok().flatten() {
            style.flags &= !mask;
            i += 1;
            continue;
        }
        if let Ok(Some(&(min, _, target, base))) =
            table_engine::find_rule(SGR_COLOR_RANGES, |&(min, max, _, _)| {
                code >= min && code <= max
            })
        {
            set_target_color(style, target, base + (code - min) as u32);
        }
        i += 1;
    }
}

fn push_style_span(
    spans: &mut Vec<(u16, u16, u32, u32, u16)>,
    col: u16,
    width: u16,
    style: AnsiStyleState,
) {
    if style.fg == DEFAULT_TERMINAL_COLOR
        && style.bg == DEFAULT_TERMINAL_COLOR
        && style.flags == 0
    {
        return;
    }
    let end = col.saturating_add(width);
    if let Some(last) = spans.last_mut() {
        if last.1 == col && last.2 == style.fg && last.3 == style.bg && last.4 == style.flags {
            last.1 = end;
            return;
        }
    }
    spans.push((col, end, style.fg, style.bg, style.flags));
}

/// Parse one line of `tmux capture-pane -e -p -N` output while maintaining `style`
/// across lines, emitting compact UTF-8 text, per-codepoint widths (`w` when any
/// wide char exists), and styled column spans `s`.
pub fn parse_ansi_line_to_compact(
    raw_line: &str,
    line_index: usize,
    style: &mut AnsiStyleState,
) -> CompactIndexedLine {
    let bytes = raw_line.as_bytes();
    let mut text = String::new();
    let mut widths: Vec<u8> = Vec::new();
    let mut spans: Vec<(u16, u16, u32, u32, u16)> = Vec::new();
    let mut has_wide = false;
    let mut col: u16 = 0;
    let mut last_kept_codepoints = 0usize;
    let mut last_kept_bytes = 0usize;

    let mut pos = 0usize;
    while pos < bytes.len() {
        if bytes[pos] == 0x1b {
            pos += 1;
            if pos >= bytes.len() {
                break;
            }
            match bytes[pos] {
                b'[' => {
                    pos += 1;
                    let start = pos;
                    while pos < bytes.len() && !(0x40..=0x7E).contains(&bytes[pos]) {
                        pos += 1;
                    }
                    if pos < bytes.len() {
                        let final_byte = bytes[pos];
                        let params = &raw_line[start..pos];
                        pos += 1;
                        if final_byte == b'm' {
                            apply_sgr_params(style, params);
                        }
                    }
                }
                b']' | b'P' | b'X' | b'^' | b'_' => {
                    // OSC / DCS / SOS / PM / APC terminated by BEL (0x07), ST (\x1b\\), or EOL
                    pos += 1;
                    while pos < bytes.len() {
                        if bytes[pos] == 0x07 {
                            pos += 1;
                            break;
                        }
                        if bytes[pos] == 0x1b && pos + 1 < bytes.len() && bytes[pos + 1] == b'\\' {
                            pos += 2;
                            break;
                        }
                        pos += 1;
                    }
                }
                _ => {
                    // Single-byte ESC sequence (or charset designation like ESC ( B)
                    if matches!(bytes[pos], b'(' | b')' | b'*' | b'+') && pos + 1 < bytes.len() {
                        pos += 2;
                    } else {
                        pos += 1;
                    }
                }
            }
            continue;
        }

        let ch = match raw_line[pos..].chars().next() {
            Some(c) => c,
            None => break,
        };
        pos += ch.len_utf8();
        let cp = ch as u32;
        if cp == b'\t' as u32 {
            let spaces = 8 - (col % 8);
            for _ in 0..spaces {
                text.push(' ');
                widths.push(1);
                push_style_span(&mut spans, col, 1, *style);
                col = col.saturating_add(1);
            }
            continue;
        }
        if is_zero_width_codepoint(cp) {
            continue;
        }
        let w: u8 = if is_wide_codepoint(cp) { 2 } else { 1 };
        if w == 2 {
            has_wide = true;
        }
        text.push(ch);
        widths.push(w);
        push_style_span(&mut spans, col, w as u16, *style);
        col = col.saturating_add(w as u16);

        let has_visible_bg_or_line = style.bg != DEFAULT_TERMINAL_COLOR
            || (style.flags & (FLAG_REVERSE | FLAG_UNDERLINE | FLAG_STRIKETHROUGH)) != 0;
        if ch != ' ' || has_visible_bg_or_line {
            last_kept_codepoints = widths.len();
            last_kept_bytes = text.len();
        }
    }

    text.truncate(last_kept_bytes);
    if has_wide {
        widths.truncate(last_kept_codepoints);
    } else {
        widths.clear();
    }

    CompactIndexedLine {
        i: line_index,
        t: text,
        w: widths,
        s: spans,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_truecolor_flags_and_persists_across_lines() {
        let mut style = AnsiStyleState::default();
        let line1 = parse_ansi_line_to_compact(
            "\x1b[48;2;33;59;73m\x1b[1;3;38;2;167;152;215mHello  ",
            10,
            &mut style,
        );
        assert_eq!(line1.t, "Hello  ");
        assert!(line1.w.is_empty());
        assert_eq!(
            line1.s,
            vec![(
                0,
                7,
                encode_truecolor(167, 152, 215),
                encode_truecolor(33, 59, 73),
                FLAG_BOLD | FLAG_ITALIC
            )]
        );

        let line2 = parse_ansi_line_to_compact("World\x1b[0m", 11, &mut style);
        assert_eq!(line2.t, "World");
        assert_eq!(
            line2.s,
            vec![(
                0,
                5,
                encode_truecolor(167, 152, 215),
                encode_truecolor(33, 59, 73),
                FLAG_BOLD | FLAG_ITALIC
            )]
        );
        assert_eq!(style, AnsiStyleState::default());
    }

    #[test]
    fn emits_double_width_for_cjk_and_aligns_style_columns() {
        let mut style = AnsiStyleState::default();
        let line = parse_ansi_line_to_compact(
            "你正在\x1b[38;5;196m对\x1b[7mA\x1b[0m  ",
            0,
            &mut style,
        );
        assert_eq!(line.t, "你正在对A");
        assert_eq!(line.w, vec![2, 2, 2, 2, 1]);
        assert_eq!(
            line.s,
            vec![
                (6, 8, 196, DEFAULT_TERMINAL_COLOR, 0),
                (8, 9, 196, DEFAULT_TERMINAL_COLOR, FLAG_REVERSE),
            ]
        );
    }

    #[test]
    fn strips_osc8_hyperlinks_and_supports_colon_truecolor() {
        let mut style = AnsiStyleState::default();
        let line = parse_ansi_line_to_compact(
            "\x1b[38:2::167:152:215m\x1b]8;;file:///tmp/test\x1b\\CREW\x1b]8;;\x1b\\\x1b[39m ok",
            3,
            &mut style,
        );
        assert_eq!(line.t, "CREW ok");
        assert_eq!(
            line.s,
            vec![(
                0,
                4,
                encode_truecolor(167, 152, 215),
                DEFAULT_TERMINAL_COLOR,
                0
            )]
        );
    }
}
