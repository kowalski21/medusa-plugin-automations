import { ExpressionError } from "./errors"

/**
 * Parser for the automation expression language: a subset of JavaScript
 * *expressions*. There are no statements, no assignment, no `new`, no `this`
 * and no regex literals. Anything outside the grammar fails here, at parse
 * time, so the interpreter never sees it.
 */

export type Node =
  | { type: "Literal"; value: string | number | boolean | null | undefined }
  | { type: "Template"; quasis: string[]; expressions: Node[] }
  | { type: "Identifier"; name: string; pos: number }
  | {
      type: "Member"
      object: Node
      property: Node
      computed: boolean
      optional: boolean
      pos: number
    }
  | { type: "Call"; callee: Node; args: Node[]; optional: boolean; pos: number }
  | { type: "Unary"; operator: string; argument: Node }
  | { type: "Binary"; operator: string; left: Node; right: Node; pos: number }
  | { type: "Conditional"; test: Node; consequent: Node; alternate: Node }
  | { type: "Array"; elements: Node[] }
  | { type: "Object"; properties: ObjectProperty[] }
  | { type: "Arrow"; params: string[]; body: Node }
  | { type: "Spread"; argument: Node }

export type ObjectProperty =
  | { kind: "property"; key: Node; computed: boolean; value: Node }
  | { kind: "spread"; argument: Node }

type Token =
  | { type: "number"; value: number; start: number; end: number }
  | { type: "string"; value: string; start: number; end: number }
  | { type: "identifier"; value: string; start: number; end: number }
  | { type: "punctuator"; value: string; start: number; end: number }
  | { type: "eof"; value: ""; start: number; end: number }

const MAX_SOURCE_LENGTH = 10_000
const MAX_NESTING = 100

const PUNCTUATORS = [
  "===",
  "!==",
  "...",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "?.",
  "(",
  ")",
  "[",
  "]",
  "{",
  "}",
  ".",
  ",",
  ":",
  "?",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "!",
  "`",
]

const BINARY_PRECEDENCE: Record<string, number> = {
  "??": 1,
  "||": 2,
  "&&": 3,
  "===": 7,
  "!==": 7,
  "==": 7,
  "!=": 7,
  "<": 8,
  ">": 8,
  "<=": 8,
  ">=": 8,
  "+": 10,
  "-": 10,
  "*": 11,
  "/": 11,
  "%": 11,
}

const LITERAL_KEYWORDS: Record<string, boolean | null | undefined> = {
  true: true,
  false: false,
  null: null,
  undefined: undefined,
}

const RESERVED_WORDS = new Set([
  "new",
  "this",
  "function",
  "class",
  "delete",
  "void",
  "await",
  "async",
  "yield",
  "import",
  "export",
  "var",
  "let",
  "const",
  "if",
  "else",
  "for",
  "while",
  "do",
  "return",
  "throw",
  "try",
  "catch",
  "finally",
  "switch",
  "case",
  "in",
  "instanceof",
  "super",
  "with",
  "debugger",
  "eval",
  "arguments",
])

const NUMBER_RE =
  /0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
const IDENTIFIER_RE = /[A-Za-z_$][A-Za-z0-9_$]*/y
const WHITESPACE_RE = /\s*/y

const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  v: "\v",
  "0": "\0",
}

class Parser {
  private pos = 0
  private token!: Token
  private depth = 0

  constructor(private readonly source: string) {
    if (source.length > MAX_SOURCE_LENGTH) {
      throw new ExpressionError(
        `Expression is longer than ${MAX_SOURCE_LENGTH} characters`
      )
    }
  }

  /** Parses the whole source as one expression. */
  parseAll(): Node {
    this.advance()
    const node = this.parseExpression()
    if (this.token.type !== "eof") {
      this.unexpected()
    }
    return node
  }

  /**
   * Parses an expression starting at `start` that must be closed by `}}`.
   * Returns the node and the index right after the closing braces.
   */
  parseEmbedded(start: number): { node: Node; end: number } {
    this.pos = start
    this.advance()
    const node = this.parseExpression()
    if (!this.isPunctuator("}") || this.source[this.token.end] !== "}") {
      if (this.token.type === "eof") {
        throw new ExpressionError('Missing closing "}}"', this.token.start)
      }
      this.unexpected()
    }
    return { node, end: this.token.end + 1 }
  }

