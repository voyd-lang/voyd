import type { Route } from "./+types/home";

import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router";
import CodeBlock from "../components/CodeBlock";
import server from "../../examples/server.voyd?raw";
import clock from "../../examples/clock.voyd?raw";
import host from "../../../../packages/reference/examples/host.ts?raw";
import values from "../../../../packages/reference/examples/values.voyd?raw";
import labels from "../../examples/labels.voyd?raw";

export const prerender = true;

export function meta({}: Route.MetaArgs) {
  const title = "Voyd Programming Language";
  const description =
    "Voyd is a statically typed language that compiles to WebAssembly, with value semantics, typed effects and explicit control over host access.";

  return [
    { title },
    { name: "description", content: description },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:type", content: "website" },
    { property: "og:image", content: "https://voyd.dev/og.png" },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: "https://voyd.dev/og.png" },
  ];
}

type Feature = {
  id: string;
  link: { to: string; text: string };
  label: string;
  title: string;
  description: ReactNode;
  points: { title: string; detail: string }[];
  code: string;
  codeLabel: string;
  lang?: string;
};

type HeroStar = {
  left: number;
  top: number;
  thickness: number;
  length: number;
  opacity: number;
  delay: number;
  duration: number;
  angle: number;
  travelX: number;
  travelY: number;
};

const FEATURES: Feature[] = [
  {
    id: "types",
    link: { to: "/playground/?example=values", text: "Run the score example" },
    label: "Values",
    title: "Keep a snapshot",
    description: (
      <>
        Save a score before awarding a bonus. The current score changes to 42
        and the saved score stays at 35. Objects, arrays and dictionaries all
        follow this rule.
      </>
    ),
    points: [
      {
        title: "Choose what changes",
        detail: "Use let for a stable binding and var for writable storage.",
      },
      {
        title: "Lend write access",
        detail:
          "A tilde marks the parameter and the argument that the function can change.",
      },
      {
        title: "Share changes deliberately",
        detail:
          "A Ref is a shared cell. Copies of its handle see the same updates.",
      },
    ],
    codeLabel: "values.voyd",
    code: values,
  },
  {
    id: "syntax",
    link: { to: "/playground/?example=labels", text: "Try labels and output" },
    label: "Functions",
    title: "Name your arguments",
    description: (
      <>
        The labels <code>from</code> and <code>to</code> tell you which way to
        measure the distance. Inside the function those same values are called{" "}
        <code>start</code> and <code>end</code>.
      </>
    ),
    points: [
      {
        title: "Read an argument at a glance",
        detail: "Write named arguments in the order that reads naturally.",
      },
      {
        title: "Print a result",
        detail:
          "The program inserts the distance into a string. The playground grants permission to print it.",
      },
      {
        title: "Test the function",
        detail:
          "Choose Run tests to verify that both argument orders give the same distance.",
      },
    ],
    codeLabel: "labels.voyd",
    code: labels,
  },
  {
    id: "effects",
    link: { to: "/playground/?example=clock", text: "Try the clock handler" },
    label: "Effects",
    title: "Bring your own clock",
    description: (
      <>
        How do you test a function that depends on the time? Let it ask for the
        time and give it a fixed answer in the test. Voyd calls this kind of
        request an effect.
      </>
    ),
    points: [
      {
        title: "Declare a capability",
        detail:
          "Clock lists the operations a caller must supply. Here there’s just one, now().",
      },
      {
        title: "Handle it locally",
        detail:
          "In main, tail(0i64) answers the request with zero seconds since the Unix epoch. The addition continues with that value.",
      },
      {
        title: "Keep the caller simple",
        detail:
          "The result is always 86,400 seconds. The test needs no access to the system clock.",
      },
    ],
    codeLabel: "clock.voyd",
    code: clock,
  },
  {
    id: "web-stack",
    link: {
      to: "/docs/?p=web-routes",
      text: "Serve a group of routes locally",
    },
    label: "The web stack",
    title: "From URL to typed request",
    description: (
      <>
        Ask for <code>/users/42</code> and the handler receives an integer ID.
        Add <code>?verbose=true</code> and it receives a Boolean too.
      </>
    ),
    points: [
      {
        title: "Validate the request",
        detail:
          "Route registration prepares the decoder. Malformed input stops before the handler runs.",
      },
      {
        title: "Make absence explicit",
        detail:
          "Use an optional field and choose a fallback when a query parameter is missing.",
      },
      {
        title: "Describe the API",
        detail:
          "Run the server with --openapi to expose the route description at /openapi.json.",
      },
    ],
    codeLabel: "server.voyd",
    code: server,
  },
  {
    id: "embedding",
    link: { to: "/docs/?p=sdk", text: "Read the SDK guide" },
    label: "Embedding",
    title: "Run Voyd from JavaScript",
    description: (
      <>
        The SDK compiles source to WebAssembly. Your host chooses which
        operations a program may request and validates values crossing the
        boundary.
      </>
    ),
    points: [
      {
        title: "Bundle for the browser",
        detail:
          "Use the browser entry with an ES module bundler. For large programs, run compilation in a worker.",
      },
      {
        title: "See where compilation failed",
        detail:
          "Diagnostics identify the file and the range of source text to highlight.",
      },
      {
        title: "Reuse compiled code",
        detail:
          "This call returns 42. Call double again with different arguments without recompiling.",
      },
    ],
    codeLabel: "host.ts",
    lang: "typescript",
    code: host,
  },
];

