import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';

/** A stand-in for ZeptoMail's mail server (ADR 0032): one user name and password, and it keeps what it is sent. */
export class FakeSmtp {
  password = 'zepto-token-first';
  readonly mails: { user: string; text: string }[] = [];
  url = '';
  private server!: Server;

  async start(): Promise<this> {
    this.server = createServer((socket) => {
      let pending = '';
      let user = '';
      let message: string[] | null = null;
      const say = (line: string) => socket.write(`${line}\r\n`);
      say('220 fake ESMTP');
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => {
        pending += chunk.toString();
        const lines = pending.split('\r\n');
        pending = lines.pop()!;
        for (const line of lines) {
          if (message) {
            if (line !== '.') message.push(line);
            else {
              this.mails.push({ user, text: message.join('\n') });
              message = null;
              say('250 kept');
            }
          } else if (/^EHLO/i.test(line)) say('250-fake\r\n250 AUTH PLAIN');
          else if (/^AUTH PLAIN /i.test(line)) {
            const [, name, password] = Buffer.from(line.slice(11), 'base64').toString().split('\0');
            user = name!;
            say(password === this.password ? '235 ok' : '535 Authentication failed');
          } else if (/^DATA/i.test(line)) {
            message = [];
            say('354 go on');
          } else if (/^QUIT/i.test(line)) {
            say('221 bye');
            socket.end();
          } else say('250 ok');
        }
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `smtp://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
