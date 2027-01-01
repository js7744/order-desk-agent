import { existsSync } from "node:fs";
import { RECEIVED_AT, SAMPLES } from "../../samples/messages.js";
import type { Draft } from "../shared/types.js";
import { checkDraft, indiaDate, toDraft } from "./checks.js";
import { CUSTOMERS, PRODUCTS } from "./db.js";
import { aiReader, aiSettings, ReadError, rulesReader } from "./readers.js";

if (existsSync(".env")) process.loadEnvFile(".env");

// "--ai" sends every sample to your AI service, which may charge. Without it nothing leaves this computer.
const ai = process.argv.includes("--ai") ? aiSettings(process.env) : null;
if (process.argv.includes("--ai") && !ai) throw new Error("Set AI_API_KEY in .env first");
const reader = ai ? aiReader(ai, SAMPLES.length * 2) : rulesReader;

/** Free plans often allow only a few messages a minute, so go slowly and wait when told to. */
const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));
const read = async (text: string) => {
  for (let tries = 1; ; tries++) {
    if (ai) await wait(tries === 1 ? 12 : 60);
    try {
      return await reader.read(text, RECEIVED_AT, PRODUCTS);
    } catch (error) {
      if (!(error instanceof ReadError) || error.reason !== "busy" || tries === 4) throw error;
    }
  }
};

const sender = (from: number | string) => (typeof from === "string" ? from : CUSTOMERS.find((c) => c.id === from)!.phone);
const isStopped = (draft: Draft) =>
  checkDraft(draft, { customers: CUSTOMERS, products: PRODUCTS, today: indiaDate(RECEIVED_AT), recent: [] }).some((issue) => issue.level === "stop");

const label = (sku: string | null, metres: number | null) => `${sku ?? "?"} x ${metres ?? "?"}`;

const results = new Map<number, { order: boolean; customer: boolean; lines: boolean; date: boolean; missed: boolean; extra: boolean; detail: string }>();
let unread = 0;
for (const [i, sample] of SAMPLES.entries()) {
  const { want } = sample;
  try {
    const found = await read(sample.text);
    const draft = toDraft(found, sender(sample.from), CUSTOMERS, PRODUCTS);
    const wanted: Draft = {
      customerId: want.customer, deliveryDate: want.date, deliverTo: null, notes: null,
      lines: want.lines.map(([sku, metres]) => ({ source: "", sku, metres, asked: null, quotedPrice: null })),
    };
    const got = draft.lines.map((l) => label(l.sku, l.metres)).sort().join(", ");
    const right = want.lines.map((l) => label(...l)).sort().join(", ");
    results.set(i, {
      order: found.is_order === want.order,
      customer: draft.customerId === want.customer,
      lines: got === right,
      date: !want.order || draft.deliveryDate === want.date,
      missed: isStopped(wanted) && !isStopped(draft),
      extra: !isStopped(wanted) && isStopped(draft),
      detail: `got [${got}] ${draft.deliveryDate ?? "no date"}, want [${right}] ${want.date ?? "no date"}`,
    });
  } catch (error) {
    // A bad key or a used-up day would fail every sample, and that says nothing about accuracy.
    if (error instanceof ReadError && error.reason !== "other") throw error;
    unread += 1;
    results.set(i, { order: false, customer: false, lines: false, date: false, missed: false, extra: true, detail: String(error) });
  }
}

const all = [...results].sort(([a], [b]) => a - b);
const count = (test: (r: (typeof all)[number][1]) => boolean) => `${all.filter(([, r]) => test(r)).length} of ${all.length}`;
const perfect = (r: (typeof all)[number][1]) => r.order && r.customer && r.lines && r.date;

for (const [i, r] of all) if (!perfect(r)) console.log(`#${i + 1} ${JSON.stringify(SAMPLES[i]!.text.slice(0, 60))}\n   ${r.detail}`);
console.log(`\nReader: ${ai ? ai.model : "keyword rules"}, ${all.length} samples, ${unread} could not be read
  Order or not:            ${count((r) => r.order)}
  Customer:                ${count((r) => r.customer)}
  All fabrics and metres:  ${count((r) => r.lines)}
  Delivery date:           ${count((r) => r.date)}
  Everything right:        ${count(perfect)}
  Should have stopped for a person but didn't: ${count((r) => r.missed)}
  Stopped when it didn't need to:              ${count((r) => r.extra)}`);
