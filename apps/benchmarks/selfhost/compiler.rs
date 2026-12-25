use std::collections::HashMap;

pub fn run(source: &str, stage: usize) -> i32 {
    let tokens = lex(source);
    if stage == 1 {
        return tokens.len() as i32;
    }
    let tree = parse(&tokens);
    if stage == 2 {
        return tree.nodes.len() as i32;
    }
    let code = compile(&tree);
    if stage == 3 {
        return code.len() as i32;
    }
    execute(&code)
}

const LET: u8 = 1;
const NAME: u8 = 2;
const NUMBER: u8 = 3;

#[derive(Clone, Copy)]
struct Token<'a> {
    kind: u8,
    text: &'a str,
    value: i32,
}

fn lex(source: &str) -> Vec<Token<'_>> {
    let bytes = source.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let start = i;
        let c = bytes[i];
        i += 1;
        let mut token = Token {
            kind: c,
            text: "",
            value: 0,
        };
        match c {
            b' ' | b'\n' => continue,
            b'a'..=b'z' => {
                while i < bytes.len()
                    && (bytes[i].is_ascii_lowercase() || bytes[i].is_ascii_digit())
                {
                    i += 1;
                }
                token.text = &source[start..i];
                token.kind = if token.text == "let" { LET } else { NAME };
            }
            b'0'..=b'9' => {
                token.kind = NUMBER;
                token.value = (c - b'0') as i32;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    token.value = token.value * 10 + (bytes[i] - b'0') as i32;
                    i += 1;
                }
            }
            _ => {}
        }
        tokens.push(token);
    }
    tokens
}

enum Expr<'a> {
    Literal(i32),
    Read(&'a str),
    Binary(u8, usize, usize),
    Select(usize, usize, usize),
}

#[derive(Default)]
struct Tree<'a> {
    nodes: Vec<Expr<'a>>,
    declarations: Vec<(&'a str, usize)>,
}

fn take<'a>(tokens: &[Token<'a>], pos: &mut usize, kind: u8) -> Token<'a> {
    let token = tokens[*pos];
    assert_eq!(token.kind, kind);
    *pos += 1;
    token
}

fn expression<'a>(
    tokens: &[Token<'a>],
    pos: &mut usize,
    nodes: &mut Vec<Expr<'a>>,
    minimum: u8,
) -> usize {
    let token = tokens[*pos];
    *pos += 1;
    let mut left = nodes.len();
    match token.kind {
        NAME => nodes.push(Expr::Read(token.text)),
        NUMBER => nodes.push(Expr::Literal(token.value)),
        b'(' => {
            left = expression(tokens, pos, nodes, 1);
            take(tokens, pos, b')');
        }
        _ => panic!("expected operand"),
    }
    loop {
        let op = tokens[*pos].kind;
        let level = match op {
            b'<' => 1,
            b'+' | b'-' => 2,
            b'*' => 3,
            _ => 0,
        };
        if level < minimum {
            break;
        }
        *pos += 1;
        let right = expression(tokens, pos, nodes, level + 1);
        nodes.push(Expr::Binary(op, left, right));
        left = nodes.len() - 1;
    }
    if minimum == 1 && tokens[*pos].kind == b'?' {
        *pos += 1;
        let yes = expression(tokens, pos, nodes, 1);
        take(tokens, pos, b':');
        let no = expression(tokens, pos, nodes, 1);
        nodes.push(Expr::Select(left, yes, no));
        left = nodes.len() - 1;
    }
    left
}

fn parse<'a>(tokens: &[Token<'a>]) -> Tree<'a> {
    let mut tree = Tree::default();
    let mut pos = 0;
    while pos < tokens.len() {
        take(tokens, &mut pos, LET);
        let key = take(tokens, &mut pos, NAME).text;
        take(tokens, &mut pos, b'=');
        let root = expression(tokens, &mut pos, &mut tree.nodes, 1);
        take(tokens, &mut pos, b';');
        tree.declarations.push((key, root));
    }
    tree
}

struct Instruction(u8, i32);
type Symbols<'a> = HashMap<&'a str, (i32, bool)>;

fn emit(nodes: &[Expr], symbols: &Symbols, code: &mut Vec<Instruction>, index: usize) -> bool {
    match nodes[index] {
        Expr::Literal(value) => {
            code.push(Instruction(NUMBER, value));
            false
        }
        Expr::Read(key) => {
            let (slot, boolean) = symbols[key];
            code.push(Instruction(NAME, slot));
            boolean
        }
        Expr::Binary(op, left, right) => {
            assert!(!emit(nodes, symbols, code, left));
            assert!(!emit(nodes, symbols, code, right));
            code.push(Instruction(op, 0));
            op == b'<'
        }
        Expr::Select(condition, yes, no) => {
            assert!(emit(nodes, symbols, code, condition));
            let boolean = emit(nodes, symbols, code, yes);
            assert_eq!(boolean, emit(nodes, symbols, code, no));
            code.push(Instruction(b'?', 0));
            boolean
        }
    }
}

fn compile(tree: &Tree) -> Vec<Instruction> {
    let mut code = Vec::new();
    let mut symbols = Symbols::new();
    for &(key, root) in &tree.declarations {
        assert!(!symbols.contains_key(key));
        let boolean = emit(&tree.nodes, &symbols, &mut code, root);
        let slot = symbols.len() as i32;
        symbols.insert(key, (slot, boolean));
        code.push(Instruction(LET, slot));
    }
    code
}

fn execute(code: &[Instruction]) -> i32 {
    let mut locals = Vec::new();
    let mut stack = Vec::new();
    let mut digest = 0i32;
    for &Instruction(op, arg) in code {
        match op {
            NUMBER => stack.push(arg),
            NAME => stack.push(locals[arg as usize]),
            LET => {
                let value = stack.pop().unwrap();
                assert!(stack.is_empty() && locals.len() == arg as usize);
                locals.push(value);
                digest = digest.wrapping_mul(31).wrapping_add(value);
            }
            b'?' => {
                let no = stack.pop().unwrap();
                let yes = stack.pop().unwrap();
                let cond = stack.pop().unwrap();
                stack.push(if cond == 1 { yes } else { no });
            }
            _ => {
                let b = stack.pop().unwrap();
                let a = stack.pop().unwrap();
                stack.push(match op {
                    b'+' => a.wrapping_add(b),
                    b'-' => a.wrapping_sub(b),
                    b'*' => a.wrapping_mul(b),
                    b'<' => (a < b) as i32,
                    _ => panic!("invalid opcode"),
                });
            }
        }
    }
    digest
}
