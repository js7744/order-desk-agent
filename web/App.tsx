import { useCallback, useEffect, useRef, useState } from "react";
import { STARTERS } from "../samples/messages";
import type { Channel, Customer, Desk, InboxItem } from "../src/shared/types";
import { NewMessage } from "./NewMessage";
import { OrderSlip } from "./OrderSlip";

const request = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("The order desk server isn't running. Start it and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error ?? "The order desk server didn't answer. Try again.");
  return data as T;
};

export const senderName = (sender: string, customers: Customer[]) =>
  customers.find((c) => c.phone === sender || c.email === sender)?.name ?? sender;

const time = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const summary = (item: InboxItem) => {
  if (item.status === "approved") return { tone: "done", text: `Approved, ${item.orderNo}` };
  if (item.status === "dismissed") return { tone: "done", text: "Dismissed" };
  if (item.status === "unread") return { tone: "stop", text: "Not read yet" };
  if (!item.isOrder && !item.draft?.lines.length) return { tone: "quiet", text: "Not an order" };
  const stops = item.issues.filter((issue) => issue.level === "stop").length;
  if (stops) return { tone: "stop", text: stops === 1 ? "1 thing to fix" : `${stops} things to fix` };
  return { tone: "ready", text: "Ready to approve" };
};

/** The message, with the words behind the pointed-at order line marked. */
const Message = ({ body, mark }: { body: string; mark: string | null }) => {
  const at = mark ? body.indexOf(mark) : -1;
  if (!mark || at < 0) return <p className="words">{body}</p>;
  return (
    <p className="words">
      {body.slice(0, at)}
      <mark>{mark}</mark>
      {body.slice(at + mark.length)}
    </p>
  );
};

export const App = () => {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [mark, setMark] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  /** Runs one request at a time, so an edit is always saved before an approval is sent. */
  const act = useCallback((method: string, path: string, body?: unknown) => {
    const next = queue.current.then(async () => {
      setDesk(await request<Desk>(method, path, body));
      setError(null);
    });
    queue.current = next.catch(async (problem: Error) => {
      setError(problem.message);
      if (method !== "GET") await request<Desk>("GET", "/desk").then(setDesk, () => {});
    });
    return queue.current;
  }, []);

  useEffect(() => void act("GET", "/desk"), [act]);

  const receive = async (messages: { channel: Channel; sender: string; body: string }[]) => {
    setBusy(messages.length > 1 ? "Reading the samples…" : "Reading the message…");
    try {
      for (const message of messages) {
        const { id, desk } = await request<{ id: number; desk: Desk }>("POST", "/messages", message);
        setDesk(desk);
        setOpenId(id);
      }
      setError(null);
      return true;
    } catch (problem) {
      setError((problem as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!desk) {
    return (
      <main className="blank">
        <p role="status">{error ?? "Opening the order desk…"}</p>
        {error && <button onClick={() => void act("GET", "/desk")}>Try again</button>}
      </main>
    );
  }

  const open = desk.inbox.find((item) => item.id === openId) ?? null;
  const starters = STARTERS.map(({ from, channel, text }) => {
    const customer = desk.customers.find((c) => c.id === from);
    return { channel, body: text, sender: customer ? (channel === "email" ? customer.email : customer.phone) : String(from) };
  });
  const waiting = desk.inbox.filter((item) => item.status === "waiting" || item.status === "unread").length;

  return (
    <div className={open ? "desk has-open" : "desk"}>
      <header>
        <h1>Order desk</h1>
        <p>
          Demo with invented businesses.{" "}
          {desk.reader === "ai" ? "Messages are read by AI." : "Messages are read by simple keyword rules, not AI."}
        </p>
        <div className="actions">
          {desk.inbox.length > 0 && (
            <button
              disabled={busy !== null}
              onClick={() => {
                if (window.confirm("Clear every message and order, and put the stock back?")) void act("POST", "/reset");
              }}
            >
              Start over
            </button>
          )}
          <button className="main" disabled={busy !== null} onClick={() => setWriting(true)}>
            New message
          </button>
        </div>
      </header>

      <div role="status" className="status">{busy}</div>
      {error && (
        <div role="alert" className="alert">
          {error}
          <button onClick={() => setError(null)}>Close</button>
        </div>
      )}

      <nav aria-label="Messages">
        <h2>{waiting === 0 ? "Nothing waiting" : `${waiting} waiting`}</h2>
        {desk.inbox.length === 0 && (
          <div className="empty">
            <p>No messages yet. Load a few samples, or write one yourself.</p>
            <button disabled={busy !== null} onClick={() => void receive(starters)}>
              Load {starters.length} sample messages
            </button>
          </div>
        )}
        <ul>
          {desk.inbox.map((item) => {
            const { tone, text } = summary(item);
            return (
              <li key={item.id}>
                <button aria-current={item.id === openId} onClick={() => setOpenId(item.id)}>
                  <strong>{senderName(item.sender, desk.customers)}</strong>
                  <span className="peek">{item.body}</span>
                  <span className={`tone ${tone}`}>{text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {open ? (
        <main key={open.id}>
          <button className="back" onClick={() => setOpenId(null)}>
            All messages
          </button>
          <section className="message" aria-label="Message">
            <h2>{senderName(open.sender, desk.customers)}</h2>
            <p className="meta">
              {open.channel === "whatsapp" ? "WhatsApp" : "Email"} from {open.sender}, {time(open.receivedAt)}
            </p>
            <Message body={open.body} mark={mark} />
            <details>
              <summary>History</summary>
              <ol>
                {open.history.map((entry, i) => (
                  <li key={i}>
                    {entry.action}, {time(entry.at)}
                  </li>
                ))}
              </ol>
            </details>
          </section>
          <OrderSlip item={open} desk={desk} act={act} onPoint={setMark} />
        </main>
      ) : (
        <main className="blank">
          <p>{desk.inbox.length ? "Choose a message to check its order." : "Orders appear here once a message arrives."}</p>
        </main>
      )}

      {writing && (
        <NewMessage
          customers={desk.customers}
          busy={busy !== null}
          onClose={() => setWriting(false)}
          onSend={async (message) => {
            if (await receive([message])) setWriting(false);
          }}
          error={error}
        />
      )}
    </div>
  );
};
