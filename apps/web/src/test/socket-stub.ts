import { vi } from "vitest";
import type { AppSocket } from "../app/core/realtime/socket.service";

type Handler = (...args: unknown[]) => void;

export interface SocketStubOptions {
  /** Events whose acknowledgement callback (second argument) is automatically invoked with `true`. */
  autoAckEvents?: readonly string[];
}

/**
 * Shared Socket.IO client test double used across unit specs.
 * Supports multiple listeners per event, optional auto-acknowledging room joins, and
 * `handlers.size === 0` assertions after `off()`.
 */
export class SocketStub {
  connected = true;
  readonly handlers = new Map<string, Set<Handler>>();
  readonly io = {
    on: vi.fn(),
  };
  readonly connect = vi.fn(() => this);
  readonly disconnect = vi.fn();
  readonly emit: ReturnType<typeof vi.fn>;
  readonly on = vi.fn((event: string, handler: Handler) => {
    const set = this.handlers.get(event) ?? new Set<Handler>();
    set.add(handler);
    this.handlers.set(event, set);
    return this;
  });
  readonly off = vi.fn((event: string, handler?: Handler) => {
    if (!handler) {
      this.handlers.delete(event);
      return this;
    }
    const set = this.handlers.get(event);
    if (!set) return this;
    set.delete(handler);
    if (set.size === 0) this.handlers.delete(event);
    return this;
  });

  constructor(options: SocketStubOptions = {}) {
    const autoAck = new Set(options.autoAckEvents ?? []);
    this.emit = vi.fn((event: string, ...args: unknown[]) => {
      if (autoAck.has(event)) {
        const ack = args[1];
        if (typeof ack === "function") (ack as (ok: boolean) => void)(true);
      }
      return this;
    });
  }

  trigger(event: string, ...args: unknown[]): void {
    for (const handler of [...(this.handlers.get(event) ?? [])]) {
      handler(...args);
    }
  }

  /** Alias for `trigger`, matching specs that refer to incoming server pushes. */
  emitServer(event: string, ...args: unknown[]): void {
    this.trigger(event, ...args);
  }

  reset(): void {
    this.handlers.clear();
    this.connected = true;
  }

  asSocket(): AppSocket {
    return this as unknown as AppSocket;
  }
}
