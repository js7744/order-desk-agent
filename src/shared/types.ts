import { z } from "zod";

export const UNITS = ["metre", "roll", "yard", "other"] as const;

/** What a reader (the AI, or the offline rules) pulls out of a message. Nothing here is trusted yet. */
export const Extraction = z.object({
  is_order: z.boolean().describe("True only if the sender is asking to buy specific goods now."),
  customer_name: z.string().nullable().describe("Business name given in the message, else null."),
  items: z.array(
    z.object({
      source: z.string().describe("The exact words from the message for this item, copied unchanged."),
      sku: z.string().nullable().describe("SKU from the catalogue, or null if none fits or more than one could."),
      quantity: z.number().nullable().describe("Number asked for, or null if not stated or vague."),
      unit: z.enum(UNITS).nullable().describe("Unit as written, or null if none is given."),
      quoted_price: z.number().nullable().describe("Price per metre the sender mentions, else null."),
    }),
  ),
  delivery_date: z.string().nullable().describe("YYYY-MM-DD, or null if none is given."),
  deliver_to: z.string().nullable().describe("Delivery place if stated, else null."),
  notes: z.string().nullable().describe("Any other instruction for the order desk, in short plain English."),
});
export type Extraction = z.infer<typeof Extraction>;

export const DraftLine = z.object({
  source: z.string().max(1000),
  sku: z.string().max(40).nullable(),
  metres: z.number().positive().max(1_000_000).nullable(),
  asked: z.string().max(100).nullable(),
  quotedPrice: z.number().nonnegative().nullable(),
});
export const Draft = z.object({
  customerId: z.number().int().nullable(),
  deliveryDate: z.iso.date().nullable(),
  deliverTo: z.string().max(200).nullable(),
  notes: z.string().max(1000).nullable(),
  lines: z.array(DraftLine).max(50),
});
export type DraftLine = z.infer<typeof DraftLine>;
export type Draft = z.infer<typeof Draft>;

export interface Product {
  sku: string;
  name: string;
  /** Rupees per metre. */
  price: number;
  /** Metres in stock. */
  stock: number;
  /** Metres on one roll. */
  roll: number;
}

export interface Customer {
  id: number;
  name: string;
  phone: string;
  email: string;
  city: string;
}

/** "stop" has to be fixed before approval. "check" is for a person to read. */
export interface Issue {
  level: "stop" | "check";
  message: string;
  line?: number;
}

export type Status = "waiting" | "unread" | "approved" | "dismissed";
export type Channel = "whatsapp" | "email";

export interface InboxItem {
  id: number;
  channel: Channel;
  sender: string;
  body: string;
  receivedAt: string;
  status: Status;
  reader: string | null;
  draft: Draft | null;
  isOrder: boolean;
  orderNo: string | null;
  error: string | null;
  issues: Issue[];
  history: { at: string; action: string }[];
}

export interface Desk {
  reader: "ai" | "rules";
  products: Product[];
  customers: Customer[];
  inbox: InboxItem[];
}
