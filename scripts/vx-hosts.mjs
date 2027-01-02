// Freeze the host's Unicode URL character classes, as with
// scripts/selfhost/unicode.mjs. Regenerate when advancing Unicode versions.
// These probes never make a network request. We only need validation and
// numeric-host detection, not ASCII serialization of international names.
import { domainToASCII, domainToUnicode } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";

// Older versions of Ada skip direction checks on neighboring labels.
// Generating from one would silently collapse several classes below.
if (domainToASCII("0a.א") || !domainToASCII("a0.א")) {
  throw new Error(
    "Regenerate with a URL parser that checks the entire domain (Node 26.15.1).",
  );
}

// Keep only the distinctions validation uses. For example, the thousands of
// CJK ideographs which map to other ideographs need a single output class.
// A mapping can expand to multiple digits, marks or joining letters.
const mappings = new Map();
const kinds = new Uint8Array(0x110000);
const marks = [];
const starters = new Set();
const tails = new Set();
for (let cp = 128; cp < kinds.length; cp++) {
  const ch = String.fromCodePoint(cp);
  const kind = classify(ch);
  kinds[cp] = kind;
  // A normally forbidden angle bracket can compose with the solidus
  // overlay to form ≮ or ≯. Keep its compatibility mappings until then.
  if (
    kind === 0 &&
    /^[<>]$/.test(ch.normalize("NFKC")) &&
    domainToASCII(ch + "\u0338")
  ) {
    mappings.set(cp, ch.normalize("NFKC"));
  }
  if (kind <= 1 || kind === 13 || kind === 14) continue;
  const rtl = kind === 2 || kind === 4 || (kind >= 10 && kind <= 12);
  // Hyphens prevent composition with the surrounding letters.
  const probe = rtl ? "א-" + ch + "-א" : "a-" + ch + "-b";
  const mapped = domainToUnicode(probe).slice(2, -2);
  if (!mapped) throw new Error("Unexpected mapping for " + cp);
  if (mapped !== ch) {
    mappings.set(cp, mapped);
    continue;
  }
  if (/\p{M}/u.test(ch) && combining(ch)) marks.push(ch);
  if (cp >= 0xac00 && cp <= 0xd7a3) continue; // Hangul is algorithmic.
  const parts = [...ch.normalize("NFD")];
  if (parts.length < 2) continue;
  const last = parts.pop();
  const first = parts.join("").normalize("NFC");
  if ([...first].length !== 1 || (first + last).normalize("NFC") !== ch)
    throw new Error("Unexpected composition for " + cp);
  // A precomposed letter can decompose again when another mark follows.
  starters.add(first);
  starters.add(ch);
  tails.add(last);
}

// Rank combining classes by observing canonical order. The order, equality
// and the distinction from zero are all we need (Unicode UAX #15).
function combining(ch) {
  const first = [...ch.normalize("NFD")][0];
  const probe = "\u0345" + first + "\u0334"; // classes 240, unknown, 1
  return probe.normalize("NFD") !== probe;
}

function order(a, b) {
  if ((a + b).normalize("NFD") !== a + b) return 1;
  return (b + a).normalize("NFD") !== b + a ? -1 : 0;
}

const ranks = new Map();
let previous;
let rank = 0;
for (const ch of marks.sort(order)) {
  if (!previous || order(ch, previous)) rank++;
  ranks.set(ch.codePointAt(0), rank);
  previous = ch;
}
if (rank >= 64) throw new Error("Combining class field overflow");

// Group starters by the marks that can change their NFC spelling. Each
// transition leads to another starter, a completed composition (0) or
// a reordering which leaves combining marks (1).
const ids = new Map();
const groups = new Map();
const pairs = [];
let nextId = 132; // ASCII and Hangul have fixed identities.
for (const ch of tails) ids.set(ch, nextId++);
function identity(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 128) return cp;
  if (!ids.has(ch) && starters.has(ch)) transitions(ch);
  return ids.get(ch) || 0;
}

function transitions(ch) {
  const row = [];
  for (const mark of tails) {
    const text = ch + mark;
    const normalized = text.normalize("NFC");
    if (text === normalized) continue;
    const next = [...normalized].length === 1 ? identity(normalized) : 1;
    row.push([ids.get(mark), next]);
  }
  if (!row.length) return;
  const key = JSON.stringify(row);
  const fixed = ch.codePointAt(0) < 128 ? ch.codePointAt(0) : ids.get(ch);
  if (!fixed && groups.has(key)) {
    ids.set(ch, groups.get(key));
    return;
  }
  const id = fixed ?? nextId++;
  ids.set(ch, id);
  groups.set(key, id);
  for (const [tail, next] of row) pairs.push([id, tail, next]);
}
for (const ch of starters) {
  if (!ids.has(ch) || tails.has(ch)) transitions(ch);
}

