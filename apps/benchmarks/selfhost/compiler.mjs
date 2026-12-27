export function run(source, stage) {
  const tokens = lex(source);
  if (stage === 1) return tokens.length;
  const tree = parse(tokens);
  if (stage === 2) return tree.nodes.length;
  const code = compile(tree);
  if (stage === 3) return code.length;
  return execute(code);
}

function check(ok) {
  if (!ok) throw Error("Invalid module");
}

const digit = (c) => c >= 48 && c <= 57;
const letter = (c) => c >= 97 && c <= 122;

function lex(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const start = i;
    const c = source.charCodeAt(i++);
    if (c === 32 || c === 10) continue;
    if (letter(c)) {
      while (letter(source.charCodeAt(i)) || digit(source.charCodeAt(i))) i++;
      const text = source.slice(start, i);
      tokens.push({ kind: text === "let" ? "let" : "name", text, value: 0 });
    } else if (digit(c)) {
      let value = c - 48;
      while (digit(source.charCodeAt(i)))
        value = value * 10 + source.charCodeAt(i++) - 48;
      tokens.push({ kind: "number", text: "", value });
    } else {
      tokens.push({ kind: source[start], text: "", value: 0 });
    }
  }
  return tokens;
}

function precedence(op) {
  if (op === "<") return 1;
  if (op === "+" || op === "-") return 2;
  return op === "*" ? 3 : 0;
}

function parse(tokens) {
  let pos = 0;
  const nodes = [];
  const declarations = [];
  function take(kind) {
    const token = tokens[pos++];
    check(token.kind === kind);
    return token;
  }
  function expression(minimum) {
    const token = tokens[pos++];
    let left = nodes.length;
    if (token.kind === "name") nodes.push({ kind: "read", key: token.text });
    else if (token.kind === "number")
      nodes.push({ kind: "literal", value: token.value });
    else {
      check(token.kind === "(");
      left = expression(1);
      take(")");
    }
    for (;;) {
      const op = tokens[pos].kind;
      const level = precedence(op);
      if (level < minimum) break;
      pos++;
      const right = expression(level + 1);
      left = nodes.push({ kind: "binary", op, left, right }) - 1;
    }
    if (minimum === 1 && tokens[pos].kind === "?") {
      pos++;
      const yes = expression(1);
      take(":");
      const no = expression(1);
      left = nodes.push({ kind: "select", condition: left, yes, no }) - 1;
    }
    return left;
  }
  while (pos < tokens.length) {
    take("let");
    const key = take("name").text;
    take("=");
    const root = expression(1);
    take(";");
    declarations.push({ key, root });
  }
  return { nodes, declarations };
}

function compile({ nodes, declarations }) {
  const code = [];
  const symbols = new Map();
  function emit(index) {
    const node = nodes[index];
    switch (node.kind) {
      case "literal":
        code.push({ op: "number", arg: node.value });
        return false;
      case "read": {
        const binding = symbols.get(node.key);
        check(binding !== undefined);
        code.push({ op: "name", arg: binding.slot });
        return binding.boolean;
      }
      case "binary":
        check(!emit(node.left));
        check(!emit(node.right));
        code.push({ op: node.op, arg: 0 });
        return node.op === "<";
      case "select": {
        check(emit(node.condition));
        const boolean = emit(node.yes);
        check(boolean === emit(node.no));
        code.push({ op: "?", arg: 0 });
        return boolean;
      }
    }
  }
  for (const decl of declarations) {
    check(!symbols.has(decl.key));
    const boolean = emit(decl.root);
    const slot = symbols.size;
    symbols.set(decl.key, { slot, boolean });
    code.push({ op: "let", arg: slot });
  }
  return code;
}

function execute(code) {
  const locals = [];
  const stack = [];
  let digest = 0;
  for (const { op, arg } of code) {
    if (op === "number") stack.push(arg);
    else if (op === "name") stack.push(locals[arg]);
    else if (op === "let") {
      const value = stack.pop();
      check(stack.length === 0 && locals.length === arg);
      locals.push(value);
      digest = (Math.imul(digest, 31) + value) | 0;
    } else if (op === "?") {
      const no = stack.pop();
      const yes = stack.pop();
      stack.push(stack.pop() ? yes : no);
    } else {
      const b = stack.pop();
      const a = stack.pop();
      switch (op) {
        case "+":
          stack.push((a + b) | 0);
          break;
        case "-":
          stack.push((a - b) | 0);
          break;
        case "*":
          stack.push(Math.imul(a, b));
          break;
        case "<":
          stack.push(Number(a < b));
          break;
        default:
          throw Error("Invalid opcode");
      }
    }
  }
  return digest;
}
