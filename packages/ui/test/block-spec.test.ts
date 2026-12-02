import { describe, expect, test } from "bun:test";
import { createBudget, EXPR_LIMITS, evalExpr, namesIn, parseExpr, type Value } from "../src/blocks/expr";
import {
  BLOCK_BUTTON_LABEL,
  BLOCK_LIMITS,
  BLOCK_MAX_PROBLEMS,
  type BlockSpec,
  BlockSpecError,
  blockSpecText,
  checkBlockSpec,
  compileBlock,
  dryRunBlock,
  formatBlockValue,
  inputValue,
  parseBlockSpec,
  shortenBlockText,
  viewBlock,
} from "../src/blocks/spec";

const run = (src: string, values: Record<string, Value> = {}) =>
  evalExpr(parseExpr(src), (n) => (Object.hasOwn(values, n) ? values[n] : undefined));

const words = { locale: "pt-BR", thousand: "mil" };

describe("formulas (ADR 0113)", () => {
  test("arithmetic, power, comparisons and the ternary, as a spreadsheet reads them", () => {
    expect(run("(preco - 40) / preco * 100", { preco: 100 })).toBe(60);
    expect(run("2 ^ 3 ^ 2")).toBe(512);
    expect(run("-2 ^ 2")).toBe(-4);
    expect(run("10 ** 2")).toBe(100);
    expect(run("7 % 3")).toBe(1);
    expect(run("a > 5 ? 'alto' : 'baixo'", { a: 7 })).toBe("alto");
    expect(run("a == '12'", { a: 12 })).toBe(true);
    expect(run("'R$ ' + 12")).toBe("R$ 12");
    expect(run("!x && y || 'z'", { x: false, y: 0 })).toBe("z");
  });

  test("lists, records and the list functions with a step", () => {
    const items = [
      { nome: "A", preco: 10, qtd: 2 },
      { nome: "B", preco: 5, qtd: 4 },
    ];
    expect(run("sum(items, x => x.preco * x.qtd)", { items })).toBe(40);
    expect(run("map(range(3), m => {label: 'M' + (m + 1), value: m * 2})")).toEqual([
      { label: "M1", value: 0 },
      { label: "M2", value: 2 },
      { label: "M3", value: 4 },
    ]);
    expect(run("filter(items, x => x.preco > 6)[0].nome", { items })).toBe("A");
    expect(run("sort(items, x => x.preco)[0].nome", { items })).toBe("B");
    expect(run("map(items, (x, i) => i)", { items })).toEqual([0, 1]);
    expect(run("count(items, x => x.qtd > 1)", { items })).toBe(2);
    expect(run("round(2 / 3, 2)")).toBe(0.67);
    expect(run("max([3, 9, 4])")).toBe(9);
    expect(run("join(['a', 'b'], ' · ')")).toBe("a · b");
    expect(run("items.length", { items })).toBe(2);
  });

  test("names a formula reads, without the ones its own steps bring in", () => {
    expect([...namesIn(parseExpr("sum(items, x => x.v * taxa)"))].sort()).toEqual(["items", "taxa"]);
  });

  test("reaches nothing but the values handed to it", () => {
    const o = { a: 1 };
    expect(run("o.constructor", { o })).toBeNull();
    expect(run("o.__proto__", { o })).toBeNull();
    expect(run("o['toString']", { o })).toBeNull();
    expect(() => run("constructor")).toThrow('There is no value "constructor"');
    expect(() => parseExpr("eval('1')")).toThrow('There is no function "eval"');
    expect(() => parseExpr("o.f()")).toThrow("Only a function name can be called");
    expect(() => parseExpr("a = 1")).toThrow();
    expect(() => parseExpr("`x`")).toThrow();
  });

  test("an endless or huge computation stops with an error, never a hang", () => {
    expect(() => run("range(100000)")).toThrow("too long");
    expect(() => run("map(range(1000), a => map(range(1000), b => a * b))")).toThrow();
    const budget = createBudget();
    expect(() =>
      evalExpr(parseExpr("sum(range(1999), a => sum(range(1999), b => 1))"), () => undefined, budget),
    ).toThrow("computes too much");
    expect(() => parseExpr("(".repeat(EXPR_LIMITS.depth + 2))).toThrow();
    expect(() => parseExpr("1+".repeat(2000))).toThrow("too long");
  });

  test("a wrong formula says where", () => {
    expect(() => parseExpr("a +")).toThrow("ends too soon");
    expect(() => parseExpr("a b")).toThrow('Unexpected "b" at 3');
    expect(() => parseExpr("'aberto")).toThrow("never ends");
  });
});