  // ---------------------------------------------------------------- lexer

  private advance(): void {
    this.token = this.readToken()
  }

  /** The current token, typed without any narrowing from earlier checks. */
  private peek(): Token {
    return this.token
  }

  private readToken(): Token {
    const source = this.source
    WHITESPACE_RE.lastIndex = this.pos
    WHITESPACE_RE.exec(source)
    this.pos = WHITESPACE_RE.lastIndex

    const start = this.pos
    if (start >= source.length) {
      return { type: "eof", value: "", start, end: start }
    }

    const char = source[start]

    if (isDigit(char) || (char === "." && isDigit(source[start + 1]))) {
      NUMBER_RE.lastIndex = start
      const match = NUMBER_RE.exec(source)!
      this.pos = NUMBER_RE.lastIndex
      if (/[A-Za-z0-9_$]/.test(source[this.pos] ?? "")) {
        throw new ExpressionError("Invalid number", start)
      }
      return { type: "number", value: Number(match[0]), start, end: this.pos }
    }

    if (char === '"' || char === "'") {
      return this.readString(char, start)
    }

    IDENTIFIER_RE.lastIndex = start
    const identifier = IDENTIFIER_RE.exec(source)
    if (identifier) {
      this.pos = IDENTIFIER_RE.lastIndex
      return {
        type: "identifier",
        value: identifier[0],
        start,
        end: this.pos,
      }
    }

    for (const punctuator of PUNCTUATORS) {
      if (source.startsWith(punctuator, start)) {
        // `a ?.5 : b` is a ternary followed by a number, not optional chaining
        if (punctuator === "?." && isDigit(source[start + 2])) {
          continue
        }
        this.pos = start + punctuator.length
        return { type: "punctuator", value: punctuator, start, end: this.pos }
      }
    }

    if (char === "=") {
      throw new ExpressionError("Assignment is not supported", start)
    }
    throw new ExpressionError(`Unexpected character "${char}"`, start)
  }

  private readString(quote: string, start: number): Token {
    const source = this.source
    let value = ""
    let index = start + 1

    for (;;) {
      if (index >= source.length) {
        throw new ExpressionError("Unterminated string", start)
      }
      const char = source[index]
      if (char === quote) {
        index++
        break
      }
      if (char === "\n") {
        throw new ExpressionError("Unterminated string", start)
      }
      if (char === "\\") {
        const escaped = this.readEscape(index)
        value += escaped.value
        index = escaped.end
        continue
      }
      value += char
      index++
    }

    this.pos = index
    return { type: "string", value, start, end: index }
  }

  /** Reads the escape sequence whose backslash is at `index`. */
  private readEscape(index: number): { value: string; end: number } {
    const source = this.source
    const next = source[index + 1]
    if (next === undefined) {
      throw new ExpressionError("Unterminated string", index)
    }
    if (next === "u" || next === "x") {
      const length = next === "u" ? 4 : 2
      const hex = source.slice(index + 2, index + 2 + length)
      if (hex.length !== length || !/^[0-9a-fA-F]+$/.test(hex)) {
        throw new ExpressionError("Invalid escape sequence", index)
      }
      return {
        value: String.fromCharCode(parseInt(hex, 16)),
        end: index + 2 + length,
      }
    }
    return { value: SIMPLE_ESCAPES[next] ?? next, end: index + 2 }
  }

  // --------------------------------------------------------------- parser

  private isPunctuator(value: string): boolean {
    return this.token.type === "punctuator" && this.token.value === value
  }

  private eat(value: string): boolean {
    if (this.isPunctuator(value)) {
      this.advance()
      return true
    }
    return false
  }

  private expect(value: string): void {
    if (!this.eat(value)) {
      this.unexpected(value)
    }
  }

  private unexpected(expected?: string): never {
    const found =
      this.token.type === "eof" ? "end of expression" : `"${this.token.value}"`
    throw new ExpressionError(
      expected
        ? `Expected "${expected}" but found ${found}`
        : `Unexpected ${found}`,
      this.token.start
    )
  }

  private parseExpression(): Node {
    if (++this.depth > MAX_NESTING) {
      throw new ExpressionError("Expression is nested too deeply")
    }
    const node = this.tryParseArrow() ?? this.parseConditional()
    this.depth--
    return node
  }

