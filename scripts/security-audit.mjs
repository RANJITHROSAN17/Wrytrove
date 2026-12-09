import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const failures = [];
const warnings = [];

/** @param {string} path */
async function text(path) {
  return readFile(resolve(root, path), 'utf8');
}

/** @param {string} label @param {string} value @param {RegExp} pattern */
function requireMatch(label, value, pattern) {
  if (!pattern.test(value)) failures.push(`${label}: expected ${pattern}`);
}

/** @param {string} label @param {string} value @param {RegExp} pattern */
function forbidMatch(label, value, pattern) {
  if (pattern.test(value)) failures.push(`${label}: forbidden pattern ${pattern}`);
}

const tauri = JSON.parse(await text('src-tauri/tauri.conf.json'));
const capabilities = JSON.parse(await text('src-tauri/capabilities/default.json'));
const csp = tauri?.app?.security?.csp ?? '';

for (const directive of ["frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
  requireMatch(`Tauri CSP ${directive}`, csp, new RegExp(directive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
}
requireMatch('Tauri CSP connect-src', csp, /connect-src\s+ipc:\s+http:\/\/ipc\.localhost/);
forbidMatch('Tauri CSP wildcard source', csp, /\s\*/u);
if (capabilities?.webviews?.length !== 1 || capabilities.webviews[0] !== 'main') {
  failures.push('capabilities: native permissions must be scoped only to the bundled main webview');
}

const indexHtml = await text('index.html');
const browserCspMatch = indexHtml.match(/http-equiv="Content-Security-Policy"[^>]*content="([^"]+)"/u);
if (!browserCspMatch) {
  failures.push('index.html: the browser preview is missing its Content-Security-Policy meta tag');
} else {
  const browserCsp = browserCspMatch[1];
  for (const directive of ["default-src 'self'", "script-src 'self'", "worker-src 'self'", "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
    requireMatch(`Browser CSP ${directive}`, browserCsp, new RegExp(directive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  forbidMatch('Browser CSP remote script source', browserCsp, /script-src[^;]*(?:https?:|\/\/)/u);
  forbidMatch('Browser CSP wildcard source', browserCsp, /\s\*/u);
}

const permissions = capabilities.permissions ?? [];
// The MCP stdio transport starts child processes. It must stay a narrow, named command set —
// never a shell capability, never a wildcard — so a future edit that grants `shell:*` fails here.
const mcpPermissions = ['allow-mcp-spawn', 'allow-mcp-write', 'allow-mcp-read-line', 'allow-mcp-stop', 'allow-mcp-status'];
for (const permission of mcpPermissions) {
  if (!permissions.includes(permission)) failures.push(`capabilities: missing MCP permission ${permission}`);
}
for (const permission of permissions) {
  const identifier = typeof permission === 'string' ? permission : permission?.identifier ?? '';
  if (/^shell:|^process:|^mcp:\*/u.test(identifier)) failures.push(`capabilities: forbidden broad permission ${identifier}`);
}
const cargo = await text('src-tauri/Cargo.toml');
if (/tauri-plugin-shell/u.test(cargo)) failures.push('Cargo.toml: the shell plugin must not be added; MCP stdio uses the narrow mcp_* commands');
// Only the production half of the module matters; its own tests spawn a throwaway echo child.
const mcpStdio = (await text('src-tauri/src/mcp_stdio.rs')).split('#[cfg(test)]')[0];
forbidMatch('MCP stdio shell invocation', mcpStdio, /Command::new\(\s*"(?:sh|bash|cmd|powershell)"/u);
forbidMatch('MCP stdio shell flag', mcpStdio, /args?\.push\(\s*"-(?:c|e)"\s*\)|"\/C"\s*\+/u);
const httpPermission = permissions.find((/** @type {any} */ permission) => typeof permission === 'object' && permission.identifier === 'http:default');
const openerPermission = permissions.find((/** @type {any} */ permission) => typeof permission === 'object' && permission.identifier === 'opener:allow-open-url');
const httpUrls = httpPermission?.allow?.map((/** @type {any} */ entry) => entry.url).sort() ?? [];
const openerUrls = openerPermission?.allow?.map((/** @type {any} */ entry) => entry.url).sort() ?? [];
const expectedHttp = [
  'http://127.0.0.1:11434/api/generate',
  'http://127.0.0.1:11434/api/tags',
  'http://127.0.0.1:8080/v1/audio/transcriptions',
  'http://127.0.0.1:5000/inference',
  'http://127.0.0.1:2700/api/v1/recognize',
  'https://api.arena.ai/v1/chat/completions',
].sort();
const expectedOpener = [
  'https://arena.ai/agent',
  'https://help.arena.ai/articles/3765052346-privacy-policy',
  'https://platform.arena.ai/dashboard/keys',
].sort();
if (JSON.stringify(httpUrls) !== JSON.stringify(expectedHttp)) failures.push(`HTTP capability scope changed: ${JSON.stringify(httpUrls)}`);
if (JSON.stringify(openerUrls) !== JSON.stringify(expectedOpener)) failures.push(`opener capability scope changed: ${JSON.stringify(openerUrls)}`);
for (const url of [...httpUrls, ...openerUrls]) {
  if (/[\*]|\.\./u.test(url)) failures.push(`capability URL is not exact: ${url}`);
}

/** @param {string} directory @param {string} [relative] @returns {Promise<string[]>} */
async function sourceFiles(directory, relative = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const childPath = resolve(directory, entry.name);
    if (entry.isDirectory()) paths.push(...await sourceFiles(childPath, childRelative));
    else if (entry.isFile() && childRelative.endsWith('.ts')) paths.push(childRelative);
  }
  return paths;
}

const sourcePaths = await sourceFiles(resolve(root, 'src'), 'src');
sourcePaths.sort();
for (const relative of sourcePaths) {
  const source = await text(relative);
  for (const [label, pattern] of /** @type {[string, RegExp][]} */ ([
    ['dynamic code evaluation', /\beval\s*\(/u],
    ['Function constructor', /\bnew\s+Function\s*\(/u],
    ['document.write', /\bdocument\.write\s*\(/u],
    ['innerHTML assignment', /\.innerHTML\s*=/u],
    ['HTML string insertion', /\binsertAdjacentHTML\s*\(/u],
    ['outerHTML replacement', /\bouterHTML\s*=/u],
    ['React raw HTML escape hatch', /dangerouslySetInnerHTML/u],
  ])) {
    forbidMatch(`${relative} (${label})`, source, pattern);
  }
}

const markdownRender = await text('src/markdown-render.ts');
const markdownPreview = await text('src/markdown-preview.ts');
forbidMatch('Markdown renderer HTML output', markdownRender, /\.innerHTML\b|insertAdjacentHTML|outerHTML/u);
forbidMatch('Markdown preview HTML insertion', markdownPreview, /\.innerHTML\b|insertAdjacentHTML|outerHTML/u);
requireMatch('Markdown preview uses replacement DOM', markdownPreview, /replaceChildren\(/u);
requireMatch('Markdown preview has an allowlist', markdownPreview, /ALLOWED_TAGS/u);

/** @type {string[]} */
const networkImportPaths = [];
for (const relative of sourcePaths) {
  const source = await text(relative);
  if (source.includes("@tauri-apps/plugin-http")) networkImportPaths.push(relative);
}
// MCP HTTP transport lives behind the same native-fetch boundary as the AI providers; it has its
// own URL allow-list problem, which is why the user supplies the URL explicitly and the request
// carries `redirect: 'error'`.
// `src/mcp-transport.ts` used to be here. HTTP MCP requests now go through the native
// `mcp_http_request` command instead of the plugin: the capability scope and the CSP `connect-src`
// directive are both static, so no in-webview fetch can reach an approved-but-unlisted endpoint.
// The module is still the *only* place MCP I/O happens, and the audit checks it does not compose
// its own URL (see the `webview composes an MCP HTTP URL` rule below).
const allowedNetworkImportPaths = ['src/ai.ts', 'src/arena.ts', 'src/dictation.ts'];
for (const path of networkImportPaths) {
  if (!allowedNetworkImportPaths.includes(path)) failures.push(`unexpected native HTTP import in ${path}`);
}
if (!allowedNetworkImportPaths.every((path) => networkImportPaths.includes(path))) {
  failures.push('expected AI/speech transport modules are missing their explicit HTTP boundary');
}

/* MCP over HTTP.
 *
 * This is the command that makes an outbound request the webview asked for, so the invariant that
 * matters is the shape of its input: an origin plus a path, never a URL. If a `url` parameter ever
 * appears here, the approved list stops being the thing that decides where a request goes, and the
 * whole design in docs/MCP-HTTP-ALLOWLIST-DESIGN.md quietly means nothing. */
const httpMcpPermissions = ['allow-mcp-http-hosts', 'allow-mcp-http-approve', 'allow-mcp-http-forget', 'allow-mcp-http-request'];
for (const permission of httpMcpPermissions) {
  if (!permissions.includes(permission)) failures.push(`capabilities: missing MCP HTTP permission ${permission}`);
}
const mcpHttp = (await text('src-tauri/src/mcp_http.rs')).split('#[cfg(test)]')[0];
// The signature must take an origin and a path. A `url` parameter is the regression this guards.
forbidMatch('MCP HTTP command takes a URL', mcpHttp, /fn\s+\w+\s*\([^)]*\burl\s*:\s*&?\s*str/u);
forbidMatch('MCP HTTP follows redirects', mcpHttp, /Policy::(limited|default)/u);
forbidMatch('MCP HTTP accepts a non-POST method', mcpHttp, /Method::(PUT|DELETE|PATCH)/u);
// A request that is not checked against the approved list before it is sent is the whole bug.
requireMatch('MCP HTTP approval check', mcpHttp, /if\s*!is_approved\(/u);
requireMatch('MCP HTTP no-redirect policy', mcpHttp, /redirect::Policy::none\(\)/u);
const libRs = await text('src-tauri/src/lib.rs');
for (const command of ['mcp_http_hosts', 'mcp_http_approve', 'mcp_http_forget', 'mcp_http_request']) {
  if (!libRs.includes(command)) failures.push(`lib.rs: MCP HTTP command ${command} is not registered`);
}
// The webview half must never build its own URL for this path either.
const transport = await text('src/mcp-transport.ts');
forbidMatch('webview composes an MCP HTTP URL', transport, /`\$\{origin\}/u);

warnings.push('This is a static boundary audit, not a penetration test or Windows ACL/reparse-point race test.');
warnings.push('The Ollama loopback capability does not prove that a cloud model is not selected by the local provider.');

if (failures.length) {
  console.error('Static security audit FAILED');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log('Static security audit passed: CSP, capability scope, forbidden dynamic HTML/code patterns (including innerHTML), Markdown DOM boundary, HTTP import boundaries and the MCP process boundary.');
}
for (const warning of warnings) console.log(`Warning: ${warning}`);
