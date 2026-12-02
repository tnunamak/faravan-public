// Use product names in copy.
const NAMES = {'claude-code-subscription':'Claude Code','claude-code-api-key':'Claude Code',codex:'Codex',gemini:'Gemini CLI','gh-cli':'GitHub CLI',opencode:'OpenCode'};
export const agentDisplayName = id => typeof id === 'string' && Object.hasOwn(NAMES, id) ? NAMES[id] : 'Agent';
export const agentDisplayText = value => String(value ?? '').replace(/\S+/g, (token, offset, prose) => {
  // Only a whole prose token, optionally wrapped in quotes/parentheses and
  // followed by a comma or terminal period. Paths and identifiers stay intact.
  const match = /^(["'(]*)(.*?)([)"',]*\.?[)"',]*)$/.exec(token);
  const id = match?.[2].toLowerCase();
  if (id === 'gemini' && !match[3] && /^[ \t]+CLI(?=$|[\s)"',.])/.test(prose.slice(offset + token.length))) return token;
  return match && Object.hasOwn(NAMES, id)
    ? match[1] + NAMES[id] + match[3]
    : token;
});
