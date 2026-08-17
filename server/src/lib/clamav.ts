import { createReadStream } from 'node:fs';
import net from 'node:net';
import { config } from '../config.js';

export type ScanResult =
  | { clean: true }
  | { clean: false; signature: string };

const CHUNK = 64 * 1024;

/**
 * Streams a file to clamd over its INSTREAM protocol.
 *
 * Wire format: `zINSTREAM\0`, then repeated [uint32be length][bytes], then a
 * zero-length chunk to terminate. clamd replies with a single NUL-terminated
 * line: `stream: OK` or `stream: <signature> FOUND`.
 *
 * Throws if clamd is unreachable — callers must treat that as "reject the
 * upload", never as "clean".
 */
export function scanFile(filePath: string): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({
      host: config.CLAMAV_HOST,
      port: config.CLAMAV_PORT,
    });

    let response = '';
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn();
    };

    socket.setTimeout(config.CLAMAV_TIMEOUT_MS);
    socket.on('timeout', () => finish(() => reject(new Error('clamd timed out'))));
    socket.on('error', (err) => finish(() => reject(err)));
    socket.on('data', (buf) => {
      response += buf.toString('utf8');
    });

    socket.on('close', () => {
      if (settled) return;
      const line = response.replace(/\0/g, '').trim();
      if (/\bOK$/.test(line)) {
        finish(() => resolve({ clean: true }));
      } else if (/\bFOUND$/.test(line)) {
        const signature = line.replace(/^stream:\s*/, '').replace(/\s*FOUND$/, '');
        finish(() => resolve({ clean: false, signature: signature || 'unknown' }));
      } else {
        finish(() => reject(new Error(`Unexpected clamd response: ${line || '(empty)'}`)));
      }
    });

    socket.on('connect', () => {
      socket.write('zINSTREAM\0');

      const source = createReadStream(filePath, { highWaterMark: CHUNK });
      source.on('error', (err) => finish(() => reject(err)));
      source.on('data', (chunk) => {
        const buf = chunk as Buffer;
        const header = Buffer.allocUnsafe(4);
        header.writeUInt32BE(buf.length, 0);
        // Both writes must be issued unconditionally: short-circuiting on the
        // header's return value would silently drop the chunk's payload and
        // leave clamd scanning a truncated stream.
        const headerFlushed = socket.write(header);
        const bodyFlushed = socket.write(buf);
        if (!headerFlushed || !bodyFlushed) {
          source.pause();
          socket.once('drain', () => source.resume());
        }
      });
      source.on('end', () => {
        const terminator = Buffer.alloc(4);
        socket.write(terminator);
      });
    });
  });
}

/** Verifies clamd is reachable so startup fails loudly on a broken config. */
export async function pingClamav(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({
      host: config.CLAMAV_HOST,
      port: config.CLAMAV_PORT,
    });
    let response = '';
    socket.setTimeout(5_000);
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(false));
    socket.on('connect', () => socket.write('zPING\0'));
    socket.on('data', (buf) => {
      response += buf.toString('utf8');
      if (response.includes('PONG')) {
        socket.destroy();
        resolve(true);
      }
    });
    socket.on('close', () => resolve(response.includes('PONG')));
  });
}
