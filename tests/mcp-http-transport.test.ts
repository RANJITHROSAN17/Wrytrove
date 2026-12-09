import { describe, expect, it } from 'vitest';
import { splitServerTarget } from '../src/mcp-http-transport';

/**
 * The split is where a webview URL becomes the two things the native command accepts. If it ever
 * produced an origin plus a path that reassembled into a different place, the native check would be
 * validating one origin while the request went to another — so these cases are about equivalence.
 */
describe('splitting a server target for the native command', () => {
  it('separates the approved origin from the path', () => {
    expect(splitServerTarget('http://127.0.0.1:9000/mcp')).toEqual({ origin: 'http://127.0.0.1:9000', path: '/mcp' });
    expect(splitServerTarget('https://notes.example/mcp/v1')).toEqual({ origin: 'https://notes.example:443', path: '/mcp/v1' });
  });

  it('keeps the query string with the path', () => {
    expect(splitServerTarget('http://127.0.0.1:9000/mcp?session=1')).toEqual({
      origin: 'http://127.0.0.1:9000',
      path: '/mcp?session=1',
    });
  });

  it('gives a bare origin a root path', () => {
    expect(splitServerTarget('http://127.0.0.1:9000')).toEqual({ origin: 'http://127.0.0.1:9000', path: '/' });
    expect(splitServerTarget('http://127.0.0.1:9000/')).toEqual({ origin: 'http://127.0.0.1:9000', path: '/' });
  });

  it('refuses a target the native side would refuse, instead of sending it hopefully', () => {
    for (const target of [
      'ftp://127.0.0.1:9000/mcp',
      'http://user:pass@127.0.0.1:9000/mcp',
      'not a url',
      'http://127.0.0.1:9000/../admin',
    ]) {
      expect(splitServerTarget(target), target).toBeNull();
    }
  });

  it('reassembles to exactly the address the user configured', () => {
    // The invariant behind the whole design: origin + path must be the URL that was typed, modulo
    // normalisation that is itself tested in mcp-http.test.ts.
    for (const target of ['http://127.0.0.1:9000/mcp', 'https://notes.example/a/b?c=1', 'http://localhost:11434/mcp']) {
      const split = splitServerTarget(target);
      expect(split, target).not.toBeNull();
      const reassembled = new URL(`${split!.origin}${split!.path}`);
      expect(reassembled.hostname).toBe(new URL(target).hostname);
      expect(reassembled.pathname).toBe(new URL(target).pathname);
      expect(reassembled.search).toBe(new URL(target).search);
    }
  });
});
