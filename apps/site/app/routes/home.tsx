import type { Route } from "./+types/home";

import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router";
import CodeBlock from "../components/CodeBlock";
import server from "../../examples/server.voyd?raw";
import clock from "../../examples/clock.voyd?raw";
import values from "../../examples/values.voyd?raw";
import labels from "../../examples/labels.voyd?raw";

export const prerender = true;

export function meta({}: Route.MetaArgs) {
  const title = "Voyd Programming Language";
  const description =
    "Voyd is a statically typed language that compiles to WebAssembly, with typed effects and a full-stack web framework.";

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
  number: string;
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
    id: "web-stack",
    number: "01",
    label: "The web stack",
    title: "From URL to typed request",
    description: (
      <>
        Write a route as a function. The web package uses the request type to
        read the path and query, check values and describe the route in OpenAPI.
      </>
    ),
    points: [
      {
        title: "Decode once per request",
        detail:
          "Route registration prepares the decoder. Malformed input stops before the handler runs.",
      },
      {
        title: "Make absence explicit",
        detail:
          "Use an optional field and choose a fallback when a query parameter is missing.",
      },
      {
        title: "Render a view",
        detail: "The VX library uses typed messages for interactive HTML.",
      },
    ],
    codeLabel: "server.voyd",
    code: server,
  },
  {
    id: "effects",
    number: "02",
    label: "Effects",
    title: "Bring your own clock",
    description: (
      <>
        A trait defines the operation. A function that calls it can ask the
        surrounding program to supply the answer. Here the handler picks a fixed
        time so the test can run anywhere.
      </>
    ),
    points: [
      {
        title: "Declare a capability",
        detail: "A Clock in the signature tells callers what to provide.",
      },
      {
        title: "Handle it locally",
        detail:
          "A handler can supply an answer or ask another service for one.",
      },
      {
        title: "Keep the caller simple",
        detail: "Once main supplies the time, its caller needs no clock.",
      },
    ],
    codeLabel: "clock.voyd",
    code: clock,
  },
  {
    id: "types",
    number: "03",
    label: "Values",
    title: "Keep a snapshot",
    description: (
      <>
        Assigning an object, array or dictionary gives you an independent value.
        Save a score, update the current one, and the earlier score stays the
        same.
      </>
    ),
    points: [
      {
        title: "Choose what changes",
        detail: "Use let for a stable binding and var for writable storage.",
      },
      {
        title: "Lend write access",
        detail: "The tilde marks the argument a function may change.",
      },
      {
        title: "Share changes deliberately",
        detail: "Use a Ref when two holders should observe the same updates.",
      },
    ],
    codeLabel: "values.voyd",
    code: values,
  },
  {
    id: "syntax",
    number: "04",
    label: "Functions",
    title: "Name the roles",
    description: (
      <>
        Labels let callers see which number is the starting point. The function
        body can use different names for those parameters.
      </>
    ),
    points: [
      {
        title: "Read an argument at a glance",
        detail: "Write named arguments in the order that reads naturally.",
      },
      {
        title: "Print a result",
        detail: "Embed a typed expression directly inside a string.",
      },
      {
        title: "Test the function",
        detail: "Run native tests in the browser or from the command line.",
      },
    ],
    codeLabel: "labels.voyd",
    code: labels,
  },
  {
    id: "embedding",
    number: "05",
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
        title: "Compile in a worker",
        detail:
          "Use the browser entry point to keep your interface responsive.",
      },
      {
        title: "See where compilation failed",
        detail: "Diagnostics include the source file and the offending span.",
      },
      {
        title: "Reuse compiled code",
        detail: "Run an exported function with new arguments on each call.",
      },
    ],
    codeLabel: "host.ts",
    lang: "typescript",
    code: `import { createSdk } from "@voyd-lang/sdk/browser";

const sdk = createSdk();
const result = await sdk.compile({
  source: "pub fn double(n: i32) -> i32 = n * 2",
});

if (result.success) {
  const answer = await result.run({
    entryName: "double",
    args: [21],
  });
  console.log(answer);
} else {
  console.error(result.diagnostics);
}`,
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
    detail:
      "List native tests, filter by title and view failures at their source locations.",
  },
  {
    title: "Documentation",
    detail:
      "Generate HTML or JSON API docs directly from the declarations in your source.",
  },
  {
    title: "Editor tooling",
    detail:
      "Inspect types, jump to definitions and get diagnostics in VS Code.",
    href: "https://marketplace.visualstudio.com/items?itemName=voyd-lang.voyd-vscode",
  },
  {
    title: "One public SDK",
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
          Voyd is a statically typed language that compiles to WebAssembly. Use
          typed effects to build servers, browser apps and the logic they share.
        </p>
        <div className="home-actions">
          <Link to="/docs" className="home-button home-button-primary">
            Getting Started
          </Link>
          <Link to="/playground" className="home-button home-button-secondary">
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
  reverse,
}: {
  feature: Feature;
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
          <span>{feature.number}</span>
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
          Voyd includes the everyday tools needed to build, test, document, and
          maintain a project.
        </p>
      </div>
      <div className="home-tooling-grid">
        {TOOLING.map((item) => {
          const content = (
            <>
              <h3>{item.title}</h3>
              <p>{item.detail}</p>
              {item.href ? <span>Open extension ↗</span> : null}
            </>
          );

          return item.href ? (
            <a
              key={item.title}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className="home-tooling-card home-tooling-link"
            >
              {content}
            </a>
          ) : (
            <div key={item.title} className="home-tooling-card">
              {content}
            </div>
          );
        })}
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
        <Link to="/docs" className="home-button home-button-primary">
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
