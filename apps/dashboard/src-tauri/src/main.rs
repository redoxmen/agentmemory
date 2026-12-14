#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use serde::Serialize;
use serde_json::Value;

#[derive(Serialize)]
struct ApiReply {
    status: u16,
    body: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeInfo {
    available: bool,
    node_path: Option<String>,
    bridge_path: Option<String>,
    package_root: Option<String>,
    reason: Option<String>,
}

fn data_dir() -> PathBuf {
    if let Ok(value) = env::var("AGENTMEMORY_DATA_DIR") {
        if !value.trim().is_empty() {
            return PathBuf::from(value);
        }
    }
    match env::var("LOCALAPPDATA") {
        Ok(base) => Path::new(&base).join("AgentMemory"),
        Err(_) => PathBuf::from(".agentmemory"),
    }
}

/// Reads the runtime file the backend writes while it runs. Only the port is
/// used; the instance secret in that file never leaves Rust.
fn runtime_api_port() -> Option<u16> {
    let runtime = fs::read_to_string(data_dir().join("runtime.json")).ok()?;
    let value = serde_json::from_str::<Value>(&runtime).ok()?;
    let port = value.get("port").and_then(Value::as_u64)?;
    if port > 0 && port < 65_536 {
        Some(port as u16)
    } else {
        None
    }
}

fn backend_ready() -> bool {
    match runtime_api_port() {
        Some(port) => TcpStream::connect_timeout(
            &format!("127.0.0.1:{port}").parse().unwrap(),
            Duration::from_millis(200),
        )
        .is_ok(),
        None => false,
    }
}

/// Starts the packaged backend once. The backend's own lock makes a second
/// start harmless: it exits with code 3. Closing the window never stops it.
fn start_backend() {
    if backend_ready() {
        return;
    }
    let root = match env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) {
        Some(root) => root,
        None => return,
    };
    let node = root.join("runtime").join("node.exe");
    let backend = root.join("app").join("backend.cjs");
    if !node.is_file() || !backend.is_file() {
        return;
    }
    let mut command = Command::new(node);
    command
        .arg(backend)
        .current_dir(&root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    if command.spawn().is_err() {
        return;
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if backend_ready() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn api_port() -> u16 {
    let runtime = fs::read_to_string(data_dir().join("runtime.json")).ok();
    if let Some(text) = runtime {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            if let Some(port) = value.get("port").and_then(Value::as_u64) {
                if port > 0 && port < 65_536 {
                    return port as u16;
                }
            }
        }
    }
    env::var("AGENTMEMORY_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(4765)
}

fn admin_token() -> Result<String, String> {
    let file = data_dir().join("admin-token");
    let token = fs::read_to_string(&file)
        .map_err(|_| format!("The admin token is missing at {}. Start AgentMemory once to create it.", file.display()))?;
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("The admin token file is empty.".into());
    }
    Ok(token)
}

/// Local API paths only. This command is not a general HTTP client.
fn validate_path(path: &str) -> Result<(), String> {
    if !path.starts_with("/api/v1/") {
        return Err("Only /api/v1/ paths are allowed.".into());
    }
    if path.len() > 2048 || path.chars().any(|c| c.is_whitespace() || c == '\r' || c == '\n') {
        return Err("The request path is not valid.".into());
    }
    Ok(())
}

fn decode_chunked(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut rest = bytes;
    loop {
        let line_end = rest
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or("The response ended inside a chunk header.")?;
        let size_text = std::str::from_utf8(&rest[..line_end]).map_err(|_| "Bad chunk header")?;
        let size_text = size_text.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16).map_err(|_| "Bad chunk size")?;
        rest = &rest[line_end + 2..];
        if size == 0 {
            return Ok(out);
        }
        if rest.len() < size {
            return Err("The response ended inside a chunk.".into());
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size..];
        if rest.starts_with(b"\r\n") {
            rest = &rest[2..];
        }
    }
}

fn send(method: &str, path: &str, payload: &[u8]) -> Result<ApiReply, String> {
    let token = admin_token()?;
    let port = api_port();
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .map_err(|_| "The AgentMemory backend is not reachable.".to_string())?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(45)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\
Content-Type: application/json\r\nContent-Length: {length}\r\nAccept: application/json\r\n\
Connection: close\r\n\r\n",
        length = payload.len()
    );
    stream
        .write_all(head.as_bytes())
        .and_then(|_| stream.write_all(payload))
        .map_err(|_| "Could not send the request to the backend.".to_string())?;

    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .map_err(|_| "The backend did not answer in time.".to_string())?;

    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or("The backend sent a malformed response.")?;
    let headers = String::from_utf8_lossy(&raw[..split]).to_string();
    let body_bytes = &raw[split + 4..];

    let status = headers
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or("The backend sent a response without a status.")?;

    let chunked = headers
        .lines()
        .any(|line| line.to_ascii_lowercase().starts_with("transfer-encoding:") && line.to_ascii_lowercase().contains("chunked"));
    let body = if chunked { decode_chunked(body_bytes)? } else { body_bytes.to_vec() };

    let text = String::from_utf8_lossy(&body);
    let value = if text.trim().is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&text).unwrap_or_else(|_| Value::String(text.chars().take(500).collect()))
    };
    Ok(ApiReply { status, body: value })
}

#[tauri::command]
fn api_request(method: String, path: String, body: Option<Value>) -> Result<ApiReply, String> {
    validate_path(&path)?;
    let method = method.to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "PATCH" | "PUT" | "DELETE") {
        return Err("This method is not allowed.".into());
    }
    let payload = match body {
        Some(value) if value.is_null() => Vec::new(),
        Some(value) => serde_json::to_vec(&value).map_err(|_| "The request body is not valid JSON.")?,
        None => Vec::new(),
    };
    send(&method, &path, &payload)
}

/// The packaged layout is package_root\runtime\node.exe and
/// package_root\app\bridge.cjs. Nothing is returned unless both files exist.
#[tauri::command]
fn bridge_info() -> BridgeInfo {
    let root = env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .unwrap_or_default();
    let node = root.join("runtime").join("node.exe");
    let bridge = root.join("app").join("bridge.cjs");
    if node.is_file() && bridge.is_file() {
        BridgeInfo {
            available: true,
            node_path: Some(node.display().to_string()),
            bridge_path: Some(bridge.display().to_string()),
            package_root: Some(root.display().to_string()),
            reason: None,
        }
    } else {
        BridgeInfo {
            available: false,
            node_path: None,
            bridge_path: None,
            package_root: None,
            reason: Some(
                "The packaged Node runtime or bridge entry is not next to the dashboard executable. \
Use the packaged build, not a development build.".into(),
            ),
        }
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|_app| {
            start_backend();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![api_request, bridge_info])
        .run(tauri::generate_context!())
        .expect("error while running AgentMemory");
}
