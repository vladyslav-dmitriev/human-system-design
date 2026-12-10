import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import pino from 'pino';
import pinoHttp from 'pino-http';

import { buildLoggerParams, getRoute, REDACT_PATHS } from './logger.config';

const SECRETS = {
  authorization: 'Bearer super-secret-token',
  cookie: 'session=cookie-secret-value',
  'x-internal-secret': 'internal-secret-value',
  'set-cookie': ['sid=set-cookie-secret'],
};

const collect = () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });

  return { lines, stream };
};

const getPinoHttpOptions = (env: NodeJS.ProcessEnv = {}) =>
  buildLoggerParams(env).pinoHttp as Exclude<
    ReturnType<typeof buildLoggerParams>['pinoHttp'],
    undefined
  > &
    Record<string, any>;

describe('logger config', () => {
  describe('redact', () => {
    it('hides secret headers in any log record', () => {
      const { lines, stream } = collect();
      const logger = pino(
        {
          level: 'info',
          redact: getPinoHttpOptions().redact,
        },
        stream,
      );

      logger.info({
        req: { headers: SECRETS },
        res: { headers: { 'set-cookie': ['sid=res-secret'] } },
        headers: SECRETS,
      });

      const output = lines.join('');

      expect(output).not.toContain('super-secret-token');
      expect(output).not.toContain('cookie-secret-value');
      expect(output).not.toContain('internal-secret-value');
      expect(output).not.toContain('set-cookie-secret');
      expect(output).not.toContain('res-secret');
      expect(output).toContain('[Redacted]');
    });

    it('covers the required headers', () => {
      expect(REDACT_PATHS).toEqual(
        expect.arrayContaining([
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["set-cookie"]',
          'req.headers["x-internal-secret"]',
        ]),
      );
    });
  });

  describe('access log', () => {
    const request = async (path: string, headers: Record<string, string>) => {
      const { lines, stream } = collect();
      const options = getPinoHttpOptions({ LOG_LEVEL: 'info' });
      const logger = pinoHttp({ ...options, stream } as never);
      const server = createServer((req, res) => {
        logger(req, res);
        res.statusCode = 200;
        res.end('ok');
      });

      server.listen(0, '127.0.0.1');
      await once(server, 'listening');

      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ password: 'body-password' }),
      });
      await response.text();
      // pino-http пишет запись по событию finish
      await new Promise((resolve) => setTimeout(resolve, 50));
      server.close();

      return lines.map((line) => JSON.parse(line));
    };

    it('writes route and status without headers, query or body', async () => {
      const records = await request('/todos/42?token=query-secret', {
        authorization: SECRETS.authorization,
        cookie: SECRETS.cookie,
        'x-internal-secret': SECRETS['x-internal-secret'],
        'content-type': 'application/json',
      });

      expect(records).toHaveLength(1);

      const [record] = records;
      const raw = JSON.stringify(record);

      expect(record.level).toBe(30);
      expect(record.req).toEqual({
        id: expect.any(String),
        method: 'POST',
        route: '/todos/42',
      });
      expect(record.res).toEqual({ statusCode: 200 });
      expect(raw).not.toContain('super-secret-token');
      expect(raw).not.toContain('cookie-secret-value');
      expect(raw).not.toContain('internal-secret-value');
      expect(raw).not.toContain('query-secret');
      expect(raw).not.toContain('body-password');
    });

    it('does not log /health and /metrics', async () => {
      expect(await request('/health', {})).toHaveLength(0);
      expect(await request('/metrics?x=1', {})).toHaveLength(0);
    });
  });

  describe('getRoute', () => {
    it('prefers the express route over the raw url', () => {
      expect(
        getRoute({
          baseUrl: '/api',
          route: { path: '/todos/:id' },
          originalUrl: '/api/todos/42?token=x',
        } as never),
      ).toBe('/api/todos/:id');
    });

    it('falls back to the path without query', () => {
      expect(getRoute({ url: '/unknown?token=x#hash' } as never)).toBe(
        '/unknown',
      );
    });
  });

  describe('level', () => {
    it('uses LOG_LEVEL, then info, and is silent in tests', () => {
      expect(getPinoHttpOptions({ LOG_LEVEL: 'debug' }).level).toBe('debug');
      expect(getPinoHttpOptions({ NODE_ENV: 'production' }).level).toBe('info');
      expect(getPinoHttpOptions({ NODE_ENV: 'test' }).level).toBe('silent');
      expect(
        getPinoHttpOptions({ NODE_ENV: 'test', LOG_LEVEL: 'warn' }).level,
      ).toBe('warn');
    });

    it('uses pino-pretty only in development', () => {
      expect(getPinoHttpOptions({ NODE_ENV: 'development' }).transport).toEqual(
        expect.objectContaining({ target: 'pino-pretty' }),
      );
      expect(
        getPinoHttpOptions({ NODE_ENV: 'production' }).transport,
      ).toBeUndefined();
    });
  });
});
