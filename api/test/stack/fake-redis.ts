import { AddressInfo, createServer, Server, Socket } from 'net';

/**
 * Speaks just enough of the Redis protocol to make a client's behaviour observable,
 * for situations a real server cannot be made to produce on demand.
 */
export class FakeRedis {
  readonly commands: string[] = [];
  private readonly sockets = new Set<Socket>();
  private readonly server: Server = createServer((socket) => this.onConnection(socket));

  private port = 0;

  constructor(private readonly behaviour: { silent?: boolean; loading?: boolean } = {}) {}

  /** Starting again after a stop reuses the port, so that clients can reconnect */
  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
    return `redis://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    this.sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => this.server.close(resolve));
  }

  private onConnection(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (data) => {
      for (const command of this.parseCommands(data.toString())) {
        this.commands.push(command);
        if (!this.behaviour.silent) {
          socket.write(this.replyTo(command));
        }
      }
    });
  }

  /** Each command is an array of bulk strings, whose first element is the command name */
  private parseCommands(data: string): string[] {
    const lines = data.split('\r\n');
    const commands: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('*')) {
        commands.push(lines[i + 2].toUpperCase());
        i += Number(lines[i].slice(1)) * 2;
      }
    }
    return commands;
  }

  private replyTo(command: string): string {
    switch (command) {
      case 'PING':
        return '+PONG\r\n';
      case 'INFO': {
        const info = `redis_version:7.0.0\r\nloading:${this.behaviour.loading ? 1 : 0}\r\n`;
        return `$${info.length}\r\n${info}\r\n`;
      }
      default:
        return '+OK\r\n';
    }
  }
}
