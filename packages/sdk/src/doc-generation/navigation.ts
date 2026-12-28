// Only this fixed script is allowed by the page's CSP. Documentation is data.
export const navigation = String.raw`
const root = document.documentElement;
const themeKey = "voyd-theme-preference";
function applyTheme(theme) {
  root.dataset.theme = root.style.colorScheme = theme;
}
applyTheme(matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
try {
  const theme = localStorage.getItem(themeKey);
  if (theme === "dark" || theme === "light") applyTheme(theme);
} catch {}
document.querySelector(".theme").onclick = () => {
  applyTheme(root.dataset.theme === "dark" ? "light" : "dark");
  try { localStorage.setItem(themeKey, root.style.colorScheme); } catch {}
};

const menus = document.querySelectorAll("nav button");
function collapse() {
  for (const button of menus) button.setAttribute("aria-expanded", "false");
}
for (const button of menus) {
  button.onclick = () => {
    const open = button.getAttribute("aria-expanded") === "true";
    collapse();
    button.setAttribute("aria-expanded", String(!open));
    if (!open) reveal(button.nextElementSibling.querySelector("[aria-current]"));
  };
}
document.addEventListener("click", event => {
  if (!event.target.closest("nav button")) collapse();
});

function reveal(link) {
  if (!link) return;
  const list = link.closest(".links");
  const y = link.getBoundingClientRect().top - list.getBoundingClientRect().top;
  if (y < 0 || y + link.offsetHeight > list.clientHeight)
    list.scrollTop += y - list.clientHeight / 2;
}

let links, targets, current;
function track() {
  if (!targets.length) return;
  const threshold = parseFloat(getComputedStyle(root).scrollPaddingTop) + 8;
  let low = 0, high = targets.length;
  while (low + 1 < high) {
    const mid = (low + high) >> 1;
    if (targets[mid].getBoundingClientRect().top <= threshold) low = mid;
    else high = mid;
  }
  if (scrollY > 0 && scrollY + innerHeight >= root.scrollHeight - 1) {
    const target = targets.indexOf(document.querySelector(":target"));
    low = target >= low ? target : targets.length - 1;
  }
  if (current === links[low]) return;
  current?.removeAttribute("aria-current");
  current = links[low];
  current.setAttribute("aria-current", "location");
  reveal(current);
}
function selectPage() {
  const page = document.querySelector(":target")?.closest(".page") || document.querySelector(".page");
  document.querySelector(".modules [aria-current]")?.removeAttribute("aria-current");
  const module = document.querySelector('[data-module="' + page.id + '"]');
  module.setAttribute("aria-current", "page");
  reveal(module);
  links = page.querySelectorAll(".toc a");
  targets = Array.from(links, link => document.getElementById(link.hash.slice(1)));
  track();
}
selectPage();
addEventListener("hashchange", selectPage);
addEventListener("scroll", track);
addEventListener("resize", track);

const dialog = document.querySelector("dialog");
const input = dialog.querySelector("input");
const results = dialog.querySelector(".results");
const entries = JSON.parse(document.querySelector("#index").content.textContent);
// Inline code can name a public item or member. Respect explicit Markdown
// links, and leave code blocks and names outside this reference alone.
const symbols = new Map(entries);
for (const code of document.querySelectorAll(".description code")) {
  if (code.closest("pre, a, .row")) continue;
  const name = code.textContent.split("<", 1)[0];
  if (!name) continue;
  const scope = code.closest(".page").dataset.path;
  const href = symbols.get(scope + "::" + name) || symbols.get(name);
  if (!href) continue;
  const link = document.createElement("a");
  link.href = href;
  link.textContent = name;
  code.replaceChildren(link, code.textContent.slice(name.length));
}

function search() {
  const query = input.value.trim().toLowerCase();
  results.replaceChildren();
  for (const [name, href] of entries) {
    if (!name.toLowerCase().includes(query)) continue;
    const link = document.createElement("a");
    link.textContent = name;
    link.href = href;
    link.onclick = () => dialog.close();
    results.append(link);
    if (results.childElementCount === 50) break;
  }
  if (!results.firstChild) results.textContent = "No matches";
  results.scrollTop = 0;
}
function openSearch() {
  collapse();
  input.value = "";
  search();
  dialog.showModal();
}
input.oninput = search;
dialog.querySelector("form").onsubmit = event => {
  event.preventDefault();
  results.querySelector("a")?.click();
};
dialog.querySelector("button").onclick = () => dialog.close();
document.querySelector(".search").onclick = openSearch;
document.addEventListener("keydown", event => {
  if (event.key === "Escape") collapse();
  if (!dialog.open && event.key === "/" && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    openSearch();
  }
});
`;