const SIMULATOR: BlockSpec = {
  data: { custo: 40 },
  compute: { margem: "(preco - custo) / preco * 100", alerta: "margem < 50" },
  parts: [
    { type: "slider", name: "preco", label: "Preço", min: 50, max: 200, step: 10, value: 100, format: "brl" },
    { type: "stat", label: "Margem", value: "margem", format: "pct", tone: "alerta ? 'down' : 'up'" },
    { type: "note", text: "Margem baixa", when: "alerta" },
  ],
  send: { label: "Usar este preço", text: "Usar {preco:brl}." },
};

describe("a block's spec", () => {
  test("checks names and formulas up front, and says where something is wrong", () => {
    expect(parseBlockSpec(SIMULATOR)).toEqual(SIMULATOR);
    expect(parseBlockSpec(JSON.stringify(SIMULATOR))).toEqual(SIMULATOR);
    const wrong = (spec: unknown, message: string) => expect(() => parseBlockSpec(spec)).toThrow(message);
    wrong({ parts: [] }, "parts must be a list of parts");
    wrong({ parts: [{ type: "iframe" }] }, 'parts[0]: type "iframe" is not a part');
    wrong({ parts: [{ type: "stat", label: "X", value: "nada" }] }, 'parts[0].value: there is no value "nada"');
    wrong({ parts: [{ type: "text", text: "Oi {quem}" }] }, 'parts[0].text: there is no value "quem"');
    wrong(
      {
        parts: [
          { type: "slider", name: "a", label: "A", min: 0, max: 1 },
          { type: "switch", name: "a", label: "B" },
        ],
      },
      'the name "a" is used twice',
    );
    wrong(
      { compute: { b: "a + 1", a: "1" }, parts: [{ type: "text", text: "x" }] },
      'compute.b: there is no value "a"',
    );
    wrong({ parts: [{ type: "slider", name: "a", label: "A", min: 5, max: 1 }] }, "max must be more than min");
    wrong({ parts: [{ type: "actions", buttons: [{ label: "Nada" }] }] }, "needs set or draw");
    expect(() => parseBlockSpec({ parts: [{ type: "stat", label: "X", value: "a +" }] })).toThrow(BlockSpecError);
  });

  test("a value a button sets or a draw picks needs no declaring", () => {
    const spec = parseBlockSpec({
      parts: [
        { type: "result", label: "Sorteado", value: "nome" },
        { type: "actions", buttons: [{ label: "Sortear", draw: { name: "nome", options: ["Ana", "Bia"] } }] },
      ],
    });
    const view = viewBlock(compileBlock(spec), {}, words);
    expect(view.parts[0]).toMatchObject({ kind: "result", text: "–", name: "nome" });
    expect(view.parts[1]).toMatchObject({
      kind: "actions",
      buttons: [{ label: "Sortear", draw: { name: "nome", options: ["Ana", "Bia"] }, lead: true }],
    });
    expect(viewBlock(compileBlock(spec), { nome: "Bia" }, words).parts[0]).toMatchObject({ text: "Bia" });
  });

  test("drawn from everyone's state: inputs, results, hidden parts and the text to send", () => {
    const compiled = compileBlock(parseBlockSpec(SIMULATOR));
    const start = viewBlock(compiled, {}, words);
    expect(start.parts.map((p) => p.kind)).toEqual(["slider", "stats"]);
    expect(start.parts[0]).toMatchObject({ value: 100, shown: "R$ 100" });
    expect(start.parts[1]).toMatchObject({ items: [{ label: "Margem", text: "60%", tone: "up" }] });
    expect(start.send).toEqual({ label: "Usar este preço", text: "Usar R$ 100.", ready: true, hint: "" });
    expect(start.values.margem).toBe(60);

    const low = viewBlock(compiled, { preco: 70 }, words);
    expect(low.parts.map((p) => p.kind)).toEqual(["slider", "stats", "note"]);
    expect(low.parts[1]).toMatchObject({ items: [{ text: "42,9%", tone: "down" }] });
    // A value out of the slider's range is brought into it.
    expect(viewBlock(compiled, { preco: 999 }, words).parts[0]).toMatchObject({ value: 200 });
    expect(start.errors).toEqual([]);
  });

  test("charts, tables and cards that are choices", () => {
    const spec = parseBlockSpec({
      data: {
        lojas: [
          { nome: "Centro", venda: 120 },
          { nome: "Batel", venda: 80 },
        ],
      },
      parts: [
        { type: "choice", name: "plano", options: ["A", "B"] },
        { type: "chart", chart: "bar", label: "Vendas", data: "map(lojas, l => {label: l.nome, value: l.venda})" },
        {
          type: "table",
          columns: [
            { label: "Loja", key: "nome" },
            { label: "Venda", key: "venda", format: "brl" },
          ],
          rows: "lojas",
        },
        { type: "card", label: "Plano B", name: "plano", value: "B", parts: [{ type: "note", text: "Mais caro" }] },
      ],
    });
    const view = viewBlock(compileBlock(spec), {}, words);
    expect(view.parts[0]).toMatchObject({ kind: "choice", value: "A" });
    expect(view.parts[1]).toMatchObject({ kind: "chart", labels: ["Centro", "Batel"], values: [120, 80] });
    expect(view.parts[2]).toMatchObject({
      kind: "table",
      rows: [
        ["Centro", "R$ 120"],
        ["Batel", "R$ 80"],
      ],
    });
    expect(view.parts[3]).toMatchObject({ kind: "card", pick: { name: "plano", value: "B" }, selected: false });
    expect(viewBlock(compileBlock(spec), { plano: "B" }, words).parts[3]).toMatchObject({ selected: true });
  });

  test("a formula that fails on the block's own data is caught before it is shown", () => {
    expect(dryRunBlock(parseBlockSpec(SIMULATOR))).toEqual([]);
    const bad = parseBlockSpec({ data: { n: 3 }, parts: [{ type: "stat", label: "X", value: "sum(n)" }] });
    expect(dryRunBlock(bad)[0]).toContain("parts.0.value: sum() needs a list");
  });

  test("what a person types is taken as the part allows", () => {
    const view = viewBlock(compileBlock(parseBlockSpec(SIMULATOR)), {}, words);
    const slider = view.parts[0];
    if (!slider) throw new Error("no slider");
    expect(inputValue(slider, "137")).toBe(140);
    expect(inputValue({ key: "k", kind: "choice", name: "c", label: "", options: ["A"], value: null }, "Z")).toBe(
      undefined,
    );
  });

  test("values written like the kit wrote them", () => {
    expect(formatBlockValue(1200, "brl", undefined, words)).toBe("R$ 1.200");
    expect(formatBlockValue(12, "mil", undefined, words)).toBe("R$ 12 mil");
    expect(formatBlockValue(12.34, "pct", undefined, words)).toBe("12,3%");
    expect(formatBlockValue(3, undefined, "h", words)).toBe("3 h");
    expect(formatBlockValue(Number.NaN, "brl", undefined, words)).toBe("–");
    expect(formatBlockValue(null, undefined, undefined, words)).toBe("–");
  });

  test("pictures: a file at a version or a web address, one of them, drawn with their caption", () => {
    const id = "0F9E8D7C-6B5A-4321-8FED-CBA987654321";
    const spec = parseBlockSpec({
      data: { loja: "Centro" },
      parts: [
        {
          type: "row",
          parts: [
            {
              type: "card",
              label: "A",
              parts: [{ type: "image", file: id, version: 2, alt: "Caixa azul", caption: "Loja {loja}" }],
            },
            { type: "card", label: "B", parts: [{ type: "image", url: " https://cdn.example.com/b.png " }] },
          ],
        },
      ],
    });
    const row = spec.parts[0] as { parts: { parts: unknown[] }[] };
    expect(row.parts[0]?.parts[0]).toEqual({
      type: "image",
      file: id.toLowerCase(),
      version: 2,
      alt: "Caixa azul",
      caption: "Loja {loja}",
    });
    expect(row.parts[1]?.parts[0]).toEqual({ type: "image", url: "https://cdn.example.com/b.png" });
    const view = viewBlock(compileBlock(spec), {}, words);
    const cards = (view.parts[0] as { parts: { parts: unknown[] }[] }).parts;
    expect(cards[0]?.parts[0]).toMatchObject({
      kind: "image",
      file: { id: id.toLowerCase(), version: 2 },
      alt: "Caixa azul",
      caption: "Loja Centro",
    });
    expect(cards[1]?.parts[0]).toMatchObject({ kind: "image", file: null, caption: "" });
    expect(blockSpecText(spec)).toContain("Caixa azul");
  });

  test("a picture names one thing it can be, and a block holds at most 12", () => {
    const one = (image: Record<string, unknown>) => problems({ parts: [{ type: "image", ...image }] });
    expect(one({})[0]).toContain("parts[0]: an image takes file");
    expect(one({ file: "0f9e8d7c-6b5a-4321-8fed-cba987654321", url: "https://a.example/x.png" })[0]).toContain(
      "one of them",
    );
    expect(one({ file: "x.png" })).toEqual(["parts[0].file must be a picture file's id (a UUID)"]);
    expect(one({ file: "0f9e8d7c-6b5a-4321-8fed-cba987654321", version: 0 })).toEqual([
      "parts[0].version must be a version number",
    ]);
    expect(one({ url: "javascript:alert(1)" })).toEqual([
      "parts[0].url must be a picture's address on the web (https://…)",
    ]);
    expect(one({ url: "https://a.example/x.png", version: 1 })).toEqual(["parts[0].version goes with file"]);
    expect(one({ url: `https://a.example/${"x".repeat(BLOCK_LIMITS.imageUrl)}` })[0]).toContain("is too long");
    const many = Array.from({ length: BLOCK_LIMITS.images + 1 }, () => ({
      type: "image",
      url: "https://a.example/x.png",
    }));
    expect(problems({ parts: many }).join("\n")).toContain("too many pictures: 13, the limit is 12");
  });

  test("its words are what search finds", () => {
    expect(blockSpecText(SIMULATOR)).toContain("Preço");
    expect(blockSpecText(SIMULATOR)).toContain("Usar este preço");
  });
});

