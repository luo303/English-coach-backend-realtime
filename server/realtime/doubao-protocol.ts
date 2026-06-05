import { gzipSync, gunzipSync } from "node:zlib";

export const DoubaoEvent = {
  StartConnection: 1,
  FinishConnection: 2,
  StartSession: 100,
  FinishSession: 102,
  TaskRequest: 200,
  ConnectionStarted: 50,
  ConnectionFailed: 51,
  SessionStarted: 150,
  SessionFailed: 153,
  SessionCanceled: 154,
  TtsSentenceStart: 350,
  TtsSentenceEnd: 351,
  TtsResponse: 352,
  TtsEnded: 359,
  AsrInfo: 450,
  AsrResponse: 451,
  AsrEnded: 459,
  ChatResponse: 550,
  ChatEnded: 559,
  SessionFinished: 600
} as const;

const MessageType = {
  FullClientRequest: 0x01,
  AudioOnlyRequest: 0x02,
  Error: 0x0f
} as const;

const Flag = {
  Event: 0x04,
  SessionId: 0x08
} as const;

const Serialization = {
  Raw: 0x00,
  Json: 0x01
} as const;

const Compression = {
  None: 0x00,
  Gzip: 0x01
} as const;

export type ParsedDoubaoFrame = {
  messageType: number;
  event?: number;
  sessionId?: string;
  connectionId?: string;
  errorCode?: number;
  payload: Buffer;
  payloadJson?: unknown;
};

export function encodeStartConnection() {
  return encodeFrame({
    messageType: MessageType.FullClientRequest,
    serialization: Serialization.Json,
    compression: Compression.Gzip,
    event: DoubaoEvent.StartConnection,
    payload: gzipSync(Buffer.from("{}", "utf8"))
  });
}

export function encodeStartSession(sessionId: string, payload: unknown) {
  return encodeFrame({
    messageType: MessageType.FullClientRequest,
    serialization: Serialization.Json,
    compression: Compression.Gzip,
    event: DoubaoEvent.StartSession,
    sessionId,
    payload: gzipSync(Buffer.from(JSON.stringify(payload), "utf8"))
  });
}

export function encodeTaskRequest(sessionId: string, audio: Buffer) {
  return encodeFrame({
    messageType: MessageType.AudioOnlyRequest,
    serialization: Serialization.Raw,
    compression: Compression.Gzip,
    event: DoubaoEvent.TaskRequest,
    sessionId,
    payload: gzipSync(audio)
  });
}

export function encodeFinishSession(sessionId: string) {
  return encodeFrame({
    messageType: MessageType.FullClientRequest,
    serialization: Serialization.Json,
    compression: Compression.Gzip,
    event: DoubaoEvent.FinishSession,
    sessionId,
    payload: gzipSync(Buffer.from("{}", "utf8"))
  });
}

export function encodeFinishConnection() {
  return encodeFrame({
    messageType: MessageType.FullClientRequest,
    serialization: Serialization.Json,
    compression: Compression.Gzip,
    event: DoubaoEvent.FinishConnection,
    payload: gzipSync(Buffer.from("{}", "utf8"))
  });
}

export function decodeFrame(data: Buffer): ParsedDoubaoFrame {
  if (data.length < 8) {
    throw new Error("Doubao frame is too short.");
  }

  const messageType = data[1] >> 4;
  const flag = data[1] & 0x0f;
  const serialization = data[2] >> 4;
  const compression = data[2] & 0x0f;
  let offset = 4;
  let event: number | undefined;
  let sessionId: string | undefined;
  let connectionId: string | undefined;
  let errorCode: number | undefined;

  if (messageType === MessageType.Error) {
    errorCode = data.readInt32BE(offset);
    offset += 4;
  } else if (hasFlag(flag, Flag.Event)) {
    event = data.readInt32BE(offset);
    offset += 4;
  }

  if (messageType !== MessageType.Error && (hasFlag(flag, Flag.SessionId) || looksLikeSizedId(data, offset))) {
    const idInfo = readSizedString(data, offset);
    if (idInfo) {
      offset = idInfo.nextOffset;
      if (event === DoubaoEvent.ConnectionStarted || event === DoubaoEvent.ConnectionFailed) {
        connectionId = idInfo.value;
      } else {
        sessionId = idInfo.value;
      }
    }
  }

  if (offset + 4 > data.length) {
    return { messageType, event, sessionId, connectionId, errorCode, payload: Buffer.alloc(0) };
  }

  const payloadSize = data.readUInt32BE(offset);
  offset += 4;
  const rawPayload = data.subarray(offset, offset + payloadSize);
  const payload = compression === Compression.Gzip ? gunzipSync(rawPayload) : rawPayload;
  const payloadJson =
    serialization === Serialization.Json && payload.length > 0
      ? safeJsonParse(payload.toString("utf8"))
      : undefined;

  return { messageType, event, sessionId, connectionId, errorCode, payload, payloadJson };
}

function encodeFrame(options: {
  messageType: number;
  serialization: number;
  compression: number;
  event: number;
  payload: Buffer;
  sessionId?: string;
}) {
  const header = Buffer.from([
    0x11,
    (options.messageType << 4) | Flag.Event,
    (options.serialization << 4) | options.compression,
    0x00
  ]);
  const event = Buffer.alloc(4);
  event.writeInt32BE(options.event, 0);
  const payloadSize = Buffer.alloc(4);
  payloadSize.writeUInt32BE(options.payload.byteLength, 0);

  if (!options.sessionId) {
    return Buffer.concat([header, event, payloadSize, options.payload]);
  }

  const sessionId = Buffer.from(options.sessionId, "utf8");
  const sessionIdSize = Buffer.alloc(4);
  sessionIdSize.writeUInt32BE(sessionId.byteLength, 0);

  return Buffer.concat([header, event, sessionIdSize, sessionId, payloadSize, options.payload]);
}

function readSizedString(data: Buffer, offset: number) {
  if (offset + 4 > data.length) return undefined;
  const size = data.readUInt32BE(offset);
  const start = offset + 4;
  const end = start + size;

  if (size <= 0 || end > data.length) return undefined;

  return {
    value: data.subarray(start, end).toString("utf8"),
    nextOffset: end
  };
}

function hasFlag(flags: number, flag: number) {
  return (flags & flag) === flag;
}

function looksLikeSizedId(data: Buffer, offset: number) {
  if (offset + 8 > data.length) return false;

  const size = data.readUInt32BE(offset);
  const start = offset + 4;
  const end = start + size;
  if (size <= 0 || size > 128 || end + 4 > data.length) return false;

  const value = data.subarray(start, end).toString("utf8");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(value)) return false;

  const payloadSize = data.readUInt32BE(end);
  return end + 4 + payloadSize <= data.length;
}

function safeJsonParse(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
