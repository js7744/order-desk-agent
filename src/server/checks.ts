import type { Customer, Draft, Extraction, Issue, Product } from "../shared/types.js";

const METRES_PER_YARD = 0.9144;
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Today in India, as YYYY-MM-DD. */
export const indiaDate = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(at);

const isRealDate = (text: string) => {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
};

/**
 * The sender's number or address decides who the customer is. A name in the message only counts
 * when the sender is unknown, and a name that contradicts the sender leaves it for a person.
 */
export const findCustomer = (sender: string, name: string | null, customers: Customer[]) => {
  const bySender = customers.find((c) => c.phone === sender || c.email === sender.toLowerCase());
  const wanted = name ? plain(name) : "";
  const byName = wanted
    ? customers.filter((c) => plain(c.name) === wanted || (wanted.length >= 5 && plain(c.name).includes(wanted)))
    : [];
  const named = byName.length === 1 ? byName[0] : undefined;
  if (bySender && named && bySender.id !== named.id) return null;
  return bySender?.id ?? named?.id ?? null;
};

/** Turns what the reader found into an order draft. Unknown SKUs, units and dates become blanks. */
export const toDraft = (found: Extraction, sender: string, customers: Customer[], products: Product[]): Draft => ({
  customerId: findCustomer(sender, found.customer_name, customers),
  deliveryDate: found.delivery_date && isRealDate(found.delivery_date) ? found.delivery_date : null,
  deliverTo: found.deliver_to?.slice(0, 200) ?? null,
  notes: found.notes?.slice(0, 1000) ?? null,
  lines: (found.is_order ? found.items : []).slice(0, 50).map((item) => {
    const product = products.find((p) => p.sku === item.sku);
    const { quantity, unit } = item;
    let metres: number | null = null;
    if (quantity !== null && quantity > 0 && quantity <= 1_000_000) {
      if (unit === "metre" || unit === null) metres = quantity;
      if (unit === "yard") metres = Math.round(quantity * METRES_PER_YARD * 10) / 10;
      if (unit === "roll" && product) metres = quantity * product.roll;
    }
    return {
      source: item.source.slice(0, 1000),
      sku: product?.sku ?? null,
      metres,
      asked: quantity === null ? null : `${quantity} ${unit ?? "(no unit)"}`,
      quotedPrice: item.quoted_price !== null && item.quoted_price >= 0 ? item.quoted_price : null,
    };
  }),
});

interface Context {
  customers: Customer[];
  products: Product[];
  today: string;
  /** Other open or approved drafts from the last two days. */
  recent: { id: number; draft: Draft }[];
}

const signature = (draft: Draft) =>
  draft.lines
    .map((line) => `${line.sku}:${line.metres}`)
    .sort()
    .join("|");

/** Every rule that decides whether an order can go through. No AI is involved here. */
export const checkDraft = (draft: Draft, { customers, products, today, recent }: Context): Issue[] => {
  const issues: Issue[] = [];
  const stop = (message: string, line?: number) => issues.push({ level: "stop", message, line });
  const check = (message: string, line?: number) => issues.push({ level: "check", message, line });

  if (draft.lines.length === 0) {
    stop("No items found. Add a line, or dismiss this message if it isn't an order.");
    return issues;
  }
  if (!customers.some((c) => c.id === draft.customerId)) {
    stop("Choose the customer. The sender isn't on file, or the message names someone else.");
  }

  const wanted = new Map<string, number>();
  draft.lines.forEach((line, i) => {
    const product = products.find((p) => p.sku === line.sku);
    if (!product) stop("Choose the fabric. The message doesn't clearly match one in the catalogue.", i);
    if (line.metres === null) stop("Enter the metres. The message doesn't give a clear quantity.", i);
    if (line.metres !== null && line.asked?.endsWith("(no unit)")) check("No unit was given, so metres are assumed.", i);
    if (!product) return;
    if (line.metres !== null) wanted.set(product.sku, (wanted.get(product.sku) ?? 0) + line.metres);
    if (line.quotedPrice !== null && line.quotedPrice !== product.price) {
      check(`The customer wrote ₹${line.quotedPrice}. The list price is ₹${product.price}, and that is what will be used.`, i);
    }
  });
  for (const [sku, metres] of wanted) {
    const product = products.find((p) => p.sku === sku)!;
    if (metres > product.stock) {
      stop(`Only ${product.stock} m of ${product.name} in stock, and ${metres} m is asked for.`, draft.lines.findIndex((l) => l.sku === sku));
    }
  }

  if (draft.deliveryDate === null) check("No delivery date. Ask the customer, or leave it open.");
  else if (draft.deliveryDate < today) stop("The delivery date has already passed.");

  const twin = recent.find((other) => other.draft.customerId === draft.customerId && signature(other.draft) === signature(draft));
  if (twin && draft.customerId !== null) check(`This looks the same as message ${twin.id} from the same customer.`);
  return issues;
};