  private tryParseArrow(): Node | undefined {
    const saved = { pos: this.pos, token: this.token }
    const params: string[] = []

    const restore = () => {
      this.pos = saved.pos
      this.token = saved.token
      return undefined
    }

    if (this.token.type === "identifier") {
      params.push(this.token.value)
      this.advance()
    } else if (this.isPunctuator("(")) {
      this.advance()
      while (!this.isPunctuator(")")) {
        const param = this.peek()
        if (param.type !== "identifier") {
          return restore()
        }
        params.push(param.value)
        this.advance()
        if (!this.isPunctuator(")") && !this.eat(",")) {
          return restore()
        }
      }
      this.advance()
    } else {
      return undefined
    }

    if (!this.isPunctuator("=>")) {
      return restore()
    }

    for (const param of params) {
      this.assertBindable(param, saved.token.start)
    }

    this.advance()
    if (this.isPunctuator("{")) {
      throw new ExpressionError(
        "Arrow functions must return an expression; wrap object literals in parentheses",
        this.token.start
      )
    }
    return { type: "Arrow", params, body: this.parseExpression() }
  }

  private assertBindable(name: string, pos: number): void {
    if (RESERVED_WORDS.has(name) || name in LITERAL_KEYWORDS) {
      throw new ExpressionError(`"${name}" cannot be used as a name`, pos)
    }
  }

  private parseConditional(): Node {
    const test = this.parseBinary(1)
    if (!this.eat("?")) {
      return test
    }
    const consequent = this.parseExpression()
    this.expect(":")
    const alternate = this.parseExpression()
    return { type: "Conditional", test, consequent, alternate }
  }

  private parseBinary(minPrecedence: number): Node {
    let left = this.parseUnary()

    for (;;) {
      const token = this.token
      const precedence =
        token.type === "punctuator"
          ? BINARY_PRECEDENCE[token.value]
          : undefined
      if (precedence === undefined || precedence < minPrecedence) {
        return left
      }
      this.advance()
      const right = this.parseBinary(precedence + 1)
      left = {
        type: "Binary",
        operator: String(token.value),
        left,
        right,
        pos: token.start,
      }
    }
  }

  private parseUnary(): Node {
    const token: Token = this.token
    const isOperator =
      token.type === "punctuator"
        ? token.value === "!" || token.value === "-" || token.value === "+"
        : token.type === "identifier" && token.value === "typeof"

    if (!isOperator) {
      return this.parsePostfix()
    }

    if (++this.depth > MAX_NESTING) {
      throw new ExpressionError("Expression is nested too deeply")
    }
    this.advance()
    const argument = this.parseUnary()
    this.depth--
    return { type: "Unary", operator: String(token.value), argument }
  }

  private parsePostfix(): Node {
    let node = this.parsePrimary()

    for (;;) {
      const pos = this.token.start

      if (this.eat(".")) {
        node = {
          type: "Member",
          object: node,
          property: this.parsePropertyName(),
          computed: false,
          optional: false,
          pos,
        }
      } else if (this.eat("?.")) {
        if (this.isPunctuator("(")) {
          this.advance()
          node = {
            type: "Call",
            callee: node,
            args: this.parseArguments(),
            optional: true,
            pos,
          }
        } else if (this.eat("[")) {
          const property = this.parseExpression()
          this.expect("]")
          node = {
            type: "Member",
            object: node,
            property,
            computed: true,
            optional: true,
            pos,
          }
        } else {
          node = {
            type: "Member",
            object: node,
            property: this.parsePropertyName(),
            computed: false,
            optional: true,
            pos,
          }
        }
      } else if (this.eat("[")) {
        const property = this.parseExpression()
        this.expect("]")
        node = {
          type: "Member",
          object: node,
          property,
          computed: true,
          optional: false,
          pos,
        }
      } else if (this.eat("(")) {
        node = {
          type: "Call",
          callee: node,
          args: this.parseArguments(),
          optional: false,
          pos,
        }
      } else {
        return node
      }
    }
  }

  /** Property names after a dot may be any word, including reserved ones. */
  private parsePropertyName(): Node {
    if (this.token.type !== "identifier") {
      this.unexpected()
    }
    const name = this.token.value
    this.advance()
    return { type: "Literal", value: name }
  }