const HERO_STARS: HeroStar[] = Array.from({ length: 220 }, (_, index) => {
  const left = (index * 37.71 + 3) % 100;
  const top = (index * 61.37 + 7) % 100;
  const offsetX = left - 50;
  const offsetY = top - 50;
  const screenOffsetX = offsetX * 1.9;
  const distance = Math.hypot(screenOffsetX, offsetY) || 1;
  const travel = 110 + (index % 7) * 28;
  const large = index % 19 === 0;
  const medium = !large && index % 7 === 0;

  return {
    left,
    top,
    thickness: large ? 1.8 : medium ? 1.2 : 0.8,
    length: large ? 25 : medium ? 17 : 10 + (index % 3) * 2,
    opacity: large ? 0.9 : medium ? 0.72 : 0.42 + (index % 4) * 0.08,
    delay: -((index * 1.43) % 19),
    duration: 10 + (index % 8) * 1.6,
    angle: (Math.atan2(offsetY, screenOffsetX) * 180) / Math.PI,
    travelX: (screenOffsetX / distance) * travel,
    travelY: (offsetY / distance) * travel,
  };
});

const TOOLING = [
  {
    title: "Test runner",
    href: "/docs/?p=runtime-and-tests#tests",
    detail:
      "List Voyd tests, filter by title and view failures at their source locations.",
  },
  {
    title: "Documentation",
    href: "/std/",
    detail:
      "Generate HTML or JSON API docs directly from the declarations in your source.",
  },
  {
    title: "Editor tooling",
    href: "/docs/?p=runtime-and-tests#editor-support",
    detail:
      "Inspect types, jump to definitions and get diagnostics in VS Code.",
  },
  {
    title: "JavaScript SDK",
    href: "/docs/?p=sdk",
    detail:
      "Compile, run and test with the same public API in Node and your browser.",
  },
];

export default function Home() {
  return (
    <main className="home-page">
      <Hero />

      <section className="home-features" aria-label="Why Voyd">
        {FEATURES.map((feature, index) => (
          <FeatureSection
            key={feature.id}
            feature={feature}
            number={index + 1}
            reverse={index % 2 === 1}
          />
        ))}
      </section>

      <ToolingSection />
      <FinalCallToAction />
    </main>
  );
}

