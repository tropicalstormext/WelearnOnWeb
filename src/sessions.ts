import { randomUUID } from "node:crypto";
import { createClient } from "./lib/factory";
import type { WelearnClient } from "./lib/welearn";

export type Session = {
  id: string;
  client: WelearnClient;
  createdAt: number;
  lastSeen: number;
};

const IDLE_TTL = 3 * 60 * 60 * 1000;

class SessionStore {
  private sessions = new Map<string, Session>();

  create(): Session {
    const session: Session = {
      id: randomUUID(),
      client: createClient(),
      createdAt: Date.now(),
      lastSeen: Date.now(),
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string | null | undefined): Session | undefined {
    if (!id) return undefined;
    const session = this.sessions.get(id);
    if (!session) return undefined;
    if (Date.now() - session.lastSeen > IDLE_TTL) {
      this.sessions.delete(id);
      return undefined;
    }
    session.lastSeen = Date.now();
    return session;
  }

  destroy(id: string): void {
    this.sessions.delete(id);
  }

  sweep(now = Date.now()): void {
    for (const [id, session] of this.sessions) {
      if (now - session.lastSeen > IDLE_TTL) this.sessions.delete(id);
    }
  }
}

export const sessions = new SessionStore();

setInterval(() => sessions.sweep(), 10 * 60 * 1000).unref?.();
