import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.StringJoiner;

// Java 21 control for the self-hosting benchmark. Only input text survives between calls.
final class MiniCompiler {
    public static void main(String[] args) throws Exception {
        // The generated ASCII modules contain no NUL. Each argument pair is a
        // source index and an endpoint. Keep all transport outside the timer.
        String input = new String(System.in.readAllBytes(), StandardCharsets.US_ASCII);
        String[] sources = input.split("\0", -1);
        var samples = new StringJoiner(",", "{\"setupMs\":null,\"samples\":[", "]}");
        for (int i = 0; i < args.length; i += 2) {
            String source = sources[Integer.parseInt(args[i])];
            int stage = Integer.parseInt(args[i + 1]);
            long start = System.nanoTime();
            int result = run(source, stage);
            long elapsed = System.nanoTime() - start;
            samples.add("[" + elapsed / 1e6 + "," + result + "]");
        }
        System.out.println(samples);
    }

    static int run(String source, int stage) {
        var tokens = lex(source);
        if (stage == 1) return tokens.size();
        Tree tree = new Parser(tokens).parse();
        if (stage == 2) return tree.nodes.size();
        var code = new Emitter(tree.nodes).compile(tree.declarations);
        if (stage == 3) return code.size();
        return execute(code, tree.declarations.size());
    }

    private static final int LET = 1, NAME = 2, NUMBER = 3;
    private record Token(int kind, String text, int value) {}

    private static boolean letter(char c) { return c >= 'a' && c <= 'z'; }
    private static boolean digit(char c) { return c >= '0' && c <= '9'; }

    private static List<Token> lex(String source) {
        var tokens = new ArrayList<Token>();
        int i = 0;
        while (i < source.length()) {
            int start = i;
            char c = source.charAt(i++);
            if (c == ' ' || c == '\n') continue;
            if (letter(c)) {
                while (i < source.length()) {
                    char next = source.charAt(i);
                    if (!letter(next) && !digit(next)) break;
                    i++;
                }
                String text = source.substring(start, i);
                tokens.add(new Token(text.equals("let") ? LET : NAME, text, 0));
            } else if (digit(c)) {
                int value = c - '0';
                while (i < source.length() && digit(source.charAt(i))) {
                    value = value * 10 + source.charAt(i++) - '0';
                }
                tokens.add(new Token(NUMBER, "", value));
            } else {
                tokens.add(new Token(c, "", 0));
            }
        }
        return tokens;
    }

    private sealed interface Expr {}
    private record Literal(int value) implements Expr {}
    private record Read(String key) implements Expr {}
    private record Binary(int op, int left, int right) implements Expr {}
    private record Select(int condition, int yes, int no) implements Expr {}
    private record Decl(String key, int root) {}
    private record Tree(List<Expr> nodes, List<Decl> declarations) {}

    private static final class Parser {
        private final List<Token> tokens;
        private final List<Expr> nodes = new ArrayList<>();
        private int pos;

        Parser(List<Token> tokens) { this.tokens = tokens; }

        Tree parse() {
            var declarations = new ArrayList<Decl>();
            while (pos < tokens.size()) {
                take(LET);
                String key = take(NAME).text;
                take('=');
                int root = expression(1);
                take(';');
                declarations.add(new Decl(key, root));
            }
            return new Tree(nodes, declarations);
        }

        private Token take(int kind) {
            Token token = tokens.get(pos++);
            if (token.kind != kind) throw new IllegalArgumentException("Unexpected token");
            return token;
        }

        private int add(Expr expr) {
            nodes.add(expr);
            return nodes.size() - 1;
        }

        private int expression(int minimum) {
            Token token = tokens.get(pos++);
            int left = switch (token.kind) {
                case NAME -> add(new Read(token.text));
                case NUMBER -> add(new Literal(token.value));
                case '(' -> {
                    int inner = expression(1);
                    take(')');
                    yield inner;
                }
                default -> throw new IllegalArgumentException("Expected operand");
            };
            while (true) {
                int op = tokens.get(pos).kind;
                int level = switch (op) {
                    case '<' -> 1;
                    case '+', '-' -> 2;
                    case '*' -> 3;
                    default -> 0;
                };
                if (level < minimum) break;
                pos++;
                int right = expression(level + 1);
                left = add(new Binary(op, left, right));
            }
            if (minimum == 1 && tokens.get(pos).kind == '?') {
                pos++;
                int yes = expression(1);
                take(':');
                left = add(new Select(left, yes, expression(1)));
            }
            return left;
        }
    }

    private record Binding(int slot, boolean bool) {}
    private record Instruction(int op, int arg) {}

    private static final class Emitter {
        private final List<Expr> nodes;
        private final HashMap<String, Binding> symbols = new HashMap<>();
        private final List<Instruction> code = new ArrayList<>();

        Emitter(List<Expr> nodes) { this.nodes = nodes; }

        List<Instruction> compile(List<Decl> declarations) {
            for (Decl decl : declarations) {
                boolean bool = emit(decl.root);
                int slot = symbols.size();
                if (symbols.putIfAbsent(decl.key, new Binding(slot, bool)) != null) {
                    throw new IllegalArgumentException("Duplicate binding");
                }
                code.add(new Instruction(LET, slot));
            }
            return code;
        }

        // Resolve names, check types and emit in postorder. Java assertions
        // can be disabled, so all checks and recursive calls are explicit.
        private boolean emit(int index) {
            return switch (nodes.get(index)) {
                case Literal(int value) -> {
                    code.add(new Instruction(NUMBER, value));
                    yield false;
                }
                case Read(String key) -> {
                    Binding binding = symbols.get(key);
                    if (binding == null) throw new IllegalArgumentException("Undefined name");
                    code.add(new Instruction(NAME, binding.slot));
                    yield binding.bool;
                }
                case Binary(int op, int left, int right) -> {
                    if (emit(left) || emit(right)) {
                        throw new IllegalArgumentException("Expected integers");
                    }
                    code.add(new Instruction(op, 0));
                    yield op == '<';
                }
                case Select(int condition, int yes, int no) -> {
                    if (!emit(condition)) throw new IllegalArgumentException("Expected boolean");
                    boolean bool = emit(yes);
                    if (emit(no) != bool) {
                        throw new IllegalArgumentException("Incompatible branches");
                    }
                    code.add(new Instruction('?', 0));
                    yield bool;
                }
            };
        }
    }

    private static int execute(List<Instruction> code, int bindings) {
        int[] locals = new int[bindings];
        int[] stack = new int[code.size()];
        int top = 0, next = 0, digest = 0;
        for (Instruction inst : code) {
            switch (inst.op) {
                case NUMBER -> stack[top++] = inst.arg;
                case NAME -> stack[top++] = locals[inst.arg];
                case LET -> {
                    if (top != 1 || next != inst.arg) {
                        throw new IllegalStateException("Invalid store");
                    }
                    int value = stack[--top];
                    locals[next++] = value;
                    digest = digest * 31 + value;
                }
                case '?' -> {
                    int no = stack[--top], yes = stack[--top];
                    stack[top - 1] = stack[top - 1] == 1 ? yes : no;
                }
                default -> {
                    int b = stack[--top], a = stack[--top];
                    stack[top++] = switch (inst.op) {
                        case '+' -> a + b;
                        case '-' -> a - b;
                        case '*' -> a * b;
                        case '<' -> a < b ? 1 : 0;
                        default -> throw new IllegalStateException("Invalid opcode");
                    };
                }
            }
        }
        return digest;
    }
}
