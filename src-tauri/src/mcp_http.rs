//! HTTP MCP transport into the Rust half: approval storage plus one bounded request.
//!
//! Why this exists, in one sentence: the webview cannot reach an arbitrary HTTP MCP endpoint
//! (tauri-plugin-http's capability scope and the CSP `connect-src` directive both refuse it), so the
//! request has to leave from here and return over IPC. `docs/MCP-HTTP-ALLOWLIST-DESIGN.md` records
//! the trade that makes this acceptable — a containment guarantee becomes a consent guarantee — and
//! the invariants below are what keep the trade honest.
//!
//! The rules enforced here, because the webview cannot be trusted to enforce them on itself:
//!  * The caller names a **host already in the approved list**, and a path. It cannot name a scheme,
//!    a port, or a host it did not get from `mcp_http_hosts`. A URL string is refused outright.
//!  * An approval is a whole origin compared as a string. No prefixes, no suffixes, no patterns —
//!    `notes.example.evil.test` must not match `notes.example`, and the only way to guarantee that is
//!    to compare the entire origin.
//!  * Requests are POST only, carry no credentials, and never follow a redirect. A redirect is an
//!    origin change dressed up as a success, and following one would leave the approved list behind.
//!  * Request and response bodies are bounded, and the timeout is the same one the stdio transport
//!    uses. A server that never answers must not hold a connection open indefinitely.
//!
//! The origin *parsing* rules live in `src/mcp-http.ts` and are tested there (15 cases covering
//! default ports, lookalike hosts, credentials and scheme handling). Duplicating a URL parser in two
//! languages is how the two halves drift until one of them is wrong, so this module deliberately
//! consumes an already-normalised origin and re-checks only what it can check cheaply and
//! independently: that the string it was handed is an origin, not a URL with extras.

use std::time::Duration;

pub const MAX_HOSTS: usize = 16;
pub const MAX_ORIGIN_BYTES: usize = 2_048;
pub const MAX_PATH_BYTES: usize = 1_024;
pub const MAX_REQUEST_BYTES: usize = 512 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 256 * 1024;
pub const TIMEOUT_SECONDS: u64 = 30;

/// Serialises access to the approval file; the file itself is tiny and read on demand.
static APPROVALS: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// An origin is `scheme://host:port` and nothing else.
///
/// This is a shape check, not a parser: it rejects a path, a query, a fragment, credentials, and any
/// scheme other than http/https. Because the value comes from `parseMcpOrigin` in the webview, this
/// function's job is to make sure nothing *else* was substituted on the way here.
pub fn validate_origin(origin: &str) -> Result<(), String> {
    if origin.is_empty() {
        return Err("An MCP address is required.".into());
    }
    if origin.len() > MAX_ORIGIN_BYTES {
        return Err("That MCP address is too long.".into());
    }
    let (scheme, rest) = origin
        .split_once("://")
        .ok_or_else(|| "An MCP address must start with http:// or https://.".to_string())?;
    if scheme != "http" && scheme != "https" {
        return Err("Only http and https MCP servers can be approved.".into());
    }
    // Everything after the scheme must be host:port, with no path, query, fragment or credentials.
    if rest.is_empty() || rest.contains('/') || rest.contains('?') || rest.contains('#') || rest.contains('@') {
        return Err("An MCP address must be a bare origin such as http://127.0.0.1:9000.".into());
    }
    let (host, port) = rest
        .rsplit_once(':')
        .ok_or_else(|| "An MCP address must include an explicit port.".to_string())?;
    if host.is_empty() {
        return Err("An MCP address must include a host.".into());
    }
    // A missing port is the bypass this check exists for: `example.com` and `example.com:443` would
    // otherwise both be approvable and only one of them normalised.
    if port.is_empty() || !port.chars().all(|character| character.is_ascii_digit()) {
        return Err("An MCP address must include a numeric port.".into());
    }
    if port.parse::<u16>().is_err() {
        return Err("That port is out of range.".into());
    }
    Ok(())
}

/// A path on an approved origin. Absolute, no scheme, no authority, no traversal.
pub fn validate_path(path: &str) -> Result<(), String> {
    if path.len() > MAX_PATH_BYTES {
        return Err("That MCP path is too long.".into());
    }
    if !path.starts_with('/') {
        return Err("An MCP path must start with '/'.".into());
    }
    // `..` and `.` segments are not wrong on their own, but accepting them means accepting that the
    // server decides where the request lands. Refusing keeps the target a literal string.
    if path.split('/').any(|segment| segment == ".." || segment == ".") {
        return Err("An MCP path cannot contain '.' or '..' segments.".into());
    }
    if path.contains('\\') || path.contains('#') || path.contains(' ') {
        return Err("An MCP path cannot contain backslashes, fragments or spaces.".into());
    }
    Ok(())
}

