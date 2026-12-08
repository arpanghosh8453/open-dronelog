//! Parses each upload into a temp DuckDB, returns the flight view, then deletes it.

use std::path::Path;
use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use drone_logbook_lib::{Database, FlightDataResponse, LogParser, TelemetryData};
use tokio::sync::Semaphore;
use tower_http::services::ServeDir;

const LISTEN_ADDR: &str = "0.0.0.0:8080";
const MAX_UPLOAD_BYTES: usize = 100 * 1024 * 1024;
/// Bounds memory use.
const MAX_CONCURRENT_PARSES: usize = 2;
/// Match the app's flight view.
const DISPLAY_POINTS: usize = 5000;
const TRACK_POINTS: usize = 2000;

type ApiError = (StatusCode, String);

#[tokio::main]
async fn main() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();
    let static_dir = std::env::var("STATIC_DIR").unwrap_or_else(|_| "dist".to_string());

    let app = Router::new()
        .route("/api/parse", post(parse))
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES))
        .with_state(Arc::new(Semaphore::new(MAX_CONCURRENT_PARSES)))
        .fallback_service(ServeDir::new(static_dir));

    let listener = tokio::net::TcpListener::bind(LISTEN_ADDR).await.unwrap();
    log::info!("Viewer listening on {LISTEN_ADDR}");
    axum::serve(listener, app).await.unwrap();
}

async fn parse(
    State(parses): State<Arc<Semaphore>>,
    mut multipart: Multipart,
) -> Result<Json<FlightDataResponse>, ApiError> {
    // Before reading the body, so uploads in memory are bounded too.
    let _permit = parses.acquire().await.map_err(internal)?;
    let field = multipart
        .next_field()
        .await
        .map_err(bad_request)?
        .ok_or_else(|| bad_request("No file uploaded"))?;
    // Parsers detect the format from the extension.
    let file_name = Path::new(field.file_name().unwrap_or_default())
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("upload.txt")
        .to_string();
    let bytes = field.bytes().await.map_err(bad_request)?;

    let temp_dir = tempfile::tempdir().map_err(internal)?;
    let log_path = temp_dir.path().join(&file_name);
    std::fs::write(&log_path, &bytes).map_err(internal)?;
    drop(bytes);

    let db_dir = temp_dir.path().join("db");
    let db = tokio::task::spawn_blocking(move || Database::new(db_dir, "default"))
        .await
        .map_err(internal)?
        .map_err(internal)?;
    let db = Arc::new(db);
    let flight_id = import_log(&db, &log_path).await?;
    flight_view(&db, flight_id).await
}

/// Same steps as import_log in src-tauri/src/server.rs.
async fn import_log(db: &Arc<Database>, log_path: &Path) -> Result<i64, ApiError> {
    let mut parsed = LogParser::new(db)
        .parse_log(log_path)
        .await
        .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, format!("Failed to parse log: {e}")))?;
    let flight_id = db
        .insert_flight_async(parsed.metadata.clone())
        .await
        .map_err(internal)?;
    let points = std::mem::take(&mut parsed.points);
    db.bulk_insert_telemetry_async(flight_id, points)
        .await
        .map_err(internal)?;
    drone_logbook_lib::parser::run_post_import_steps(db, flight_id, &parsed, &serde_json::json!({}), "default")
        .await;
    Ok(flight_id)
}

/// Same as get_flight_data in src-tauri/src/server.rs, plus all detail samples.
async fn flight_view(db: &Arc<Database>, flight_id: i64) -> Result<Json<FlightDataResponse>, ApiError> {
    let response = db
        .run_blocking(move |db| {
            let flight = db.get_flight_by_id(flight_id)?;
            let records = db.get_flight_telemetry(flight_id, Some(DISPLAY_POINTS), flight.point_count.map(i64::from))?;
            let telemetry = TelemetryData::from_records(&records);
            let track = telemetry.extract_track(TRACK_POINTS);
            Ok(FlightDataResponse {
                details: Some(db.get_flight_details(flight_id, true)?),
                messages: db.get_flight_messages(flight_id)?,
                flight,
                telemetry,
                track,
            })
        })
        .await
        .map_err(internal)?;
    Ok(Json(response))
}

fn bad_request(error: impl ToString) -> ApiError {
    (StatusCode::BAD_REQUEST, error.to_string())
}

fn internal(error: impl ToString) -> ApiError {
    (StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
}
