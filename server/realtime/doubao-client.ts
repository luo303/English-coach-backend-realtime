import WebSocket from "ws";
import {
  decodeFrame,
  DoubaoEvent,
  encodeFinishConnection,
  encodeFinishSession,
  encodeStartConnection,
  encodeStartSession,
  encodeTaskRequest
} from "./doubao-protocol.js";
import type {
  Accent,
  Difficulty,
  DoubaoRealtimeClient,
  NormalizedModelEvent
} from "./types.js";

type EventHandler = (event: NormalizedModelEvent) => void;
type ErrorHandler = (error: Error) => void;

export function createDoubaoRealtimeClient(): DoubaoRealtimeClient {
  return new WebSocketDoubaoRealtimeClient();
}

class WebSocketDoubaoRealtimeClient implements DoubaoRealtimeClient {
  private socket?: WebSocket;
  private sessionId = crypto.randomUUID();
  private connected = false;
  private sessionStarted = false;
  private assistantTurnIndex = 0;
  private assistantTurnId?: string;
  private assistantText = "";
  private resolveSessionStarted?: () => void;
  private rejectSessionStarted?: (error: Error) => void;
  private eventHandlers = new Set<EventHandler>();
  private errorHandlers = new Set<ErrorHandler>();
  private closeHandlers = new Set<() => void>();

