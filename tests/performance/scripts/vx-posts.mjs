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
