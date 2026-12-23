import { afterEach, beforeEach, expect, test } from "bun:test";
import { ORIGIN } from "./harness";
import { ask, begin, say, workConversation } from "./work-conversation";
import { cardHelpers } from "./work-conversation-cards";

let f: Awaited<ReturnType<typeof workConversation>>;

beforeEach(async () => {
  f = await workConversation(ORIGIN);
});

afterEach(async () => {
  await f?.t.close();
});

const { cards } = cardHelpers(() => f);

test("the same options in the primary DM, two named chats and a thread answer only the selected job", async () => {
  const extra = async (title: string) =>
    (
      await f.read<{ channelId: string }>("/agent-conversations", {
        json: { agentId: f.agentId, requestId: crypto.randomUUID(), title },
      })
    ).channelId;
  const first = await extra("Texto");
  const second = await extra("Capa");
  const question = () => ask("Posso concluir?", ["Sim", "Não"]);
  const start = async (channelId: string, title: string) => {
    f.script(begin(title), question());
    const sent = await f.send(channelId, title);
    await f.drain();
    return sent.id;
  };
  await start(f.dm, "Conferir o índice");
  const root = await start(first, "Conferir o texto");
  await start(second, "Conferir a capa");
  // Three live jobs fill the agent's slots. The fourth asks only when the first answer frees a slot.
  f.script(begin("Conferir a legenda"));
  await f.send(first, "Conferir a legenda", root);
  await f.drain();
  expect((await f.jobs()).filter((w) => w.status === "queued")).toMatchObject([
    { channelId: first, homeThreadId: root },
  ]);
  expect(await cards()).toHaveLength(3);
  const order = [
    { channelId: second, threadId: null, result: "Capa pronta." },
    { channelId: first, threadId: root, result: "Legenda pronta." },
    { channelId: first, threadId: null, result: "Texto pronto." },
    { channelId: f.dm, threadId: null, result: "Índice pronto." },
  ];
  const answered = new Set<string>();
  for (const { channelId, threadId, result } of order) {
    const target = (await cards()).find((c) => c.channelId === channelId && c.threadId === threadId);
    if (!target) throw new Error("missing question in the selected chat");
    f.script(say(result));
    if (!answered.size) f.script(question());
    await f.send(channelId, "Sim", threadId ?? undefined);
    await f.drain();
    answered.add(target.id);
    expect(await cards()).toHaveLength(4);
    for (const c of await cards()) expect(c.status).toBe(answered.has(c.id) ? "answered" : "open");
  }
  for (const id of [f.dm, first, second]) {
    const ends = (await f.rows(id)).filter((m) => m.meta.workEnd);
    const expected = order.filter((e) => e.channelId === id);
    expect(ends).toHaveLength(expected.length);
    for (const { result, threadId } of expected)
      expect(ends).toContainEqual(expect.objectContaining({ body: result, threadId }));
  }
}, 60_000);
