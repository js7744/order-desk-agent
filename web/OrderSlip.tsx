import { useEffect, useState } from "react";
import type { Desk, Draft, DraftLine, InboxItem, Issue } from "../src/shared/types";

interface Props {
  item: InboxItem;
  desk: Desk;
  act: (method: string, path: string, body?: unknown) => Promise<unknown>;
  onPoint: (words: string | null) => void;
}

const rupees = (amount: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(amount);

const NEW_LINE: DraftLine = { source: "", sku: null, metres: null, asked: null, quotedPrice: null };

const Issues = ({ issues, id }: { issues: Issue[]; id?: string }) =>
  issues.length === 0 ? null : (
    <ul className="issues" id={id}>
      {issues.map((issue) => (
        <li key={issue.message} className={issue.level}>
          <strong>{issue.level === "stop" ? "Fix" : "Check"}</strong> {issue.message}
        </li>
      ))}
    </ul>
  );

export const OrderSlip = ({ item, desk, act, onPoint }: Props) => {
  const [draft, setDraft] = useState(item.draft);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(item.draft), [item.draft]);
  useEffect(() => () => onPoint(null), [onPoint]);

  const path = `/messages/${item.id}`;
  const run = async (method: string, action: string, body?: unknown) => {
    setBusy(true);
    await act(method, `${path}/${action}`, body);
    setBusy(false);
  };

  if (!draft) {
    return (
      <section className="slip" aria-label="Order">
        <p>This message hasn't been read yet.</p>
        <button className="main" disabled={busy} onClick={() => void run("POST", "read")}>
          Read it now
        </button>
      </section>
    );
  }

  const isOpen = item.status === "waiting" || item.status === "unread";
  const save = (next: Draft) => {
    setDraft(next);
    if (JSON.stringify(next) !== JSON.stringify(item.draft)) void act("PUT", `${path}/draft`, next);
  };
  const saveLine = (at: number, change: Partial<DraftLine>) =>
    save({ ...draft, lines: draft.lines.map((line, i) => (i === at ? { ...line, ...change } : line)) });

  const total = draft.lines.reduce((sum, line) => sum + (desk.products.find((p) => p.sku === line.sku)?.price ?? 0) * (line.metres ?? 0), 0);
  const isBlocked = item.issues.some((issue) => issue.level === "stop") || item.status === "unread";

  return (
    <section className={`slip ${item.status}`} aria-label="Order">
      <div className="top">
        <h2>{item.orderNo ?? "Draft order"}</h2>
        {!isOpen && <p className="stamp">{item.status === "approved" ? "Approved" : "Dismissed"}</p>}
      </div>

      {item.error && (
        <div className="issues">
          <p className="stop">{item.error}</p>
          <button disabled={busy} onClick={() => void run("POST", "read")}>
            Read again
          </button>
        </div>
      )}
      <Issues issues={item.issues.filter((issue) => issue.line === undefined)} />

      <fieldset disabled={!isOpen}>
        <legend className="hidden">Order details</legend>
        <div className="who">
          <label>
            Customer
            <select
              value={draft.customerId ?? ""}
              onChange={(e) => save({ ...draft, customerId: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">Choose a customer</option>
              {desk.customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}, {c.city}
                </option>
              ))}
            </select>
          </label>
          <label>
            Deliver by
            <input
              type="date"
              value={draft.deliveryDate ?? ""}
              onChange={(e) => setDraft({ ...draft, deliveryDate: e.target.value || null })}
              onBlur={() => save(draft)}
            />
          </label>
        </div>

        <ol className="lines">
          {draft.lines.map((line, i) => {
            const product = desk.products.find((p) => p.sku === line.sku);
            const issues = item.issues.filter((issue) => issue.line === i);
            return (
              <li
                key={i}
                onPointerEnter={() => onPoint(line.source)}
                onPointerLeave={() => onPoint(null)}
                onFocus={() => onPoint(line.source)}
                onBlur={() => onPoint(null)}
              >
                <label className="fabric">
                  Fabric
                  <select value={line.sku ?? ""} onChange={(e) => saveLine(i, { sku: e.target.value || null })}>
                    <option value="">Choose a fabric</option>
                    {desk.products.map((p) => (
                      <option key={p.sku} value={p.sku}>
                        {p.name}
                        {isOpen && ` (${p.stock} m)`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="metres">
                  Metres
                  <input
                    type="number"
                    min="0.1"
                    step="0.1"
                    inputMode="decimal"
                    value={line.metres ?? ""}
                    onChange={(e) => {
                      const metres = Number(e.target.value) > 0 ? Number(e.target.value) : null;
                      setDraft({ ...draft, lines: draft.lines.map((l, at) => (at === i ? { ...l, metres, asked: null } : l)) });
                    }}
                    onBlur={() => save(draft)}
                  />
                </label>
                <output className="amount">{product && line.metres ? rupees(product.price * line.metres) : "–"}</output>
                {isOpen && (
                  <button
                    type="button"
                    className="remove"
                    aria-label={`Remove line ${i + 1}`}
                    onClick={() => save({ ...draft, lines: draft.lines.filter((_, at) => at !== i) })}
                  >
                    Remove
                  </button>
                )}
                <Issues issues={issues} />
              </li>
            );
          })}
        </ol>
        {isOpen && (
          <button type="button" onClick={() => save({ ...draft, lines: [...draft.lines, NEW_LINE] })}>
            Add a line
          </button>
        )}
        {(draft.deliverTo || draft.notes) && (
          <p className="notes">
            {draft.deliverTo && <>Deliver to {draft.deliverTo}. </>}
            {draft.notes}
          </p>
        )}
      </fieldset>

      <p className="total">
        Total at list price <strong>{rupees(total)}</strong>
      </p>

      {isOpen && (
        <div className="actions">
          <button disabled={busy} onClick={() => void run("POST", "dismiss")}>
            Dismiss message
          </button>
          <button className="main" disabled={busy || isBlocked} onClick={() => void run("POST", "approve", draft)}>
            Approve order
          </button>
        </div>
      )}
    </section>
  );
};
