import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Customer, Product } from "../shared/types.js";

export const PRODUCTS: Product[] = [
  { sku: "COT-POP-WHT", name: "Cotton poplin, white", price: 110, stock: 2400, roll: 50 },
  { sku: "COT-POP-NVY", name: "Cotton poplin, navy", price: 118, stock: 900, roll: 50 },
  { sku: "COT-CAM-BLU", name: "Cotton cambric, sky blue", price: 125, stock: 600, roll: 50 },
  { sku: "COT-VOI-PNK", name: "Cotton voile, pink", price: 98, stock: 450, roll: 50 },
  { sku: "COT-CNV-NAT", name: "Cotton canvas, natural", price: 150, stock: 700, roll: 40 },
  { sku: "RAY-PLN-BLK", name: "Rayon, plain black", price: 86, stock: 1800, roll: 60 },
  { sku: "RAY-PRT-FLR", name: "Rayon, floral print", price: 104, stock: 320, roll: 60 },
  { sku: "POL-CRP-RED", name: "Polyester crepe, red", price: 72, stock: 1500, roll: 60 },
  { sku: "POL-SAT-GLD", name: "Polyester satin, gold", price: 135, stock: 260, roll: 40 },
  { sku: "LIN-BLD-BGE", name: "Linen blend, beige", price: 240, stock: 380, roll: 30 },
  { sku: "DEN-10Z-IND", name: "Denim 10 oz, indigo", price: 210, stock: 1100, roll: 40 },
  { sku: "SIL-ART-MRN", name: "Art silk, maroon", price: 165, stock: 500, roll: 40 },
];

/** Invented businesses. The phone numbers can't be dialled and the addresses use a reserved domain. */
export const CUSTOMERS: Customer[] = [
  { id: 1, name: "Meera Boutique", phone: "+91 00000 10001", email: "orders@meeraboutique.example", city: "Vadodara" },
  { id: 2, name: "Kiran Garments", phone: "+91 00000 10002", email: "purchase@kirangarments.example", city: "Surat" },
  { id: 3, name: "Sunrise Uniforms", phone: "+91 00000 10003", email: "stores@sunriseuniforms.example", city: "Rajkot" },
  { id: 4, name: "Lotus Home Furnishing", phone: "+91 00000 10004", email: "buying@lotushome.example", city: "Mumbai" },
  { id: 5, name: "Blue Thread Studio", phone: "+91 00000 10005", email: "hello@bluethread.example", city: "Pune" },
  { id: 6, name: "Patel Traders", phone: "+91 00000 10006", email: "patel@pateltraders.example", city: "Anand" },
];

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS products (
    sku text PRIMARY KEY, name text NOT NULL, price integer NOT NULL CHECK (price > 0),
    stock double precision NOT NULL CHECK (stock >= 0), roll integer NOT NULL CHECK (roll > 0)
  );
  CREATE TABLE IF NOT EXISTS customers (
    id integer PRIMARY KEY, name text NOT NULL, phone text NOT NULL UNIQUE, email text NOT NULL UNIQUE, city text NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel text NOT NULL CHECK (channel IN ('whatsapp', 'email')),
    sender text NOT NULL, body text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'waiting', 'approved', 'dismissed')),
    reader text, extraction jsonb, draft jsonb, error text
  );
  CREATE TABLE IF NOT EXISTS orders (
    id integer GENERATED ALWAYS AS IDENTITY (START WITH 1001) PRIMARY KEY,
    message_id integer NOT NULL UNIQUE REFERENCES messages (id),
    customer_id integer NOT NULL REFERENCES customers (id),
    delivery_date date, deliver_to text, notes text, approved_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS order_lines (
    order_id integer NOT NULL REFERENCES orders (id), line integer NOT NULL,
    sku text NOT NULL REFERENCES products (sku), metres double precision NOT NULL CHECK (metres > 0),
    price integer NOT NULL, PRIMARY KEY (order_id, line)
  );
  CREATE TABLE IF NOT EXISTS history (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    message_id integer NOT NULL REFERENCES messages (id), at timestamptz NOT NULL DEFAULT now(), action text NOT NULL
  );
  CREATE INDEX IF NOT EXISTS history_message ON history (message_id, id);
`;

/** Real PostgreSQL inside the Node process, so there is no database to install. No folder means in memory. */
export const openDb = async (folder?: string) => {
  if (folder) mkdirSync(folder, { recursive: true });
  const db = await PGlite.create(folder);
  await db.exec(SCHEMA);
  const { rows } = await db.query("SELECT 1 FROM products LIMIT 1");
  if (rows.length === 0) await resetDb(db);
  return db;
};

export const resetDb = (db: PGlite) =>
  db.transaction(async (tx) => {
    await tx.exec("TRUNCATE history, order_lines, orders, messages, products, customers RESTART IDENTITY");
    for (const p of PRODUCTS) {
      await tx.query("INSERT INTO products VALUES ($1, $2, $3, $4, $5)", [p.sku, p.name, p.price, p.stock, p.roll]);
    }
    for (const c of CUSTOMERS) {
      await tx.query("INSERT INTO customers VALUES ($1, $2, $3, $4, $5)", [c.id, c.name, c.phone, c.email, c.city]);
    }
  });