  async connect(options: {
    scenarioPrompt: string;
    difficulty: Difficulty;
    accent: Accent;
  }) {
    const appId = process.env.VOLC_APP_ID;
    const accessKey = process.env.VOLC_ACCESS_KEY;
    const appKey = process.env.VOLC_APP_KEY;
    const resourceId = process.env.VOLC_RESOURCE_ID ?? "volc.speech.dialog";
    const url =
      process.env.VOLC_REALTIME_BASE_URL ??
      "wss://openspeech.bytedance.com/api/v3/realtime/dialogue";

    if (!appId || !accessKey || !appKey) {
      throw new Error("Missing VOLC_APP_ID, VOLC_ACCESS_KEY, or VOLC_APP_KEY.");
    }

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(url, {
        headers: {
          "X-Api-App-ID": appId,
          "X-Api-Access-Key": accessKey,
          "X-Api-Resource-Id": resourceId,
          "X-Api-Connect-Id": crypto.randomUUID(),
          "X-Api-App-Key": appKey
        }
      });

      const timeout = setTimeout(() => {
        socket.close();
        reject(new Error("Doubao realtime connection timed out."));
      }, 10_000);

      socket.on("open", () => {
        this.socket = socket;
        this.sendBinary(encodeStartConnection());
        this.sendBinary(encodeStartSession(this.sessionId, buildStartSessionPayload(options)));
      });

      socket.on("message", (data) => {
        this.handleProviderMessage(data);
      });

      socket.on("error", (error) => {
        clearTimeout(timeout);
        const normalizedError = error instanceof Error ? error : new Error(String(error));
        this.emitError(normalizedError);
        reject(normalizedError);
      });

      socket.on("close", () => {
        clearTimeout(timeout);
        for (const handler of this.closeHandlers) handler();
      });

      this.resolveSessionStarted = () => {
        clearTimeout(timeout);
        resolve();
      };
      this.rejectSessionStarted = (error) => {
        clearTimeout(timeout);
        reject(error);
      };
    });
  }

  sendAudioFrame(frame: {
    audioBase64: string;
    format: "pcm16";
    sampleRate: 16000;
  }) {
    if (!this.sessionStarted) return;
    this.sendBinary(encodeTaskRequest(this.sessionId, Buffer.from(frame.audioBase64, "base64")));
  }

  interrupt() {
    if (this.sessionStarted) {
      this.sendBinary(encodeFinishSession(this.sessionId));
      this.sessionStarted = false;
    }
  }

  close() {
    if (this.sessionStarted) {
      this.sendBinary(encodeFinishSession(this.sessionId));
    }
    if (this.connected) {
      this.sendBinary(encodeFinishConnection());
    }
    this.socket?.close();
    this.socket = undefined;
  }

  onEvent(callback: EventHandler) {
    this.eventHandlers.add(callback);
  }

  onError(callback: ErrorHandler) {
    this.errorHandlers.add(callback);
  }

  onClose(callback: () => void) {
    this.closeHandlers.add(callback);
  }

  private sendBinary(payload: Buffer) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(payload);
    }
  }

  private handleProviderMessage(data: WebSocket.RawData) {
    try {
      if (typeof data === "string") {
        const message = safeJsonParse(data);
        throw new Error(getPayloadMessage(message) ?? data);
      }

      const frame = decodeFrame(Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]));
      debugFrame(frame);
      logFrameSummary(frame);

      if (
        frame.errorCode ||
        frame.event === DoubaoEvent.ConnectionFailed ||
        frame.event === DoubaoEvent.SessionFailed
      ) {
        const error = new Error(
          getPayloadMessage(frame.payloadJson) ?? `Doubao error ${frame.errorCode ?? frame.event}`
        );
        this.emitError(error);
        this.rejectSessionStarted?.(error);
        return;
      }

      if (frame.event === DoubaoEvent.ConnectionStarted) {
        this.connected = true;
        return;
      }

      if (frame.event === DoubaoEvent.SessionStarted) {
        this.sessionStarted = true;
        this.resolveSessionStarted?.();
        return;
      }

      const event = this.translateDoubaoFrame(frame);
      if (event) this.emitEvent(event);
    } catch (error) {
      this.emitError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private emitEvent(event: NormalizedModelEvent) {
    for (const handler of this.eventHandlers) handler(event);
  }

  private emitError(error: Error) {
    for (const handler of this.errorHandlers) handler(error);
  }

  private translateDoubaoFrame(frame: ReturnType<typeof decodeFrame>): NormalizedModelEvent | undefined {
    const turnId =
      getString(frame.payloadJson, "question_id") ??
      getString(frame.payloadJson, "reply_id") ??
      getString(frame.payloadJson, "round_id") ??
      frame.sessionId ??
      crypto.randomUUID();

    if (frame.event === DoubaoEvent.AsrResponse) {
      const result = getAsrResult(frame.payloadJson);
      if (!result?.text) return undefined;

      return {
        type: result.isInterim ? "transcript_partial" : "transcript_final",
        speaker: "user",
        text: result.text,
        turnId
      };
    }

    if (frame.event === DoubaoEvent.ChatResponse) {
      const delta = extractText(frame.payloadJson);
      if (!delta || delta.trim() === "?") return undefined;

      if (!this.assistantTurnId) {
        this.assistantTurnIndex += 1;
        this.assistantTurnId = `${this.sessionId}-assistant-${this.assistantTurnIndex}`;
        this.assistantText = "";
      }

      this.assistantText = mergeTextDelta(this.assistantText, delta);

      return {
        type: "transcript_partial",
        speaker: "assistant",
        text: this.assistantText,
        turnId: this.assistantTurnId
      };
    }

    if (frame.event === DoubaoEvent.ChatEnded) {
      if (!this.assistantTurnId || !this.assistantText) return undefined;

      const finalEvent: NormalizedModelEvent = {
        type: "transcript_final",
        speaker: "assistant",
        text: this.assistantText,
        turnId: this.assistantTurnId
      };
      this.assistantTurnId = undefined;
      this.assistantText = "";
      return finalEvent;
    }

    if (frame.event === DoubaoEvent.TtsResponse) {
      const audioPayload =
        frame.payload.byteLength % 2 === 0
          ? frame.payload
          : frame.payload.subarray(0, frame.payload.byteLength - 1);

      if (audioPayload.byteLength === 0) return undefined;

      return {
        type: "assistant_audio",
        audioBase64: audioPayload.toString("base64"),
        format: "pcm16",
        sampleRate: 24000,
        turnId
      };
    }

    return undefined;
  }
}

