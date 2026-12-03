//! Local pipelines of a workspace, through glci. See crate::ci.

use std::collections::HashMap;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use super::Hub;
use crate::ci;

/// The repo root of a workspace with a CI config: the page cannot run glci anywhere else.
pub(super) fn root_of(hub: &Hub, workspace: &str) -> Result<String, String> {
    let snap = hub.snapshot();
    let ws = snap.workspaces.iter().find(|w| w.name == workspace).ok_or("This workspace is gone")?;
    ws.ci.as_ref().map(|c| c.root.clone()).ok_or_else(|| format!("{workspace} has no {}", ci::CONFIG))
}

fn fail(code: StatusCode, e: impl Into<String>) -> Response {
    (code, Json(json!({"error": e.into()}))).into_response()
}

fn root(hub: &Hub, q: &HashMap<String, String>) -> Result<String, Response> {
    let ws = q.get("workspace").ok_or_else(|| fail(StatusCode::BAD_REQUEST, "workspace missing"))?;
    root_of(hub, ws).map_err(|e| fail(StatusCode::NOT_FOUND, e))
}

fn id(q: &HashMap<String, String>) -> Result<u64, Response> {
    q.get("id").and_then(|i| i.parse().ok()).ok_or_else(|| fail(StatusCode::BAD_REQUEST, "id missing"))
}

fn job(q: &HashMap<String, String>) -> Result<String, Response> {
    q.get("job").filter(|j| !j.is_empty()).cloned().ok_or_else(|| fail(StatusCode::BAD_REQUEST, "job missing"))
}

async fn answer(f: impl FnOnce() -> Result<Value, String> + Send + 'static) -> Response {
    match tokio::task::spawn_blocking(f).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => fail(StatusCode::BAD_GATEWAY, e),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

macro_rules! tri {
    ($e:expr) => {
        match $e {
            Ok(v) => v,
            Err(r) => return r,
        }
    };
}

pub async fn pipelines(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let root = tri!(root(&hub, &q));
    let limit = q.get("limit").and_then(|l| l.parse().ok()).unwrap_or(50usize).clamp(1, 500);
    answer(move || ci::pipelines(&root, limit)).await
}

pub async fn pipeline(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let root = tri!(root(&hub, &q));
    let id = tri!(id(&q));
    answer(move || ci::pipeline(&root, id)).await
}

/// The end of a job's log, the last 512 kB.
pub async fn log(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let root = tri!(root(&hub, &q));
    let (id, job) = (tri!(id(&q)), tri!(job(&q)));
    answer(move || ci::log(&root, id, &job, 512 * 1024).map(|(log, truncated)| json!({"log": log, "truncated": truncated}))).await
}

#[derive(Deserialize)]
pub struct Preview {
    workspace: String,
    #[serde(flatten)]
    options: ci::RunOptions,
}

pub async fn preview(State(hub): State<Arc<Hub>>, Json(p): Json<Preview>) -> Response {
    let root = match root_of(&hub, &p.workspace) {
        Ok(r) => r,
        Err(e) => return fail(StatusCode::NOT_FOUND, e),
    };
    answer(move || ci::preview(&root, &p.options)).await
}

pub async fn presets(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let root = tri!(root(&hub, &q));
    answer(move || {
        let mut v = ci::presets(&root);
        let branches = super::model::branches(&root);
        v["branches"] = branches["branches"].clone();
        v["current"] = branches["current"].clone();
        v["installed"] = json!(ci::installed());
        v["runner"] = ci::runner::load().variables.iter().filter(|r| !r.key.is_empty()).map(|r| json!({"key": r.key, "file": r.file})).collect();
        Ok(v)
    })
    .await
}

/// The runner profile, for the settings.
pub async fn runner() -> Response {
    answer(|| serde_json::to_value(ci::runner::load()).map_err(|e| e.to_string())).await
}

pub async fn doctor(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let root = tri!(root(&hub, &q));
    answer(move || ci::doctor(&root)).await
}

pub async fn lint(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let root = tri!(root(&hub, &q));
    answer(move || ci::lint(&root)).await
}

pub async fn artifacts(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let root = tri!(root(&hub, &q));
    let (id, job) = (tri!(id(&q)), tri!(job(&q)));
    answer(move || ci::artifacts(&root, id, &job).map(|files| json!({"files": files}))).await
}

/// A job's artifacts archive, as a file to save.
pub async fn download(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let root = tri!(root(&hub, &q));
    let (id, job) = (tri!(id(&q)), tri!(job(&q)));
    let dir = crate::config::cache_dir().join("ci-artifacts");
    let dest = dir.join(format!("{}-{id}-{}.zip", std::process::id(), job.replace(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_', "_")));
    let (d, j) = (dest.clone(), job.clone());
    let got = tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        ci::download(&root, id, &j, &d)?;
        let bytes = std::fs::read(&d).map_err(|e| e.to_string());
        let _ = std::fs::remove_file(&d);
        bytes
    })
    .await;
    match got {
        Ok(Ok(bytes)) => {
            let name = format!("pipeline-{id}-{}.zip", job.replace(['"', '/', '\\'], "_"));
            Response::builder()
                .header(header::CONTENT_TYPE, "application/zip")
                .header(header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\""))
                .body(Body::from(bytes))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Ok(Err(e)) => fail(StatusCode::BAD_GATEWAY, e),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}
