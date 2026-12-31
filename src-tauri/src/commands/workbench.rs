//! Main-window IPC and action progress delivery across workbench reconnects.
use super::picket_data_dir;
use crate::{
    actions::CustomActionCoordinator,
    models::store::ModelStore,
    repository::{RepositoryStore, editor::EditorLauncher},
    storage::cleanup::{CleanupPreview, CleanupReport, CleanupSelection},
    workbench::{
        WorkbenchBootstrap, WorkbenchPersistence, cleanup,
        types::{
            FinishWorkbenchRestoreRequest, WorkbenchRepositoryBatch, WorkbenchRestoreReply,
            WorkbenchSaveRequest,
        },
    },
};
use crate::{
    actions::types::{
        ACTION_PROTOCOL_VERSION, ActionCommandReply, ActionProgressEvent, ActionSessionSnapshot,
        ActionSessionStatus, WorkflowUiMessage,
    },
    error::AppError,
};
use std::sync::{Arc, Mutex};
use tauri::{Manager, State, ipc::Channel};

fn require_main(window: &tauri::WebviewWindow) -> Result<(), AppError> {
    if window.label() != "main" {
        return Err(AppError::window("Expected the main workbench window"));
    }
    Ok(())
}

#[tauri::command]
pub async fn preview_local_cleanup(
    window: tauri::WebviewWindow,
    actions: State<'_, CustomActionCoordinator>,
) -> Result<CleanupPreview, AppError> {
    require_main(&window)?;
    let dir = picket_data_dir().map_err(AppError::storage)?;
    Ok(cleanup::preview(&actions, &dir, std::env::temp_dir()).await)
}

#[tauri::command]
pub async fn clean_local_data(
    window: tauri::WebviewWindow,
    actions: State<'_, CustomActionCoordinator>,
    request: CleanupSelection,
) -> Result<CleanupReport, AppError> {
    require_main(&window)?;
    let dir = picket_data_dir().map_err(AppError::storage)?;
    let report = cleanup::clean(&actions, &dir, std::env::temp_dir(), request).await;
    if !report.removed_run_ids.is_empty() {
        window
            .state::<crate::tray::TrayCoordinator>()
            .refresh_from_app(window.app_handle());
    }
    Ok(report)
}

#[tauri::command]
pub async fn load_workbench_state(
    window: tauri::WebviewWindow,
    on_event: Channel<ActionProgressEvent>,
    store: State<'_, RepositoryStore>,
    launcher: State<'_, EditorLauncher>,
    persistence: State<'_, WorkbenchPersistence>,
    models: State<'_, ModelStore>,
    actions: State<'_, CustomActionCoordinator>,
) -> Result<WorkbenchRestoreReply, AppError> {
    require_main(&window)?;
    let app = window.app_handle();
    let data_dir = picket_data_dir().map_err(AppError::storage)?;
    #[cfg(feature = "smoke-harness")]
    {
        let lifecycle = app.state::<crate::lifecycle::DesktopLifecycle>();
        if lifecycle.ui_smoke && !lifecycle.restart_smoke {
            let (_, editor_bin) = app
                .state::<crate::repository::smoke::SmokeState>()
                .path_and_editor_bin()
                .map_err(AppError::storage)?;
            launcher
                .set_search_dirs(Some(vec![editor_bin]))
                .map_err(AppError::storage)?;
        }
    }
    let bootstrap = WorkbenchBootstrap {
        persistence: &persistence,
        repositories: &store,
        actions: &actions,
    };
    let mut restored = bootstrap
        .connect(&data_dir, &launcher, &models, |initial| {
            #[cfg(feature = "smoke-harness")]
            if app
                .state::<crate::lifecycle::DesktopLifecycle>()
                .restart_smoke
                && let Some(tree) = initial
                    .snapshots
                    .first()
                    .and_then(|repo| repo.worktrees.first())
                && let Some(parent) = std::path::Path::new(&tree.path).parent()
            {
                launcher.set_search_dirs(Some(vec![parent.join("editor-bin")]))?;
            }
            app.state::<WorkbenchConnection>()
                .attach(
                    initial.writer_id,
                    Arc::new(move |event| {
                        let _ = on_event.send(event);
                    }),
                )
                .map_err(|error| error.message)
        })
        .await
        .map_err(AppError::storage)?;
    restored.liquid_glass = app
        .state::<crate::window_motion::appearance::AppearanceState>()
        .preferences()
        .1;
    app.state::<crate::tray::TrayCoordinator>().set_ui_context(
        app,
        Some(restored.locale),
        Some(restored.active_worktree_id.clone()),
    );
    Ok(restored)
}

#[tauri::command]
pub async fn finish_workbench_restore(
    window: tauri::WebviewWindow,
    request: FinishWorkbenchRestoreRequest,
    store: State<'_, RepositoryStore>,
    persistence: State<'_, WorkbenchPersistence>,
    actions: State<'_, CustomActionCoordinator>,
) -> Result<WorkbenchRepositoryBatch, AppError> {
    require_main(&window)?;
    let bootstrap = WorkbenchBootstrap {
        persistence: &persistence,
        repositories: &store,
        actions: &actions,
    };
    let batch = bootstrap
        .finish(request.writer_id, request.locale)
        .await
        .map_err(AppError::storage)?;
    window
        .state::<crate::tray::TrayCoordinator>()
        .refresh_from_app(window.app_handle());
    Ok(batch)
}