const Hero = () => {
  return (
    <section className="home-hero">
      <div className="home-black-hole" aria-hidden="true">
        <HeroStars />
        <div className="home-hero-backdrop" />
      </div>
      <div className="home-hero-inner">
        <h1>Voyd</h1>
        <p className="home-hero-lede">
          Voyd is a statically typed language that compiles to WebAssembly. Run
          the same code in a browser, on Node.js or in a standalone executable.
        </p>
        <div className="home-actions">
          <Link to="/docs/" className="home-button home-button-primary">
            Getting Started
          </Link>
          <Link to="/playground/" className="home-button home-button-secondary">
            Try the playground
          </Link>
        </div>
      </div>
    </section>
  );
};

const HeroStars = () => {
  return (
    <div className="home-stars">
      {HERO_STARS.map((star, index) => (
        <span
          key={index}
          style={
            {
              "--home-star-left": `${star.left.toFixed(2)}%`,
              "--home-star-top": `${star.top.toFixed(2)}%`,
              "--home-star-thickness": `${star.thickness}px`,
              "--home-star-length": `${star.length}px`,
              "--home-star-opacity": star.opacity.toFixed(2),
              "--home-star-delay": `${star.delay.toFixed(2)}s`,
              "--home-star-duration": `${star.duration.toFixed(2)}s`,
              "--home-star-angle": `${star.angle.toFixed(2)}deg`,
              "--home-star-travel-x": `${star.travelX.toFixed(2)}px`,
              "--home-star-travel-y": `${star.travelY.toFixed(2)}px`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
};

const FeatureSection = ({
  feature,
  number,
  reverse,
}: {
  feature: Feature;
  number: number;
  reverse: boolean;
}) => {
  return (
    <article
      id={feature.id}
      className="home-feature"
      data-reverse={reverse || undefined}
    >
      <div className="home-feature-copy">
        <p className="home-feature-label">
          <span>{String(number).padStart(2, "0")}</span>
          {feature.label}
        </p>
        <h2>{feature.title}</h2>
        <div className="home-feature-description">{feature.description}</div>
        <dl className="home-feature-points">
          {feature.points.map((point) => (
            <div key={point.title}>
              <dt>{point.title}</dt>
              <dd>{point.detail}</dd>
            </div>
          ))}
        </dl>
        <Link to={feature.link.to} className="home-feature-link">
          {feature.link.text} <span aria-hidden="true">→</span>
        </Link>
      </div>

      <CodePanel
        code={feature.code}
        lang={feature.lang ?? "voyd"}
        label={feature.codeLabel}
      />
    </article>
  );
};

const CodePanel = ({
  code,
  lang,
  label,
}: {
  code: string;
  lang: string;
  label: string;
}) => {
  return (
    <div className="home-code-panel">
      <div className="home-code-header">
        <span aria-hidden="true" className="home-code-dots">
          <i />
          <i />
          <i />
        </span>
        <span>{label}</span>
      </div>
      <CodeBlock code={code} lang={lang} />
    </div>
  );
};

const ToolingSection = () => {
  return (
    <section className="home-tooling">
      <div className="home-tooling-heading">
        <p className="home-kicker">Tooling</p>
        <h2>Tools for everyday development</h2>
        <p>
          The compiler is written in Voyd. The CLI and playground use it to
          check your source and build WebAssembly modules.
        </p>
      </div>
      <div className="home-tooling-grid">
        {TOOLING.map((item) => (
          <Link
            key={item.title}
            to={item.href}
            reloadDocument={item.href === "/std/"}
            className="home-tooling-card home-tooling-link"
          >
            <h3>
              {item.title} <span aria-hidden="true">→</span>
            </h3>
            <p>{item.detail}</p>
          </Link>
        ))}
      </div>
    </section>
  );
};

const FinalCallToAction = () => {
  return (
    <section className="home-final-cta">
      <h2>Explore Voyd</h2>
      <p>
        Read the language guide, try the playground, or explore the compiler and
        standard library on GitHub.
      </p>
      <div className="home-actions">
        <Link to="/docs/" className="home-button home-button-primary">
          Read the docs
        </Link>
        <a
          href="https://github.com/voyd-lang/voyd"
          target="_blank"
          rel="noopener noreferrer"
          className="home-button home-button-secondary"
        >
          View on GitHub
        </a>
      </div>
    </section>
  );
};
