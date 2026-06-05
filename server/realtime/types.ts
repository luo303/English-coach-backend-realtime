import type { WebSocket } from "ws";

export type ScenarioId = "interview" | "restaurant" | "meeting";
export type Difficulty = "beginner" | "intermediate" | "advanced";
export type Accent = "us" | "uk";

export type ClientRealtimeEvent =
  | {
      type: "session.start";
      scenarioId: ScenarioId;
      difficulty: Difficulty;
      accent: Accent;
    }
  | {
      type: "audio.input";
      audioBase64: string;
      format: "pcm16";
      sampleRate: 16000;
      timestampMs: number;
    }
  | {
      type: "user.interrupt";
      timestampMs: number;
    }
  | {
      type: "session.end";
    };

export type ServerRealtimeEvent =
  | {
      type: "session.ready";
      sessionId: string;
    }
  | {
      type: "transcript.partial";
      turnId: string;
      speaker: "user" | "assistant";
      text: string;
    }
  | {
      type: "transcript.final";
      turnId: string;
      speaker: "user" | "assistant";
      text: string;
    }
  | {
      type: "audio.output";
      turnId: string;
      audioBase64: string;
      format: "pcm16";
      sampleRate: number;
    }
  | {
      type: "error";
      code: string;
      message: string;
      recoverable: boolean;
    };

export type BrowserPracticeSession = {
  sessionId: string;
  scenarioId?: ScenarioId;
  difficulty?: Difficulty;
  accent?: Accent;
  browserSocket: WebSocket;
  doubaoClient?: DoubaoRealtimeClient;
  startedAt: number;
  isEnded: boolean;
  audioFrameCount: number;
};

export type NormalizedModelEvent =
  | {
      type: "assistant_audio";
      audioBase64: string;
      format: "pcm16";
      sampleRate: number;
      turnId: string;
    }
  | {
      type: "transcript_partial";
      speaker: "user" | "assistant";
      text: string;
      turnId: string;
    }
  | {
      type: "transcript_final";
      speaker: "user" | "assistant";
      text: string;
      turnId: string;
    };

export type DoubaoRealtimeClient = {
  connect(options: {
    scenarioPrompt: string;
    difficulty: Difficulty;
    accent: Accent;
  }): Promise<void>;
  sendAudioFrame(frame: {
    audioBase64: string;
    format: "pcm16";
    sampleRate: 16000;
  }): void;
  interrupt(): void;
  close(): void;
  onEvent(callback: (event: NormalizedModelEvent) => void): void;
  onError(callback: (error: Error) => void): void;
  onClose(callback: () => void): void;
};
