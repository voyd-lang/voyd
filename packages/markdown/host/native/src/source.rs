//! Parts of the public node stream preserve the author's spelling. The
//! Markdown AST alone loses escapes, image formatting and blank line spans.
use markdown::{
    mdast::{Html, Text},
    unist::Position,
};
use std::borrow::Cow;

pub fn span<'a>(source: &'a str, position: Option<&Position>) -> Option<&'a str> {
    let p = position?;
    source.get(p.start.offset..p.end.offset)
}

pub fn html_block(source: &str, html: &Html) -> String {
    let mut value = html.value.clone();
    if let Some(end) = html.position.as_ref().map(|p| p.end.offset)
        && let Some(tail) = source.get(end..)
    {
        for line in tail
            .split_inclusive('\n')
            .take_while(|s| s.trim_ascii().is_empty())
        {
            value.push_str(line);
        }
    }
    value
}

/// Return the original image label, including inline formatting, without
/// interpreting any of it as markup. Only brackets lose their escapes.
pub fn image_label(raw: &str) -> Option<String> {
    let input = raw.strip_prefix("![")?;
    let mut chars = input.char_indices();
    let mut nesting = 0;
    while let Some((at, ch)) = chars.next() {
        match ch {
            '\\' => {
                chars.next();
            }
            '[' => nesting += 1,
            ']' if nesting == 0 => {
                let label = input[..at].replace("\\[", "[").replace("\\]", "]");
                return Some(entities(&label).into_owned());
            }
            ']' => nesting -= 1,
            '\n' => return None,
            _ => {}
        }
    }
    None
}

/// Keep escaped punctuation in separate text nodes. Use the parsed value
/// as the authority when a container or table also rewrites the text.
pub fn text_parts<'a>(source: &str, text: &'a Text, link: bool) -> Option<Vec<&'a str>> {
    let p = text.position.as_ref()?;
    // The first escape marker falls just before the text's AST position.
    let from = p.start.offset;
    let leading = from > 0 && source.as_bytes().get(from - 1) == Some(&b'\\');
    let raw = source.get(from - usize::from(leading)..p.end.offset)?;
    if !raw.contains('\\') {
        return None;
    }
    // A link label consumes its own escaped delimiters during tokenization.
    let raw = if link {
        Cow::Owned(raw.replace("\\[", "[").replace("\\]", "]"))
    } else {
        Cow::Borrowed(raw)
    };
    let raw = entities(&raw);
    let mut parts = Vec::new();
    let mut rest = text.value.as_str();
    let mut append = |part: &str| {
        let suffix = rest.strip_prefix(part)?;
        if !part.is_empty() {
            parts.push(&rest[..part.len()]);
        }
        rest = suffix;
        Some(())
    };
    let mut start = 0;
    for (at, _) in raw.match_indices('\\') {
        if at < start
            || !raw
                .as_bytes()
                .get(at + 1)
                .is_some_and(u8::is_ascii_punctuation)
        {
            continue;
        }
        append(&raw[start..at])?;
        start = at + 2;
        append(&raw[start - 1..start])?;
    }
    if start == 0 {
        return None;
    }
    append(&raw[start..])?;
    rest.is_empty().then_some(parts)
}

fn entities(input: &str) -> Cow<'_, str> {
    if !input.contains('&') {
        return Cow::Borrowed(input);
    }
    let mut result = String::with_capacity(input.len());
    let mut pieces = input.split('&');
    result.push_str(pieces.next().unwrap_or_default());
    for piece in pieces {
        if let Some((name, suffix)) = piece.split_once(';')
            && let Some(decoded) = entity(name)
        {
            result.push_str(&decoded);
            result.push_str(suffix);
        } else {
            result.push('&');
            result.push_str(piece);
        }
    }
    Cow::Owned(result)
}

fn entity(name: &str) -> Option<String> {
    let Some(numeric) = name.strip_prefix('#') else {
        return markdown::decode_named(name, true);
    };
    let (digits, base) = match numeric.strip_prefix(['x', 'X']) {
        Some(hex) => (hex, 16),
        None => (numeric, 10),
    };
    // markdown::decode_numeric expects validated digits.
    u32::from_str_radix(digits, base).ok()?;
    Some(markdown::decode_numeric(digits, base))
}
