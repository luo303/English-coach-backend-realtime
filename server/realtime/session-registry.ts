import type { BrowserPracticeSession } from "./types.js";

const sessions = new Map<string, BrowserPracticeSession>();

export function createSession(
  browserSocket: BrowserPracticeSession["browserSocket"]
): BrowserPracticeSession {
  const session: BrowserPracticeSession = {
    sessionId: crypto.randomUUID(),
    browserSocket,
    startedAt: Date.now(),
    isEnded: false,
    audioFrameCount: 0
  };

  sessions.set(session.sessionId, session);
  console.log(`[session:${session.sessionId}] app connected`);
  return session;
}

export function removeSession(sessionId: string) {
  sessions.delete(sessionId);
  console.log(`[session:${sessionId}] removed. active=${sessions.size}`);
}

export function activeSessionCount() {
  return sessions.size;
}