#[tauri::command]
pub async fn save_workbench_state(
    window: tauri::WebviewWindow,
    store: State<'_, RepositoryStore>,
    persistence: State<'_, WorkbenchPersistence>,
    request: WorkbenchSaveRequest,
) -> Result<bool, AppError> {
    require_main(&window)?;
    let locale = request.locale;
    let active_wt = request.active_worktree_id.clone();
    let data_dir = picket_data_dir().map_err(AppError::storage)?;
    let applied = persistence
        .save(&data_dir, &store, request)
        .await
        .map_err(AppError::storage)?;
    if applied {
        window
            .state::<crate::tray::TrayCoordinator>()
            .set_ui_context(window.app_handle(), Some(locale), Some(active_wt));
    }
    Ok(applied)
}

type Receiver = Arc<dyn Fn(ActionProgressEvent) + Send + Sync>;

#[derive(Default, Clone)]
pub(crate) struct WorkbenchConnection(Arc<Mutex<Option<(u32, Receiver)>>>);

impl WorkbenchConnection {
    pub(super) fn attach(&self, writer: u32, receive: Receiver) -> Result<(), AppError> {
        let mut current = self
            .0
            .lock()
            .map_err(|_| AppError::internal("Workbench connection unavailable"))?;
        if current.as_ref().is_none_or(|(id, _)| *id < writer) {
            *current = Some((writer, receive));
        }
        Ok(())
    }

    pub(super) fn route(&self) -> Result<Arc<ActionRoute>, AppError> {
        let current = self
            .0
            .lock()
            .map_err(|_| AppError::internal("Workbench connection unavailable"))?;
        Ok(Arc::new(ActionRoute {
            connection: self.clone(),
            origin: current.as_ref().map_or(0, |(id, _)| *id),
            last: Mutex::default(),
        }))
    }
}

pub(super) struct ActionRoute {
    connection: WorkbenchConnection,
    origin: u32,
    last: Mutex<Option<ActionSessionSnapshot>>,
}

impl ActionRoute {
    fn replacement(&self) -> Option<Receiver> {
        let current = self.connection.0.lock().ok()?;
        current
            .as_ref()
            .filter(|(id, _)| *id != self.origin)
            .map(|(_, receive)| Arc::clone(receive))
    }

    pub(super) fn progress(
        &self,
        channel: &Channel<ActionProgressEvent>,
        event: ActionProgressEvent,
    ) -> Result<(), String> {
        if let Ok(mut last) = self.last.lock() {
            *last = Some(event.session.clone());
        }
        if let Some(receive) = self.replacement() {
            receive(event);
            Ok(())
        } else {
            channel.send(event).map_err(|e| e.to_string())
        }
    }

    pub(super) fn finish(&self, result: &Result<ActionCommandReply, AppError>) {
        let Some(receive) = self.replacement() else {
            return;
        };
        let event = match result {
            Ok(reply) => ActionProgressEvent {
                protocol_version: reply.protocol_version,
                session: reply.session.clone(),
                repository_snapshot: reply.repository_snapshot.clone(),
            },
            Err(error) => {
                let Some(mut session) = self.last.lock().ok().and_then(|mut last| last.take())
                else {
                    return;
                };
                if session.status != ActionSessionStatus::Running
                    && session.pending_call_id.is_none()
                {
                    return;
                }
                session.status = ActionSessionStatus::Failed;
                session.activity = None;
                session.pending_call_id = None;
                session.message = Some(WorkflowUiMessage {
                    id: format!("error-{}", session.run_id),
                    kind: "error".into(),
                    title: session.action_label.clone(),
                    description: error.message.clone(),
                    files: None,
                    commits: None,
                    links: None,
                    options: None,
                    card: None,
                    scope: None,
                    questionnaire: None,
                    progress: None,
                });
                ActionProgressEvent {
                    protocol_version: ACTION_PROTOCOL_VERSION,
                    session,
                    repository_snapshot: None,
                }
            }
        };
        receive(event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_replacement_window_observes_the_original_commands_reply() {
        let connection = WorkbenchConnection::default();
        connection
            .attach(1, Arc::new(|_| panic!("duplicate delivery")))
            .unwrap();
        let route = connection.route().unwrap();
        let session: ActionSessionSnapshot =
            serde_json::from_str(include_str!("../../../shared/fixtures/action-session.json"))
                .unwrap();
        let expected = session.run_id.clone();
        let result = Ok(ActionCommandReply {
            protocol_version: ACTION_PROTOCOL_VERSION,
            kind: "action",
            request_id: "old-request".into(),
            session,
            repository_snapshot: None,
        });
        route.finish(&result);
        let (tx, rx) = std::sync::mpsc::channel();
        connection
            .attach(
                2,
                Arc::new(move |event| tx.send(event.session.run_id).unwrap()),
            )
            .unwrap();
        connection
            .attach(1, Arc::new(|_| panic!("stale connection")))
            .unwrap();
        route.finish(&result);
        assert_eq!(rx.try_recv().unwrap(), expected);
        assert!(rx.try_recv().is_err());
    }
}
