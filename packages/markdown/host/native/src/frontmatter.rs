//! Only the fenced header is YAML. Convert its events to the JSON-compatible
//! subset accepted by Voyd's data decoder, without ever expanding aliases.
use crate::bindings::{
    SplitFrontmatterResultErrError as Error, SplitFrontmatterResultOkValue as Parts,
};
use saphyr_parser::{Event, Marker, Parser, ScalarStyle, StrInput};
use serde_json::{Map, Value};

const HEADER_BYTES: usize = 65_536;
const MAX_DEPTH: usize = 32;

pub fn split(source: &str) -> Result<Parts, Error> {
    if source.encode_utf16().count() > 1_000_000 {
        return Err(error("limit", "Markdown input too long", 1, 1));
    }
    let mut lines = source.split_inclusive('\n');
    let opening = lines.next().unwrap_or_default();
    if !fence(opening) {
        return Err(error("missing", "Expected opening --- on line 1", 1, 1));
    }
    let start = opening.len();
    let mut end = start;
    for (index, line) in lines.enumerate() {
        if fence(line) {
            let yaml = &source[start..end];
            let value = Header(Parser::new_from_str(yaml)).mapping()?;
            return Ok(Parts {
                json: value.to_string(),
                body: source[end + line.len()..].into(),
            });
        }
        end += line.len();
        if end - start > HEADER_BYTES {
            return Err(error(
                "limit",
                "YAML header exceeds 65536 bytes",
                index + 2,
                1,
            ));
        }
        // A raw NUL can look like end-of-input to a YAML scanner.
        if let Some((prefix, _)) = line.split_once('\0') {
            return Err(error(
                "yaml",
                "NUL in YAML header",
                index + 2,
                prefix.chars().count() + 1,
            ));
        }
    }
    Err(error("unclosed", "Missing closing ---", 1, 1))
}

fn fence(line: &str) -> bool {
    matches!(line, "---\n" | "---\r\n" | "---")
}

fn error(code: &str, message: &str, line: usize, column: usize) -> Error {
    Error {
        code: code.into(),
        message: message.into(),
        line: line as i32,
        column: column as i32,
    }
}

// Saphyr counts lines from one and columns from zero. Include the opening fence.
fn at(mark: Marker, message: &str) -> Error {
    error("yaml", message, mark.line() + 1, mark.col() + 1)
}

struct Header<'a>(Parser<'a, StrInput<'a>>);

impl<'a> Header<'a> {
    fn next(&mut self) -> Result<(Event<'a>, Marker), Error> {
        let (event, span) = self
            .0
            .next()
            .ok_or_else(|| error("yaml", "Unexpected end of YAML", 2, 1))?
            .map_err(|e| at(*e.marker(), e.info()))?;
        match event {
            Event::MappingStart(0, None)
            | Event::SequenceStart(0, None)
            | Event::Scalar(_, _, 0, None) => {}
            Event::MappingStart(..)
            | Event::SequenceStart(..)
            | Event::Scalar(..)
            | Event::Alias(_) => {
                return Err(at(
                    span.start,
                    "Anchors, aliases and explicit tags are disabled",
                ));
            }
            _ => {}
        }
        Ok((event, span.start))
    }

    fn mapping(mut self) -> Result<Value, Error> {
        self.next()?; // StreamStart
        let (start, mark) = self.next()?;
        if !matches!(start, Event::DocumentStart(_)) {
            return Err(at(mark, "Expected a YAML mapping"));
        }
        let (root, mark) = self.next()?;
        if !matches!(root, Event::MappingStart(..)) {
            return Err(at(mark, "Expected a YAML mapping"));
        }
        let value = self.value(root, mark, 0)?;
        self.next()?; // DocumentEnd
        let (end, mark) = self.next()?;
        if end != Event::StreamEnd {
            return Err(at(mark, "Expected a single YAML document"));
        }
        Ok(value)
    }

    fn value(&mut self, event: Event<'a>, mark: Marker, depth: usize) -> Result<Value, Error> {
        if let Event::Scalar(text, style, ..) = event {
            return if style == ScalarStyle::Plain {
                scalar(&text).map_err(|message| at(mark, message))
            } else {
                Ok(Value::String(text.into_owned()))
            };
        }
        if depth >= MAX_DEPTH {
            return Err(error(
                "limit",
                "YAML nesting exceeds 32 collections",
                mark.line() + 1,
                mark.col() + 1,
            ));
        }
        match event {
            Event::MappingStart(..) => {
                let mut fields = Map::new();
                loop {
                    let (key, pos) = self.next()?;
                    if key == Event::MappingEnd {
                        return Ok(Value::Object(fields));
                    }
                    let Event::Scalar(name, ..) = key else {
                        return Err(at(pos, "Expected a scalar field name"));
                    };
                    if fields.contains_key(name.as_ref()) {
                        return Err(at(pos, "Duplicate field name"));
                    }
                    let (item, pos) = self.next()?;
                    fields.insert(name.into_owned(), self.value(item, pos, depth + 1)?);
                }
            }
            Event::SequenceStart(..) => {
                let mut items = Vec::new();
                loop {
                    let (item, pos) = self.next()?;
                    if item == Event::SequenceEnd {
                        return Ok(Value::Array(items));
                    }
                    items.push(self.value(item, pos, depth + 1)?);
                }
            }
            _ => Err(at(mark, "Expected a YAML value")),
        }
    }
}

// Resolve only plain scalars. In particular, dates and YAML 1.1 words like
// 'yes' stay strings. Never silently round an out-of-range integer to f64.
fn scalar(text: &str) -> Result<Value, &'static str> {
    match text {
        "" | "~" | "null" | "Null" | "NULL" => return Ok(Value::Null),
        "true" | "True" | "TRUE" => return Ok(Value::Bool(true)),
        "false" | "False" | "FALSE" => return Ok(Value::Bool(false)),
        _ => {}
    }
    let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
    if !unsigned.is_empty() && unsigned.bytes().all(|b| b.is_ascii_digit()) {
        return text
            .parse::<i64>()
            .map(Value::from)
            .map_err(|_| "Integer outside signed 64-bit range");
    }
    if unsigned.eq_ignore_ascii_case(".inf") || unsigned.eq_ignore_ascii_case(".nan") {
        return Err("Expected a finite number");
    }
    if text.contains(['.', 'e', 'E'])
        && let Ok(n) = text.parse::<f64>()
    {
        if !n.is_finite() {
            return Err("Expected a finite number");
        }
        return Ok(Value::from(n));
    }
    Ok(Value::String(text.into()))
}
