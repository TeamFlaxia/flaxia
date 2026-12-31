//! Tauri command layer for the native compute host (Crowd node + unkernel).

mod host;

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use tauri::{AppHandle, Emitter, Manager, State};

const UNKERNEL_EVENT: &str = "native-compute://unkernel";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHostStatusOut {
    pub available: bool,
    pub running: bool,
    pub capabilities: Vec<String>,
    pub version: Option<String>,
    pub detail: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeComputeStatusOut {
    pub crowd: NativeHostStatusOut,
    pub unkernel: NativeHostStatusOut,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCrowdStateOut {
    pub running: bool,
    pub pid: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrowdNativeStartConfig {
    pub orchestrator_url: String,
    pub site_id: String,
    pub participate: bool,
    #[serde(default)]
    pub capabilities: Vec<String>,
}

#[derive(Deserialize, Default)]
struct Manifest {
    crowd: Option<ManifestHost>,
    unkernel: Option<ManifestHost>,
    #[allow(dead_code)]
    node: Option<String>,
}

#[derive(Deserialize, Default)]
struct ManifestHost {
    version: Option<String>,
    #[serde(default)]
    capabilities: Vec<String>,
}

#[derive(Default)]
pub struct NativeComputeState {
    inner: Mutex<host::Registry>,
}

impl NativeComputeState {
    pub fn stop_all(&self) {
        if let Ok(mut registry) = self.inner.lock() {
            registry.stop_all();
        }
    }
}

fn unavailable_host_status() -> NativeHostStatusOut {
    NativeHostStatusOut {
        available: false,
        running: false,
        capabilities: Vec::new(),
        version: None,
        detail: None,
    }
}

fn unavailable_status() -> NativeComputeStatusOut {
    NativeComputeStatusOut {
        crowd: unavailable_host_status(),
        unkernel: unavailable_host_status(),
    }
}

fn compute_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Some(configured) = std::env::var_os("FLAXIA_NATIVE_COMPUTE_DIR") {
        if !configured.is_empty() {
            return Some(PathBuf::from(configured));
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidate = resource_dir.join("native-compute");
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    if let Ok(local_data_dir) = app.path().app_local_data_dir() {
        let candidate = local_data_dir.join("native-compute");
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

fn data_root(app: &AppHandle) -> PathBuf {
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("native-compute")
}

fn log_path(app: &AppHandle, name: &str) -> PathBuf {
    data_root(app).join(format!("{name}.log"))
}

fn theia_data_dir(app: &AppHandle) -> PathBuf {
    data_root(app).join("theia")
}

fn crowd_config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("native-compute")
        .join("node.toml")
}

fn read_manifest(dir: &Path) -> Manifest {
    match fs::read_to_string(dir.join("manifest.json")) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => Manifest::default(),
    }
}

fn build_status(app: &AppHandle, registry: &mut host::Registry) -> NativeComputeStatusOut {
    let dir = compute_dir(app);
    let manifest = dir.as_deref().map(read_manifest).unwrap_or_default();

    let crowd_available = dir
        .as_deref()
        .and_then(|path| host::resolve_program(path, "flaxia-node-native"))
        .is_some();
    let crowd_capabilities = manifest
        .crowd
        .as_ref()
        .map(|entry| entry.capabilities.clone())
        .filter(|capabilities| !capabilities.is_empty())
        .unwrap_or_else(|| {
            if crowd_available {
                vec!["image-process".to_string()]
            } else {
                Vec::new()
            }
        });
    let crowd = NativeHostStatusOut {
        available: crowd_available,
        running: registry.crowd_pid().is_some(),
        capabilities: crowd_capabilities,
        version: manifest
            .crowd
            .as_ref()
            .and_then(|entry| entry.version.clone()),
        detail: if crowd_available {
            None
        } else {
            Some("flaxia-node-native is not staged for this build".to_string())
        },
    };

    let unkernel_available = dir.as_deref().is_some_and(|path| {
        path.join("unkernel").join("host.mjs").is_file() && host::resolve_node(path).is_some()
    });
    let unkernel = NativeHostStatusOut {
        available: unkernel_available,
        running: registry.unkernel_pid().is_some(),
        capabilities: Vec::new(),
        version: manifest
            .unkernel
            .as_ref()
            .and_then(|entry| entry.version.clone()),
        detail: if unkernel_available {
            None
        } else {
            Some(
                "unkernel host or the bundled Node 26 runtime is not staged for this build"
                    .to_string(),
            )
        },
    };

    NativeComputeStatusOut { crowd, unkernel }
}

#[tauri::command]
pub fn native_compute_status(
    app: AppHandle,
    state: State<'_, NativeComputeState>,
) -> NativeComputeStatusOut {
    match state.inner.lock() {
        Ok(mut registry) => build_status(&app, &mut registry),
        Err(_) => unavailable_status(),
    }
}

#[tauri::command]
pub fn crowd_native_start(
    app: AppHandle,
    state: State<'_, NativeComputeState>,
    config: CrowdNativeStartConfig,
) -> Result<NativeCrowdStateOut, String> {
    let mut registry = state.inner.lock().map_err(|error| error.to_string())?;
    if let Some(pid) = registry.crowd_pid() {
        return Ok(NativeCrowdStateOut {
            running: true,
            pid: Some(pid),
        });
    }
    let binary = compute_dir(&app)
        .and_then(|dir| host::resolve_program(&dir, "flaxia-node-native"))
        .ok_or_else(|| "flaxia-node-native is not staged".to_string())?;
    let config_path = crowd_config_path(&app);
    let rendered = host::render_crowd_toml(
        &config.orchestrator_url,
        &config.site_id,
        config.participate,
        &config.capabilities,
    )?;
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create crowd config directory: {error}"))?;
    }
    fs::write(&config_path, rendered)
        .map_err(|error| format!("failed to write crowd config: {error}"))?;
    let child = host::spawn_crowd(&binary, &config_path, &log_path(&app, "crowd"))?;
    let pid = child.id();
    registry.set_crowd(child)?;
    Ok(NativeCrowdStateOut {
        running: true,
        pid: Some(pid),
    })
}

#[tauri::command]
pub fn crowd_native_stop(
    state: State<'_, NativeComputeState>,
) -> Result<NativeCrowdStateOut, String> {
    let mut registry = state.inner.lock().map_err(|error| error.to_string())?;
    registry.stop_crowd()?;
    Ok(NativeCrowdStateOut {
        running: false,
        pid: None,
    })
}

#[tauri::command]
pub fn unkernel_native_start(
    app: AppHandle,
    state: State<'_, NativeComputeState>,
) -> Result<NativeHostStatusOut, String> {
    let mut registry = state.inner.lock().map_err(|error| error.to_string())?;
    if registry.unkernel_pid().is_some() {
        return Ok(build_status(&app, &mut registry).unkernel);
    }
    let dir = compute_dir(&app)
        .ok_or_else(|| "native-compute staging directory is not available".to_string())?;
    let script = dir.join("unkernel").join("host.mjs");
    if !script.is_file() {
        return Err("unkernel host script is not staged".to_string());
    }
    let node = host::resolve_node(&dir).ok_or_else(|| {
        "The bundled Node 26 runtime is not staged; run build:desktop".to_string()
    })?;
    let mut child = host::spawn_unkernel_host(
        &node,
        &script,
        &theia_data_dir(&app),
        &log_path(&app, "unkernel"),
    )?;
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("unkernel host stdout is not available".to_string());
    };
    let app_for_thread = app.clone();
    let _ = thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            match line {
                Ok(line) => {
                    let _ = app_for_thread.emit(UNKERNEL_EVENT, line);
                }
                Err(_) => break,
            }
        }
        let _ = app_for_thread.emit(UNKERNEL_EVENT, "{\"event\":\"host-eof\"}");
    });
    registry.set_unkernel(child)?;
    Ok(build_status(&app, &mut registry).unkernel)
}

#[tauri::command]
pub fn unkernel_native_request(
    state: State<'_, NativeComputeState>,
    line: String,
) -> Result<(), String> {
    let mut registry = state.inner.lock().map_err(|error| error.to_string())?;
    registry.write_unkernel_line(&line)
}

#[tauri::command]
pub fn unkernel_native_stop(
    app: AppHandle,
    state: State<'_, NativeComputeState>,
) -> Result<NativeHostStatusOut, String> {
    let mut registry = state.inner.lock().map_err(|error| error.to_string())?;
    registry.stop_unkernel()?;
    Ok(build_status(&app, &mut registry).unkernel)
}
