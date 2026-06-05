import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { loadEnvFile } from "node:process";
import express from "express";
import { WebSocketServer } from "ws";
import { endSession, handleClientEvent, sendError } from "./realtime/browser-session.js";
import { createSession } from "./realtime/session-registry.js";
import type { ClientRealtimeEvent } from "./realtime/types.js";

for (const envFile of [".env.local", ".env"]) {
  if (existsSync(envFile)) {
    loadEnvFile(envFile);
  }
}

const port = Number(process.env.REALTIME_SERVER_PORT ?? 3001);
const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });

app.get("/health", (_request, response) => {
  response.json({ ok: true });
});

app.use((_request, response) => {
  response.status(404).json({ error: "Not found." });
});

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url ?? "", `http://${request.headers.host}`);

  if (url.pathname !== "/ws/practice") {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit("connection", ws, request);
  });
});

wss.on("connection", (socket) => {
  const session = createSession(socket);

  socket.on("message", (data) => {
    let event: ClientRealtimeEvent;

    try {
      event = JSON.parse(String(data)) as ClientRealtimeEvent;
    } catch {
      sendError(socket, "INVALID_JSON", "Message is not valid JSON.", true);
      return;
    }

    void handleClientEvent(session, event).catch((error) => {
      sendError(
        socket,
        "SERVER_ERROR",
        error instanceof Error ? error.message : "Unexpected server error.",
        true
      );
    });
  });

  socket.on("close", () => {
    endSession(session);
  });

  socket.on("error", () => {
    endSession(session);
  });
});

server.listen(port, () => {
  console.log(`Realtime server listening on ws://localhost:${port}/ws/practice`);
});
