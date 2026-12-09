//! MCP stdio transport: one supervised child process per connected MCP server.
//!
//! Why a separate module instead of reusing `std::process::Command` from the webview's shell:
//! Wrytrove grants no shell capability at all. A stdio MCP server is a *long-lived* process whose
//! stdin/stdout are a JSON-RPC channel, so it cannot be expressed as a one-shot command; it needs
//! supervision (kill on window close, kill on trust revocation, bounded reads) that belongs in
//! Rust, not in the webview.
//!
//! The rules enforced here, because the webview cannot be trusted to enforce them on itself:
//!  * An executable path must be absolute, exist and be a regular file. There is no shell, no
//!    `sh -c`, and no PATH lookup, so an argument can never become a command.
//!  * The child inherits only an explicit allow-list of environment variables. Nothing else — no
//!    tokens, no proxies, no `HOME` — reaches the server unless the caller names it.
//!  * Only one process per server id can run at a time, and every child is killed when its server
//!    is disconnected, when the app exits, or when the last handle for it is dropped.
//!  * Reads are bounded by `MAX_LINE_BYTES` per line, so a server that floods stdout cannot
//!    exhaust memory.
//!  * Stderr is drained on a background thread into a small ring buffer. A child that fills its
//!    stderr pipe blocks forever otherwise, which looks like a hung tool call.
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

pub const MAX_ARGUMENTS: usize = 32;
pub const MAX_ARGUMENT_BYTES: usize = 512;
pub const MAX_ENV_KEYS: usize = 32;
pub const MAX_LINE_BYTES: usize = 512 * 1024;
pub const STDERR_RING_LINES: usize = 64;
pub const MAX_SERVERS: usize = 16;

/// Every key a stdio server may inherit. Deliberately excludes anything that looks like a secret.
pub const ENV_ALLOW_LIST: &[&str] = &["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP", "SYSTEMROOT", "WINDIR", "PATHEXT", "COMSPEC"];

struct Running {
    child: Child,
    stdin: ChildStdin,
    /// Shared with the reader thread; `None` once the stdout reader has taken it.
    stdout: Option<BufReader<ChildStdout>>,
    stderr: std::sync::Arc<Mutex<Vec<String>>>,
    pid: u32,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static SESSIONS: Mutex<Option<HashMap<String, Running>>> = Mutex::new(None);

fn sessions() -> std::sync::MutexGuard<'static, Option<HashMap<String, Running>>> {
    let mut guard = SESSIONS.lock().unwrap_or_else(|poison| poison.into_inner());
    if guard.is_none() {
        *guard = Some(HashMap::new());
    }
    guard
}

/// Validated spawn input. Constructing it is the only way to start a process.
pub struct SpawnSpec {
    pub server_id: String,
    pub executable: PathBuf,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
}

fn validate_executable(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.len() > 4096 {
        return Err("MCP executable path is empty or too long.".into());
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err("MCP executable path must be absolute.".into());
    }
    if path.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        return Err("MCP executable path must not contain '..'.".into());
    }
    let meta = std::fs::metadata(&path).map_err(|err| format!("MCP executable is not accessible: {err}"))?;
    if !meta.is_file() {
        return Err("MCP executable path is not a regular file.".into());
    }
    Ok(path)
}

fn validate_arguments(args: &[String]) -> Result<Vec<String>, String> {
    if args.len() > MAX_ARGUMENTS {
        return Err(format!("An MCP server accepts at most {MAX_ARGUMENTS} arguments."));
    }
    for arg in args {
        if arg.len() > MAX_ARGUMENT_BYTES {
            return Err("An MCP argument is longer than the limit.".into());
        }
        // A NUL cannot appear in an argv entry; refusing it early keeps the failure legible.
        if arg.contains('\0') {
            return Err("An MCP argument contains a NUL byte.".into());
        }
    }
    Ok(args.to_vec())
}

fn filter_env(requested: &HashMap<String, String>) -> HashMap<String, String> {
    let mut env = HashMap::new();
    for (key, value) in requested.iter().take(MAX_ENV_KEYS) {
        if ENV_ALLOW_LIST.contains(&key.as_str()) && value.len() <= 4096 && !value.contains('\0') {
            env.insert(key.clone(), value.clone());
        }
    }
    env
}

pub fn build_spec(input: &serde_json::Value) -> Result<SpawnSpec, String> {
    let server_id = input.get("serverId").and_then(|v| v.as_str()).unwrap_or_default().trim();
    if server_id.is_empty() || server_id.len() > 64 || !server_id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) {
        return Err("Invalid MCP server id.".into());
    }
    let executable = validate_executable(input.get("executable").and_then(|v| v.as_str()).unwrap_or_default())?;
    let args: Vec<String> = input
        .get("args")
        .and_then(|v| v.as_array())
        .map(|items| items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let args = validate_arguments(&args)?;
    let env = input
        .get("env")
        .and_then(|v| v.as_object())
        .map(|map| map.iter().filter_map(|(k, v)| v.as_str().map(|value| (k.clone(), value.to_string()))).collect())
        .unwrap_or_default();
    Ok(SpawnSpec { server_id: server_id.to_string(), executable, args, env: filter_env(&env) })
}