/// True when `origin` is currently approved. Whole-string comparison, case-insensitive on scheme and
/// host because origins are case-insensitive there, and exact on the port.
pub fn is_approved(approved: &[String], origin: &str) -> bool {
    let wanted = origin.to_ascii_lowercase();
    approved.iter().any(|entry| entry.to_ascii_lowercase() == wanted)
}

/// Refuse anything the webview should not have been able to ask for.
pub fn check_request(approved: &[String], origin: &str, path: &str, body: &str) -> Result<(), String> {
    validate_origin(origin)?;
    validate_path(path)?;
    if body.len() > MAX_REQUEST_BYTES {
        return Err(format!(
            "An MCP request is limited to {} KiB.",
            MAX_REQUEST_BYTES / 1024
        ));
    }
    if !is_approved(approved, origin) {
        return Err("This MCP server's address is not in the approved list.".into());
    }
    Ok(())
}

/// The HTTP client. One instance for the app: reqwest pools connections, and building a client per
/// request would pay for the TLS roots on every tool call.
///
/// Deliberately the *async* client. The `blocking` client needs reqwest's `blocking` feature, which
/// pulls `futures-channel` and `futures-util` into the dependency graph — crates this lockfile does
/// not carry for reqwest, so `--locked` would refuse to build. Every caller is already an async
/// command, so awaiting the future costs nothing and the feature set stays exactly what
/// tauri-plugin-http already enables.
fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: std::sync::OnceLock<Result<reqwest::Client, String>> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(TIMEOUT_SECONDS))
                // A redirect is an origin change the user did not approve.
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|error| format!("Could not create the HTTP client: {error}"))
        })
        .as_ref()
        .map_err(|error| error.clone())
}

/// Send one JSON-RPC frame to one approved endpoint and return the raw response body.
///
/// The response is text, not a parsed value: the protocol rules live in `src/mcp.ts` and parsing it
/// here would mean two implementations of the same framing rules.
pub async fn post(approved: &[String], origin: &str, path: &str, frame: &str) -> Result<String, String> {
    check_request(approved, origin, path, frame)?;
    let url = format!("{origin}{path}");
    let response = client()?
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "application/json, text/event-stream")
        .body(frame.to_string())
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                format!("The MCP server at {origin} did not answer within {TIMEOUT_SECONDS} seconds.")
            } else if error.is_redirect() {
                format!("The MCP server at {origin} tried to redirect, which is not allowed.")
            } else {
                format!("Could not reach the MCP server at {origin}: {error}")
            }
        })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("The MCP server at {origin} responded with HTTP {status}."));
    }
    let body = response
        .text()
        .await
        .map_err(|error| format!("Could not read the MCP response: {error}"))?;
    if body.len() > MAX_RESPONSE_BYTES {
        // Truncation would hand the protocol a half-frame and it would report a parse error that
        // hides the real cause. Refusing says what actually happened.
        return Err(format!(
            "The MCP response exceeded {} KiB and was discarded.",
            MAX_RESPONSE_BYTES / 1024
        ));
    }
    Ok(body)
}

/* --------------------------------------------------------------------------------------------- *
 * Approval storage
 *
 * The approvals live in one small JSON file beside the recovery journal. They are *not* secrets, but
 * they are consent, so a file that cannot be read is reported rather than silently treated as empty
 * — "all approvals vanished" and "you never approved anything" must not look the same.
 * --------------------------------------------------------------------------------------------- */

fn approvals_path(data_dir: &std::path::Path) -> std::path::PathBuf {
    data_dir.join("mcp-http-hosts.json")
}

/// Read the approved origins. A missing file is an empty list (first run); an unreadable or corrupt
/// file is an error, because quietly returning `[]` would revoke approvals without telling anyone.
pub fn load_approved(data_dir: &std::path::Path) -> Result<Vec<String>, String> {
    let _guard = APPROVALS.lock().map_err(|_| "The MCP approval list is unavailable.".to_string())?;
    let path = approvals_path(data_dir);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Could not read the MCP approval list: {error}")),
    };
    let parsed: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "The MCP approval list is not valid JSON and was not changed.".to_string())?;
    let Some(entries) = parsed.get("hosts").and_then(|value| value.as_array()) else {
        return Err("The MCP approval list has no hosts array and was not changed.".into());
    };
    let mut out = Vec::new();
    for entry in entries {
        let Some(origin) = entry.as_str() else { continue };
        // A stored entry that no longer validates is dropped rather than repaired into something the
        // user did not type; it would never match a request anyway.
        if validate_origin(origin).is_ok() && !is_approved(&out, origin) {
            out.push(origin.to_string());
            if out.len() == MAX_HOSTS {
                break;
            }
        }
    }
    Ok(out)
}

