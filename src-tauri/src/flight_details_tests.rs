use super::*;
use crate::{database::Database, dronelogbook_parser::DroneLogbookParser};
use dji_log_parser::record::smart_battery_group::{
    SmartBatteryDynamic, SmartBatteryGroup, SmartBatterySingleVoltage,
};

fn dynamic(index: u8, voltage: f32) -> Record {
    Record::SmartBatteryGroup(SmartBatteryGroup::SmartBatteryDynamic(
        SmartBatteryDynamic {
            index,
            current_voltage: voltage,
            current_current: 2.0,
            full_capacity: 4000,
            remained_capacity: 3000,
            temperature: 28.0,
            cell_count: 4,
            capacity_percent: 75,
            remaining_energy: Some(40.0),
        },
    ))
}
fn frame(dual: bool) -> Frame {
    let mut f = Frame::default();
    f.serial.battery1 = Some("BATTERY-A".into());
    if dual {
        f.serial.battery2 = Some("BATTERY-B".into());
    }
    f
}

#[test]
fn physical_packs_do_not_receive_total_measurements() {
    let records = vec![
        dynamic(0, 30.0),
        dynamic(1, 15.0),
        dynamic(2, 15.2),
        Record::SmartBatteryGroup(SmartBatteryGroup::SmartBatterySingleVoltage(
            SmartBatterySingleVoltage {
                index: 2,
                cell_count: 4,
                cell_voltages: vec![3.8, 3.8, 3.8, 3.8],
            },
        )),
    ];
    let data = extract(&records, &[frame(true)]);
    assert_eq!(data.batteries.len(), 2);
    assert!(data
        .samples
        .iter()
        .any(|s| s.kind == "battery_total" && s.slot == 0 && s.value["voltage"] == 30.0));
    assert!(data
        .samples
        .iter()
        .any(|s| s.kind == "battery" && s.slot == 1 && s.value["voltage"] == 15.0));
    let b = data
        .samples
        .iter()
        .filter(|s| s.kind == "battery" && s.slot == 2)
        .last()
        .unwrap();
    assert_eq!(b.value["isCellVoltageEstimated"], false);
    assert_eq!(b.value["cellVoltages"].as_array().unwrap().len(), 4);
    assert_eq!(b.value["remainingEnergy"], 40.0);
    assert!(data.validate().is_ok());
}

#[test]
fn single_battery_index_zero_maps_to_physical_slot_one() {
    let data = extract(&[dynamic(0, 16.0)], &[frame(false)]);
    assert_eq!(data.batteries[0].serial.as_deref(), Some("BATTERY-A"));
    assert!(data
        .samples
        .iter()
        .any(|s| s.kind == "battery" && s.slot == 1 && s.value["voltage"] == 16.0));
    assert!(!data.capabilities.contains(&"rtk".into()));
}

#[test]
fn warning_deduplication_preserves_later_recurrences_and_codes() {
    let mut data = FlightDetails::default();
    for t in [100, 200, 3000] {
        message(&mut data, t, "Low battery(Code: ABC)", "warn", "GOBusiness");
    }
    assert_eq!(data.messages.len(), 2);
    assert_eq!(data.messages[0].code.as_deref(), Some("ABC"));
    assert_eq!(data.messages[1].timestamp_ms, 3000);
}

fn csv(data: &FlightDetails) -> String {
    let meta = json!({"format":"Open DroneLog CSV Export","display_name":"Round trip","flight_details":data});
    format!("time_s,lat,lng,alt_m,speed_ms,battery_percent,metadata\n0,47,19,10,0,90,\"{}\"\n1,47.00001,19.00001,11,1,89,\n",meta.to_string().replace('"',"\"\""))
}

