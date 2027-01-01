//! A continuation describes a position within a query. It confers no
//! authority. Recheck the allowlist and all bounds before every cursor seek.
use super::{Deserialize, Failure, MAX_KEY, MAX_ROWS, MAX_VALUE, Outcome, Provider, record};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scan<'a> {
    #[serde(borrow)]
    prefix: Option<&'a str>,
    #[serde(borrow)]
    start: Option<&'a str>,
    #[serde(borrow)]
    end: Option<&'a str>,
    #[serde(borrow)]
    after: Option<&'a str>,
    reverse: bool,
    limit: i32,
}

impl Provider {
    pub(super) fn scan(&self, name: &str, query: &Value, versioned: bool) -> Outcome<Value> {
        let scope = self.prefix(Some(name))?;
        let query = Scan::deserialize(query).map_err(|_| Failure::InvalidRange)?;
        let (low, high) = query.bounds(&self.namespace, name, &scope)?;
        let mut entries = Vec::new();
        let mut remaining = MAX_VALUE;
        let mut more = false;
        if low < high {
            self.durable
                .scan(&low, &high, query.reverse, &mut |key, raw| {
                    if key < low.as_slice() || key >= high.as_slice() {
                        return Err(Failure::Failed);
                    }
                    let tail = key.strip_prefix(&*scope).ok_or(Failure::Failed)?;
                    if !(1..=MAX_KEY).contains(&tail.len()) {
                        return Err(Failure::Failed);
                    }
                    let key = std::str::from_utf8(tail).map_err(|_| Failure::Failed)?;
                    let (revision, value) = record(raw)?;
                    if entries.len() == query.limit as usize || value.len() > remaining {
                        more = true;
                        return Ok(false);
                    }
                    remaining -= value.len();
                    entries.push((key.to_owned(), value.to_vec(), *revision));
                    Ok(true)
                })?;
        }
        let mut page = json!({});
        if more {
            let (last, _, _) = entries.last().ok_or(Failure::LimitExceeded)?;
            let cursor = query.cursor(&self.namespace, name, last);
            page["next"] = Value::String(URL_SAFE_NO_PAD.encode(cursor.to_string()));
        }
        page["entries"] = Value::Array(
            entries
                .into_iter()
                .map(|(key, value, revision)| {
                    let mut row = json!({"key": key, "value": STANDARD.encode(value)});
                    if versioned {
                        row["revision"] = Value::String(super::revision_hex(&revision));
                    }
                    row
                })
                .collect(),
        );
        Ok(page)
    }
}

impl Scan<'_> {
    fn bounds(&self, ns: &str, name: &str, scope: &[u8]) -> Outcome<(Vec<u8>, Vec<u8>)> {
        let start = self.start.unwrap_or_default();
        let prefix = self.prefix.unwrap_or_default();
        if !(1..=MAX_ROWS as i32).contains(&self.limit)
            || prefix.len() > MAX_KEY
            || start.len() > MAX_KEY
            || self
                .end
                .is_some_and(|end| end.len() > MAX_KEY || start > end)
        {
            return Err(Failure::InvalidRange);
        }
        let encode = |key: &str| [scope, key.as_bytes()].concat();
        let mut low = encode(start.max(prefix));
        // The upper boundary can fall inside a UTF-8 sequence. It is a
        // comparison key only, never exposed as a user-visible string.
        let mut high = encode(prefix);
        let last = high
            .iter_mut()
            .rposition(|byte| *byte != u8::MAX)
            .ok_or(Failure::Failed)?;
        high[last] += 1;
        high.truncate(last + 1);
        if let Some(end) = self.end {
            high = high.min(encode(end));
        }
        if let Some(after) = self.after {
            if after.len() > 16 * 1024 {
                return Err(Failure::InvalidCursor);
            }
            let data = URL_SAFE_NO_PAD
                .decode(after)
                .map_err(|_| Failure::InvalidCursor)?;
            let cursor: Value =
                serde_json::from_slice(&data).map_err(|_| Failure::InvalidCursor)?;
            let last = cursor[7].as_str().ok_or(Failure::InvalidCursor)?;
            if !(1..=MAX_KEY).contains(&last.len())
                || self.cursor(ns, name, last).to_string().as_bytes() != data
            {
                return Err(Failure::InvalidCursor);
            }
            let key = encode(last);
            if key < low || key >= high {
                return Err(Failure::InvalidCursor);
            }
            if self.reverse {
                high = key;
            } else {
                low = key;
                low.push(0);
            }
        }
        Ok((low, high))
    }

    fn cursor(&self, ns: &str, name: &str, last: &str) -> Value {
        json!([
            1,
            ns,
            name,
            self.prefix,
            self.start,
            self.end,
            self.reverse,
            last
        ])
    }
}
