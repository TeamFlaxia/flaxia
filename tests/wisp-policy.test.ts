import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  resolveByomTarget,
  validateByomBaseUrl,
  validateDestination,
  validateUrlPath,
} from '../wisp-worker/src/policy.ts';

describe('Wisp destination policy', () => {
  it('allows public internet TCP destinations', () => {
    for (const [host, port] of [
      ['example.com', 443],
      ['sub.example.com', 80],
      ['example.com.', 443],
      ['8.8.8.8', 443],
      ['1.1.1.1', 80],
      ['2606:4700:4700::1111', 443],
    ] as const) {
      assert.equal(validateDestination(host, port), 'allow', `${host}:${port}`);
    }
  });

  it('rejects port 0 and malformed hostnames as invalid', () => {
    for (const [host, port] of [
      ['example.com', 0],
      ['example.com', -1],
      ['example.com', 70000],
      ['', 443],
      [' example.com', 443],
      ['example.com ', 443],
      ['bad host', 443],
      ['-bad.example.com', 443],
      ['bad-.example.com', 443],
      ['a'.repeat(64) + '.example.com', 443],
      ['example..com', 443],
      ['127.1', 443],
      ['300.1.1.1', 443],
      ['::gg', 443],
      ['example.com\0.evil', 443],
    ] as const) {
      assert.equal(validateDestination(host, port), 'invalid', `${JSON.stringify(host)}:${port}`);
    }
  });

  it('blocks port 25 for every destination', () => {
    assert.equal(validateDestination('example.com', 25), 'blocked');
    assert.equal(validateDestination('1.1.1.1', 25), 'blocked');
    assert.equal(validateDestination('example.com', 587), 'allow');
    assert.equal(validateDestination('example.com', 465), 'allow');
  });

  it('blocks private, loopback, CGNAT, link-local, metadata, multicast and reserved IPv4', () => {
    for (const host of [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '168.63.129.16',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '192.0.0.1',
      '198.18.0.1',
      '198.19.255.254',
      '198.51.100.10',
      '203.0.113.10',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
    ]) {
      assert.equal(validateDestination(host, 443), 'blocked', host);
    }
    assert.equal(validateDestination('172.32.0.1', 443), 'allow');
  });

  it('blocks special IPv6 literals including IPv4-mapped/NAT64 private ranges', () => {
    for (const host of [
      '::',
      '::1',
      '[::1]',
      'fe80::1',
      'fc00::1',
      'fd00:ec2::254',
      'ff02::1',
      'fec0::1',
      '2001:db8::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.1',
      '64:ff9b::192.168.1.1',
      '64:ff9b:1::1',
      '2002:c0a8:0101::1',
    ]) {
      assert.equal(validateDestination(host, 443), 'blocked', host);
    }
    assert.equal(validateDestination('::ffff:8.8.8.8', 443), 'allow');
  });

  it('blocks obvious private and internal hostnames', () => {
    for (const host of [
      'localhost',
      'api.localhost',
      'printer.local',
      'metadata.google.internal',
      'metadata.goog',
      'metadata',
      'foo.internal',
      'host.localdomain',
      'router.home.arpa',
      'nas.lan',
      'redis',
      'kubernetes.default.svc',
    ]) {
      assert.equal(validateDestination(host, 443), 'blocked', host);
    }
  });
});

describe('BYOM base URL validation', () => {
  it('accepts and normalizes public HTTPS bases, preserving path prefixes', () => {
    const root = validateByomBaseUrl('https://api.example.com/');
    assert.ok(root.ok);
    assert.equal(root.base.origin, 'https://api.example.com');
    assert.equal(root.base.basePath, '/');
    assert.equal(root.base.baseUrl, 'https://api.example.com');

    const prefixed = validateByomBaseUrl('https://api.example.com/v1/');
    assert.ok(prefixed.ok);
    assert.equal(prefixed.base.basePath, '/v1');
    assert.equal(prefixed.base.baseUrl, 'https://api.example.com/v1');
  });

  it('rejects non-HTTPS bases and credentials', () => {
    const http = validateByomBaseUrl('http://api.example.com/v1');
    assert.equal(http.ok, false);
    if (!http.ok) assert.equal(http.status, 403);

    const creds = validateByomBaseUrl('https://user:pass@api.example.com/v1');
    assert.equal(creds.ok, false);
    if (!creds.ok) assert.equal(creds.status, 403);
  });

  it('rejects private/metadata destinations and obvious internal names', () => {
    for (const raw of [
      'https://127.0.0.1/v1',
      'https://10.0.0.5/v1',
      'https://169.254.169.254/latest',
      'https://192.168.1.1/v1',
      'https://[::1]:8443/v1',
      'https://localhost/v1',
      'https://metadata.google.internal/v1',
    ]) {
      const result = validateByomBaseUrl(raw);
      assert.equal(result.ok, false, raw);
      if (!result.ok) assert.equal(result.status, 403, raw);
    }
  });

  it('rejects path traversal, encoded traversal and query/hash noise', () => {
    for (const raw of [
      'https://api.example.com/v1/../admin',
      'https://api.example.com/v1/%2e%2e/admin',
      'https://api.example.com/v1?key=1',
      'https://api.example.com/v1#frag',
      'https://api.example.com/v1/%2fescape',
    ]) {
      const result = validateByomBaseUrl(raw);
      assert.equal(result.ok, false, raw);
      if (!result.ok) assert.equal(result.status, 400, raw);
    }
  });

  it('keeps BYOM targets on the base origin and under the base path', () => {
    const baseResult = validateByomBaseUrl('https://api.example.com/v1');
    assert.ok(baseResult.ok);
    const target = resolveByomTarget(baseResult.base, '/chat/completions', '?x=1');
    assert.ok(target.ok);
    assert.equal(target.url.toString(), 'https://api.example.com/v1/chat/completions?x=1');

    const traversal = resolveByomTarget(baseResult.base, '/../admin', '');
    assert.equal(traversal.ok, false);
    const encoded = resolveByomTarget(baseResult.base, '/%2e%2e/admin', '');
    assert.equal(encoded.ok, false);
    const doubleSlash = resolveByomTarget(baseResult.base, '//evil.example/x', '');
    assert.equal(doubleSlash.ok, false);
  });

  it('validates forwarded URL paths', () => {
    assert.equal(validateUrlPath('/chat/completions'), '/chat/completions');
    assert.equal(validateUrlPath('/openai/v1/models'), '/openai/v1/models');
    for (const path of ['', 'chat', '/a/../b', '/a/%2e%2e/b', '/a/./b', '/a//b', '/a\\b', '/a%2fb', '/a%00b']) {
      assert.equal(validateUrlPath(path), null, path);
    }
  });
});
