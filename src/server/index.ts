import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import express, { type Express } from "express";
import { createApp } from "./app.js";
import { openDb } from "./db.js";
import { aiReader, aiSettings, rulesReader } from "./readers.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const ai = aiSettings(process.env);
const limit = Number(process.env.MAX_AI_READS_PER_DAY || 90);
if (!Number.isInteger(limit) || limit < 0) throw new Error("MAX_AI_READS_PER_DAY must be a whole number");

// There is no sign-in, so only this computer can reach it. Taking the port before opening the
// database keeps a second copy from touching the same files. Early requests wait until it is open.
const port = Number(process.env.PORT || 3100);
const ready = Promise.withResolvers<Express>();
const server = createServer((req, res) => void ready.promise.then((app) => app(req, res))).listen(port, "127.0.0.1");
await once(server, "listening");

const db = await openDb("data/pg");
const app = createApp(db, ai ? aiReader(ai, limit) : rulesReader);
if (existsSync("dist")) app.use(express.static("dist"));
ready.resolve(app);
console.log(`Order desk on http://127.0.0.1:${port}, reading with ${ai ? `${ai.model} at ${new URL(ai.url).host}` : "keyword rules"}`);

const close = () => server.close(() => void db.close().then(() => process.exit(0)));
process.on("SIGINT", close);
process.on("SIGTERM", close);
