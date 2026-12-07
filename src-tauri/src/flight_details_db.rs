use super::{Database, DatabaseError};
use crate::flight_details::{DetailSample, FlightDetails};
use crate::models::{round_cell_voltage, AdsbCollectionSettings};
use duckdb::params;
use serde_json::{json, Value};
use std::borrow::Cow;

const COLLECT_ADSB_SETTING: &str = "collect_adsb_data";

fn adsb_environment_override() -> Option<bool> {
    if cfg!(all(feature = "web", not(feature = "tauri-app"))) {
        let value = std::env::var("COLLECT_ADB_B_DATA").ok()?;
        return value.trim().to_ascii_lowercase().parse().ok();
    }
    None
}

impl Database {
    pub fn adsb_collection_settings(&self) -> Result<AdsbCollectionSettings, DatabaseError> {
        if let Some(enabled) = adsb_environment_override() {
            return Ok(AdsbCollectionSettings {
                enabled,
                managed_by_environment: true,
            });
        }
        Ok(AdsbCollectionSettings {
            enabled: self.get_setting(COLLECT_ADSB_SETTING)?.as_deref() == Some("true"),
            managed_by_environment: false,
        })
    }

    pub fn set_adsb_collection_settings(
        &self,
        enabled: bool,
    ) -> Result<AdsbCollectionSettings, DatabaseError> {
        if adsb_environment_override().is_none() {
            self.set_setting(COLLECT_ADSB_SETTING, if enabled { "true" } else { "false" })?;
        }
        self.adsb_collection_settings()
    }

