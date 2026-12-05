//! Observe Git Log transitions in the actual packaged tools WKWebView.

use crate::{lifecycle::DesktopLifecycle, tools_window, window_motion};
use std::time::Duration;
use tauri::{AppHandle, Listener, Manager};
use tokio::sync::{Notify, oneshot};

const PROOF_EVENT: &str = "picket:git-history-motion-smoke";

#[derive(Default)]
pub(crate) struct ToolsSmokePage(Notify);

impl ToolsSmokePage {
    pub(crate) fn ready(&self) {
        self.0.notify_one();
    }
}

#[tauri::command]
pub async fn verify_git_history_motion_smoke(app: AppHandle) -> Result<(), String> {
    if !app.state::<DesktopLifecycle>().ui_smoke {
        return Err("Not running UI smoke mode".into());
    }
    let window = app
        .get_webview_window(tools_window::TOOLS_WINDOW_LABEL)
        .ok_or("Git Log did not open the native tools window")?;
    // Opening a window does not mean its document is ready to evaluate the probe.
    let page = app.state::<ToolsSmokePage>();
    tokio::time::timeout(Duration::from_secs(12), page.0.notified())
        .await
        .map_err(|_| "The tools WebView did not finish loading")?;
    let (send, receive) = oneshot::channel();
    let listener = app.once(PROOF_EVENT, move |event| {
        let _ = send.send(event.payload().to_owned());
    });
    let result: Result<(), String> = async {
        window
            .eval(include_str!("git_history_motion_probe.js"))
            .map_err(|error| error.to_string())?;
        let payload = tokio::time::timeout(Duration::from_secs(14), receive)
            .await
            .map_err(|_| "The Git Log WebView did not report its motion probe")?
            .map_err(|_| "The Git Log motion probe listener was dropped")?;
        let proof: serde_json::Value = serde_json::from_str(&payload).map_err(|e| e.to_string())?;
        if proof["commitFadeVerified"] != true
            || proof["branchFadeVerified"] != true
            || proof["toolsAppearanceVerified"] != true
        {
            return Err(proof["error"]
                .as_str()
                .unwrap_or("Git Log motion proof was incomplete")
                .into());
        }
        Ok(())
    }
    .await;
    app.unlisten(listener);
    result?;

    let app_on_main = app.clone();
    let (restored, restored_main) = oneshot::channel();
    app.run_on_main_thread(move || {
        let native_proof = (|| -> Result<(), String> {
            #[cfg(target_os = "macos")]
            if let Some(enabled) = app_on_main
                .state::<window_motion::appearance::AppearanceState>()
                .preferences()
                .1
            {
                use window_motion::appearance::{WindowChrome, verify_window_material_on_main};
                verify_window_material_on_main(&window, WindowChrome::Decorated, enabled)?;
            }
            Ok(())
        })();
        tools_window::hide_on_main(&app_on_main);
        if let Some(main) = app_on_main.get_webview_window("main") {
            window_motion::activate_and_focus_main_on_main(&main);
        }
        let _ = restored.send(native_proof);
    })
    .map_err(|error| error.to_string())?;
    restored_main.await.map_err(|error| error.to_string())??;
    println!(
        "{}",
        serde_json::json!({
            "type": "uiSmokeGitLogMotionProof",
            "commitFadeVerified": true,
            "branchFadeVerified": true,
            "toolsAppearanceVerified": true,
        })
    );
    Ok(())
}
