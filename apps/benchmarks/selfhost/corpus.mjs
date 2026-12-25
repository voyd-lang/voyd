// Calculate expected values directly from the recurrence, without reading
// tokens or executing either compiler. All source characters are ASCII.
export function generate(groups, seed) {
  const lines = [];
  const results = [];
  let digest = 0;
  let state = seed;
  const random = (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % limit;
  };
  for (let i = 0; i < groups; i++) {
    const j = i ? random(i) : 0;
    const previous = i ? "acc" + (i - 1) : String(seed);
    const earlier = i ? "acc" + j : String(seed);
    const a = random(900) + 10;
    const b = random(30) + 2;
    const c = random(700) + 1;
    lines.push(
      `let term${i} = (${previous} + ${a}) * ${b} - ${c};`,
      `let low${i} = term${i} < ${earlier};`,
      `let mix${i} = ${earlier} + term${i} * ${c} - ${a};`,
      `let acc${i} = low${i} ? mix${i} + ${b} : term${i} - ${previous};`,
    );
    const x = results[i - 1] ?? seed;
    const y = results[j] ?? seed;
    const term = ((x + a) * b - c) | 0;
    const low = term < y;
    const mix = (y + term * c - a) | 0;
    const acc = (low ? mix + b : term - x) | 0;
    results.push(acc);
    for (const value of [term, Number(low), mix, acc])
      digest = (digest * 31 + value) | 0;
  }
  // Per group, token counts are 13/7/11/13 and node counts 7/3/7/8.
  // Postorder emission adds one store per declaration.
  return {
    source: lines.join("\n") + "\n",
    expected: [44 * groups, 25 * groups, 29 * groups, digest],
  };
}