  /** Parses call arguments; the opening parenthesis is already consumed. */
  private parseArguments(): Node[] {
    const args: Node[] = []
    while (!this.isPunctuator(")")) {
      args.push(this.parseSpreadable())
      if (!this.isPunctuator(")")) {
        this.expect(",")
      }
    }
    this.advance()
    return args
  }

  private parseSpreadable(): Node {
    if (this.eat("...")) {
      return { type: "Spread", argument: this.parseExpression() }
    }
    return this.parseExpression()
  }

  private parsePrimary(): Node {
    const token: Token = this.token

    switch (token.type) {
      case "number":
      case "string":
        this.advance()
        return { type: "Literal", value: token.value }

      case "identifier": {
        const name = token.value
        if (name in LITERAL_KEYWORDS) {
          this.advance()
          return { type: "Literal", value: LITERAL_KEYWORDS[name] }
        }
        if (RESERVED_WORDS.has(name)) {
          throw new ExpressionError(
            `"${name}" is not supported in expressions`,
            token.start
          )
        }
        this.advance()
        return { type: "Identifier", name, pos: token.start }
      }

      case "punctuator":
        switch (token.value) {
          case "(": {
            this.advance()
            const node = this.parseExpression()
            this.expect(")")
            return node
          }
          case "[":
            this.advance()
            return this.parseArray()
          case "{":
            this.advance()
            return this.parseObject()
          case "`":
            return this.parseTemplateLiteral()
        }
    }

    return this.unexpected()
  }

  private parseArray(): Node {
    const elements: Node[] = []
    while (!this.isPunctuator("]")) {
      elements.push(this.parseSpreadable())
      if (!this.isPunctuator("]")) {
        this.expect(",")
      }
    }
    this.advance()
    return { type: "Array", elements }
  }

  private parseObject(): Node {
    const properties: ObjectProperty[] = []

    while (!this.isPunctuator("}")) {
      if (this.eat("...")) {
        properties.push({ kind: "spread", argument: this.parseExpression() })
      } else {
        properties.push(this.parseObjectProperty())
      }
      if (!this.isPunctuator("}")) {
        this.expect(",")
      }
    }
    this.advance()
    return { type: "Object", properties }
  }

  private parseObjectProperty(): ObjectProperty {
    const token = this.token

    if (this.eat("[")) {
      const key = this.parseExpression()
      this.expect("]")
      this.expect(":")
      return {
        kind: "property",
        key,
        computed: true,
        value: this.parseExpression(),
      }
    }

    if (
      token.type !== "identifier" &&
      token.type !== "string" &&
      token.type !== "number"
    ) {
      this.unexpected()
    }

    this.advance()
    const key: Node = { type: "Literal", value: String(token.value) }

    if (this.eat(":")) {
      return {
        kind: "property",
        key,
        computed: false,
        value: this.parseExpression(),
      }
    }

    // shorthand `{ a }`
    if (token.type !== "identifier") {
      this.unexpected(":")
    }
    this.assertBindable(token.value as string, token.start)
    return {
      kind: "property",
      key,
      computed: false,
      value: { type: "Identifier", name: token.value as string, pos: token.start },
    }
  }

  /**
   * The current token is the opening backtick. Template text is scanned
   * character by character; `${` hands control back to the expression parser.
   */
  private parseTemplateLiteral(): Node {
    const source = this.source
    const start = this.token.start
    const quasis: string[] = []
    const expressions: Node[] = []
    let text = ""
    let index = this.token.end

    for (;;) {
      if (index >= source.length) {
        throw new ExpressionError("Unterminated template literal", start)
      }
      const char = source[index]

      if (char === "`") {
        quasis.push(text)
        this.pos = index + 1
        this.advance()
        return { type: "Template", quasis, expressions }
      }

      if (char === "\\") {
        const escaped = this.readEscape(index)
        text += escaped.value
        index = escaped.end
        continue
      }

      if (char === "$" && source[index + 1] === "{") {
        quasis.push(text)
        text = ""
        this.pos = index + 2
        this.advance()
        expressions.push(this.parseExpression())
        if (!this.isPunctuator("}")) {
          this.unexpected("}")
        }
        index = this.token.end
        continue
      }

      text += char
      index++
    }
  }
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9"
}

export function parseExpression(source: string): Node {
  return new Parser(source).parseAll()
}

export function parseEmbeddedExpression(
  source: string,
  start: number
): { node: Node; end: number } {
  return new Parser(source).parseEmbedded(start)
}
