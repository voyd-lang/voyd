//! Pure Markdown provider. All policy and tree construction live here,
//! whether the crate is linked directly or compiled as a Wasm component.
#[path = "../../generated/voyd_adapter.rs"]
mod bindings;
mod frontmatter;
mod source;

use anyhow::{Context, Result, bail, ensure};
use bindings::{ToStaticResultItem as Html, ToStaticResultItemElementAttrs as Attrs};
use markdown::{
    ParseOptions,
    mdast::{AlignKind, Definition, Node, Table},
};
use std::collections::HashMap;
use url::Url;

pub fn adapter() -> bindings::Bindings {
    bindings::bind(Renderer)
}

struct Renderer;
impl bindings::Adapter for Renderer {
    fn split_frontmatter(&self, source: String) -> Result<bindings::SplitFrontmatterResult> {
        use bindings::SplitFrontmatterResult as Reply;
        Ok(match frontmatter::split(&source) {
            Ok(value) => Reply::Ok { value },
            Err(error) => Reply::Err { error },
        })
    }

    fn to_static(&self, source: String) -> Result<Vec<Html>> {
        ensure!(
            source.encode_utf16().count() <= 1_000_000,
            "Markdown input too long"
        );
        let mut options = ParseOptions::gfm();
        options.constructs.gfm_footnote_definition = false;
        options.constructs.gfm_label_start_footnote = false;
        let source = source
            .replace("\r\n", "\n")
            .replace('\r', "\n")
            .replace('\0', "\u{fffd}");
        let root = markdown::to_mdast(&source, &options).map_err(|err| anyhow::anyhow!("{err}"))?;
        let mut writer = Writer::new(&root, &source)?;
        writer.node(&root)?;
        Ok(writer.out)
    }
}

struct Writer<'a> {
    source: &'a str,
    out: Vec<Html>,
    siblings: i32,
    depth: usize,
    in_link: bool,
    base: Url,
    definitions: HashMap<&'a str, &'a Definition>,
}

impl<'a> Writer<'a> {
    fn new(root: &'a Node, source: &'a str) -> Result<Self> {
        let mut definitions = HashMap::new();
        let mut pending = vec![root];
        while let Some(node) = pending.pop() {
            if let Node::Definition(def) = node {
                definitions.entry(def.identifier.as_str()).or_insert(def);
            }
            if let Some(children) = node.children() {
                pending.extend(children.iter().rev());
            }
        }
        Ok(Self {
            source,
            out: Vec::new(),
            siblings: 0,
            depth: 0,
            in_link: false,
            base: Url::parse("https://voyd.invalid/")?,
            definitions,
        })
    }

