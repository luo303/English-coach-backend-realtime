import type WebSocket from "ws";
import { createDoubaoRealtimeClient } from "./doubao-client.js";
import { buildScenarioPrompt } from "./scenario-prompts.js";
import { removeSession } from "./session-registry.js";
import type {
  BrowserPracticeSession,
  ClientRealtimeEvent,
  NormalizedModelEvent,
  ServerRealtimeEvent
} from "./types.js";

export async function handleClientEvent(
  session: BrowserPracticeSession,
  event: ClientRealtimeEvent
) {
  if (session.isEnded) return;

  if (event.type === "session.start") {
    console.log(
      `[session:${session.sessionId}] start scenario=${event.scenarioId} difficulty=${event.difficulty} accent=${event.accent}`
    );
    await startSession(session, event);
    return;
  }

  if (event.type === "audio.input") {
    session.audioFrameCount += 1;
    if (session.audioFrameCount <= 3 || session.audioFrameCount % 100 === 0) {
      console.log(
        `[session:${session.sessionId}] audio frame #${session.audioFrameCount} bytes=${Buffer.byteLength(event.audioBase64, "base64")}`
      );
    }

    if (event.format !== "pcm16" || event.sampleRate !== 16000) {
      sendError(session.browserSocket, "INVALID_AUDIO_FORMAT", "Only pcm16/16000Hz is supported.", true);
      return;
    }

    session.doubaoClient?.sendAudioFrame(event);
    return;
  }

  if (event.type === "user.interrupt") {
    console.log(`[session:${session.sessionId}] user interrupt`);
    session.doubaoClient?.interrupt();
    return;
  }

  if (event.type === "session.end") {
    console.log(`[session:${session.sessionId}] session end requested`);
    endSession(session);
    return;
  }

  sendError(session.browserSocket, "SERVER_ERROR", "Unsupported realtime event.", true);
}

export function endSession(session: BrowserPracticeSession) {
  if (session.isEnded) return;
  session.isEnded = true;
  console.log(`[session:${session.sessionId}] ending`);
  session.doubaoClient?.close();
  removeSession(session.sessionId);
}

async function startSession(
  session: BrowserPracticeSession,
  event: Extract<ClientRealtimeEvent, { type: "session.start" }>
) {
  session.scenarioId = event.scenarioId;
  session.difficulty = event.difficulty;
  session.accent = event.accent;

  const client = createDoubaoRealtimeClient();
  session.doubaoClient = client;

  client.onEvent((modelEvent) => {
    const appEvent = toAppEvent(modelEvent);
    if (appEvent) sendJson(session.browserSocket, appEvent);
  });

  client.onError((error) => {
    console.error(`[session:${session.sessionId}] doubao error`, error.message);
    sendError(session.browserSocket, "DOUBAO_CONNECT_FAILED", error.message, true);
  });

  client.onClose(() => {
    console.log(`[session:${session.sessionId}] doubao closed`);
    if (!session.isEnded) {
      sendError(session.browserSocket, "DOUBAO_CLOSED", "Doubao realtime connection closed.", true);
    }
  });

  try {
    await client.connect({
      scenarioPrompt: buildScenarioPrompt({
        scenarioId: event.scenarioId,
        difficulty: event.difficulty,
        accent: event.accent
      }),
      difficulty: event.difficulty,
      accent: event.accent
    });

    sendJson(session.browserSocket, {
      type: "session.ready",
      sessionId: session.sessionId
    });
    console.log(`[session:${session.sessionId}] ready`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to connect Doubao.";
    const code = /api_key|auth|authorization|401|403/i.test(message)
      ? "DOUBAO_AUTH_FAILED"
      : "DOUBAO_CONNECT_FAILED";
    sendError(session.browserSocket, code, message, false);
    console.error(`[session:${session.sessionId}] start failed ${code}: ${message}`);
  }
}

function toAppEvent(event: NormalizedModelEvent): ServerRealtimeEvent | undefined {
  if (event.type === "assistant_audio") {
    return {
      type: "audio.output",
      turnId: event.turnId,
      audioBase64: event.audioBase64,
      format: event.format,
      sampleRate: event.sampleRate
    };
  }

  if (event.type === "transcript_partial") {
    return {
      type: "transcript.partial",
      turnId: event.turnId,
      speaker: event.speaker,
      text: event.text
    };
  }

  if (event.type === "transcript_final") {
    return {
      type: "transcript.final",
      turnId: event.turnId,
      speaker: event.speaker,
      text: event.text
    };
  }

  return undefined;
}

export function sendError(
  socket: WebSocket,
  code: string,
  message: string,
  recoverable: boolean
) {
  sendJson(socket, {
    type: "error",
    code,
    message,
    recoverable
  });
}

export function sendJson(socket: WebSocket, event: ServerRealtimeEvent) {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(event));
  }
}
