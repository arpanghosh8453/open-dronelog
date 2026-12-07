use super::{Database, DatabaseError};
use crate::flight_details::{DetailSample, FlightDetails};
use duckdb::params;
use serde_json::{json, Value};

impl Database {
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
                    app.append_row(params![
                        flight_id,
                        ordinal as i64,
                        s.kind,
                        s.slot as i32,
                        s.timestamp_ms,
                        serde_json::to_string(&s.value).unwrap()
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
        let filter="EXISTS (SELECT 1 FROM json_each(json_extract(d.metadata, '$.serials')) c WHERE upper(trim(json_extract_string(c.value, '$'))) = ?)";
        let serial = serial.trim().to_uppercase();
        let (total,duration):(i64,f64)=conn.query_row(&format!("SELECT count(*), coalesce(sum(f.duration_secs),0) FROM flight_details d JOIN flights f ON f.id=d.flight_id WHERE {filter}"), params![serial], |r|Ok((r.get(0)?,r.get(1)?)))?;
        let mut stmt=conn.prepare(&format!("SELECT f.id, coalesce(f.display_name,f.file_name), CAST(f.start_time AS VARCHAR), f.duration_secs FROM flight_details d JOIN flights f ON f.id=d.flight_id WHERE {filter} ORDER BY f.start_time DESC NULLS LAST, f.id DESC LIMIT ? OFFSET ?"))?;
        let rows=stmt.query_map(params![serial,limit.clamp(1,100) as i64,offset.min(i64::MAX as usize) as i64],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"startTime":r.get::<_,Option<String>>(2)?,"durationSecs":r.get::<_,Option<f64>>(3)?})))?.collect::<Result<Vec<_>,_>>()?;
        Ok(json!({"total":total,"durationSecs":duration,"rows":rows}))
    }
}
