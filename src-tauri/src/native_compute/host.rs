//! Native compute host supervision primitives.
//!
//! This module deliberately depends on `std` only so it can be compiled and
//! tested standalone:
//!
//! `rustc --edition 2021 --test src-tauri/src/native_compute/host.rs`

use std::env;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

pub const MAX_HOST_LINE_BYTES: usize = 65_536;

pub fn validate_host_line(line: &str) -> Result<(), String> {
    if line.is_empty() {
        return Err("host line must not be empty".into());
    }
    if line.len() > MAX_HOST_LINE_BYTES {
        return Err(format!("host line exceeds {MAX_HOST_LINE_BYTES} bytes"));
    }
    if line.contains('\n') || line.contains('\r') {
        return Err("host line must not contain newline characters".into());
    }
    Ok(())
}

fn split_host_and_port(authority: &str) -> Result<(&str, Option<&str>), String> {
    if authority.starts_with('[') {
        let Some(close) = authority.find(']') else {
            return Err("orchestrator URL has an invalid IPv6 host".into());
        };
        let host = &authority[..=close];
        if host.len() <= 2 {
            return Err("orchestrator URL has an invalid IPv6 host".into());
        }
        let remainder = &authority[close + 1..];
        if remainder.is_empty() {
            return Ok((host, None));
        }
        let Some(port) = remainder.strip_prefix(':') else {
            return Err("orchestrator URL has an invalid host".into());
        };
        return Ok((host, Some(port)));
    }
    if authority.contains('[') || authority.contains(']') {
        return Err("orchestrator URL has an invalid host".into());
    }
    let mut parts = authority.split(':');
    let host = parts.next().unwrap_or("");
    let port = parts.next();
    if parts.next().is_some() {
        return Err("orchestrator URL has an invalid host".into());
    }
    Ok((host, port))
}

pub fn validate_orchestrator_url(url: &str) -> Result<(), String> {
    if url.is_empty() {
        return Err("orchestrator URL must not be empty".into());
    }
    if url.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
        return Err("orchestrator URL must not contain whitespace or control characters".into());
    }
    let (is_https, rest) = if let Some(rest) = url.strip_prefix("https://") {
        (true, rest)
    } else if let Some(rest) = url.strip_prefix("http://") {
        (false, rest)
    } else {
        return Err("orchestrator URL must start with https:// (http:// is allowed only for loopback hosts)".into());
    };
    if rest.contains('?') || rest.contains('#') {
        return Err("orchestrator URL must not include a query or fragment".into());
    }
    let authority = match rest.split_once('/') {
        Some((authority, _)) => authority,
        None => rest,
    };
    if authority.is_empty() {
        return Err("orchestrator URL is missing a host".into());
    }
    if authority.contains('@') {
        return Err("orchestrator URL must not include credentials".into());
    }
    let (host, port) = split_host_and_port(authority)?;
    if let Some(port) = port {
        if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err("orchestrator URL port must be numeric".into());
        }
    }
    if host.is_empty() {
        return Err("orchestrator URL is missing a host".into());
    }
    let loopback = host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "[::1]";
    if !is_https && !loopback {
        return Err(
            "http:// orchestrator URLs are only allowed for localhost, 127.0.0.1, or [::1]".into(),
        );
    }
    Ok(())
}

pub fn validate_site_id(id: &str) -> Result<(), String> {
    let length = id.chars().count();
    if length == 0 || length > 128 {
        return Err("site ID must be 1..=128 characters".into());
    }
    if id.chars().any(|ch| ch.is_control()) {
        return Err("site ID must not contain control characters".into());
    }
    Ok(())
}

pub fn toml_escape(value: &str) -> Result<String, String> {
    let mut escaped = String::with_capacity(value.len());
    for ch in value.chars() {
        let code = ch as u32;
        if code < 0x20 || code == 0x7f {
            return Err("value must not contain control characters".into());
        }
        match ch {
            '\\' => escaped.push_str("\\\\"),
            '"' => escaped.push_str("\\\""),
            _ => escaped.push(ch),
        }
    }
    Ok(escaped)
}

pub fn render_crowd_toml(
    orchestrator_url: &str,
    site_id: &str,
    participate: bool,
    capabilities: &[String],
) -> Result<String, String> {
    validate_orchestrator_url(orchestrator_url)?;
    validate_site_id(site_id)?;
    let url = toml_escape(orchestrator_url)?;
    let site = toml_escape(site_id)?;
    let image_process = capabilities
        .iter()
        .any(|capability| capability == "image-process");
    Ok(format!(
    "orchestrator_url = \"{url}\"\nsite_id = \"{site}\"\nparticipate = {participate}\n\n[execution]\nimage_process = {image_process}\nmemory_limit_mb = 512\nmax_timeout_ms = 120000\n"
  ))
}

