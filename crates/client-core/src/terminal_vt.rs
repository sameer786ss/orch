use std::num::NonZeroU16;

use parking_lot::Mutex;
use vt100::Color;

pub const MIN_COLS: u16 = 20;
pub const MAX_COLS: u16 = 240;
pub const MIN_ROWS: u16 = 8;
pub const MAX_ROWS: u16 = 120;

#[derive(Debug, Clone)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct VtSpan {
    pub text: String,
    pub fg: u32,
    pub bg: u32,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub inverse: bool,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct VtRow {
    pub spans: Vec<VtSpan>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct VtSnapshot {
    pub rows: Vec<VtRow>,
    pub cursor_row: u16,
    pub cursor_col: u16,
    pub cursor_visible: bool,
    pub is_alt_screen: bool,
    pub cols: u16,
    pub viewport_rows: u16,
    pub title: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct CellAttrs {
    fg: u32,
    bg: u32,
    bold: bool,
    italic: bool,
    underline: bool,
    inverse: bool,
}

fn palette_color(idx: u8) -> u32 {
    const ANSI16: [u32; 16] = [
        0xFF1E1E1E, 0xFFCD3131, 0xFF0DBC79, 0xFFE5E510,
        0xFF2472C8, 0xFFBC3FBC, 0xFF11A8CD, 0xFFE5E5E5,
        0xFF666666, 0xFFF14C4C, 0xFF23D18B, 0xFFF5F543,
        0xFF3B8EEA, 0xFFD670D6, 0xFF29B8DB, 0xFFFFFFFF,
    ];
    match idx {
        0..=15 => ANSI16[idx as usize],
        16..=231 => {
            let n = idx - 16;
            let r_i = n / 36;
            let g_i = (n % 36) / 6;
            let b_i = n % 6;
            let to_u8 = |v: u8| if v == 0 { 0u32 } else { (v as u32) * 40 + 55 };
            0xFF000000 | (to_u8(r_i) << 16) | (to_u8(g_i) << 8) | to_u8(b_i)
        }
        232..=255 => {
            let gray = ((idx - 232) as u32) * 10 + 8;
            0xFF000000 | (gray << 16) | (gray << 8) | gray
        }
    }
}

fn color_to_argb(c: Color) -> u32 {
    match c {
        Color::Default => 0,
        Color::Idx(i) => palette_color(i),
        Color::Rgb(r, g, b) => 0xFF000000 | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32),
    }
}

fn nonzero_dims(cols: u16, rows: u16) -> (NonZeroU16, NonZeroU16) {
    let c = cols.clamp(MIN_COLS, MAX_COLS);
    let r = rows.clamp(MIN_ROWS, MAX_ROWS);
    (
        NonZeroU16::new(c).expect("clamped cols >= MIN_COLS"),
        NonZeroU16::new(r).expect("clamped rows >= MIN_ROWS"),
    )
}

#[derive(Default)]
struct TitleCallbacks {
    title: String,
}

impl vt100::Callbacks for TitleCallbacks {
    fn set_window_title(&mut self, _: &mut vt100::Screen, title: &[u8]) {
        self.title = String::from_utf8_lossy(title).into_owned();
    }
}

#[cfg_attr(feature = "uniffi", derive(uniffi::Object))]
pub struct VtTerminal {
    parser: Mutex<vt100::Parser<TitleCallbacks>>,
    scrollback: usize,
}

#[cfg_attr(feature = "uniffi", uniffi::export)]
impl VtTerminal {
    #[cfg_attr(feature = "uniffi", uniffi::constructor)]
    pub fn new(cols: u16, rows: u16, scrollback: u32) -> Self {
        let (c, r) = nonzero_dims(cols, rows);
        let sb = scrollback as usize;
        Self {
            parser: Mutex::new(vt100::Parser::new_with_callbacks(
                r,
                c,
                sb,
                TitleCallbacks::default(),
            )),
            scrollback: sb,
        }
    }

    pub fn feed(&self, bytes: Vec<u8>) {
        if !bytes.is_empty() {
            self.parser.lock().process(&bytes);
        }
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        let (c, r) = nonzero_dims(cols, rows);
        self.parser.lock().set_size(r, c);
    }

    pub fn clear(&self) {
        let mut guard = self.parser.lock();
        let (rows, cols) = guard.screen().size();
        *guard = vt100::Parser::new_with_callbacks(
            rows,
            cols,
            self.scrollback,
            TitleCallbacks::default(),
        );
    }

    pub fn set_scrollback(&self, offset: u32) -> u32 {
        let mut guard = self.parser.lock();
        guard.screen_mut().set_scrollback(offset as usize);
        guard.screen().scrollback() as u32
    }

    pub fn max_scrollback(&self) -> u32 {
        let mut guard = self.parser.lock();
        let prev = guard.screen().scrollback();
        guard.screen_mut().set_scrollback(usize::MAX);
        let max = guard.screen().scrollback();
        guard.screen_mut().set_scrollback(prev);
        max as u32
    }

    pub fn snapshot(&self) -> VtSnapshot {
        let guard = self.parser.lock();
        let screen = guard.screen();
        let (rows_nz, cols_nz) = screen.size();
        let num_rows = rows_nz.get();
        let num_cols = cols_nz.get();
        let (cursor_row, cursor_col) = screen.cursor_position();

        let mut rows = Vec::with_capacity(num_rows as usize);
        for r in 0..num_rows {
            let mut spans: Vec<VtSpan> = Vec::new();
            let mut current_attrs: Option<CellAttrs> = None;
            let mut current_text = String::new();

            for c in 0..num_cols {
                let (ch, attrs) = match screen.cell(r, c) {
                    Some(cell) if !cell.is_wide_continuation() => {
                        let s = if cell.has_contents() {
                            cell.contents()
                        } else {
                            " "
                        };
                        (
                            s,
                            CellAttrs {
                                fg: color_to_argb(cell.fgcolor()),
                                bg: color_to_argb(cell.bgcolor()),
                                bold: cell.bold(),
                                italic: cell.italic(),
                                underline: cell.underline(),
                                inverse: cell.inverse(),
                            },
                        )
                    }
                    Some(_) => continue,
                    None => (
                        " ",
                        CellAttrs {
                            fg: 0,
                            bg: 0,
                            bold: false,
                            italic: false,
                            underline: false,
                            inverse: false,
                        },
                    ),
                };

                if current_attrs == Some(attrs) {
                    current_text.push_str(ch);
                } else {
                    if let Some(prev) = current_attrs.take() {
                        spans.push(VtSpan {
                            text: std::mem::take(&mut current_text),
                            fg: prev.fg,
                            bg: prev.bg,
                            bold: prev.bold,
                            italic: prev.italic,
                            underline: prev.underline,
                            inverse: prev.inverse,
                        });
                    }
                    current_attrs = Some(attrs);
                    current_text.push_str(ch);
                }
            }

            if let Some(prev) = current_attrs {
                let trimmed_len = current_text.trim_end_matches(' ').len();
                if prev.bg == 0 && !prev.inverse && !prev.underline {
                    current_text.truncate(trimmed_len);
                }
                if !current_text.is_empty() || spans.is_empty() {
                    spans.push(VtSpan {
                        text: current_text,
                        fg: prev.fg,
                        bg: prev.bg,
                        bold: prev.bold,
                        italic: prev.italic,
                        underline: prev.underline,
                        inverse: prev.inverse,
                    });
                }
            }

            rows.push(VtRow { spans });
        }

        VtSnapshot {
            rows,
            cursor_row,
            cursor_col,
            cursor_visible: !screen.hide_cursor(),
            is_alt_screen: screen.alternate_screen(),
            cols: num_cols,
            viewport_rows: num_rows,
            title: guard.callbacks().title.clone(),
        }
    }
}
