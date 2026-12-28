import assert from "node:assert/strict";

export function withPosts(source, pages) {
  return pages === 3
    ? source
    : source.replace(
        /fn posts\(\) -> Array<Post>\n[\s\S]*?\n\n/,
        `fn posts() -> Array<Post>
  var items = Array<Post>()
  for i in 1..${pages}:
    items.push(Post { slug: "post-\${i}", title: "Salt & Pine \${i}", date: "October 18", text: "The first ferry ← 船 & <gulls>." })
  items

`,
      );
}

// Only the old shell adds indentation. Keep every byte of the VX body.
export function compactShell(html) {
  const start = html.indexOf("<main ");
  const end = html.lastIndexOf("</main>") + 7;
  assert(start > 0 && end > start);
  const compact = (part) => part.replace(/\n */g, "");
  return (
    compact(html.slice(0, start)) +
    html.slice(start, end) +
    compact(html.slice(end))
  );
}
