import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { WebSocketServer, type WebSocket } from 'ws';
import { and, eq, isNull, memberships, type TenantDatabase } from '@dip-ledger/db';
import { AUTH } from '../auth/auth.tokens.js';
import type { Auth } from '../auth/auth.config.js';
import { toHeaders } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { LiveBus, type LiveChange } from './live-bus.js';

export const LIVE_PATH = '/live';
const PING_MS = 30_000;
/** The page then connects again, which checks its session again. */
const MAX_AGE_MS = 30 * 60_000;

/**
 * NOT-01, PERF-5: tells an open back office page that its inbox changed ('inbox'), or that something was recorded in
 * its business ('changed'). The message says only that; the page fetches what it shows through the API as usual. (A station device gets its inbox from PowerSync, which keeps its
 * own connection open.)
 */
@Injectable()
export class LiveGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(LiveGateway.name);
  private readonly sockets = new Map<string, Set<WebSocket>>();
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  constructor(
    private readonly host: HttpAdapterHost,
    private readonly bus: LiveBus,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onApplicationBootstrap(): void {
    const http = this.host.httpAdapter.getHttpServer() as Server;
    http.on('upgrade', (request, socket, head) => {
      this.accept(request, socket, head).catch((error: unknown) => {
        this.logger.error(String(error));
        socket.destroy();
      });
    });
    this.bus.subscribe((change) => {
      if (change.userId !== null) {
        for (const socket of this.sockets.get(keyOf(change)) ?? []) socket.send('inbox');
        return;
      }
      for (const [key, open] of this.sockets)
        if (key.startsWith(`${change.tenantId}:`))
          for (const socket of open) socket.send('changed');
    });
  }

  private async accept(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on('error', () => socket.destroy());
    const refuse = (status: string) => {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    };
    if (request.url?.split('?')[0] !== LIVE_PATH) return refuse('404 Not Found');
    // A browser sends the session cookie from any page, and CORS does not cover sockets.
    const app = process.env.APP_URL;
    if (!app || request.headers.origin !== new URL(app).origin) return refuse('403 Forbidden');
    const person = await this.person(request);
    if (!person) return refuse('401 Unauthorized');
    this.server.handleUpgrade(request, socket, head, (opened) => this.keep(opened, person));
  }

  /** PLT-08, PLT-10: the session's person in its active business, if they still work there. */
  private async person(request: IncomingMessage): Promise<LiveChange | null> {
    const found = await this.db.withUser(null, () =>
      this.auth.api.getSession({ headers: toHeaders(request.headers) }),
    );
    const tenantId = (found?.session as { activeOrganizationId?: string | null } | undefined)
      ?.activeOrganizationId;
    if (!found || !tenantId) return null;
    const userId = found.user.id;
    const [member] = await this.db.withTenant({ tenantId, userId }, (tx) =>
      tx
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.userId, userId), isNull(memberships.deactivatedAt))),
    );
    return member ? { tenantId, userId } : null;
  }

  private keep(socket: WebSocket, person: LiveChange): void {
    const key = keyOf(person);
    const open = this.sockets.get(key) ?? new Set<WebSocket>();
    this.sockets.set(key, open.add(socket));
    let alive = true;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > MAX_AGE_MS) return socket.close();
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, PING_MS);
    socket.on('pong', () => {
      alive = true;
    });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      clearInterval(timer);
      open.delete(socket);
      if (open.size === 0 && this.sockets.get(key) === open) this.sockets.delete(key);
    });
    // Whatever changed while the page was not connected.
    socket.send('inbox');
  }

  onModuleDestroy(): void {
    for (const open of this.sockets.values()) for (const socket of open) socket.terminate();
    this.server.close();
  }
}

const keyOf = ({ tenantId, userId }: LiveChange) => `${tenantId}:${userId}`;