    pub fn save_flight_details(
        &self,
        flight_id: i64,
        data: &FlightDetails,
    ) -> Result<(), DatabaseError> {
        data.validate().map_err(DatabaseError::Worker)?;
        let _workload = self.workload.write();
        let conn = self.conn.lock().unwrap();
        conn.execute_batch("BEGIN TRANSACTION")?;
        let result = (|| {
            for table in [
                "flight_details",
                "flight_batteries",
                "flight_detail_samples",
            ] {
                conn.execute(
                    &format!("DELETE FROM {table} WHERE flight_id = ?"),
                    params![flight_id],
                )?;
            }
            for (serial, name) in &data.equipment_names {
                conn.execute("INSERT INTO equipment_names (serial,equipment_type,display_name,updated_at) VALUES (?, 'payload', ?, CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING", params![serial.trim().to_uppercase(),name])?;
            }
            conn.execute(
                "INSERT INTO flight_details VALUES (?, ?)",
                params![
                    flight_id,
                    serde_json::to_string(&data.summary())
                        .map_err(|e| DatabaseError::Worker(e.to_string()))?
                ],
            )?;
            {
                let mut app = conn.appender("flight_batteries")?;
                for b in &data.batteries {
                    app.append_row(params![
                        flight_id,
                        b.slot as i32,
                        b.serial,
                        b.cycle_count,
                        b.battery_life,
                        serde_json::to_string(&b.metadata).unwrap()
                    ])?;
                }
                app.flush()?;
            }
            {
                let mut app = conn.appender("flight_detail_samples")?;
                for (ordinal, s) in data.samples.iter().enumerate() {
                    let mut payload = Cow::Borrowed(&s.value);
                    if matches!(s.kind.as_str(), "battery" | "battery_total")
                        && s.value.get("cellVoltages").is_some_and(Value::is_array)
                    {
                        if let Some(cells) = payload.to_mut()["cellVoltages"].as_array_mut() {
                            for cell in cells {
                                if let Some(volts) = cell.as_f64() {
                                    *cell = Value::from(round_cell_voltage(volts));
                                }
                            }
                        }
                    }
                    app.append_row(params![
                        flight_id,
                        ordinal as i64,
                        s.kind,
                        s.slot as i32,
                        s.timestamp_ms,
                        serde_json::to_string(payload.as_ref()).unwrap()
                    ])?;
                }
                app.flush()?;
            }
            Ok::<_, DatabaseError>(())
        })();
        match result {
            Ok(()) => conn.execute_batch("COMMIT")?,
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(e);
            }
        }
        Ok(())
    }

    pub fn get_flight_details(
        &self,
        flight_id: i64,
        full: bool,
    ) -> Result<FlightDetails, DatabaseError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT metadata FROM flight_details WHERE flight_id = ?")?;
        let text = stmt
            .query_map(params![flight_id], |r| r.get::<_, String>(0))?
            .next()
            .transpose()?;
        let mut data: FlightDetails = match text {
            Some(s) => {
                serde_json::from_str(&s).map_err(|e| DatabaseError::Worker(e.to_string()))?
            }
            None => FlightDetails::default(),
        };
        data.equipment_names.clear();
        let mut names = conn.prepare(
            "SELECT serial, display_name FROM equipment_names WHERE equipment_type = 'payload'",
        )?;
        for name in names.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (serial, name) = name?;
            if data.serials.as_object().is_some_and(|o| {
                o.values().any(|v| {
                    v.as_str()
                        .is_some_and(|s| s.trim().eq_ignore_ascii_case(&serial))
                })
            }) {
                data.equipment_names.insert(serial, name);
            }
        }
        if full {
            let mut stmt=conn.prepare("SELECT kind, slot, timestamp_ms, payload FROM flight_detail_samples WHERE flight_id = ? ORDER BY ordinal")?;
            data.samples = stmt
                .query_map(params![flight_id], |r| {
                    Ok(DetailSample {
                        kind: r.get(0)?,
                        slot: r.get::<_, i32>(1)? as u8,
                        timestamp_ms: r.get(2)?,
                        value: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or(Value::Null),
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
        }
        Ok(data)
    }

    /// Bounded, profile-scoped reads. ADS-B is paged; chart samples can be fetched in chunks.
    pub fn get_detail_page(
        &self,
        flight_id: i64,
        kind: &str,
        slot: Option<i32>,
        offset: usize,
        limit: usize,
        start_ms: Option<i64>,
        end_ms: Option<i64>,
        aircraft: Option<&str>,
        sort: Option<&str>,
    ) -> Result<Value, DatabaseError> {
        self.get_flight_by_id(flight_id)?;
        let limit = limit.clamp(1, 2000);
        let conn = self.conn.lock().unwrap();
        let filter="flight_id = ? AND kind = ? AND (? IS NULL OR slot = ?) AND (? IS NULL OR timestamp_ms >= ?) AND (? IS NULL OR timestamp_ms <= ?) AND (? IS NULL OR upper(json_extract_string(payload, '$.icao')) = upper(?))";
        let total: i64 = conn.query_row(
            &format!("SELECT count(*) FROM flight_detail_samples WHERE {filter}"),
            params![
                flight_id, kind, slot, slot, start_ms, start_ms, end_ms, end_ms, aircraft, aircraft
            ],
            |r| r.get(0),
        )?;
        let order = match sort.unwrap_or("time") {
            "-time" => "timestamp_ms DESC, ordinal DESC",
            "distance" => "try_cast(json_extract(payload, '$.distance') AS DOUBLE) ASC NULLS LAST, timestamp_ms, ordinal",
            "-distance" => "try_cast(json_extract(payload, '$.distance') AS DOUBLE) DESC NULLS LAST, timestamp_ms, ordinal",
            _ => "timestamp_ms, ordinal",
        };
        let aircraft_count: i64 = if kind == "adsb" {
            conn.query_row(&format!("SELECT count(DISTINCT json_extract_string(payload, '$.icao')) FROM flight_detail_samples WHERE {filter}"),params![flight_id,kind,slot,slot,start_ms,start_ms,end_ms,end_ms,aircraft,aircraft],|r|r.get(0))?
        } else {
            0
        };
        let mut stmt=conn.prepare(&format!("SELECT kind, slot, timestamp_ms, payload FROM flight_detail_samples WHERE {filter} ORDER BY {order} LIMIT ? OFFSET ?"))?;
        let rows = stmt
            .query_map(
                params![
                    flight_id,
                    kind,
                    slot,
                    slot,
                    start_ms,
                    start_ms,
                    end_ms,
                    end_ms,
                    aircraft,
                    aircraft,
                    limit as i64,
                    offset.min(i64::MAX as usize) as i64
                ],
                |r| {
                    Ok(DetailSample {
                        kind: r.get(0)?,
                        slot: r.get::<_, i32>(1)? as u8,
                        timestamp_ms: r.get(2)?,
                        value: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or(Value::Null),
                    })
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!({"total":total,"rows":rows,"distinctAircraft":aircraft_count}))
    }
}

impl Database {
    /// Per-component usage, with each flight counted once even when serials repeat.
    pub fn get_equipment_usage(
        &self,
        serial: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Value, DatabaseError> {
        let conn = self.conn.lock().unwrap();
        let serial = serial.trim().to_uppercase();
        if serial.is_empty() {
            return Ok(json!({"total": 0, "durationSecs": 0, "rows": []}));
        }

        // Legacy flights can still match aircraft, batteries, and controllers by serial.
        let matching_flights = "
            FROM flights f
            LEFT JOIN flight_details d ON d.flight_id = f.id
            WHERE ? IN (upper(trim(f.drone_serial)), upper(trim(f.battery_serial)), upper(trim(f.rc_serial)))
               OR EXISTS (
                   SELECT 1 FROM flight_batteries b
                   WHERE b.flight_id = f.id AND upper(trim(b.serial)) = ?
               )
               OR EXISTS (
                   SELECT 1 FROM json_each(json_extract(d.metadata, '$.serials')) c
                   WHERE upper(trim(json_extract_string(c.value, '$'))) = ?
               )";
        let (total, duration): (i64, f64) = conn.query_row(
            &format!("SELECT count(*), coalesce(sum(f.duration_secs), 0) {matching_flights}"),
            params![serial, serial, serial],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let mut stmt = conn.prepare(&format!(
            r#"
            WITH page AS (
                SELECT f.id, coalesce(f.display_name, f.file_name) AS name,
                       f.drone_model, f.start_time, f.duration_secs, f.total_distance
                {matching_flights}
                ORDER BY f.start_time DESC NULLS LAST, f.id DESC
                LIMIT ? OFFSET ?
            )
            SELECT p.id, p.name, p.drone_model, epoch_ms(p.start_time), p.duration_secs, p.total_distance,
                   COALESCE((
                       SELECT to_json(list(struct_pack(tag := ft.tag, "tagType" := ft.tag_type) ORDER BY ft.tag))::VARCHAR
                       FROM flight_tags ft WHERE ft.flight_id = p.id
                   ), '[]')
            FROM page p
            ORDER BY p.start_time DESC NULLS LAST, p.id DESC
            "#
        ))?;
        let rows = stmt
            .query_map(
                params![
                    serial, serial, serial,
                    limit.clamp(1, 100) as i64,
                    offset.min(i64::MAX as usize) as i64,
                ],
                |row| {
                    let start = row
                        .get::<_, Option<i64>>(3)?
                        .and_then(chrono::DateTime::from_timestamp_millis)
                        .map(|date| date.to_rfc3339());
                    let tags: Value = serde_json::from_str(&row.get::<_, String>(6)?).map_err(|error| {
                        duckdb::Error::FromSqlConversionFailure(
                            6,
                            duckdb::types::Type::Text,
                            Box::new(error),
                        )
                    })?;
                    Ok(json!({
                        "id": row.get::<_, i64>(0)?,
                        "name": row.get::<_, String>(1)?,
                        "droneModel": row.get::<_, Option<String>>(2)?,
                        "startTime": start,
                        "durationSecs": row.get::<_, Option<f64>>(4)?,
                        "totalDistance": row.get::<_, Option<f64>>(5)?,
                        "tags": tags,
                    }))
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!({"total": total, "durationSecs": duration, "rows": rows}))
    }
}
