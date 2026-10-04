#!/usr/bin/env node
import { createServer } from "node:http";
import process from "node:process";
import { Buffer } from "node:buffer";

const port = Number(process.argv.find((arg) => arg.startsWith("--port="))?.slice(7));
if (!port) throw new Error("Le moteur doit recevoir un port explicite non nul.");
const server = createServer((request, response) => {
  const authorization = `Basic ${Buffer.from(`${process.env.OPENCODE_SERVER_USERNAME}:${process.env.OPENCODE_SERVER_PASSWORD}`).toString("base64")}`;
  if (request.headers.authorization !== authorization) { response.writeHead(401).end(); return; }
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ pid: process.pid, port }));
});
server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`opencode server listening on http://127.0.0.1:${port}\n`);
});
