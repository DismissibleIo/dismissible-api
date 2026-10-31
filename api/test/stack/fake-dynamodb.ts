import { createHash, createHmac } from 'crypto';
import { createServer, IncomingHttpHeaders, Server } from 'http';
import { AddressInfo } from 'net';

type RecordedRequest = {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const hmac = (key: string | Buffer, value: string) =>
  createHmac('sha256', key).update(value).digest();

/**
 * Records what the AWS SDK really sends, which DynamoDB Local does not verify or expose.
 * Every item is reported as missing and every write succeeds.
 */
export class FakeDynamoDB {
  readonly requests: RecordedRequest[] = [];

  private readonly server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      this.requests.push({
        method: req.method as string,
        path: req.url as string,
        headers: req.headers,
        body,
      });
      res.setHeader('content-type', 'application/x-amz-json-1.0');
      res.end('{}');
    });
  });

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.server.close(resolve));
  }
}

/**
 * Recomputes the AWS Signature V4 of a request, which proves the secret key that signed it.
 */
export function signatureFor(req: RecordedRequest, secretAccessKey: string): string {
  const authorization = req.headers.authorization as string;
  const [, scope] = /Credential=[^/]+\/([^,]+)/.exec(authorization) as RegExpExecArray;
  const [, signedHeaders] = /SignedHeaders=([^,]+)/.exec(authorization) as RegExpExecArray;
  const [date, region, service, terminator] = scope.split('/');

  const canonicalRequest = [
    req.method,
    req.path,
    '',
    ...signedHeaders.split(';').map((name) => `${name}:${req.headers[name]}`),
    '',
    signedHeaders,
    sha256(req.body),
  ].join('\n');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    req.headers['x-amz-date'],
    scope,
    sha256(canonicalRequest),
  ].join('\n');

  const signingKey = [date, region, service, terminator].reduce<string | Buffer>(
    (key, part) => hmac(key, part),
    `AWS4${secretAccessKey}`,
  );
  return hmac(signingKey, stringToSign).toString('hex');
}
