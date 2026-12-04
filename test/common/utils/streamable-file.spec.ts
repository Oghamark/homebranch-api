import { once } from 'node:events';
import { Agent, createServer, get, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { createStreamableFile } from 'src/common/utils/streamable-file';

describe('createStreamableFile', () => {
  let upstream: Server;
  let downstream: Server;
  let agent: Agent;
  let streamClosed: Promise<unknown>;
  let upstreamPort: number;
  let downstreamPort: number;

  beforeEach(async () => {
    agent = new Agent({ keepAlive: true, maxSockets: 1 });
    upstream = createServer((request, response) => {
      if (request.url === '/health') {
        response.end('ok');
        return;
      }
      const range = request.headers.range;
      response.writeHead(range ? 206 : 200, {
        'Content-Length': 512 * 1024,
        ...(range ? { 'Content-Range': 'bytes 0-524287/1048576' } : {}),
      });
      response.end(Buffer.alloc(512 * 1024));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as AddressInfo).port;

    downstream = createServer((request, response) => {
      const upstreamRequest = get(
        {
          hostname: '127.0.0.1',
          port: upstreamPort,
          agent,
          headers: request.headers.range ? { Range: request.headers.range } : {},
        },
        (stream) => {
          streamClosed = once(stream, 'close');
          response.writeHead(stream.statusCode!, stream.headers);
          createStreamableFile(stream, response).getStream().pipe(response);
        },
      );
      upstreamRequest.on('error', (error: Error) => response.destroy(error));
    });
    await new Promise<void>((resolve) => downstream.listen(0, '127.0.0.1', resolve));
    downstreamPort = (downstream.address() as AddressInfo).port;
  });

  afterEach(async () => {
    agent.destroy();
    downstream.closeAllConnections();
    upstream.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => downstream.close(() => resolve())),
      new Promise<void>((resolve) => upstream.close(() => resolve())),
    ]);
  });

  it.each([undefined, 'bytes=0-524287'])(
    'releases the upstream connection after an interrupted download with range %s',
    async (range) => {
      await new Promise<void>((resolve, reject) => {
        const request = get(
          {
            hostname: '127.0.0.1',
            port: downstreamPort,
            headers: range ? { Range: range } : {},
            signal: AbortSignal.timeout(2000),
          },
          (response) => {
            response.once('data', () => {
              response.destroy();
              request.destroy();
              resolve();
            });
          },
        );
        request.on('error', reject);
      });
      await streamClosed;

      const body = await new Promise<string>((resolve, reject) => {
        const request = get(
          {
            hostname: '127.0.0.1',
            port: upstreamPort,
            path: '/health',
            agent,
            signal: AbortSignal.timeout(2000),
          },
          (response) => {
            let body = '';
            response.on('data', (chunk: Buffer) => {
              body += chunk.toString();
            });
            response.on('end', () => resolve(body));
            response.on('error', reject);
          },
        );
        request.on('error', reject);
      });

      expect(body).toBe('ok');
    },
  );

  it('preserves completed downloads and removes the disconnect listener', async () => {
    const stream = Readable.from(Buffer.from('complete book'));
    let disconnectListeners = -1;
    downstream.removeAllListeners('request');
    downstream.on('request', (_request, response) => {
      streamClosed = once(stream, 'close');
      const file = createStreamableFile(stream, response, {
        type: 'application/epub+zip',
        length: 13,
      });
      response.setHeader('Content-Type', file.getHeaders().type);
      response.setHeader('Content-Length', file.getHeaders().length!);
      stream.once('close', () => {
        disconnectListeners = response.listenerCount('close');
      });
      file.getStream().pipe(response);
    });

    const result = await new Promise<{ body: string; type: string | undefined }>((resolve, reject) => {
      const request = get(
        { hostname: '127.0.0.1', port: downstreamPort, signal: AbortSignal.timeout(2000) },
        (response) => {
          let body = '';
          response.on('data', (chunk: Buffer) => {
            body += chunk.toString();
          });
          response.on('end', () => resolve({ body, type: response.headers['content-type'] }));
          response.on('error', reject);
        },
      );
      request.on('error', reject);
    });
    await streamClosed;

    expect(result).toEqual({ body: 'complete book', type: 'application/epub+zip' });
    expect(disconnectListeners).toBe(0);
  });
});
