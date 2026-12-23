import assert from 'node:assert/strict'
import test from 'node:test'
import { renderEdge } from './render-edge.mjs'

test('host candidate binds the exact origin and local frontend only', () => {
  const config = renderEdge('https://booking.example.org')
  assert.match(config, /listen 443 ssl;/)
  assert.match(config, /server_name booking\.example\.org;/)
  assert.match(config, /proxy_pass http:\/\/127\.0\.0\.1:18080;/)
  assert.match(config, /return 308 https:\/\/booking\.example\.org\$request_uri;/)
  assert.match(config, /\$binary_remote_addr;/)
  assert.ok(!config.includes('real_ip_header'))
  assert.ok(!config.includes('@@'))
})

test('rejects unsafe or ambiguous origin and upstream input', () => {
  for (const origin of ['http://booking.example.org', 'https://localhost', 'https://127.0.0.1', 'https://booking.example.org/', 'https://booking.example.org/a', 'https://booking.example.org:444', 'https://user@booking.example.org', 'https://booking.example.org?x=1', 'https://booking.example.org#x', 'https://booking.example.org;\nreturn 200']) {
    assert.throws(() => renderEdge(origin))
  }
  for (const port of [0, 80, 65536, '18080', 18080.5]) assert.throws(() => renderEdge('https://booking.example.org', { frontendPort: port }))
})
