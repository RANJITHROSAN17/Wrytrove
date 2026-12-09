import { describe, expect, it } from 'vitest';
import {
  MCP_HTTP_MAX_HOSTS,
  MCP_HTTP_MAX_REQUEST_BYTES,
  checkMcpRequest,
  describeMcpRequestProblem,
  parseMcpOrigin,
  sanitizeMcpHttpHosts,
} from '../src/mcp-http';

const origin = (input: string): string => {
  const result = parseMcpOrigin(input);
  if (!result.ok) throw new Error(`expected ${input} to parse, got ${result.problem}`);
  return result.facts.origin;
};

describe('what an approval is keyed by', () => {
  it('normalises the two spellings of one origin into one string', () => {
    expect(origin('http://127.0.0.1:9000')).toBe('http://127.0.0.1:9000');
    expect(origin('http://127.0.0.1:9000/')).toBe('http://127.0.0.1:9000');
    expect(origin('http://127.0.0.1:9000/mcp/tools')).toBe('http://127.0.0.1:9000');
    expect(origin('HTTP://127.0.0.1:9000/mcp')).toBe('http://127.0.0.1:9000');
    expect(origin('http://127.0.0.1:9000/mcp?x=1#frag')).toBe('http://127.0.0.1:9000');
  });

  it('writes the default port explicitly, so one place cannot be approved twice', () => {
    expect(origin('https://notes.example')).toBe('https://notes.example:443');
    expect(origin('https://notes.example:443/x')).toBe('https://notes.example:443');
    expect(origin('http://notes.example')).toBe('http://notes.example:80');
  });

  it('keeps different origins different', () => {
    // Every one of these is a plausible typo or a deliberate bypass attempt.
    const distinct = [
      'https://example.com',
      'https://example.com.evil.test',
      'https://sub.example.com',
      'http://example.com',
      'https://example.com:8443',
      'https://example.co',
    ].map(origin);
    expect(new Set(distinct).size).toBe(distinct.length);
  });

  it('does not pretend localhost and 127.0.0.1 are the same place', () => {
    // They usually resolve to the same listener, but that is a guess about the resolver; the user
    // can approve both, and an approval of one must not silently cover the other.
    expect(origin('http://localhost:9000')).not.toBe(origin('http://127.0.0.1:9000'));
  });

  it('rejects schemes that are not http(s), credentials, and empty input', () => {
    expect(parseMcpOrigin('file:///etc/passwd')).toEqual({ ok: false, problem: 'scheme' });
    expect(parseMcpOrigin('ws://127.0.0.1:9000')).toEqual({ ok: false, problem: 'scheme' });
    expect(parseMcpOrigin('javascript:alert(1)')).toEqual({ ok: false, problem: 'scheme' });
    // Credentials are refused rather than stripped: the visible host must be the connected host.
    expect(parseMcpOrigin('http://user:pass@127.0.0.1:9000')).toEqual({ ok: false, problem: 'credentials' });
    expect(parseMcpOrigin('http://user@127.0.0.1:9000')).toEqual({ ok: false, problem: 'credentials' });
    expect(parseMcpOrigin('   ')).toEqual({ ok: false, problem: 'empty' });
    expect(parseMcpOrigin(42)).toEqual({ ok: false, problem: 'empty' });
    expect(parseMcpOrigin('not a url')).toEqual({ ok: false, problem: 'unparseable' });
  });

  it('flags loopback and private addresses so the UI can say what they reach', () => {
    const local = (input: string) => {
      const result = parseMcpOrigin(input);
      return result.ok && result.facts.local;
    };
    for (const address of ['http://127.0.0.1:9000', 'http://localhost:9000', 'http://[::1]:9000', 'http://192.168.1.5:9000', 'http://10.0.0.2:9000', 'http://notes.local:9000', 'http://box.internal']) {
      expect(local(address), address).toBe(true);
    }
    for (const address of ['https://notes.example', 'https://8.8.8.8', 'https://172.32.0.1']) {
      expect(local(address), address).toBe(false);
    }
  });
});

