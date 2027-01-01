import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.js";
import { checkDraft, findCustomer, toDraft } from "../src/server/checks.js";
import { CUSTOMERS, openDb, PRODUCTS, resetDb } from "../src/server/db.js";
import { aiReader, aiSettings, ReadError, rulesReader, type Reader } from "../src/server/readers.js";
import type { Desk, Draft, Extraction } from "../src/shared/types.js";

const MEERA = "+91 00000 10001";
const found = (items: Partial<Extraction["items"][number]>[], rest: Partial<Extraction> = {}): Extraction => ({
  is_order: true, customer_name: null, delivery_date: null, deliver_to: null, notes: null,
  items: items.map((item) => ({ source: "x", sku: "COT-POP-WHT", quantity: 10, unit: "metre", quoted_price: null, ...item })),
  ...rest,
});
const draftOf = (extraction: Extraction, sender = MEERA) => toDraft(extraction, sender, CUSTOMERS, PRODUCTS);
const issuesOf = (draft: Draft, recent: { id: number; draft: Draft }[] = []) =>
  checkDraft(draft, { customers: CUSTOMERS, products: PRODUCTS, today: "2027-01-04", recent });
const stops = (draft: Draft) => issuesOf(draft).filter((i) => i.level === "stop").map((i) => i.message);

describe("checks", () => {
  it("lets a clear order through", () => expect(stops(draftOf(found([{}])))).toEqual([]));

  it("converts rolls and yards, and leaves other units for a person", () => {
    const draft = draftOf(found([{ quantity: 2, unit: "roll" }, { quantity: 100, unit: "yard" }, { quantity: 15, unit: "other" }]));
    expect(draft.lines.map((l) => l.metres)).toEqual([100, 91.4, null]);
  });

  it("ignores SKUs, dates and quantities that can't be real", () => {
    const draft = draftOf(found([{ sku: "MADE-UP" }, { quantity: -5 }, { quantity: 0 }], { delivery_date: "2027-02-31" }));
    expect(draft.lines[0]!.sku).toBeNull();
    expect(draft.lines.slice(1).map((l) => l.metres)).toEqual([null, null]);
    expect(draft.deliveryDate).toBeNull();
  });

  it("adds up lines for the same fabric before checking stock", () => {
    const line = { sku: "POL-SAT-GLD", quantity: 150 };
    expect(stops(draftOf(found([line])))).toEqual([]);
    expect(stops(draftOf(found([line, line])))[0]).toContain("Only 260 m");
  });

  it("never takes a price from the message", () => {
    const issues = issuesOf(draftOf(found([{ quoted_price: 1 }])));
    expect(issues.some((i) => i.level === "check" && i.message.includes("list price is ₹110"))).toBe(true);
  });

  it("stops past dates and points out repeats", () => {
    expect(stops(draftOf(found([{}], { delivery_date: "2027-01-03" })))[0]).toContain("already passed");
    const draft = draftOf(found([{}]));
    expect(issuesOf(draft, [{ id: 7, draft }]).some((i) => i.message.includes("message 7"))).toBe(true);
  });

  it("trusts the sender over the name, and stops when they disagree", () => {
    expect(findCustomer(MEERA, null, CUSTOMERS)).toBe(1);
    expect(findCustomer(MEERA, "Kiran Garments", CUSTOMERS)).toBeNull();
    expect(findCustomer("+91 00000 99999", "patel traders", CUSTOMERS)).toBe(6);
    expect(findCustomer("+91 00000 99999", "P", CUSTOMERS)).toBeNull();
  });
});

