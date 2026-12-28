export const icon = (name: keyof typeof paths) =>
  `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[name]}"/></svg>`;

const paths = {
  cube: "M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5",
  book: "M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14",
  menu: "M3 5h18M3 12h18M3 19h18",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5",
  list: "M8 6h13M8 12h13M8 18h13 M3 6h.2M3 12h.2M3 18h.2",
  arrow: "m9 6 6 6-6 6",
  moon: "M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4",
  link: "m10 14 4-4m-5 0-3 3a4 4 0 1 0 5 5l3-3m-4-6 3-3a4 4 0 1 1 5 5l-3 3",
};

export const logo = `<svg aria-hidden="true" width="34" height="34" viewBox="0 0 32 32">
<rect width="32" height="32" rx="8" fill="#6949dc"/>
<g transform="rotate(-25 16 16)" fill="white">
<circle cx="16" cy="16" r="8.5"/><ellipse cx="16" cy="16" rx="14" ry="3.5"/>
<path d="M9.5 16a6.5 6.5 0 0 1 13 0q-6.5 2-13 0" fill="#6949dc"/></g></svg>`;

// A wireframe orbit for the package overview, drawn entirely offline.
export const orbit = `<svg aria-hidden="true" class="orbit" viewBox="0 0 250 180">
<g fill="none" stroke="currentColor" stroke-width=".9" transform="translate(133 90) rotate(-32)">
${Array.from({ length: 46 }, (_, i) => {
  const angle = (i * Math.PI) / 23;
  return `<ellipse cx="${(71 * Math.cos(angle)).toFixed(2)}" cy="${(43 * Math.sin(angle)).toFixed(2)}" rx="32" ry="29" transform="rotate(${((angle * 180) / Math.PI).toFixed(2)} ${(71 * Math.cos(angle)).toFixed(2)} ${(43 * Math.sin(angle)).toFixed(2)})"/>`;
}).join("")}
</g>
<path fill="currentColor" d="M42 24q1 9 9 10-8 1-9 10-1-9-9-10 8-1 9-10m164 97q1 12 12 13-11 1-12 13-1-12-12-13 11-1 12-13"/>
<circle cx="60" cy="16" r="2" fill="currentColor"/><circle cx="228" cy="114" r="2" fill="currentColor"/></svg>`;
