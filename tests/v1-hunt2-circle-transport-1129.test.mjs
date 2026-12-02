import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createCircleTransport} from '../lib/v1/circle-transport.mjs';

test('a lowercase HEAD probe returns the ordinary bodyless response', async () => {
  const server = http.createServer((request, response) => {
    assert.equal(request.method, 'HEAD');
    response.writeHead(200, {'content-length': '7'});
    response.end();
  });
  const transport = createCircleTransport();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const response = await transport.fetch(origin, {method: 'head'});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-length'), '7');
    assert.equal(response.body, null);
  } finally {
    transport.close();
    await new Promise(resolve => server.close(resolve));
  }
});
