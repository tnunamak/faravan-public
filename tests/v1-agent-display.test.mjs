import test from 'node:test';
import assert from 'node:assert/strict';
import {agentDisplayName, agentDisplayText} from '../lib/v1/agent-display.mjs';

test('agent names in prose are case-insensitive without rewriting paths or identifiers', () => {
  assert.equal(agentDisplayText('Use (CODEX), then Gemini.'), 'Use (Codex), then Gemini CLI.');
  const literal = 'codex-cli my-codex docs/gh-cli codex/docs https://example.com/codex codex.mjs .codex my_codex';
  assert.equal(agentDisplayText(literal), literal);
  assert.equal(agentDisplayName('__proto__'), 'Agent');
});