#[test]
fn detail_storage_csv_backup_and_deletion_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::new(dir.path().into(), "default").unwrap();
    let mut data = extract(&[dynamic(1, 15.0), dynamic(2, 15.2)], &[frame(true)]);
    data.samples.push(DetailSample {
        kind: "rtk".into(),
        slot: 0,
        timestamp_ms: 1000,
        value: json!({"solution":"Float","stdLatitude":0.01,"altitude":null}),
    });
    data.samples.push(DetailSample {
        kind: "adsb".into(),
        slot: 0,
        timestamp_ms: 1500,
        value: json!({"icao":"ABC123","relativeAltitude":-20,"altitudeType":"SeaLevel"}),
    });
    data.serials["camera1"] = json!("CAMERA-1");
    data.equipment_names
        .insert("CAMERA-1".into(), "Survey payload".into());
    message(
        &mut data,
        1000,
        "Low battery(Code: ABC)",
        "warn",
        "GOBusiness",
    );
    let path = dir.path().join("flight.csv");
    std::fs::write(&path, csv(&data)).unwrap();
    let result = DroneLogbookParser::new(&db)
        .parse(&path, "fixture-hash")
        .unwrap();
    assert_eq!(
        serde_json::to_value(&result.details).unwrap(),
        serde_json::to_value(&data).unwrap()
    );
    let id = db.insert_flight(&result.metadata).unwrap();
    db.save_flight_details(id, &result.details).unwrap();
    db.save_flight_details(id, &result.details).unwrap();
    assert_eq!(
        db.get_equipment_usage("camera-1", 0, 10).unwrap()["total"],
        1
    );
    assert_eq!(result.messages.len(), 1);
    let restored = db.get_flight_details(id, true).unwrap();
    assert_eq!(restored.samples.len(), data.samples.len());
    assert_eq!(
        restored.equipment_names.get("CAMERA-1").map(String::as_str),
        Some("Survey payload")
    );
    db.set_equipment_name("CAMERA-1", "payload", "").unwrap();
    assert!(db
        .get_flight_details(id, false)
        .unwrap()
        .equipment_names
        .is_empty());
    db.set_equipment_name("CAMERA-1", "payload", "Renamed payload")
        .unwrap();
    assert_eq!(
        db.get_flight_details(id, false)
            .unwrap()
            .equipment_names
            .get("CAMERA-1")
            .map(String::as_str),
        Some("Renamed payload")
    );
    let page = db
        .get_detail_page(
            id,
            "adsb",
            None,
            0,
            10,
            Some(1000),
            Some(2000),
            Some("abc123"),
            None,
        )
        .unwrap();
    assert_eq!(page["total"], 1);
    assert_eq!(page["rows"][0]["timestampMs"], 1500);
    let backup = dir.path().join("backup.tar.gz");
    db.export_backup(&backup).unwrap();
    let other = tempfile::tempdir().unwrap();
    let db2 = Database::new(other.path().into(), "default").unwrap();
    db2.import_backup(&backup).unwrap();
    assert_eq!(
        db2.get_flight_details(id, true).unwrap().samples.len(),
        data.samples.len()
    );
    db2.delete_flight(id).unwrap();
    assert!(db2.get_flight_details(id, true).unwrap().samples.is_empty());
}

#[test]
fn future_metadata_versions_are_rejected() {
    let mut data = FlightDetails::default();
    data.schema_version = 99;
    assert!(data.validate().is_err());
}

#[test]
fn rtk_dropout_and_recovery_keep_samples_and_warn_only_on_changes() {
    use dji_log_parser::record::rtk_difference::{RTKDifference, RtkSatellites, RtkSolution};
    let satellites = || RtkSatellites {
        gps: Some(10),
        beidou: None,
        glonass: None,
        galileo: Some(5),
        qzss: None,
    };
    let records = [
        RtkSolution::Fixed,
        RtkSolution::None,
        RtkSolution::None,
        RtkSolution::Float,
        RtkSolution::Fixed,
    ]
    .into_iter()
    .map(|solution| {
        Record::RTKDifference(RTKDifference {
            solution,
            latitude: 47.0,
            longitude: 19.0,
            ellipsoid_height: 120.0,
            base_station_latitude: None,
            base_station_longitude: None,
            base_station_altitude: None,
            std_latitude: 0.01,
            std_longitude: 0.02,
            std_altitude: 0.03,
            antenna1_satellites: satellites(),
            antenna2_satellites: satellites(),
            base_station_satellites: satellites(),
        })
    })
    .collect::<Vec<_>>();
    let data = extract(&records, &[frame(false)]);
    let rtk = data
        .samples
        .iter()
        .filter(|s| s.kind == "rtk")
        .collect::<Vec<_>>();
    assert_eq!(rtk.len(), 5);
    assert_eq!(rtk[1].value["altitude"], Value::Null);
    assert_eq!(rtk[0].value["satellites"], 15);
    assert_eq!(data.messages.len(), 3);
    assert_eq!(data.messages[0].message_type, "warn");
    assert_eq!(data.messages[2].message_type, "tip");
}