/// Replace the approval list. Written atomically so a crash cannot leave a half-written consent file.
pub fn save_approved(data_dir: &std::path::Path, origins: &[String]) -> Result<(), String> {
    let _guard = APPROVALS.lock().map_err(|_| "The MCP approval list is unavailable.".to_string())?;
    if origins.len() > MAX_HOSTS {
        return Err(format!("At most {MAX_HOSTS} MCP addresses can be approved."));
    }
    for origin in origins {
        validate_origin(origin)?;
    }
    std::fs::create_dir_all(data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    let body = serde_json::json!({ "hosts": origins });
    let text = serde_json::to_string_pretty(&body).map_err(|error| format!("Could not encode the MCP approval list: {error}"))?;
    let path = approvals_path(data_dir);
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, text).map_err(|error| format!("Could not write the MCP approval list: {error}"))?;
    std::fs::rename(&temporary, &path).map_err(|error| {
        let _ = std::fs::remove_file(&temporary);
        format!("Could not replace the MCP approval list: {error}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(text: &str) -> String {
        text.to_string()
    }

    #[test]
    fn origins_are_bare_and_http_only() {
        assert!(validate_origin("http://127.0.0.1:9000").is_ok());
        assert!(validate_origin("https://notes.example:443").is_ok());
        // A URL with a path is the shape a caller would send if it were allowed to name its target.
        assert!(validate_origin("http://127.0.0.1:9000/mcp").is_err());
        assert!(validate_origin("http://user:pass@127.0.0.1:9000").is_err());
        assert!(validate_origin("file:///etc/passwd").is_err());
        assert!(validate_origin("http://127.0.0.1").is_err(), "a missing port must not widen an approval");
        assert!(validate_origin("http://127.0.0.1:notaport").is_err());
        assert!(validate_origin("http://127.0.0.1:70000").is_err());
        assert!(validate_origin("").is_err());
    }

    #[test]
    fn paths_cannot_escape_the_origin() {
        assert!(validate_path("/mcp").is_ok());
        assert!(validate_path("/").is_ok());
        assert!(validate_path("mcp").is_err());
        assert!(validate_path("/../admin").is_err());
        assert!(validate_path("/a/./b").is_err());
        assert!(validate_path("/a b").is_err());
        assert!(validate_path("/a#frag").is_err());
    }

    #[test]
    fn approval_is_a_whole_origin_comparison() {
        let approved = vec![hex("https://notes.example:443")];
        assert!(is_approved(&approved, "https://notes.example:443"));
        // Case-insensitive where origins are case-insensitive.
        assert!(is_approved(&approved, "HTTPS://NOTES.EXAMPLE:443"));
        // Every one of these is a lookalike or a different service.
        assert!(!is_approved(&approved, "https://notes.example.evil.test:443"));
        assert!(!is_approved(&approved, "https://notes.example:444"));
        assert!(!is_approved(&approved, "http://notes.example:443"));
        assert!(!is_approved(&approved, "https://sub.notes.example:443"));
        assert!(!is_approved(&[], "https://notes.example:443"));
    }

    #[test]
    fn a_request_needs_approval_before_anything_else() {
        let approved = vec![hex("http://127.0.0.1:9000")];
        assert!(check_request(&approved, "http://127.0.0.1:9000", "/mcp", "{}").is_ok());
        let unapproved = check_request(&approved, "http://127.0.0.1:9001", "/mcp", "{}");
        assert!(unapproved.unwrap_err().contains("not in the approved list"));
        // The body limit is checked before the network is touched.
        let oversized = "x".repeat(MAX_REQUEST_BYTES + 1);
        assert!(check_request(&approved, "http://127.0.0.1:9000", "/mcp", &oversized).is_err());
    }

    #[test]
    fn approvals_round_trip_and_reject_corruption() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path();
        // First run: no file, no approvals, no error.
        assert_eq!(load_approved(path).expect("missing file is an empty list"), Vec::<String>::new());

        let origins = vec![hex("http://127.0.0.1:9000"), hex("https://notes.example:443")];
        save_approved(path, &origins).expect("save");
        assert_eq!(load_approved(path).expect("load"), origins);

        // Duplicates and junk are dropped on load instead of repaired.
        std::fs::write(
            approvals_path(path),
            r#"{"hosts":["http://127.0.0.1:9000","http://127.0.0.1:9000","file:///etc/passwd",42]}"#,
        )
        .expect("write");
        assert_eq!(load_approved(path).expect("load"), vec![hex("http://127.0.0.1:9000")]);

        // A corrupt file is an error, not an empty list: revoking consent silently would be worse
        // than refusing to start.
        std::fs::write(approvals_path(path), "not json").expect("write");
        assert!(load_approved(path).is_err());

        // Oversized lists are refused at the boundary.
        let too_many: Vec<String> = (0..=MAX_HOSTS).map(|index| format!("http://127.0.0.1:{}", 9000 + index)).collect();
        assert!(save_approved(path, &too_many).is_err());
    }
}
