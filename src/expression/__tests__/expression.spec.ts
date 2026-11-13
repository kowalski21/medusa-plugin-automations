import {
  ExpressionError,
  evaluateExpression,
  resolveParameters,
  safeFunction,
} from ".."

const context = {
  $json: {
    customer: { email: "Ada@Example.com", first_name: "ada", tags: ["vip", "b2b"] },
    items: [
      { title: "Shirt", quantity: 2, unit_price: 1500 },
      { title: "Cap", quantity: 1, unit_price: 900 },
    ],
    total: 3900,
    note: null,
  },
  $trigger: { name: "order.placed" },
  $: safeFunction((name: string) => ({ json: { node: name } })),
}

const run = (expression: string, limits?: Record<string, number>) =>
  evaluateExpression(expression, context, limits)

describe("templates", () => {
  it("returns non-expressions untouched", () => {
    expect(run("plain {{ text }}")).toBe("plain {{ text }}")
  })

  it("keeps the value type for a single block", () => {
    expect(run("={{ $json.total }}")).toBe(3900)
    expect(run("={{ $json.customer.tags }}")).toEqual(["vip", "b2b"])
    expect(run("={{ { id: 1, nested: { ok: true } } }}")).toEqual({
      id: 1,
      nested: { ok: true },
    })
  })

  it("renders mixed text as a string", () => {
    expect(run("=Order for {{ $json.customer.email }}: {{ $json.total / 100 }}")).toBe(
      "Order for Ada@Example.com: 39"
    )
    expect(run("=[{{ $json.note }}]")).toBe("[]")
  })

  it("does not end a block at }} inside a string", () => {
    expect(run('={{ "a}}b" }}')).toBe("a}}b")
  })

  it("reports a missing closing brace", () => {
    expect(() => run("={{ $json.total ")).toThrow(ExpressionError)
  })

  it("resolves nested parameters", () => {
    expect(
      resolveParameters(
        {
          url: "=https://api.test/{{ $trigger.name }}",
          body: { count: "={{ $json.items.length }}", fixed: "x" },
          list: ["={{ 1 + 1 }}", 3],
        },
        context
      )
    ).toEqual({
      url: "https://api.test/order.placed",
      body: { count: 2, fixed: "x" },
      list: [2, 3],
    })
  })
})

describe("language", () => {
  it.each([
    ["={{ 1 + 2 * 3 }}", 7],
    ["={{ (1 + 2) * 3 }}", 9],
    ["={{ 10 % 4 }}", 2],
    ["={{ -$json.total }}", -3900],
    ["={{ 'a' + 'b' }}", "ab"],
    ["={{ $json.total > 1000 && $json.total <= 3900 }}", true],
    ["={{ $json.note ?? 'none' }}", "none"],
    ["={{ $json.missing?.deep?.value }}", undefined],
    ["={{ $json.total > 5000 ? 'big' : 'small' }}", "small"],
    ["={{ !$json.note }}", true],
    ["={{ typeof $json.total }}", "number"],
    ["={{ `${$json.customer.first_name}: ${$json.items.length}` }}", "ada: 2"],
    ["={{ $json['customer']['email'] }}", "Ada@Example.com"],
    ["={{ $json.items[1].title }}", "Cap"],
    ["={{ [1, ...[2, 3]] }}", [1, 2, 3]],
    ["={{ { ...$json.items[0], quantity: 5 }.quantity }}", 5],
    ["={{ 0x10 + 1.5e1 }}", 31],
    ["={{ 1 == '1' }}", true],
    ["={{ 1 === '1' }}", false],
  ])("%s", (expression, expected) => {
    expect(run(expression)).toEqual(expected)
  })

  it("supports arrow callbacks and method chains", () => {
    expect(run("={{ $json.items.map(i => i.quantity * i.unit_price).sum() }}")).toBe(3900)
    expect(run("={{ $json.items.filter((i) => i.quantity > 1).pluck('title') }}")).toEqual([
      "Shirt",
    ])
    expect(run("={{ $json.items.reduce((total, i) => total + i.quantity, 0) }}")).toBe(3)
    expect(run("={{ $json.items.map((i, index) => ({ index, title: i.title })).last() }}")).toEqual({
      index: 1,
      title: "Cap",
    })
    expect(run("={{ $json.items.sort((a, b) => a.unit_price - b.unit_price).first().title }}")).toBe("Cap")
  })

  it("supports string, object and global helpers", () => {
    expect(run("={{ $json.customer.email.toLowerCase().extractDomain() }}")).toBe("example.com")
    expect(run("={{ $json.customer.first_name.toTitleCase() }}")).toBe("Ada")
    expect(run("={{ $json.customer.keys() }}")).toEqual(["email", "first_name", "tags"])
    expect(run("={{ Math.round($json.total / 1000) }}")).toBe(4)
    expect(run("={{ JSON.parse('{\"a\":[1,2]}').a.length }}")).toBe(2)
    expect(run("={{ $ifEmpty($json.note, 'n/a') }}")).toBe("n/a")
    expect(run("={{ 'a-b-c'.replaceAll('-', '+') }}")).toBe("a+b+c")
    expect(run("={{ 'a.b'.replace('.', '$&$&') }}")).toBe("a$&$&b")
  })

  it("calls functions provided by the host", () => {
    expect(run("={{ $('Fetch order').json.node }}")).toBe("Fetch order")
  })
})