describe("AI reader", () => {
  const ok = (content: string, finish_reason = "stop") => Response.json({ choices: [{ finish_reason, message: { content } }] });
  const form = () => ok(JSON.stringify(found([{}])));
  const withReplies = (...replies: (Response | Error)[]) => {
    const send = vi.fn();
    replies.forEach((r) => (r instanceof Error ? send.mockRejectedValueOnce(r) : send.mockResolvedValueOnce(r)));
    return send;
  };
  const read = (send: ReturnType<typeof vi.fn>, limit = 10) =>
    aiReader(aiSettings({ AI_API_KEY: "test-key" })!, limit, send as never).read("200 m poplin", new Date("2027-01-04T10:00:00+05:30"), PRODUCTS);

  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());

  it("sends the date, catalogue and message, and returns the form", async () => {
    const send = withReplies(form());
    expect((await read(send)).items).toHaveLength(1);
    const request = JSON.parse(send.mock.calls[0]![1].body);
    expect(request.messages[0].content).toContain("COT-POP-WHT");
    expect(request.messages[1].content).toContain("Monday 2027-01-04");
    expect(request.tools).toBeUndefined();
  });

  it("sends a form that strict mode accepts: every field required, nothing extra", async () => {
    const send = withReplies(form());
    await read(send);
    const { strict, schema } = JSON.parse(send.mock.calls[0]![1].body).response_format.json_schema;
    expect(strict).toBe(true);
    for (const part of [schema, schema.properties.items.items]) {
      expect(part.additionalProperties).toBe(false);
      expect([...part.required].sort()).toEqual(Object.keys(part.properties).sort());
    }
  });

  it("works with any service, and refuses settings that would fail or leak the key", () => {
    expect(aiSettings({})).toBeNull();
    expect(aiSettings({ AI_API_KEY: "k" })!.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(aiSettings({ AI_API_KEY: "k", AI_BASE_URL: "https://ai.example/v1/", AI_MODEL: "m" })).toEqual({ url: "https://ai.example/v1/chat/completions", model: "m", key: "k" });
    expect(aiSettings({ AI_BASE_URL: "http://localhost:11434/v1", AI_MODEL: "m" })!.key).toBe("");
    expect(() => aiSettings({ AI_API_KEY: "k", AI_BASE_URL: "http://ai.example/v1", AI_MODEL: "m" })).toThrow("https");
    expect(() => aiSettings({ AI_API_KEY: "k", AI_BASE_URL: "https://ai.example/v1" })).toThrow("AI_MODEL");
    expect(() => aiSettings({ AI_BASE_URL: "https://ai.example/v1", AI_MODEL: "m" })).toThrow("AI_API_KEY");
  });

  it("asks again in plain words when a service can't enforce the form", async () => {
    const send = withReplies(new Response("response_format is not supported", { status: 400 }), ok("Here it is:\n```json\n" + JSON.stringify(found([{}])) + "\n```"));
    expect((await read(send)).items).toHaveLength(1);
    expect(JSON.parse(send.mock.calls[1]![1].body).response_format).toBeUndefined();
  });

  it("tries once more when the form comes back malformed", async () => {
    for (const bad of [ok("not json"), ok('{"is_order":true}'), ok("{}", "length"), new Response("bad form", { status: 400 })]) {
      const send = withReplies(bad, form());
      await read(send);
      expect(send).toHaveBeenCalledTimes(2);
    }
  });

  it("reports repeated bad forms, used-up limits, bad keys and lost connections", async () => {
    await expect(read(withReplies(ok(""), ok("")))).rejects.toThrow("couldn't read");
    await expect(read(withReplies(new Response("", { status: 429 })))).rejects.toMatchObject({ reason: "busy" });
    await expect(read(withReplies(new Response("", { status: 401 })))).rejects.toMatchObject({ reason: "setup" });
    await expect(read(withReplies(new Response("Please pass a valid API key", { status: 400 })))).rejects.toMatchObject({ reason: "setup" });
    await expect(read(withReplies(new Response("", { status: 500 })))).rejects.toBeInstanceOf(ReadError);
    await expect(read(withReplies(new Error("network")))).rejects.toThrow("couldn't be reached");
  });

  it("stops at the daily limit without calling the API", async () => {
    const send = withReplies();
    await expect(read(send, 0)).rejects.toThrow("limit");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("order desk", () => {
  let db: PGlite;
  let server: Server;
  let base: string;
  let broken = false;
  const reader: Reader = { name: "rules", read: (...args) => (broken ? Promise.reject(new ReadError("Down")) : rulesReader.read(...args)) };

  beforeAll(async () => {
    db = await openDb();
    server = createApp(db, reader).listen(0, "127.0.0.1");
    await new Promise((done) => server.once("listening", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterAll(async () => {
    server.close();
    await db.close();
  });
  beforeEach(async () => {
    broken = false;
    await resetDb(db);
  });

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const receive = async (body: string, sender = MEERA) => {
    const res = await call("POST", "/messages", { channel: "whatsapp", sender, body });
    const desk = res.body.desk as Desk;
    return desk.inbox.find((m) => m.id === res.body.id)!;
  };
  const stock = async (sku: string) => ((await call("GET", "/desk")).body as Desk).products.find((p) => p.sku === sku)!.stock;

  it("turns a message into an approved order and takes the stock", async () => {
    const item = await receive("200 metres white poplin");
    expect(item).toMatchObject({ status: "waiting", draft: { customerId: 1, lines: [{ sku: "COT-POP-WHT", metres: 200 }] } });
    const res = await call("POST", `/messages/${item.id}/approve`, item.draft);
    expect(res.status).toBe(200);
    expect(res.body.inbox[0]).toMatchObject({ status: "approved", orderNo: "SO-1001" });
    expect(await stock("COT-POP-WHT")).toBe(2200);
  });

  it("approves once even when two people click together", async () => {
    const item = await receive("200 metres white poplin");
    const results = await Promise.all([1, 2].map(() => call("POST", `/messages/${item.id}/approve`, item.draft)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await stock("COT-POP-WHT")).toBe(2200);
  });

  it("won't sell the same stock twice", async () => {
    const first = await receive("200 m gold satin");
    const second = await receive("200 m gold satin", "+91 00000 10002");
    expect((await call("POST", `/messages/${first.id}/approve`, first.draft)).status).toBe(200);
    expect((await call("POST", `/messages/${second.id}/approve`, second.draft)).status).toBe(422);
    expect(await stock("POL-SAT-GLD")).toBe(60);
  });

  it("holds an unclear order until a person fixes it", async () => {
    const item = await receive("150 metres poplin");
    expect((await call("POST", `/messages/${item.id}/approve`, item.draft)).status).toBe(422);
    const fixed = { ...item.draft!, lines: [{ ...item.draft!.lines[0]!, sku: "COT-POP-NVY" }] };
    expect((await call("PUT", `/messages/${item.id}/draft`, fixed)).status).toBe(200);
    expect((await call("POST", `/messages/${item.id}/approve`, item.draft)).status).toBe(409);
    expect((await call("POST", `/messages/${item.id}/approve`, fixed)).status).toBe(200);
  });

  it("keeps the message when reading fails, and can read it again", async () => {
    broken = true;
    const item = await receive("200 metres white poplin");
    expect(item).toMatchObject({ status: "unread", error: "Down", draft: { customerId: 1, lines: [] } });
    broken = false;
    const again = await call("POST", `/messages/${item.id}/read`);
    expect(again.body.inbox[0]).toMatchObject({ status: "waiting", error: null, draft: { lines: [{ metres: 200 }] } });
  });

  it("closes dismissed messages for good", async () => {
    const item = await receive("Good morning");
    expect((await call("POST", `/messages/${item.id}/dismiss`)).status).toBe(200);
    expect((await call("PUT", `/messages/${item.id}/draft`, item.draft)).status).toBe(409);
    expect((await call("POST", `/messages/${item.id}/approve`, item.draft)).status).toBe(409);
  });

  it("rejects bad input", async () => {
    expect((await call("POST", "/messages", { channel: "fax", sender: MEERA, body: "x" })).status).toBe(400);
    expect((await call("POST", "/messages", { channel: "email", sender: MEERA, body: "x".repeat(4001) })).status).toBe(400);
    expect((await call("POST", "/messages/abc/read")).status).toBe(400);
    expect((await call("POST", "/messages/999/read")).status).toBe(404);
    expect((await call("GET", "/nope")).status).toBe(404);
  });
});