    fn node(&mut self, node: &Node) -> Result<()> {
        use Node::*;
        match node {
            Root(r) => self.blocks(&r.children),
            Definition(_) => Ok(()),
            Text(t) => {
                if let Some(parts) = source::text_parts(self.source, t, self.in_link) {
                    return parts.into_iter().try_for_each(|piece| self.text(piece));
                }
                self.text(&t.value)
            }
            Html(raw) => self.text(&raw.value),
            Break(_) => self.empty("br", Attrs::default()),
            ThematicBreak(_) => self.empty("hr", Attrs::default()),
            InlineCode(c) => self.element("code", Attrs::default(), |w| w.text(&c.value)),
            Code(c) => {
                let class = c
                    .lang
                    .as_ref()
                    .filter(|s| {
                        !s.is_empty()
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"_+.-".contains(&b))
                    })
                    .map(|lang| format!("language-{lang}"));
                self.element("pre", Attrs::default(), |w| {
                    w.element(
                        "code",
                        Attrs {
                            class,
                            ..Attrs::default()
                        },
                        |w| w.text(&c.value),
                    )
                })
            }
            Paragraph(p) => self.group("p", &p.children),
            Heading(h) => self.group(&format!("h{}", h.depth), &h.children),
            Strong(s) => self.group("strong", &s.children),
            Emphasis(e) => self.group("em", &e.children),
            Delete(d) => self.group("del", &d.children),
            Blockquote(b) => {
                self.element("blockquote", Attrs::default(), |w| w.blocks(&b.children))
            }
            List(list) => {
                let tag = if list.ordered { "ol" } else { "ul" };
                let start = list
                    .start
                    .filter(|n| *n != 1)
                    .map(i32::try_from)
                    .transpose()?;
                let loose = list.spread
                    || list
                        .children
                        .iter()
                        .any(|n| matches!(n,ListItem(i) if i.spread));
                self.element(
                    tag,
                    Attrs {
                        start,
                        ..Attrs::default()
                    },
                    |w| {
                        for node in &list.children {
                            let ListItem(item) = node else {
                                bail!("Expected list item")
                            };
                            w.element("li", Attrs::default(), |w| {
                                if item.checked.is_some() {
                                    w.empty(
                                        "input",
                                        Attrs {
                                            checked: item.checked,
                                            ..Attrs::default()
                                        },
                                    )?;
                                }
                                for child in &item.children {
                                    match child {
                                        Paragraph(p) if !loose => w.nodes(&p.children)?,
                                        _ => w.block(child)?,
                                    }
                                }
                                Ok(())
                            })?;
                        }
                        Ok(())
                    },
                )
            }
            Link(l) => self.link(&l.url, &l.title, |w| w.nodes(&l.children)),
            Image(i) => self.image(&i.url, &i.title, &i.alt, node),
            LinkReference(l) => {
                let def = *self
                    .definitions
                    .get(l.identifier.as_str())
                    .context("Missing link definition")?;
                self.link(&def.url, &def.title, |w| w.nodes(&l.children))
            }
            ImageReference(i) => {
                let def = *self
                    .definitions
                    .get(i.identifier.as_str())
                    .context("Missing image definition")?;
                self.image(&def.url, &def.title, &i.alt, node)
            }
            Table(t) => self.table(t),
            _ => bail!("Unsupported Markdown node"),
        }
    }

    fn table(&mut self, table: &Table) -> Result<()> {
        let row = |w: &mut Self, row: &Node, tag: &str| {
            let Node::TableRow(row) = row else {
                bail!("Expected table row")
            };
            w.element("tr", Attrs::default(), |w| {
                for (i, alignment) in table.align.iter().enumerate() {
                    let align = match alignment {
                        AlignKind::Left => Some("left".into()),
                        AlignKind::Center => Some("center".into()),
                        AlignKind::Right => Some("right".into()),
                        AlignKind::None => None,
                    };
                    w.element(
                        tag,
                        Attrs {
                            align,
                            ..Attrs::default()
                        },
                        |w| {
                            if let Some(Node::TableCell(cell)) = row.children.get(i) {
                                w.nodes(&cell.children)?;
                            }
                            Ok(())
                        },
                    )?;
                }
                Ok(())
            })
        };
        let (head, body) = table
            .children
            .split_first()
            .context("Missing table header")?;
        self.element("table", Attrs::default(), |w| {
            w.element("thead", Attrs::default(), |w| row(w, head, "th"))?;
            w.element("tbody", Attrs::default(), |w| {
                body.iter().try_for_each(|r| row(w, r, "td"))
            })
        })
    }

    fn image(&mut self, href: &str, title: &Option<String>, alt: &str, node: &Node) -> Result<()> {
        let label = source::span(self.source, node.position()).and_then(source::image_label);
        let alt = label.as_deref().unwrap_or(alt);
        self.link(href, title, |w| {
            w.text(if alt.is_empty() { "image" } else { alt })
        })
    }
    fn link(
        &mut self,
        href: &str,
        title: &Option<String>,
        body: impl FnOnce(&mut Self) -> Result<()>,
    ) -> Result<()> {
        // The parser has already resolved character references. Check the URL
        // after browser-style normalization, preserve the author's spelling.
        if self.in_link
            || !self
                .base
                .join(href)
                .is_ok_and(|url| matches!(url.scheme(), "http" | "https" | "mailto" | "tel"))
        {
            return body(self);
        }
        self.in_link = true;
        let attrs = Attrs {
            href: Some(href.into()),
            title: title.clone().filter(|s| !s.is_empty()),
            ..Attrs::default()
        };
        self.element("a", attrs, body)?;
        self.in_link = false;
        Ok(())
    }

    fn blocks(&mut self, children: &[Node]) -> Result<()> {
        children.iter().try_for_each(|node| self.block(node))
    }

    fn block(&mut self, node: &Node) -> Result<()> {
        match node {
            Node::Html(raw) => self.text(&source::html_block(self.source, raw)),
            _ => self.node(node),
        }
    }

    fn nodes(&mut self, children: &[Node]) -> Result<()> {
        children.iter().try_for_each(|node| self.node(node))
    }
    fn text(&mut self, value: &str) -> Result<()> {
        if !value.is_empty() {
            self.push(Html::Text {
                value: value.into(),
            })?;
        }
        Ok(())
    }
    fn group(&mut self, tag: &str, children: &[Node]) -> Result<()> {
        self.element(tag, Attrs::default(), |w| w.nodes(children))
    }
    fn empty(&mut self, tag: &str, attrs: Attrs) -> Result<()> {
        self.element(tag, attrs, |_| Ok(()))
    }

    // Emit a postorder forest. Each completed element contributes one
    // subtree to the enclosing sibling count, regardless of its size.
    fn element(
        &mut self,
        tag: &str,
        attrs: Attrs,
        body: impl FnOnce(&mut Self) -> Result<()>,
    ) -> Result<()> {
        ensure!(self.depth < 48, "Markdown nesting limit reached");
        let previous = std::mem::take(&mut self.siblings);
        self.depth += 1;
        body(self)?;
        self.depth -= 1;
        let child_count = std::mem::replace(&mut self.siblings, previous);
        self.push(Html::Element {
            tag: tag.into(),
            attrs,
            child_count,
        })
    }

    fn push(&mut self, node: Html) -> Result<()> {
        ensure!(self.out.len() < 50_000, "Markdown output too large");
        self.out.push(node);
        self.siblings += 1;
        Ok(())
    }
}