describe("sandboxing", () => {
  it.each([
    "={{ $json.constructor }}",
    "={{ $json['__proto__'] }}",
    "={{ $json['con' + 'structor'] }}",
    "={{ ''.constructor.constructor('return process')() }}",
    "={{ [].map.constructor('return 1')() }}",
    "={{ (() => 1).constructor }}",
    "={{ { __proto__: {} } }}",
    "={{ { ['__proto__']: 1 } }}",
    "={{ Object.fromEntries([['__proto__', 1]]) }}",
    "={{ $json.items.pluck('constructor') }}",
    "={{ process.env }}",
    "={{ globalThis }}",
    "={{ require('fs') }}",
    "={{ Function('return 1')() }}",
    "={{ eval('1') }}",
    "={{ this }}",
    "={{ new Date() }}",
    "={{ $json.total = 1 }}",
    "={{ delete $json.total }}",
    "={{ import('fs') }}",
    "={{ /a+/.test('a') }}",
    "={{ 1; 2 }}",
    "={{ (() => { return 1 })() }}",
    "={{ $json.items.push(1) }}",
    "={{ 'abc'.match('a') }}",
    "={{ Math.constructor }}",
    "={{ JSON.stringify.call(1) }}",
    "={{ $json + 1 }}",
  ])("rejects %s", (expression) => {
    expect(() => run(expression)).toThrow(ExpressionError)
  })

  it("hides inherited properties and uncallable host functions", () => {
    expect(run("={{ $json.toString }}")).toBeUndefined()
    expect(run("={{ $json.items.map }}")).toBeUndefined()
    expect(run("={{ Math.round.name }}")).toBeUndefined()
    expect(() =>
      evaluateExpression("={{ leak() }}", { leak: () => process.env })
    ).toThrow('"leak" is not a function')
    expect(() =>
      evaluateExpression("={{ $json.fn() }}", { $json: { fn: () => 1 } })
    ).toThrow('"fn" is not a function')
  })

  it("does not pollute prototypes", () => {
    run("={{ JSON.parse('{\"__proto__\": {\"polluted\": true}}') }}")
    run("={{ { a: 1 }.merge(JSON.parse('{\"b\": 2}')) }}")
    expect(() =>
      run("={{ { a: 1 }.merge(JSON.parse('{\"__proto__\": {\"polluted\": true}}')) }}")
    ).toThrow(ExpressionError)
    expect(({} as any).polluted).toBeUndefined()
  })

  it("does not mutate context data", () => {
    run("={{ $json.items.sort((a, b) => a.unit_price - b.unit_price) }}")
    run("={{ $json.items.reverse() }}")
    expect(context.$json.items[0].title).toBe("Shirt")
  })

  it("stops runaway expressions", () => {
    expect(() => run("={{ (f => f(f))(f => f(f)) }}")).toThrow(
      "Too many nested function calls"
    )
    expect(() =>
      run("={{ $json.items.map(i => $json.items.map(j => j.quantity)) }}", { maxSteps: 10 })
    ).toThrow("exceeded the limit")
    expect(() => run("={{ 'x'.repeat(1000000) }}")).toThrow("string longer")
    expect(() => run("={{ 'x'.padStart(1000000) }}")).toThrow("string longer")
    expect(() =>
      run("={{ 'x'.repeat(50000).replaceAll('x', 'y'.repeat(50000)) }}")
    ).toThrow("string longer")
    expect(() => run("={{ 'x'.repeat(60000) + 'x'.repeat(60000) }}")).toThrow(
      "string longer"
    )
    expect(() => run(`={{ ${"(".repeat(500)}1${")".repeat(500)} }}`)).toThrow(
      ExpressionError
    )
  })
})