// Low 7 bits hold an ASCII byte or class, the next 6 a combining rank.
// Only characters participating in composition need a separate identity.
function token(ch) {
  const cp = ch.codePointAt(0);
  const kind = cp < 128 ? cp : kinds[cp];
  let id = ids.get(ch) || 0;
  if (cp < 128) return cp;
  if (cp >= 0x1100 && cp <= 0x1112) id = 128;
  if (cp >= 0x1161 && cp <= 0x1175) id = 129;
  if (cp >= 0x11a8 && cp <= 0x11c2) id = 130;
  // LV syllables are recognized by arithmetic in lookup().
  return kind + (ranks.get(cp) || 0) * 128 + id * 8192;
}

const rows = [
  "// Generated by node scripts/vx-hosts.mjs with Unicode " +
    process.versions.unicode +
    ".",
  "// Printable base-32 varints offset by 40. See vx::idna for the record layout.",
  "let virama_rank = " + ranks.get(0x94d),
  "let overlay_id = " + ids.get("\u0338"),
];
const changes = [];
const offsets = new Map();
let expansions = "";
let last;
for (let cp = 128; cp < kinds.length; cp++) {
  // Even entries hold a canonical token. Odd entries point to a mapping.
  const mapped = mappings.get(cp);
  let entry;
  if (mapped !== undefined) {
    const parts = [...mapped].map(token);
    const bytes = number(parts.length) + parts.map(number).join("");
    if (!offsets.has(bytes)) {
      offsets.set(bytes, expansions.length);
      expansions += bytes;
    }
    entry = offsets.get(bytes) * 2 + 1;
  } else {
    entry = token(String.fromCodePoint(cp)) * 2;
  }
  if (last !== entry) changes.push([cp, entry]);
  last = entry;
}
rows.push("fn mappings() -> String", "  " + JSON.stringify(expansions));
blocks("ranges", changes, 96);
blocks(
  "pairs",
  pairs.sort((a, b) => a[0] - b[0]),
  48,
);

function number(n) {
  let s = String.fromCharCode(40 + (n & 31));
  while ((n >>>= 5)) s = String.fromCharCode(72 + (n & 31)) + s;
  return s;
}

// Each block is independently decodable. Never split a group of pairs
// sharing a starter. Store leading code points as differences.
function blocks(name, entries, size) {
  rows.push("fn " + name + "(code: i32) -> String");
  let i = 0;
  while (i < entries.length) {
    let prior = 0;
    let encoded = "";
    const end = i + size;
    do {
      const [key, ...values] = entries[i++];
      if (name === "ranges") {
        // The common case is a transition on the very next scalar.
        if (key !== prior + 1) encoded += number(0) + number(key - prior);
        encoded += number(values[0] + 1);
      } else {
        encoded += number(key - prior) + values.map(number).join("");
      }
      prior = key;
    } while (i < entries.length && (i < end || entries[i][0] === prior));
    if (i < entries.length) {
      rows.push("  if code < " + entries[i][0] + ":");
      rows.push("    return " + JSON.stringify(encoded));
    } else rows.push("  " + JSON.stringify(encoded));
  }
}

const file = new URL("../packages/vx/src/idna.voyd", import.meta.url);
const source = readFileSync(file, "utf8");
const start = source.indexOf("// Generated by node scripts/vx-hosts.mjs");
if (start < 0) throw new Error("Missing IDNA table marker");
const generated = source.slice(0, start) + rows.join("\n") + "\n";
if (process.argv.includes("--check")) {
  if (generated !== source) throw new Error("Run node scripts/vx-hosts.mjs");
} else writeFileSync(file, generated);

// See idna.voyd for the class numbers. Probe only the distinctions needed
// by the Bidi rule (RFC 5893 §2) and joiner checks (RFC 5892 Appendix A).
function classify(ch) {
  if (ch === "\u200c") return 13;
  if (ch === "\u200d") return 14;
  const middle = domainToASCII("a" + ch + "b");
  const rtl = domainToASCII("א" + ch + "א");
  if (!middle && !rtl) return 0;
  if (middle === "ab") return 1;
  if (/^a[.0-9a-z-]b$/.test(middle)) return middle.charCodeAt(1);
  if (!middle) {
    // Arabic numbers cannot share a label with European numbers.
    if (!domainToASCII("א1" + ch + "א")) return 2;
    const left = domainToASCII("א" + ch + "\u200cب");
    const right = domainToASCII("ب\u200c" + ch + "א");
    if (left) return right ? 10 : 12;
    return right ? 11 : 4;
  }
  if (!domainToASCII(ch + ".test")) {
    // A combining mark may continue a label but never begin one.
    if (domainToASCII("a" + ch + "\u200d")) return 8;
    return rtl ? 3 : 9;
  }
  if (!rtl) return 6;
  return domainToASCII("א٠" + ch + "א") ? 5 : 7;
}
