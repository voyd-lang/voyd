import { getReferenceDoc, referenceNav } from "@voyd-lang/reference";
import {
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { Link, useLocation, useNavigate } from "react-router";
import type { Route } from "./+types/docs";
import { usePageQuery } from "../use-page-query";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import CodeBlock from "../components/CodeBlock";

export function meta({ location }: Route.MetaArgs) {
  const slug = new URLSearchParams(location.search).get("p") ?? "";
  const title = getReferenceDoc(slug)?.title ?? "Documentation";
  return [
    { title: title + " · Voyd" },
    {
      name: "description",
      content:
        "Learn Voyd with examples, an SDK guide and the language reference.",
    },
  ];
}

const chapterHref = (slug: string) =>
  slug ? "/docs?p=" + encodeURIComponent(slug) : "/docs";

export default function Docs() {
  const [params] = usePageQuery();
  const doc = getReferenceDoc(params?.get("p") ?? "") ?? getReferenceDoc("")!;
  const previous = referenceNav[doc.order - 1];
  const next = referenceNav[doc.order + 1];
  const navigate = useNavigate();
  const { hash } = useLocation();
  const article = useRef<HTMLElement>(null);
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  const [active, setActive] = useState("");

  useEffect(() => {
    const nodes = Array.from(
      article.current?.querySelectorAll<HTMLElement>("h2, h3") ?? [],
    );
    setHeadings(nodes);
    setActive("");
    const observer = new IntersectionObserver(
      (entries) => {
        const first = entries.find((entry) => entry.isIntersecting);
        if (first) setActive(first.target.id);
      },
      { rootMargin: "-64px 0px -60% 0px" },
    );
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [doc]);

  useEffect(() => {
    if (!hash) return;
    const frame = requestAnimationFrame(() =>
      document.getElementById(hash.slice(1))?.scrollIntoView(),
    );
    return () => cancelAnimationFrame(frame);
  }, [doc, hash]);

  return (
    <main className="mx-auto flex w-full max-w-7xl justify-center gap-8 px-4 py-10 text-[var(--foreground)]">
      <aside className="sticky top-20 hidden h-[calc(100vh-6rem)] w-56 shrink-0 overflow-auto pr-2 md:block">
        <nav aria-label="Chapters">
          <SectionLabel>Contents</SectionLabel>
          {referenceNav.map(({ slug, title }) => (
            <Link
              key={slug}
              to={chapterHref(slug)}
              aria-current={slug === doc.slug ? "page" : undefined}
              className="docs-link"
            >
              {title}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 max-w-[46rem] flex-1">
        <select
          aria-label="Chapter"
          value={doc.slug}
          onChange={(event) => navigate(chapterHref(event.target.value))}
          className="mb-4 w-full rounded-md border border-[var(--site-border)] bg-[var(--site-surface)] p-3 font-bold md:hidden"
        >
          {referenceNav.map(({ slug, title }) => (
            <option key={slug} value={slug}>
              {title}
            </option>
          ))}
        </select>
        {headings.length > 0 && (
          <select
            aria-label="On this page"
            value=""
            onChange={(event) =>
              navigate(chapterHref(doc.slug) + "#" + event.target.value)
            }
            className="mb-6 w-full rounded-md border border-[var(--site-border)] bg-[var(--site-surface)] p-3 xl:hidden"
          >
            <option value="" disabled>
              On this page
            </option>
            {headings.map((heading) => (
              <option key={heading.id} value={heading.id}>
                {heading.textContent}
              </option>
            ))}
          </select>
        )}
        <article
          ref={article}
          className="docs-article prose max-w-none min-w-0 text-[var(--foreground)] prose-headings:text-[var(--foreground)] prose-p:text-[var(--foreground)] prose-li:text-[var(--foreground)] prose-strong:text-[var(--foreground)] prose-a:text-[var(--foreground)] prose-a:underline prose-a:decoration-[var(--site-text-muted)] prose-blockquote:text-[var(--site-text-muted)] prose-code:text-[var(--foreground)] prose-code:before:content-none prose-code:after:content-none"
        >
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeSlug]}
            components={components}
          >
            {doc.body}
          </ReactMarkdown>
        </article>
        <nav
          aria-label="Chapter navigation"
          className="mt-12 flex justify-between gap-3 border-t border-[var(--site-border)] pt-5 font-bold"
        >
          {previous && (
            <Link to={chapterHref(previous.slug)}>← {previous.title}</Link>
          )}
          {next && (
            <Link className="ml-auto" to={chapterHref(next.slug)}>
              {next.title} →
            </Link>
          )}
        </nav>
      </div>
      {headings.length > 0 && (
        <nav
          aria-label="On this page"
          className="sticky top-20 hidden h-[calc(100vh-6rem)] w-52 shrink-0 overflow-auto xl:block"
        >
          <SectionLabel>On this page</SectionLabel>
          {headings.map((heading) => (
            <a
              href={"#" + heading.id}
              key={heading.id}
              className={
                heading.tagName === "H3" ? "docs-link pl-5" : "docs-link"
              }
              aria-current={heading.id === active ? "location" : undefined}
            >
              {heading.textContent}
            </a>
          ))}
        </nav>
      )}
    </main>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="mb-2 px-2 text-xs font-bold uppercase tracking-wider text-[var(--site-text-muted)]">
      {children}
    </p>
  );
}

const components: Components = {
  pre({ children }) {
    if (!isValidElement<{ className?: string; children?: string }>(children))
      return <pre>{children}</pre>;
    const lang = children.props.className?.replace(/^language-/, "");
    return (
      <CodeBlock
        code={String(children.props.children ?? "").replace(/\n$/, "")}
        lang={lang}
        showLanguage
      />
    );
  },
  table({ children }) {
    return (
      <div className="overflow-x-auto">
        <table>{children}</table>
      </div>
    );
  },
  a({ href = "", children }) {
    if (href.startsWith("/"))
      return (
        <Link reloadDocument={href === "/std/"} to={href}>
          {children}
        </Link>
      );
    const chapter = /^([\w-]+)\.md(#.*)?$/.exec(href);
    if (chapter)
      return (
        <Link to={chapterHref(chapter[1]) + (chapter[2] ?? "")}>
          {children}
        </Link>
      );
    return <a href={href}>{children}</a>;
  },
};