#[test]
fn obstacle_messages_need_recorded_flags_and_preserve_clear_events() {
    use dji_log_parser::record::vision_group::{ObstacleAvoidance, VisionGroup, VisionGroupEntry};
    let record = |braking| {
        Record::VisionGroup(VisionGroup {
            entries: vec![VisionGroupEntry::ObstacleAvoidance(ObstacleAvoidance {
                is_obstacle_avoidance_enabled: true,
                is_collision_avoidance_enabled: true,
                is_avoiding_obstacle_legacy: false,
                is_braking: braking,
                is_rth_obstacle_avoidance_enabled: false,
                is_landing_confirmation_needed: false,
                is_at_distance_limit: false,
                is_at_airport_boundary: false,
                is_avoiding_obstacle: false,
                is_near_horizontal_limit: false,
                is_avoiding_active_obstacle: false,
                is_at_low_altitude_limit: false,
                is_at_airport_altitude_limit: false,
                is_ascent_limited_by_obstacle: false,
                is_at_ground_limit: false,
            })],
        })
    };
    assert!(extract(&[], &[frame(false)]).messages.is_empty());
    let data = extract(
        &[record(false), record(true), record(true), record(false)],
        &[frame(false)],
    );
    assert_eq!(data.messages.len(), 2);
    assert_eq!(data.messages[0].message, "Obstacle braking: active");
    assert_eq!(data.messages[1].message, "Obstacle braking: cleared");
    assert_eq!(data.messages[0].source.as_deref(), Some("VisionGroup"));
}

#[test]
fn malformed_component_metadata_is_rejected() {
    let mut data = FlightDetails::default();
    data.serials = json!([]);
    assert!(data.validate().is_err());
}

/// Explicit opt-in; samples stay outside the repository and no credentials are embedded.
#[tokio::test]
#[ignore = "Set ODL_SAMPLE_DIR and DJI_API_KEY to validate private DJI logs"]
async fn supplied_logs_parse_and_round_trip() {
    let root = std::env::var("ODL_SAMPLE_DIR").expect("ODL_SAMPLE_DIR");
    let dir = tempfile::tempdir().unwrap();
    let output = std::env::var("ODL_SAMPLE_OUTPUT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| dir.path().into());
    let db = std::sync::Arc::new(Database::new(output, "default").unwrap());
    let mut reports = vec![];
    let mut paths = std::fs::read_dir(root)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("txt"))
        .collect::<Vec<_>>();
    paths.sort();
    assert!(!paths.is_empty());
    for (i, path) in paths.iter().enumerate() {
        if let Ok(cache) = std::env::var("ODL_SAMPLE_CACHE") {
            let cache_path =
                std::path::Path::new(&cache).join(format!("log{}/keychains.json", i + 1));
            if cache_path.exists() {
                let kc: Vec<Vec<dji_log_parser::keychain::KeychainFeaturePoint>> =
                    serde_json::from_slice(&std::fs::read(cache_path).unwrap()).unwrap();
                db.save_cached_keychain(
                    &crate::parser::LogParser::calculate_file_hash(path).unwrap(),
                    &kc,
                )
                .unwrap();
            }
        }
        let parsed = crate::parser::LogParser::new(&db)
            .parse_log(path)
            .await
            .unwrap_or_else(|e| panic!("{}: {}", path.file_name().unwrap().to_string_lossy(), e));
        assert!(!parsed.points.is_empty());
        parsed.details.validate().unwrap();
        let csv_path = dir.path().join(format!("reimport-{i}.csv"));
        std::fs::write(&csv_path, csv(&parsed.details)).unwrap();
        let reimport = DroneLogbookParser::new(&db)
            .parse(&csv_path, &format!("csv-{i}"))
            .unwrap();
        let original = serde_json::to_value(&parsed.details).unwrap();
        let restored = serde_json::to_value(&reimport.details).unwrap();
        assert!(
            original == restored,
            "Extended data changed during CSV round trip for {}",
            path.file_name().unwrap().to_string_lossy()
        );
        let id = db.insert_flight(&parsed.metadata).unwrap();
        db.bulk_insert_telemetry(id, &parsed.points).unwrap();
        crate::parser::run_post_import_steps(
            &db,
            id,
            &parsed,
            &json!({"smart_tags_enabled":false}),
            "default",
        )
        .await;
        db.insert_flight_messages(id, &parsed.messages).unwrap();
        let stored = db.get_flight_details(id, true).unwrap();
        assert_eq!(stored.samples.len(), parsed.details.samples.len());
        let counts =
            parsed
                .details
                .samples
                .iter()
                .fold(BTreeMap::<String, usize>::new(), |mut m, s| {
                    *m.entry(s.kind.clone()).or_default() += 1;
                    m
                });
        let report = json!({"file":path.file_name().unwrap().to_string_lossy(),"model":parsed.metadata.drone_model,"points":parsed.points.len(),"photos":parsed.metadata.photo_count,"batteries":parsed.details.batteries.len(),"samples":counts,"messages":parsed.messages.len()});
        eprintln!("{}", report);
        reports.push(report);
    }
    if let Ok(path) = std::env::var("ODL_SAMPLE_REPORT") {
        std::fs::write(path, serde_json::to_vec_pretty(&reports).unwrap()).unwrap();
    }
}