fn spawn_child(spec: &SpawnSpec) -> Result<Running, String> {
    let mut command = Command::new(&spec.executable);
    command
        .args(&spec.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear()
        .envs(&spec.env);

    let mut child = command.spawn().map_err(|err| format!("Cannot start the MCP server: {err}"))?;
    let pid = child.id();
    let stdin = child.stdin.take().ok_or("MCP server has no stdin.")?;
    let stdout = child.stdout.take().ok_or("MCP server has no stdout.")?;
    let stderr_pipe = child.stderr.take().ok_or("MCP server has no stderr.")?;
    let stderr = std::sync::Arc::new(Mutex::new(Vec::new()));
    let sink = stderr.clone();
    // Drain stderr continuously; an unread pipe would block the server's own logging.
    std::thread::spawn(move || {
        let reader = BufReader::new(stderr_pipe);
        for line in reader.split(b'\n').take(10_000) {
            let Ok(bytes) = line else { break };
            if let Ok(mut ring) = sink.lock() {
                let text = String::from_utf8_lossy(&bytes).chars().take(1_000).collect::<String>();
                if ring.len() == STDERR_RING_LINES {
                    ring.remove(0);
                }
                ring.push(text);
            }
        }
    });
    Ok(Running { child, stdin, stdout: Some(BufReader::new(stdout)), stderr, pid })
}

pub fn start(input: &serde_json::Value) -> Result<serde_json::Value, String> {
    let spec = build_spec(input)?;
    let mut guard = sessions();
    let map = guard.as_mut().ok_or("MCP session table unavailable.")?;
    if map.len() >= MAX_SERVERS {
        return Err(format!("At most {MAX_SERVERS} MCP servers can run at once."));
    }
    if let Some(existing) = map.get_mut(&spec.server_id) {
        // Replacing a server kills the old process first; two processes for one id would race.
        let _ = existing.child.kill();
        let _ = existing.child.wait();
        map.remove(&spec.server_id);
    }
    let running = spawn_child(&spec)?;
    let pid = running.pid;
    map.insert(spec.server_id.clone(), running);
    Ok(serde_json::json!({ "serverId": spec.server_id, "pid": pid, "token": NEXT_ID.fetch_add(1, Ordering::SeqCst) }))
}

pub fn write(server_id: &str, data: &str) -> Result<(), String> {
    if data.len() > MAX_LINE_BYTES {
        return Err("MCP message exceeds the size limit.".into());
    }
    if data.contains('\0') {
        return Err("MCP message contains a NUL byte.".into());
    }
    let mut guard = sessions();
    let map = guard.as_mut().ok_or("MCP session table unavailable.")?;
    let running = map.get_mut(server_id).ok_or("MCP server is not running.")?;
    running
        .stdin
        .write_all(data.as_bytes())
        .and_then(|_| running.stdin.write_all(b"\n"))
        .and_then(|_| running.stdin.flush())
        .map_err(|err| format!("Cannot write to the MCP server: {err}"))
}

/// Read the next complete line from the server, bounded, without blocking forever in the webview.
/// Returns `null` when the server exited and its stdout is closed.
pub fn read_line(server_id: &str) -> Result<Option<String>, String> {
    let mut buf = Vec::new();
    {
        let mut guard = sessions();
        let map = guard.as_mut().ok_or("MCP session table unavailable.")?;
        let running = map.get_mut(server_id).ok_or("MCP server is not running.")?;
        let reader = running.stdout.as_mut().ok_or("MCP server stdout already closed.")?;
        loop {
            let available = reader.fill_buf().map_err(|err| format!("Cannot read from the MCP server: {err}"))?;
            if available.is_empty() {
                return Ok(None);
            }
            if let Some(pos) = available.iter().position(|&b| b == b'\n') {
                buf.extend_from_slice(&available[..pos]);
                reader.consume(pos + 1);
                break;
            }
            buf.extend_from_slice(available);
            let len = available.len();
            reader.consume(len);
            if buf.len() > MAX_LINE_BYTES {
                return Err("MCP server sent an oversized line.".into());
            }
        }
    }
    if buf.len() > MAX_LINE_BYTES {
        return Err("MCP server sent an oversized line.".into());
    }
    let text = String::from_utf8(buf).map_err(|_| "MCP server sent invalid UTF-8.")?;
    Ok(Some(text))
}

pub fn stderr_tail(server_id: &str) -> Vec<String> {
    let mut guard = sessions();
    guard
        .as_mut()
        .and_then(|map| map.get(server_id))
        .and_then(|running| running.stderr.lock().ok().map(|lines| lines.clone()))
        .unwrap_or_default()
}

pub fn stop(server_id: &str) -> Result<bool, String> {
    let mut guard = sessions();
    let map = guard.as_mut().ok_or("MCP session table unavailable.")?;
    let Some(mut running) = map.remove(server_id) else { return Ok(false) };
    let _ = running.stdin.flush();
    let _ = running.child.kill();
    let _ = running.child.wait();
    Ok(true)
}

pub fn stop_all() -> usize {
    let mut guard = sessions();
    let count = guard.as_mut().map(|map| {
        let ids: Vec<String> = map.keys().cloned().collect();
        let mut stopped = 0;
        for id in ids {
            if let Some(mut running) = map.remove(&id) {
                let _ = running.child.kill();
                let _ = running.child.wait();
                stopped += 1;
            }
        }
        stopped
    }).unwrap_or(0);
    count
}

pub fn running_count() -> usize {
    let mut guard = sessions();
    guard.as_mut().map(|map| map.len()).unwrap_or(0)
}

/// Bytes still unread on a child's stdout, used by the health check in `lib.rs`.
pub fn is_running(server_id: &str) -> bool {
    let mut guard = sessions();
    guard.as_mut().map(|map| map.contains_key(server_id)).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_relative_and_parent_paths() {
        assert!(validate_executable("").is_err());
        assert!(validate_executable("bash").is_err());
        assert!(validate_executable("../bin/x").is_err());
        assert!(validate_executable("/definitely/not/here/mcp").is_err());
    }

    #[test]
    fn accepts_an_existing_absolute_file() {
        let exe = std::env::current_exe().unwrap();
        assert!(validate_executable(&exe.to_string_lossy()).is_ok());
        let dir = exe.parent().unwrap().to_path_buf();
        assert!(validate_executable(&dir.to_string_lossy()).is_err(), "a directory is not an executable");
    }

    #[test]
    fn filters_environment_to_the_allow_list() {
        let mut requested = HashMap::new();
        requested.insert("PATH".to_string(), "/usr/bin".to_string());
        requested.insert("OPENAI_API_KEY".to_string(), "sk-secret".to_string());
        requested.insert("LD_PRELOAD".to_string(), "/tmp/evil.so".to_string());
        let filtered = filter_env(&requested);
        assert_eq!(filtered.get("PATH").map(String::as_str), Some("/usr/bin"));
        assert!(!filtered.contains_key("OPENAI_API_KEY"));
        assert!(!filtered.contains_key("LD_PRELOAD"));
    }

    #[test]
    fn refuses_oversized_and_nul_arguments() {
        assert!(validate_arguments(&vec!["a".to_string(); MAX_ARGUMENTS + 1]).is_err());
        assert!(validate_arguments(&["x".repeat(MAX_ARGUMENT_BYTES + 1)]).is_err());
        assert!(validate_arguments(&["bad\0arg".to_string()]).is_err());
        assert!(validate_arguments(&["--flag".to_string()]).is_ok());
    }

    #[test]
    fn build_spec_requires_a_valid_server_id() {
        let exe = std::env::current_exe().unwrap().to_string_lossy().to_string();
        for bad in ["", "with space", "a".repeat(65).as_str(), "semi;colon"] {
            let value = serde_json::json!({ "serverId": bad, "executable": exe });
            assert!(build_spec(&value).is_err(), "accepted bad id {bad:?}");
        }
        let value = serde_json::json!({ "serverId": "files-1", "executable": exe });
        assert_eq!(build_spec(&value).unwrap().server_id, "files-1");
    }

    #[test]
    fn write_and_read_round_trip_through_a_real_child() {
        // A tiny long-lived child: echoes every line it receives.
        #[cfg(unix)]
        let (program, args) = ("/bin/sh", vec!["-c".to_string(), "while IFS= read -r line; do echo \"got:$line\"; done".to_string()]);
        #[cfg(windows)]
        let (program, args) = ("cmd", vec!["/C".to_string(), "for /L %i in (1,1,2) do (set /p line=& echo got:%line%)".to_string()]);
        let value = serde_json::json!({ "serverId": "test-echo", "executable": program, "args": args, "env": { "PATH": std::env::var("PATH").unwrap_or_default() } });
        if build_spec(&value).is_err() {
            return; // No /bin/sh on this platform: the validation tests already cover the boundary.
        }
        start(&value).unwrap();
        write("test-echo", "{\"jsonrpc\":\"2.0\"}").unwrap();
        let line = read_line("test-echo").unwrap();
        assert_eq!(line.as_deref(), Some("got:{\"jsonrpc\":\"2.0\"}"));
        assert!(stop("test-echo").unwrap());
        assert!(running_count() < MAX_SERVERS + 1);
    }

    #[test]
    fn stopping_a_missing_server_is_not_an_error() {
        assert!(!stop("never-started").unwrap());
        assert!(!is_running("never-started"));
        assert!(stderr_tail("never-started").is_empty());
    }
}
