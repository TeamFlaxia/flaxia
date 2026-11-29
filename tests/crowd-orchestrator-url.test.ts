// The browser node's orchestrator override is build-time input: invalid values
// must fail closed to the public orchestrator, never to an attacker-controlled
// origin.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CROWD_ORCHESTRATOR_URL, resolveCrowdOrchestratorUrl } from '../src/lib/crowd-orchestrator-url.ts';

describe('browser Crowd orchestrator URL validation', () => {
  it('defaults when unset or empty', () => {
    assert.equal(resolveCrowdOrchestratorUrl(undefined), DEFAULT_CROWD_ORCHESTRATOR_URL);
    assert.equal(resolveCrowdOrchestratorUrl(null), DEFAULT_CROWD_ORCHESTRATOR_URL);
    assert.equal(resolveCrowdOrchestratorUrl('   '), DEFAULT_CROWD_ORCHESTRATOR_URL);
    assert.equal(DEFAULT_CROWD_ORCHESTRATOR_URL, 'https://crowd.flaxia.app');
  });

  it('accepts valid HTTPS origins, normalising trailing slash and /crowd suffix', () => {
    assert.equal(resolveCrowdOrchestratorUrl('https://crowd.example.com'), 'https://crowd.example.com');
    assert.equal(resolveCrowdOrchestratorUrl('https://crowd.example.com/'), 'https://crowd.example.com');
    assert.equal(resolveCrowdOrchestratorUrl('https://crowd.example.com/crowd/'), 'https://crowd.example.com');
    assert.equal(resolveCrowdOrchestratorUrl('https://crowd.example.com:443/'), 'https://crowd.example.com');
    assert.equal(resolveCrowdOrchestratorUrl('https://edge.example.com/proxy'), 'https://edge.example.com/proxy');
  });

  it('rejects non-HTTPS, userinfo, query, hash, other ports and malformed URLs', () => {
    const invalid = [
      'http://crowd.example.com',
      'ws://crowd.example.com',
      'https://user@crowd.example.com',
      'https://user:pass@crowd.example.com',
      'https://crowd.example.com?token=abc',
      'https://crowd.example.com/#frag',
      'https://crowd.example.com:8443',
      'not a url',
    ];
    // Silence the expected warnings without asserting their exact wording.
    const warn = console.warn;
    console.warn = () => {};
    try {
      for (const value of invalid) {
        assert.equal(resolveCrowdOrchestratorUrl(value), DEFAULT_CROWD_ORCHESTRATOR_URL, value);
      }
    } finally {
      console.warn = warn;
    }
  });
});
