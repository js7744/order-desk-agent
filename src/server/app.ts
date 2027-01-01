import type { PGlite, Transaction } from "@electric-sql/pglite";
import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { Draft, type Channel, type Customer, type Desk, type InboxItem, type Product, type Status } from "../shared/types.js";
import { checkDraft, indiaDate, toDraft } from "./checks.js";
import { resetDb } from "./db.js";
import { ReadError, type Reader } from "./readers.js";

const NewMessage = z.object({
  channel: z.enum(["whatsapp", "email"]),
  sender: z.string().trim().min(3).max(200),
  body: z.string().trim().min(1).max(4000),
});

class Problem extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

interface Row {
  id: number;
  channel: Channel;
  sender: string;
  body: string;
  received_at: Date;
  status: Status;
  reader: string | null;
  draft: Draft | null;
  is_order: boolean | null;
  error: string | null;
  order_id: number | null;
  history: { at: string; action: string }[] | null;
}

type Db = PGlite | Transaction;
const TWO_DAYS = 2 * 86_400_000;

const loadDesk = async (db: Db, reader: Reader["name"]): Promise<Desk> => {
  const products = (await db.query<Product>("SELECT * FROM products ORDER BY name")).rows;
  const customers = (await db.query<Customer>("SELECT * FROM customers ORDER BY name")).rows;
  const { rows } = await db.query<Row>(`
    SELECT m.id, m.channel, m.sender, m.body, m.received_at, m.status, m.reader, m.draft, m.error,
      (m.extraction->>'is_order')::boolean AS is_order, o.id AS order_id,
      (SELECT json_agg(json_build_object('at', h.at, 'action', h.action) ORDER BY h.id) FROM history h WHERE h.message_id = m.id) AS history
    FROM messages m LEFT JOIN orders o ON o.message_id = m.id ORDER BY m.id DESC`);

  const inbox = rows.map((row): InboxItem => {
    const recent = rows.flatMap((other) =>
      other.id < row.id && other.draft && other.status !== "dismissed" && row.received_at.getTime() - other.received_at.getTime() < TWO_DAYS
        ? [{ id: other.id, draft: other.draft }]
        : [],
    );
    const isOpen = row.status === "waiting" || row.status === "unread";
    return {
      id: row.id,
      channel: row.channel,
      sender: row.sender,
      body: row.body,
      receivedAt: row.received_at.toISOString(),
      status: row.status,
      reader: row.reader,
      draft: row.draft,
      isOrder: row.is_order ?? true,
      orderNo: row.order_id === null ? null : `SO-${row.order_id}`,
      error: row.error,
      issues: isOpen && row.draft ? checkDraft(row.draft, { customers, products, today: indiaDate(new Date()), recent }) : [],
      history: row.history ?? [],
    };
  });
  return { reader, products, customers, inbox };
};

const note = (db: Db, id: number, action: string) =>
  db.query("INSERT INTO history (message_id, action) VALUES ($1, $2)", [id, action]);