describe('whether one request may be sent', () => {
  const approved = [origin('http://127.0.0.1:9000'), origin('https://notes.example')];

  it('allows a POST to an approved origin', () => {
    expect(checkMcpRequest({ url: 'http://127.0.0.1:9000/mcp', method: 'POST', bodyBytes: 128, approved })).toMatchObject({
      ok: true,
      url: 'http://127.0.0.1:9000/mcp',
    });
  });

  it('refuses an origin that was never approved, including suffix lookalikes', () => {
    for (const url of ['https://notes.example.evil.test/mcp', 'https://evil-notes.example/mcp', 'https://notes.example:444/mcp', 'http://notes.example/mcp', 'https://notes.example@evil.test/mcp']) {
      expect(checkMcpRequest({ url, method: 'POST', bodyBytes: 1, approved }), url).toMatchObject({ ok: false });
    }
    expect(checkMcpRequest({ url: 'https://notes.example.evil.test/mcp', method: 'POST', bodyBytes: 1, approved })).toEqual({
      ok: false,
      problem: 'origin-not-approved',
    });
  });

  it('refuses methods MCP does not use and oversized bodies', () => {
    expect(checkMcpRequest({ url: 'http://127.0.0.1:9000/mcp', method: 'DELETE', bodyBytes: 0, approved }))
      .toEqual({ ok: false, problem: 'method' });
    expect(checkMcpRequest({ url: 'http://127.0.0.1:9000/mcp', method: 'POST', bodyBytes: MCP_HTTP_MAX_REQUEST_BYTES + 1, approved }))
      .toEqual({ ok: false, problem: 'body-too-large' });
    expect(checkMcpRequest({ url: 'http://127.0.0.1:9000/mcp', method: 'POST', bodyBytes: Number.NaN, approved }))
      .toEqual({ ok: false, problem: 'body-too-large' });
  });

  it('checks the URL before the allow-list, so bad input gets the honest reason', () => {
    expect(checkMcpRequest({ url: 'ftp://127.0.0.1:9000', method: 'POST', bodyBytes: 1, approved }))
      .toEqual({ ok: false, problem: 'scheme' });
  });

  it('explains every refusal in words a user can act on', () => {
    for (const problem of ['empty', 'unparseable', 'scheme', 'credentials', 'no-host', 'not-an-origin', 'origin-not-approved', 'too-long', 'method', 'body-too-large'] as const) {
      const text = describeMcpRequestProblem(problem);
      expect(text.length, problem).toBeGreaterThan(10);
      expect(text, problem).not.toBe(problem);
    }
  });
});

describe('storing the approved list', () => {
  it('collapses duplicates and reports what it dropped', () => {
    const result = sanitizeMcpHttpHosts([
      { origin: 'http://127.0.0.1:9000', label: 'Local notes' },
      { origin: 'http://127.0.0.1:9000/mcp', label: 'Duplicate' },
      'https://notes.example',
    ]);
    expect(result.hosts.map((host) => host.origin)).toEqual(['http://127.0.0.1:9000', 'https://notes.example:443']);
    expect(result.hosts[0].label).toBe('Local notes');
    expect(result.rejected).toEqual([{ input: 'http://127.0.0.1:9000/mcp', problem: 'duplicate' }]);
  });

  it('drops junk instead of repairing it, and keeps the count bounded', () => {
    const junk = sanitizeMcpHttpHosts([{ origin: 'file:///etc/passwd' }, { origin: 'http://a:b@c:1' }, 42, null, 'not a url']);
    expect(junk.hosts).toEqual([]);
    expect(junk.rejected.map((entry) => entry.problem)).toEqual(['scheme', 'credentials', 'empty', 'empty', 'unparseable']);

    const many = Array.from({ length: MCP_HTTP_MAX_HOSTS + 3 }, (_, index) => `http://127.0.0.${index + 1}:9000`);
    const capped = sanitizeMcpHttpHosts(many);
    expect(capped.hosts).toHaveLength(MCP_HTTP_MAX_HOSTS);
    expect(capped.rejected.filter((entry) => entry.problem === 'too-many')).toHaveLength(3);
  });

  it('marks local entries so the panel can disclose them', () => {
    const { hosts } = sanitizeMcpHttpHosts(['http://127.0.0.1:9000', 'https://notes.example']);
    expect(hosts.map((host) => host.local)).toEqual([true, false]);
  });

  it('treats a non-list as an empty list rather than throwing', () => {
    for (const value of [null, undefined, 'x', 42, {}]) {
      expect(sanitizeMcpHttpHosts(value)).toEqual({ hosts: [], rejected: [] });
    }
  });
});