fn executable_name(program: &str) -> String {
    if cfg!(windows) && !program.to_ascii_lowercase().ends_with(".exe") {
        format!("{program}.exe")
    } else {
        program.to_string()
    }
}

pub fn resolve_program(dir: &Path, program: &str) -> Option<PathBuf> {
    let candidate = dir.join(executable_name(program));
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

pub fn resolve_node(dir: &Path) -> Option<PathBuf> {
    resolve_program(dir, "node")
}

fn wait_with_timeout(child: &mut Child, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => {}
            Err(_) => return false,
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[derive(Default)]
pub struct Registry {
    crowd: Option<Child>,
    unkernel: Option<Child>,
}

impl Registry {
    fn reap(slot: &mut Option<Child>) -> Option<u32> {
        let (pid, clear) = match slot.as_mut() {
            None => return None,
            Some(child) => match child.try_wait() {
                Ok(Some(_)) => (None, true),
                Ok(None) => (Some(child.id()), false),
                Err(_) => (Some(child.id()), false),
            },
        };
        if clear {
            *slot = None;
        }
        pid
    }

    pub fn crowd_pid(&mut self) -> Option<u32> {
        Self::reap(&mut self.crowd)
    }

    pub fn unkernel_pid(&mut self) -> Option<u32> {
        Self::reap(&mut self.unkernel)
    }

    pub fn set_crowd(&mut self, child: Child) -> Result<(), String> {
        if self.crowd_pid().is_some() {
            return Err("Crowd native node is already running".into());
        }
        self.crowd = Some(child);
        Ok(())
    }

    pub fn set_unkernel(&mut self, child: Child) -> Result<(), String> {
        if self.unkernel_pid().is_some() {
            return Err("Unkernel native host is already running".into());
        }
        self.unkernel = Some(child);
        Ok(())
    }

    pub fn stop_crowd(&mut self) -> Result<(), String> {
        if let Some(mut child) = self.crowd.take() {
            #[cfg(unix)]
            {
                let _ = Command::new("kill")
                    .arg("-TERM")
                    .arg(child.id().to_string())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                if !wait_with_timeout(&mut child, Duration::from_secs(5)) {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            #[cfg(not(unix))]
            {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        Ok(())
    }

    pub fn stop_unkernel(&mut self) -> Result<(), String> {
        if let Some(mut child) = self.unkernel.take() {
            if let Some(stdin) = child.stdin.as_mut() {
                let _ = stdin.write_all(b"{\"id\":0,\"method\":\"shutdown\",\"params\":{}}\n");
                let _ = stdin.flush();
            }
            let _ = child.stdin.take();
            if !wait_with_timeout(&mut child, Duration::from_secs(6)) {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        Ok(())
    }

    pub fn stop_all(&mut self) {
        let _ = self.stop_crowd();
        let _ = self.stop_unkernel();
    }

    pub fn write_unkernel_line(&mut self, line: &str) -> Result<(), String> {
        validate_host_line(line)?;
        if self.unkernel_pid().is_none() {
            return Err("Unkernel native host is not running".into());
        }
        let child = self
            .unkernel
            .as_mut()
            .ok_or_else(|| "Unkernel native host is not running".to_string())?;
        let stdin = child
            .stdin
            .as_mut()
            .ok_or_else(|| "Unkernel native host stdin is not available".to_string())?;
        stdin
            .write_all(line.as_bytes())
            .map_err(|error| format!("failed to write to unkernel host: {error}"))?;
        stdin
            .write_all(b"\n")
            .map_err(|error| format!("failed to write newline to unkernel host: {error}"))?;
        stdin
            .flush()
            .map_err(|error| format!("failed to flush unkernel host stdin: {error}"))?;
        Ok(())
    }
}

pub fn spawn_crowd(binary: &Path, config_path: &Path, log_path: &Path) -> Result<Child, String> {
    if let Some(parent) = log_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create log directory: {error}"))?;
    }
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|error| format!("failed to open crowd log: {error}"))?;
    let stdout_log = log
        .try_clone()
        .map_err(|error| format!("failed to clone crowd log handle: {error}"))?;
    Command::new(binary)
        .arg("--config")
        .arg(config_path)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout_log))
        .stderr(Stdio::from(log))
        .spawn()
        .map_err(|error| format!("failed to spawn crowd native node: {error}"))
}

pub fn spawn_unkernel_host(
    node: &Path,
    host_script: &Path,
    data_dir: &Path,
    log_path: &Path,
) -> Result<Child, String> {
    fs::create_dir_all(data_dir)
        .map_err(|error| format!("failed to create unkernel data directory: {error}"))?;
    if let Some(parent) = log_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create log directory: {error}"))?;
    }
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|error| format!("failed to open unkernel log: {error}"))?;
    let mut command = Command::new(node);
    command.arg(host_script);
    if let Some(parent) = host_script.parent() {
        command.current_dir(parent);
    }
    command
        .env("FLAXIA_NATIVE_DATA_DIR", data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::from(log));
    command
        .spawn()
        .map_err(|error| format!("failed to spawn unkernel native host: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0);
            let path = env::temp_dir().join(format!(
                "flaxia-native-compute-{}-{label}-{sequence}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create temp directory");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn validates_host_lines() {
        assert!(validate_host_line("ping").is_ok());
        assert!(validate_host_line(&"a".repeat(MAX_HOST_LINE_BYTES)).is_ok());
        assert!(validate_host_line("").is_err());
        assert!(validate_host_line(&"a".repeat(MAX_HOST_LINE_BYTES + 1)).is_err());
        assert!(validate_host_line("one\ntwo").is_err());
        assert!(validate_host_line("one\rtwo").is_err());
    }

    #[test]
    fn validates_orchestrator_urls() {
        assert!(validate_orchestrator_url("https://crowd.example.com").is_ok());
        assert!(validate_orchestrator_url("https://crowd.example.com/api").is_ok());
        assert!(validate_orchestrator_url("https://crowd.example.com:8443/api").is_ok());
        assert!(validate_orchestrator_url("http://localhost:8080").is_ok());
        assert!(validate_orchestrator_url("http://127.0.0.1:8080").is_ok());
        assert!(validate_orchestrator_url("http://[::1]:8080").is_ok());
        assert!(validate_orchestrator_url("https://[::1]:8443/api").is_ok());

        assert!(validate_orchestrator_url("").is_err());
        assert!(validate_orchestrator_url("ftp://example.com").is_err());
        assert!(validate_orchestrator_url("http://example.com").is_err());
        assert!(validate_orchestrator_url("http://127.0.0.1.evil.com").is_err());
        assert!(validate_orchestrator_url("https://").is_err());
        assert!(validate_orchestrator_url("https:///path").is_err());
        assert!(validate_orchestrator_url("https://user@example.com").is_err());
        assert!(validate_orchestrator_url("https://example.com/path?x=1").is_err());
        assert!(validate_orchestrator_url("https://example.com/#frag").is_err());
        assert!(validate_orchestrator_url(" https://example.com").is_err());
        assert!(validate_orchestrator_url("https://example.com ").is_err());
        assert!(validate_orchestrator_url("https://example.com/a b").is_err());
        assert!(validate_orchestrator_url("https://example.com:port").is_err());
        assert!(validate_orchestrator_url("https://example.com:").is_err());
        assert!(validate_orchestrator_url("https://[::1").is_err());
    }

    #[test]
    fn validates_site_ids() {
        assert!(validate_site_id("site-1").is_ok());
        assert!(validate_site_id(&"a".repeat(128)).is_ok());
        assert!(validate_site_id("").is_err());
        assert!(validate_site_id(&"a".repeat(129)).is_err());
        assert!(validate_site_id("bad\nsite").is_err());
    }

    #[test]
    fn escapes_toml_values() {
        assert_eq!(toml_escape("plain").expect("plain"), "plain");
        assert_eq!(toml_escape("a\\b\"c").expect("escaped"), "a\\\\b\\\"c");
        assert!(toml_escape("line\nbreak").is_err());
        assert!(toml_escape("\u{7f}").is_err());
        assert!(toml_escape("\t").is_err());
    }

    #[test]
    fn renders_crowd_toml_exactly() {
        let capabilities = vec!["image-process".to_string(), "rendering".to_string()];
        let rendered = render_crowd_toml(
            "https://crowd.example.com/api",
            "site-1",
            true,
            &capabilities,
        )
        .expect("render crowd toml");
        let expected = concat!(
            "orchestrator_url = \"https://crowd.example.com/api\"\n",
            "site_id = \"site-1\"\n",
            "participate = true\n",
            "\n",
            "[execution]\n",
            "image_process = true\n",
            "memory_limit_mb = 512\n",
            "max_timeout_ms = 120000\n",
        );
        assert_eq!(rendered, expected);

        let without_image = render_crowd_toml("http://localhost:8080", "a\"b\\c", false, &[])
            .expect("render crowd toml without image process");
        let expected_without_image = concat!(
            "orchestrator_url = \"http://localhost:8080\"\n",
            "site_id = \"a\\\"b\\\\c\"\n",
            "participate = false\n",
            "\n",
            "[execution]\n",
            "image_process = false\n",
            "memory_limit_mb = 512\n",
            "max_timeout_ms = 120000\n",
        );
        assert_eq!(without_image, expected_without_image);

        assert!(render_crowd_toml("http://example.com", "site-1", true, &capabilities).is_err());
        assert!(render_crowd_toml("https://crowd.example.com", "", true, &capabilities).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn resolves_bundled_programs_from_dir() {
        use std::os::unix::fs::PermissionsExt;

        let staged = TempDir::new("staged");
        let node = staged.path().join("node");
        fs::write(&node, b"#!/bin/sh\n").expect("write fake node");
        let mut permissions = fs::metadata(&node).expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&node, permissions).expect("chmod fake node");

        let empty = TempDir::new("empty");

        assert_eq!(resolve_node(staged.path()), Some(node.clone()));
        assert_eq!(resolve_node(empty.path()), None);
        assert_eq!(resolve_program(staged.path(), "node"), Some(node));
        assert_eq!(resolve_program(staged.path(), "missing"), None);
    }

    #[cfg(unix)]
    #[test]
    fn stops_crowd_with_sigterm_gracefully() {
        let mut registry = Registry::default();
        let child = Command::new("sh")
            .arg("-c")
            .arg("sleep 30 & child=$!; trap 'kill \"$child\" 2>/dev/null; exit 0' TERM; wait \"$child\"")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn term-responsive child");
        registry.set_crowd(child).expect("set crowd");
        thread::sleep(Duration::from_millis(150));
        let started = Instant::now();
        registry.stop_crowd().expect("stop crowd");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "graceful Crowd stop took {:?}",
            started.elapsed()
        );
        assert!(registry.crowd_pid().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn stops_unkernel_through_stdin_shutdown() {
        let mut registry = Registry::default();
        let child = Command::new("sh")
            .arg("-c")
            .arg("read line; exit 0")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn stdin-reading child");
        registry.set_unkernel(child).expect("set unkernel");
        let started = Instant::now();
        registry.stop_unkernel().expect("stop unkernel");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "graceful unkernel stop took {:?}",
            started.elapsed()
        );
        assert!(registry.unkernel_pid().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn registry_tracks_and_stops_children() {
        let mut registry = Registry::default();
        assert!(registry.crowd_pid().is_none());

        let child = Command::new("sh")
            .arg("-c")
            .arg("sleep 30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sleep");
        registry.set_crowd(child).expect("set crowd");
        assert!(registry.crowd_pid().is_some());

        let duplicate = Command::new("sh")
            .arg("-c")
            .arg("exit 0")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn duplicate");
        let conflict = registry.set_crowd(duplicate).expect_err("duplicate crowd");
        assert!(conflict.contains("already running"));

        registry.stop_crowd().expect("stop crowd");
        assert!(registry.crowd_pid().is_none());
        registry.stop_crowd().expect("stop absent crowd");
    }

    #[cfg(unix)]
    #[test]
    fn registry_writes_unkernel_lines() {
        use std::io::{BufRead, BufReader};

        let mut registry = Registry::default();
        assert!(registry.write_unkernel_line("ping").is_err());

        let child = Command::new("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn cat");
        registry.set_unkernel(child).expect("set unkernel");
        assert!(registry.write_unkernel_line("").is_err());
        registry.write_unkernel_line("ping").expect("write line");

        let mut stdout = registry
            .unkernel
            .as_mut()
            .and_then(|process| process.stdout.take())
            .expect("stdout");
        let mut line = String::new();
        BufReader::new(&mut stdout)
            .read_line(&mut line)
            .expect("read line");
        assert_eq!(line, "ping\n");

        registry.stop_unkernel().expect("stop unkernel");
        assert!(registry.unkernel_pid().is_none());
        registry.stop_all();
    }
}
