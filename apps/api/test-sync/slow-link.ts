import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export interface SlowLink {
  url: string;
  /** Bytes sent to the device so far, HTTP headers included. */
  received(): number;
  close(): Promise<void>;
}

/** A TCP proxy to `target` that answers at `bitsPerSecond`, after `latencyMs`: a 3G-quality connection. */
export async function slowLink(
  target: string,
  bitsPerSecond: number,
  latencyMs: number,
): Promise<SlowLink> {
  const { hostname, port } = new URL(target);
  let received = 0;
  const open = new Set<Socket>();
  const server = createServer((device) => {
    const upstream = connect(Number(port), hostname);
    // When the link is next free: each chunk waits for the ones before it.
    let free = 0;
    device.on('data', (chunk) => upstream.write(chunk));
    upstream.on('data', (chunk) => {
      upstream.pause();
      const now = Date.now();
      free = Math.max(free, now + latencyMs) + (chunk.length * 8 * 1000) / bitsPerSecond;
      setTimeout(() => {
        received += chunk.length;
        device.write(chunk);
        upstream.resume();
      }, free - now);
    });
    open.add(device);
    const end = () => {
      open.delete(device);
      device.destroy();
      upstream.destroy();
    };
    for (const socket of [device, upstream]) socket.on('close', end).on('error', end);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received: () => received,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const device of open) device.destroy();
      }),
  };
}
