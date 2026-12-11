// Moonstride Tauri v2 shell — standard window host.
// Responsibilities (per spec, nothing else):
//   1. On startup spawn the Python kernel: `python -m moonstride` with
//      MOONSTRIDE_GATEWAY=1 (gateway mode for the desktop UI).
//   2. On exit kill the kernel process tree.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::{Child, Command, Stdio};
use tauri::Manager;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Windows: CREATE_NO_WINDOW — keep the console hidden in release builds.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DEFAULT_PYTHON: &str =
    "<LOCAL_PATH>";
const DEFAULT_KERNEL_DIR: &str = "<LOCAL_PATH>";

struct KernelProcess {
    child: std::sync::Mutex<Option<Child>>,
}

/// One-shot pairing code handed to the webview for automatic same-machine pairing.
struct PairingCode(String);

fn python_path() -> String {
    std::env::var("MOONSTRIDE_PYTHON").unwrap_or_else(|_| DEFAULT_PYTHON.to_string())
}

fn kernel_dir() -> String {
    std::env::var("MOONSTRIDE_KERNEL_DIR").unwrap_or_else(|_| DEFAULT_KERNEL_DIR.to_string())
}

fn make_pairing_code() -> String {
    // std-only 6-digit code (kernel honors MOONSTRIDE_PAIRING_CODE; TTL/single-use there).
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(0);
    let mixed = nanos.wrapping_mul(2654435761) ^ std::process::id() as u64;
    format!("{:06}", mixed % 1_000_000)
}

fn spawn_kernel(code: &str) -> Option<Child> {
    let mut cmd = Command::new(python_path());
    cmd.arg("-m")
        .arg("moonstride")
        .current_dir(kernel_dir())
        .env("MOONSTRIDE_GATEWAY", "1")
        .env("MOONSTRIDE_NO_STDIO", "1")
        .env("MOONSTRIDE_PAIRING_CODE", code)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    match cmd.spawn() {
        Ok(child) => Some(child),
        Err(err) => {
            eprintln!("[moonstride] failed to spawn kernel: {err}");
            None
        }
    }
}

fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        // taskkill /T kills the whole tree (python may spawn children).
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .and_then(|mut c| c.wait());
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .and_then(|mut c| c.wait());
    }
}

/// Frontend calls this on startup: same-machine UI pairs itself, no manual code entry.
#[tauri::command]
fn pairing_info(code: tauri::State<'_, PairingCode>) -> Result<String, String> {
    Ok(code.0.clone())
}

fn main() {
    let code = make_pairing_code();
    tauri::Builder::default()
        .manage(KernelProcess {
            child: std::sync::Mutex::new(None),
        })
        .manage(PairingCode(code.clone()))
        .invoke_handler(tauri::generate_handler![pairing_info])
        .setup(move |app| {
            let child = spawn_kernel(&code);
            if let Some(child) = child {
                if let Some(state) = app.try_state::<KernelProcess>() {
                    if let Ok(mut guard) = state.child.lock() {
                        *guard = Some(child);
                    }
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Moonstride application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<KernelProcess>() {
                    if let Ok(mut guard) = state.child.lock() {
                        if let Some(child) = guard.as_mut() {
                            kill_process_tree(child.id());
                        }
                    }
                }
            }
        });
}