export const createApp = (db: PGlite, reader: Reader) => {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));
  const desk = () => loadDesk(db, reader.name);

  /** The message is already saved, so a failed read never loses an order. */
  const readMessage = async (id: number) => {
    const { rows } = await db.query<Row>("SELECT * FROM messages WHERE id = $1", [id]);
    const message = rows[0];
    if (!message) throw new Problem(404, "That message doesn't exist.");
    if (message.status !== "unread") throw new Problem(409, "This message has already been read.");
    const { products, customers } = await desk();
    try {
      const found = await reader.read(message.body, message.received_at, products);
      const draft = toDraft(found, message.sender, customers, products);
      const saved = await db.query(
        "UPDATE messages SET status = 'waiting', reader = $2, extraction = $3, draft = $4, error = NULL WHERE id = $1 AND status = 'unread' RETURNING id",
        [id, reader.name, JSON.stringify(found), JSON.stringify(draft)],
      );
      if (saved.rows.length) await note(db, id, reader.name === "ai" ? "Read by AI" : "Read by the offline rules");
    } catch (error) {
      if (!(error instanceof ReadError)) console.error(error);
      const text = error instanceof ReadError ? error.message : "This message couldn't be read. Fill it in by hand.";
      const blank = toDraft({ is_order: false, customer_name: null, items: [], delivery_date: null, deliver_to: null, notes: null }, message.sender, customers, products);
      await db.query("UPDATE messages SET error = $2, draft = $3 WHERE id = $1 AND status = 'unread'", [id, text, JSON.stringify(blank)]);
      await note(db, id, "Reading failed");
    }
  };

  const idOf = (value: unknown) => z.coerce.number().int().positive().max(2_147_483_647).parse(value);

  app.get("/api/desk", async (_req, res) => {
    res.json(await desk());
  });

  app.post("/api/messages", async (req, res) => {
    const message = NewMessage.parse(req.body);
    const { rows } = await db.query<{ id: number }>(
      "INSERT INTO messages (channel, sender, body) VALUES ($1, $2, $3) RETURNING id",
      [message.channel, message.sender, message.body],
    );
    const id = rows[0]!.id;
    await note(db, id, "Received");
    await readMessage(id);
    res.status(201).json({ id, desk: await desk() });
  });

  app.post("/api/messages/:id/read", async (req, res) => {
    await readMessage(idOf(req.params.id));
    res.json(await desk());
  });

  app.put("/api/messages/:id/draft", async (req, res) => {
    const id = idOf(req.params.id);
    const { rows } = await db.query(
      "UPDATE messages SET draft = $2, status = 'waiting', error = NULL WHERE id = $1 AND status IN ('waiting', 'unread') RETURNING id",
      [id, JSON.stringify(Draft.parse(req.body))],
    );
    if (!rows.length) throw new Problem(409, "This message is already closed.");
    await note(db, id, "Edited by a person");
    res.json(await desk());
  });

  app.post("/api/messages/:id/approve", async (req, res) => {
    const id = idOf(req.params.id);
    // `seen` is the draft on the approver's screen, so nobody approves something they haven't read.
    const seen = Draft.parse(req.body);
    await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ status: Status }>("SELECT status FROM messages WHERE id = $1 FOR UPDATE", [id]);
      if (!rows[0]) throw new Problem(404, "That message doesn't exist.");
      if (rows[0].status !== "waiting") throw new Problem(409, "This message is already closed.");
      await tx.query("SELECT sku FROM products ORDER BY sku FOR UPDATE");
      const current = await loadDesk(tx, reader.name);
      const item = current.inbox.find((entry) => entry.id === id)!;
      if (JSON.stringify(Draft.parse(item.draft)) !== JSON.stringify(seen)) {
        throw new Problem(409, "This order changed since you opened it. Check it again before approving.");
      }
      const blocker = item.issues.find((issue) => issue.level === "stop");
      if (blocker) throw new Problem(422, blocker.message);

      const order = await tx.query<{ id: number }>(
        "INSERT INTO orders (message_id, customer_id, delivery_date, deliver_to, notes) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [id, seen.customerId, seen.deliveryDate, seen.deliverTo, seen.notes],
      );
      const orderId = order.rows[0]!.id;
      for (const [i, line] of seen.lines.entries()) {
        await tx.query(
          "INSERT INTO order_lines (order_id, line, sku, metres, price) SELECT $1, $2, sku, $4, price FROM products WHERE sku = $3",
          [orderId, i + 1, line.sku, line.metres],
        );
        await tx.query("UPDATE products SET stock = stock - $2 WHERE sku = $1", [line.sku, line.metres]);
      }
      await tx.query("UPDATE messages SET status = 'approved' WHERE id = $1", [id]);
      await note(tx, id, `Approved as SO-${orderId}`);
    });
    res.json(await desk());
  });

  app.post("/api/messages/:id/dismiss", async (req, res) => {
    const id = idOf(req.params.id);
    const { rows } = await db.query(
      "UPDATE messages SET status = 'dismissed' WHERE id = $1 AND status IN ('waiting', 'unread') RETURNING id",
      [id],
    );
    if (!rows.length) throw new Problem(409, "This message is already closed.");
    await note(db, id, "Dismissed");
    res.json(await desk());
  });

  app.post("/api/reset", async (_req, res) => {
    await resetDb(db);
    res.json(await desk());
  });

  app.use("/api", (_req, _res, next) => next(new Problem(404, "Not found.")));

  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof Problem) return void res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError) return void res.status(400).json({ error: "Some of the details aren't valid. Check them and try again." });
    if (error?.status >= 400 && error?.status < 500) return void res.status(error.status).json({ error: "That request couldn't be read." });
    console.error(error);
    res.status(500).json({ error: "Something went wrong. Nothing was changed." });
  };
  app.use(onError);
  return app;
};