/** Every problem a refusal lists. */
const problems = (spec: unknown): string[] => {
  try {
    parseBlockSpec(spec);
  } catch (e) {
    if (e instanceof BlockSpecError) return e.problems;
    throw e;
  }
  throw new Error("it was not refused");
};

describe("a block's spec forgives what it can and says all the rest at once (01/12: 30 of 41 refused)", () => {
  test("sent as text holding the JSON, it is read as the object", () => {
    expect(parseBlockSpec(JSON.stringify(SIMULATOR))).toEqual(SIMULATOR);
    // Encoded twice over, as some models do.
    expect(parseBlockSpec(JSON.stringify(JSON.stringify(SIMULATOR)))).toEqual(SIMULATOR);
    expect(parseBlockSpec(`  ${JSON.stringify(SIMULATOR)}\n`)).toEqual(SIMULATOR);
  });

  test("text that is not a JSON object is refused with the right shape in one line", () => {
    for (const junk of ["test", "{parts:", "[1,2]", "null", "42", '"oi"', 7, [SIMULATOR]]) {
      expect(() => parseBlockSpec(junk)).toThrow("spec must be the JSON object itself, not text");
      expect(() => parseBlockSpec(junk)).toThrow('{"parts":[{"type":"text","text":"Hello"}]}');
    }
    // An empty object is an object: what it lacks is said as before.
    expect(() => parseBlockSpec("{}")).toThrow("parts must be a list of parts");
  });

  test("every problem comes in one refusal, each saying where, the first one first", () => {
    const spec = {
      compute: { total: "preco * qtd" },
      parts: [
        { type: "slider", name: "preco", label: "Preço", min: 5, max: 1 },
        { type: "iframe" },
        { type: "stat", label: "A", value: "lucro" },
        { type: "actions", buttons: [{ label: "Nada" }] },
        { type: "stat", label: "B", value: "total" },
      ],
    };
    const list = problems(spec);
    expect(list).toEqual([
      "parts[0]: max must be more than min",
      'parts[1]: type "iframe" is not a part (heading, text, note, list, slider, choice, field, switch, stat, stats, result, progress, chart, table, more, row, card, actions, image)',
      "parts[3].buttons[0] needs set or draw: what it does when pressed",
      'compute.total: there is no value "qtd": the values are preco, total',
      'parts[2].value: there is no value "lucro": the values are preco, total',
    ]);
    // The slider that failed still gives its name: the formula reading "preco" is not a second error.
    expect(list.some((p) => p.includes('"preco"'))).toBe(false);
    let message = "";
    try {
      parseBlockSpec(spec);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message.startsWith("parts[0]: max must be more than min\n")).toBe(true);
    expect(message).toContain("(5 problems: fix them all, then call again)");
  });

  test("a long list of problems is cut, saying how many more", () => {
    const parts = Array.from({ length: 30 }, (_, i) => ({ type: "stat", label: `S${i}`, value: `nada${i}` }));
    let message = "";
    try {
      parseBlockSpec({ parts });
    } catch (e) {
      expect((e as BlockSpecError).problems).toHaveLength(30);
      message = (e as Error).message;
    }
    expect(message.split("\n")).toHaveLength(BLOCK_MAX_PROBLEMS + 2);
    expect(message).toContain("…and 10 more like these");
  });

  test("a name that is not there lists the names there are, or the one it was probably meant to be", () => {
    const base = { data: { custo: 40, preco: 100 }, compute: { margem: "preco - custo" } };
    expect(problems({ ...base, parts: [{ type: "stat", label: "X", value: "preço" }] })).toEqual([
      'parts[0].value: there is no value "preço": did you mean "preco"?',
    ]);
    expect(problems({ ...base, parts: [{ type: "stat", label: "X", value: "Margem" }] })).toEqual([
      'parts[0].value: there is no value "Margem": did you mean "margem"?',
    ]);
    expect(problems({ ...base, parts: [{ type: "stat", label: "X", value: "lucro" }] })).toEqual([
      'parts[0].value: there is no value "lucro": the values are custo, preco, margem',
    ]);
    // Read before it is computed: the order is what is wrong.
    expect(problems({ compute: { b: "a + 1", a: "1" }, parts: [{ type: "stat", label: "X", value: "b" }] })).toEqual([
      'compute.b: there is no value "a": it is computed below this; move it above in compute',
    ]);
  });

  test("too many parts or compute values says how many were sent, the limit and what to do", () => {
    const parts = Array.from({ length: 130 }, (_, i) => ({ type: "text", text: `Linha ${i}` }));
    expect(problems({ parts })).toEqual([
      "this block has too many parts: 130 parts, the limit is 120: split it into two blocks, or show long lists as a table",
    ]);
    const compute = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`v${i}`, String(i)]));
    expect(problems({ compute, parts: [{ type: "text", text: "x" }] })).toEqual([
      "compute has too many values: 45 values, the limit is 40: write fixed numbers in data, or split it into two blocks",
    ]);
    expect(
      problems({ parts: [{ type: "choice", name: "c", options: Array.from({ length: 14 }, (_, i) => `O${i}`) }] }),
    ).toEqual(["parts[0].options must list 2 to 12 options (it has 14): use a field, or split the choice in two"]);
  });

  test("a text over its limit is shortened with … and noted, never refused", () => {
    const long = (n: number) => "Palavra ".repeat(n).trim();
    const { spec, shortened } = checkBlockSpec({
      parts: [
        { type: "heading", text: long(300) },
        { type: "card", label: long(30), sub: long(30), name: "plano", value: "a" },
        { type: "stat", label: "Total", value: 1, sub: `${long(20)} {total}` },
        { type: "choice", name: "c", label: "Qual", options: [long(20), "Outra"], value: long(20) },
        { type: "actions", buttons: [{ label: "Aprovar esta versão da copy para a loja", set: { ok: "true" } }] },
        {
          type: "actions",
          buttons: [{ label: "Aprovar esta versão da copy para a loja inteira agora", set: { ok2: "true" } }],
        },
      ],
      send: { label: "Mandar as decisões de todas as copies para o time", text: "Ok {plano}" },
    });
    expect(shortened).toEqual([
      "parts[0].text (2399 characters, the limit is 1500)",
      "parts[1].label (239 characters, the limit is 120)",
      "parts[1].sub (239 characters, the limit is 120)",
      "parts[2].sub (167 characters, the limit is 120)",
      "parts[3].options[0] (159 characters, the limit is 120)",
      "parts[5].buttons[0].label (53 characters, the limit is 40)",
      "send.label (49 characters, the limit is 40)",
    ]);
    const part = (i: number) => (spec.parts[i] ?? {}) as unknown as Record<string, unknown>;
    const text = (i: number, key: string) => String(part(i)[key]);
    const button = (i: number) => String((part(i).buttons as { label: string }[])[0]?.label);
    expect(text(0, "text").length).toBeLessThanOrEqual(BLOCK_LIMITS.text);
    expect(text(0, "text").endsWith("…")).toBe(true);
    expect(text(1, "sub").length).toBeLessThanOrEqual(BLOCK_LIMITS.label);
    // A cut never leaves half a {name}: it would show as is.
    expect(text(2, "sub")).not.toContain("{");
    // The starting value follows its option, cut the same way.
    expect(part(3).value).toBe((part(3).options as string[])[0]);
    expect(button(4)).toBe("Aprovar esta versão da copy para a loja");
    expect(button(5)).toBe("Aprovar esta versão da copy para a loja…");
    expect(spec.send?.label.length).toBe(BLOCK_BUTTON_LABEL);
  });

  test("what is kept stays within the limits: checked again, nothing is cut and nothing changes", () => {
    const long = "x".repeat(5000);
    const { spec } = checkBlockSpec({
      parts: [
        { type: "text", text: long },
        { type: "slider", name: "a", label: long, min: 0, max: 1, unit: "quilômetros por hora" },
        { type: "field", name: "f", label: long, placeholder: long, value: long },
        { type: "list", items: [long, "b"] },
        { type: "chart", label: long, unit: "unidades", items: [{ label: long, value: 1 }] },
        { type: "table", columns: [{ label: long, key: "k" }], rows: [{ k: 1 }] },
        { type: "more", label: long, parts: [{ type: "note", text: long }] },
        { type: "actions", buttons: [{ label: long, draw: { name: "d", options: [long, "b"] } }] },
      ],
      send: { label: long, text: `${long}${long}`, hint: long },
    });
    // The same rules the apps run (a phone with an older install included): the kept spec passes as it is.
    const again = checkBlockSpec(JSON.parse(JSON.stringify(spec)));
    expect(again.shortened).toEqual([]);
    expect(again.spec).toEqual(spec);
    expect(dryRunBlock(spec)).toEqual([]);
  });

  test("a value or a key a cut would change is still refused, saying the limit", () => {
    expect(problems({ parts: [{ type: "table", columns: [{ label: "A", key: "k".repeat(70) }], rows: [] }] })).toEqual([
      "parts[0].columns[0].key is too long: 70 characters, the limit is 64",
    ]);
    expect(problems({ parts: [{ type: "card", label: "A", name: "p", value: "v".repeat(130) }] })).toEqual([
      "parts[0].value is too long: 130 characters, the limit is 120",
    ]);
  });

  test("shortening keeps whole characters", () => {
    expect(shortenBlockText("abc", 3)).toBe("abc");
    expect(shortenBlockText("abcdef", 4)).toBe("abc…");
    expect(shortenBlockText("ab😀cd", 4)).toBe("ab…");
    expect(shortenBlockText("Total de {lucro}", 13)).toBe("Total de…");
  });

  test("shortening never splits an emoji a person sees as one: flags, joined families, keycaps, skin tones", () => {
    const flag = "\u{1F1E7}\u{1F1F7}";
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
    const keycap = "1\uFE0F\u20E3";
    const thumb = "\u{1F44D}\u{1F3FD}";
    const england = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
    for (const emoji of [flag, family, keycap, thumb, england, "e\u0301"]) {
      const s = `ab ${emoji}${emoji} cd`;
      // Every cut lands before or after a whole emoji, never inside one.
      for (let max = 1; max < s.length; max++) {
        const cut = shortenBlockText(s, max).slice(0, -1);
        expect(cut.length).toBeLessThan(max);
        expect(["ab", `ab ${emoji}`, `ab ${emoji}${emoji}`, "a", ""]).toContain(cut);
      }
    }
    // Two flags side by side: the cut falls between them, not inside the second.
    expect(shortenBlockText(`${flag}${flag}${flag}`, 9)).toBe(`${flag}${flag}…`);
    expect(shortenBlockText(`${flag}${flag}${flag}`, 7)).toBe(`${flag}…`);
  });

  test("one mistake is one problem: a stat's `when` is read once", () => {
    for (const when of ["nada > 1", "1 +"]) {
      const spec = { parts: [{ type: "stat", label: "X", value: "1", when }] };
      expect(problems(spec)).toHaveLength(1);
    }
    expect(() => parseBlockSpec({ parts: [{ type: "stat", label: "X", value: "1", when: "nada" }] })).toThrow(
      /^parts\[0\]\.when: there is no value "nada": the block has no values yet; add it to data, state or compute$/,
    );
    // In a row of stats, each one's `when` still counts.
    expect(problems({ parts: [{ type: "stats", items: [{ label: "X", value: "1", when: "nada" }] }] })).toEqual([
      'parts[0].items[0].when: there is no value "nada": the block has no values yet; add it to data, state or compute',
    ]);
    const ok = parseBlockSpec({ state: { on: true }, parts: [{ type: "stat", label: "X", value: "1", when: "on" }] });
    expect(ok.parts[0]).toEqual({ type: "stat", label: "X", value: "1", when: "on" });
  });

  test("an invalid compute name is never suggested, and a value reading itself is told so", () => {
    expect(problems({ compute: { "bad-name": "1", b: "bad_name" }, parts: [{ type: "text", text: "x" }] })).toEqual([
      'compute.bad-name: "bad-name" is not a valid name',
      'compute.b: there is no value "bad_name": the values are b',
    ]);
    expect(problems({ compute: { a: "a + 1" }, parts: [{ type: "text", text: "x" }] })).toEqual([
      'compute.a: there is no value "a": a computed value can\'t read itself; start it in state and change it with a button, or give it another name',
    ]);
  });

  test("a choice's value with spaces around it still matches its long option, cut the same way", () => {
    const long = `Opção ${"x".repeat(150)}`;
    const spec = parseBlockSpec({
      parts: [{ type: "choice", name: "c", options: [`  ${long}  `, "Outra"], value: ` ${long} ` }],
    });
    const choice = spec.parts[0] as { options: string[]; value: string };
    expect(choice.options[0]?.length).toBeLessThanOrEqual(BLOCK_LIMITS.label);
    expect(choice.options[0]?.startsWith("Opção")).toBe(true);
    expect(choice.value).toBe(choice.options[0] as string);
    expect(
      parseBlockSpec({ parts: [{ type: "choice", name: "c", options: ["A", "B"], value: " B " }] }).parts[0],
    ).toMatchObject({
      value: "B",
    });
    // A blank option is still left out, as before.
    expect(
      (
        parseBlockSpec({ parts: [{ type: "choice", name: "c", options: ["A", "   ", "B"] }] }).parts[0] as {
          options: string[];
        }
      ).options,
    ).toEqual(["A", "B"]);
  });
});