function buildStartSessionPayload(options: {
  scenarioPrompt: string;
  difficulty: Difficulty;
  accent: Accent;
}) {
  const speaker = process.env.VOLC_TTS_SPEAKER ?? "zh_male_yunzhou_jupiter_bigtts";

  return {
    asr: {
      extra: {
        end_smooth_window_ms: 1500
      }
    },
    tts: {
      speaker,
      audio_config: {
        channel: 1,
        format: "pcm_s16le",
        sample_rate: 24000
      }
    },
    dialog: {
      bot_name: process.env.VOLC_BOT_NAME ?? "Coach",
      system_role: options.scenarioPrompt,
      speaking_style: "Respond in clear spoken English. Keep replies concise and natural.",
      extra: {
        strict_audit: false,
        audit_response: "I cannot help with that request.",
        recv_timeout: Number(process.env.VOLC_RECV_TIMEOUT ?? 10),
        input_mod: "audio"
      }
    }
  };
}

function getPayloadMessage(payload: unknown) {
  return getString(payload, "message") ?? getString(payload, "error") ?? getString(payload, "msg");
}

function mergeTextDelta(current: string, next: string) {
  const trimmedNext = next.trim();
  if (!current) return trimmedNext;
  if (!trimmedNext) return current;
  if (trimmedNext.startsWith(current)) return trimmedNext;
  if (current.endsWith(trimmedNext)) return current;

  const needsSpace =
    /[A-Za-z0-9]$/.test(current) && /^[A-Za-z0-9]/.test(trimmedNext);

  return `${current}${needsSpace ? " " : ""}${trimmedNext}`;
}

function getString(payload: unknown, key: string) {
  if (typeof payload !== "object" || payload === null) return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function getAsrResult(payload: unknown) {
  if (typeof payload !== "object" || payload === null) return undefined;
  const directText = extractText(payload);

  if (directText) {
    return {
      text: directText,
      isInterim: Boolean((payload as Record<string, unknown>).is_interim)
    };
  }

  const results = (payload as Record<string, unknown>).results;
  if (!Array.isArray(results)) return undefined;
  const first = results.find(
    (item): item is Record<string, unknown> => typeof item === "object" && item !== null
  );
  const text = extractText(first);
  const isInterim = Boolean(first?.is_interim);
  return text ? { text, isInterim } : undefined;
}

function extractText(payload: unknown): string | undefined {
  if (typeof payload === "string") return payload;
  if (typeof payload !== "object" || payload === null) return undefined;

  const record = payload as Record<string, unknown>;
  const preferredKeys = [
    "content",
    "text",
    "result",
    "transcript",
    "utterance",
    "sentence",
    "answer",
    "message"
  ];

  for (const key of preferredKeys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
  }

  for (const key of ["payload", "data", "response", "result", "results", "choices"]) {
    const value = record[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        const text = extractText(item);
        if (text) return text;
      }
    } else {
      const text = extractText(value);
      if (text) return text;
    }
  }

  return undefined;
}

function safeJsonParse(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function debugFrame(frame: ReturnType<typeof decodeFrame>) {
  if (process.env.DOUBAO_DEBUG !== "true") return;

  const payloadPreview =
    frame.payloadJson === undefined
      ? frame.payload.subarray(0, 16).toString("hex")
      : JSON.stringify(frame.payloadJson).slice(0, 300);

  console.log("[doubao]", {
    event: frame.event,
    sessionId: frame.sessionId,
    errorCode: frame.errorCode,
    payloadBytes: frame.payload.byteLength,
    payloadPreview
  });
}

const loggedEventCounts = new Map<number, number>();

function logFrameSummary(frame: ReturnType<typeof decodeFrame>) {
  if (!frame.event) return;

  const count = loggedEventCounts.get(frame.event) ?? 0;
  if (count >= 5 && process.env.DOUBAO_DEBUG !== "true") return;
  loggedEventCounts.set(frame.event, count + 1);

  console.log("[doubao:event]", {
    event: frame.event,
    name: getEventName(frame.event),
    payloadBytes: frame.payload.byteLength,
    hasJson: frame.payloadJson !== undefined,
    preview:
      frame.payloadJson !== undefined
        ? JSON.stringify(frame.payloadJson).slice(0, 180)
        : frame.payload.subarray(0, 12).toString("hex")
  });
}

function getEventName(event: number) {
  const entry = Object.entries(DoubaoEvent).find(([, value]) => value === event);
  return entry?.[0] ?? "Unknown";
}