/// Canonical exports are generated by the real frontend buildCsv function.
#[test]
#[ignore = "Set ODL_EXPORTED_CSV_DIR to validate frontend-generated private fixtures"]
fn canonical_metric_and_imperial_csv_preserve_extended_data_rc_and_photos() {
    let root = std::path::PathBuf::from(
        std::env::var("ODL_EXPORTED_CSV_DIR").expect("ODL_EXPORTED_CSV_DIR"),
    );
    let temp = tempfile::tempdir().unwrap();
    let db = Database::new(temp.path().into(), "default").unwrap();
    let mut count = 0;
    for entry in std::fs::read_dir(&root).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let expected: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let stem = path.file_stem().unwrap().to_string_lossy();
        for suffix in ["", "-imperial"] {
            let parsed = DroneLogbookParser::new(&db)
                .parse(
                    &root.join(format!("{stem}{suffix}.csv")),
                    &format!("{stem}{suffix}"),
                )
                .unwrap();
            assert_eq!(
                Some(i64::from(parsed.metadata.photo_count)),
                expected["photos"].as_i64(),
                "Photo count changed for {stem}{suffix}"
            );
            let details = serde_json::to_value(&parsed.details).unwrap();
            let mut original = expected["details"].clone();
            original
                .as_object_mut()
                .unwrap()
                .entry("equipmentNames")
                .or_insert(json!({}));
            assert!(
                details == original,
                "Extended data changed for {stem}{suffix}"
            );
            assert_eq!(
                serde_json::to_value(&parsed.messages).unwrap(),
                expected["messages"],
                "Messages changed for {stem}{suffix}"
            );
            assert_eq!(
                serde_json::to_value(
                    parsed
                        .points
                        .iter()
                        .map(|p| p.rc_signal)
                        .collect::<Vec<_>>()
                )
                .unwrap(),
                expected["rcSignal"],
                "RC signal changed for {stem}{suffix}"
            );
            count += 1;
        }
    }
    assert!(
        count >= 18,
        "Expected metric and imperial exports of all nine samples"
    );
}

#[test]
fn legacy_csv_without_extended_metadata_remains_supported() {
    let temp = tempfile::tempdir().unwrap();
    let db = Database::new(temp.path().into(), "default").unwrap();
    let path = temp.path().join("legacy.csv");
    std::fs::write(&path,"time_s,lat,lng,alt_m,speed_ms,battery_percent,metadata\n0,47,19,10,0,90,\"{\"\"flight_details\"\":null}\"\n1,47.00001,19.00001,11,1,89,\n").unwrap();
    let parsed = DroneLogbookParser::new(&db).parse(&path, "legacy").unwrap();
    assert_eq!(parsed.points.len(), 2);
    assert!(parsed.details.samples.is_empty());
}

#[test]
fn business_warning_snapshots_preserve_clear_and_recurrence_boundaries() {
    use dji_log_parser::record::go_business::{GOBusiness, GOBusinessWarning};
    let warning = || GOBusinessWarning {
        text: "Low battery (Code: 42)".into(),
        level: Some(2),
    };
    let snapshot = |warnings| {
        Record::GOBusiness(GOBusiness {
            warnings,
            status: None,
            tips: None,
        })
    };
    let data = extract(
        &[
            snapshot(Some(vec![warning()])),
            snapshot(Some(vec![warning()])),
            snapshot(None),
            snapshot(Some(vec![])),
            snapshot(Some(vec![warning()])),
        ],
        &[frame(false)],
    );
    assert_eq!(data.messages.len(), 2);
    assert_eq!(data.messages[0].code.as_deref(), Some("42"));
    assert_eq!(data.messages[1].source.as_deref(), Some("GOBusiness"));
}

#[test]
fn second_pack_measurements_do_not_require_a_second_serial() {
    let mut f = frame(false);
    f.battery.voltage = 30.2;
    f.battery1.voltage = Some(15.0);
    f.battery2.voltage = Some(15.2);
    let details = extract(&[], &[f]);
    assert_eq!(details.batteries.len(), 2);
    assert!(details.batteries[1].serial.is_none());
    let primary = details
        .samples
        .iter()
        .find(|s| s.kind == "battery" && s.slot == 1)
        .unwrap();
    assert_eq!(primary.value["voltage"], 15.0);
    assert!(details.samples.iter().any(|s| s.kind == "battery_total"
        && s.slot == 0
        && s.value["voltage"].as_f64().unwrap() > 30.0));
}
