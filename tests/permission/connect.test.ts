import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'node:test';

// Run only under `node --permission` with no network grant. Anywhere else the connection is
// attempted, nothing listens on the discard port, and the test fails, as it should.
test('opening a connection throws ERR_ACCESS_DENIED', async () => {
  const outcome = await new Promise<string>((resolve) => {
    try {
      const socket = connect({ host: '127.0.0.1', port: 9 });
      socket.on('connect', () => {
        socket.destroy();
        resolve('connected');
      });
      socket.on('error', (error) => resolve(codeOf(error)));
      socket.setTimeout(5000, () => {
        socket.destroy();
        resolve('timed out');
      });
    } catch (error) {
      resolve(codeOf(error));
    }
  });
  assert.equal(outcome, 'ERR_ACCESS_DENIED');
});

function codeOf(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : String(error);
}
