//! Optional DJI data. Native record times are retained independently of display sampling.
use crate::models::FlightMessage;
use dji_log_parser::{
    frame::Frame,
    record::{smart_battery_group::SmartBatteryGroup, Record},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

pub const SAMPLE_KINDS: &[&str] = &[
    "battery",
    "battery_total",
    "rtk",
    "adsb",
    "environment",
    "control",
    "vision",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BatteryInfo {
    pub slot: u8,
    pub serial: Option<String>,
    pub cycle_count: Option<i32>,
    pub battery_life: Option<i32>,
    pub metadata: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailSample {
    pub kind: String,
    pub slot: u8,
    pub timestamp_ms: i64,
    pub value: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FlightDetails {
    pub schema_version: u32,
    pub parser_version: Option<String>,
    pub serials: Value,
    pub firmware: Value,
    pub equipment_names: BTreeMap<String, String>,
    pub capabilities: Vec<String>,
    pub batteries: Vec<BatteryInfo>,
    pub samples: Vec<DetailSample>,
    pub messages: Vec<FlightMessage>,
}
impl Default for FlightDetails {
    fn default() -> Self {
        Self {
            schema_version: 1,
            parser_version: None,
            serials: json!({}),
            firmware: json!({}),
            equipment_names: BTreeMap::new(),
            capabilities: vec![],
            batteries: vec![],
            samples: vec![],
            messages: vec![],
        }
    }
}
impl FlightDetails {
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 1 {
            return Err("Unsupported flight-detail metadata version".into());
        }
        if !self.serials.is_object()
            || !self.firmware.is_object()
            || self
                .serials
                .as_object()
                .unwrap()
                .values()
                .chain(self.firmware.as_object().unwrap().values())
                .any(|v| !v.is_null() && !v.is_string())
        {
            return Err("Invalid component metadata".into());
        }
        if self.samples.iter().any(|s| {
            !s.value.is_object()
                || s.timestamp_ms < 0
                || !SAMPLE_KINDS.contains(&s.kind.as_str())
                || s.slot > 2
        }) {
            return Err("Invalid flight-detail sample".into());
        }
        let mut slots = std::collections::HashSet::new();
        if self
            .batteries
            .iter()
            .any(|b| !(1..=2).contains(&b.slot) || !slots.insert(b.slot))
        {
            return Err("Invalid or repeated battery slot".into());
        }
        Ok(())
    }
    pub fn summary(&self) -> Self {
        Self {
            schema_version: self.schema_version,
            parser_version: self.parser_version.clone(),
            serials: self.serials.clone(),
            firmware: self.firmware.clone(),
            equipment_names: self.equipment_names.clone(),
            capabilities: self.capabilities.clone(),
            batteries: self.batteries.clone(),
            samples: vec![],
            messages: vec![],
        }
    }
}

fn sample(
    out: &mut FlightDetails,
    previous: &mut HashMap<(String, u8), Value>,
    kind: &str,
    slot: u8,
    timestamp_ms: i64,
    value: Value,
    always: bool,
) {
    let key = (kind.to_owned(), slot);
    if always || previous.get(&key) != Some(&value) {
        previous.insert(key, value.clone());
        out.samples.push(DetailSample {
            kind: kind.into(),
            slot,
            timestamp_ms,
            value,
        });
    }
}
fn message(out: &mut FlightDetails, timestamp_ms: i64, text: &str, severity: &str, source: &str) {
    message_event(out, timestamp_ms, text, severity, source, true);
}
fn message_event(
    out: &mut FlightDetails,
    timestamp_ms: i64,
    text: &str,
    severity: &str,
    source: &str,
    deduplicate: bool,
) {
    if text.trim().is_empty() {
        return;
    }
    let code = text
        .rsplit_once("Code:")
        .map(|(_, s)| s.trim_end_matches(')').trim().to_owned());
    // Suppress repeated active messages, but preserve a recurrence after a quiet interval.
    if deduplicate
        && out
            .messages
            .iter()
            .rev()
            .take_while(|m| timestamp_ms - m.timestamp_ms <= 1500)
            .any(|m| m.message == text && m.message_type == severity)
    {
        return;
    }
    out.messages.push(FlightMessage {
        timestamp_ms,
        message_type: severity.into(),
        message: text.into(),
        source: Some(source.into()),
        code,
    });
}

pub(super) fn elapsed_ms(frame: &Frame) -> i64 {
    (frame.custom.time * 1000.0).round() as i64
}

pub fn extract(records: &[Record], frames: &[Frame], collect_adsb: bool) -> FlightDetails {
    let mut out = FlightDetails {
        parser_version: Some("0.8.0".into()),
        ..Default::default()
    };
    if let Some(last) = frames.last() {
        out.serials = serde_json::to_value(&last.serial).unwrap_or_default();
        out.firmware = serde_json::to_value(&last.firmware).unwrap_or_default();
    }
    let dual = frames.iter().any(|frame| {
        frame
            .serial
            .battery2
            .as_deref()
            .is_some_and(|serial| !serial.trim().is_empty())
            || frame.battery2.voltage.is_some()
            || frame.battery2.cell_voltages.is_some()
    }) || records.iter().any(|record| {
        matches!(
            record,
            Record::SmartBatteryGroup(SmartBatteryGroup::SmartBatteryStatic(pack)) if pack.index == 2
        )
    });
    for slot in 1..=if dual { 2 } else { 1 } {
        let serial = out
            .serials
            .get(format!("battery{slot}"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_uppercase());
        out.batteries.push(BatteryInfo {
            slot,
            serial,
            ..Default::default()
        });
    }
    let mut previous = HashMap::new();
    let mut battery_states: BTreeMap<u8, Value> = BTreeMap::new();
    let mut frame_times = frames.iter().map(elapsed_ms);
    let mut previous_fly_time = None;
    let mut timestamp_ms = 0;
    let mut geoid = None;
    let mut vision_previous: HashMap<String, bool> = HashMap::new();
    let mut has_battery = false;
    let mut saw_adsb = false;
    let mut saw_vision = false;
    let has_vision_records = records.iter().any(|r| matches!(r, Record::VisionGroup(_)));
    let mut previous_rth_obstacle = false;
    let mut business_active: HashMap<String, std::collections::HashSet<(String, String)>> =
        HashMap::new();
    for record in records {
        let (kind, content) = match record {
            Record::OSD(osd) => {
                // Match the parser's frame boundaries. OSD records that repeat a
                // positive flight time update the same frame.
                if !(osd.fly_time > 0.0 && previous_fly_time == Some(osd.fly_time)) {
                    timestamp_ms = frame_times.next().unwrap_or(timestamp_ms);
                }
                previous_fly_time = Some(osd.fly_time);
                let rth_obstacle = matches!(
                    osd.flight_action,
                    dji_log_parser::record::osd::FlightAction::GoHomeAvoid
                );
                if !has_vision_records && rth_obstacle != previous_rth_obstacle {
                    message(
                        &mut out,
                        timestamp_ms,
                        if rth_obstacle {
                            "Obstacle Avoidance during RTH"
                        } else {
                            "Obstacle avoidance during RTH: cleared"
                        },
                        if rth_obstacle { "warn" } else { "tip" },
                        "OSD",
                    );
                }
                previous_rth_obstacle = rth_obstacle;
                continue;
            }
            Record::ADSBFlightData(_) if !collect_adsb => continue,
            Record::SmartBatteryGroup(_)
            | Record::RTKDifference(_)
            | Record::ADSBFlightData(_)
            | Record::VisionGroup(_)
            | Record::GroundStationPushData(_)
            | Record::GOBusiness(_)
            | Record::AppTip(_)
            | Record::AppWarn(_)
            | Record::AppSeriousWarn(_) => {
                let v = serde_json::to_value(record).unwrap_or_default();
                (
                    v["type"].as_str().unwrap_or("").to_owned(),
                    v["content"].clone(),
                )
            }
            _ => continue,
        };
        match kind.as_str() {
            "GroundStationPushData" => {
                if let Some(g) = content["geoidHeight"].as_f64() {
                    geoid = Some(g);
                }
            }
            "SmartBatteryGroup" => {
                let idx = content["index"].as_u64().unwrap_or(0) as u8;
                let slot = if !dual && idx == 0 { 1 } else { idx };
                if slot > 2 {
                    continue;
                }
                match content["type"].as_str() {
                    Some("SmartBatteryStatic") => {
                        if let Some(b) = out.batteries.iter_mut().find(|b| b.slot == slot) {
                            b.cycle_count = content["loopTimes"].as_i64().map(|n| n as i32);
                            b.battery_life = content["batteryLife"]
                                .as_i64()
                                .filter(|n| *n > 0 && *n <= 100)
                                .map(|n| n as i32);
                            b.metadata = content.clone();
                        }
                    }
                    Some("SmartBatteryDynamic") | Some("SmartBatterySingleVoltage") => {
                        let state = battery_states.entry(slot).or_insert_with(|| json!({}));
                        let object = state.as_object_mut().unwrap();
                        for (from, to) in [
                            ("capacityPercent", "chargeLevel"),
                            ("currentVoltage", "voltage"),
                            ("currentCurrent", "current"),
                            ("remainedCapacity", "currentCapacity"),
                            ("fullCapacity", "fullCapacity"),
                            ("temperature", "temperature"),
                            ("remainingEnergy", "remainingEnergy"),
                            ("cellVoltages", "cellVoltages"),
                            ("cellCount", "cellNum"),
                        ] {
                            if let Some(v) = content.get(from).filter(|v| !v.is_null()) {
                                object.insert(to.into(), v.clone());
                            }
                        }
                        if content.get("cellVoltages").is_some() {
                            object.insert("isCellVoltageEstimated".into(), json!(false));
                        }
                        sample(
                            &mut out,
                            &mut previous,
                            if slot == 0 {
                                "battery_total"
                            } else {
                                "battery"
                            },
                            slot,
                            timestamp_ms,
                            state.clone(),
                            false,
                        );
                        has_battery |= content["type"] == "SmartBatteryDynamic";
                    }
                    _ => {}
                }
            }
            "RTKDifference" => {
                let mut value = content;
                let satellites = value["antenna1Satellites"]
                    .as_object()
                    .and_then(|o| o.values().filter_map(Value::as_u64).reduce(|a, b| a + b));
                value["satellites"] = json!(satellites);
                let altitude = if value["solution"] == "None" {
                    None
                } else {
                    geoid.and_then(|g| value["ellipsoidHeight"].as_f64().map(|h| h - g))
                };
                value["altitude"] = json!(altitude);
                value["altitudeReference"] = json!(altitude.map(|_| "MSL"));
                if let Some(last) = previous.get(&("rtk".into(), 0)) {
                    if last["solution"] != value["solution"] {
                        message(
                            &mut out,
                            timestamp_ms,
                            &format!(
                                "RTK solution changed from {} to {}",
                                last["solution"].as_str().unwrap_or("Unknown"),
                                value["solution"].as_str().unwrap_or("Unknown")
                            ),
                            if value["solution"] == "Fixed" {
                                "tip"
                            } else {
                                "warn"
                            },
                            "RTKDifference",
                        );
                    }
                }
                sample(&mut out, &mut previous, "rtk", 0, timestamp_ms, value, true);
            }
            "ADSBFlightData" => {
                saw_adsb = true;
                for aircraft in content["aircraft"].as_array().into_iter().flatten() {
                    sample(
                        &mut out,
                        &mut previous,
                        "adsb",
                        0,
                        timestamp_ms,
                        aircraft.clone(),
                        true,
                    );
                }
            }
            "VisionGroup" => {
                saw_vision = true;
                for entry in content["entries"].as_array().into_iter().flatten() {
                    for (field, label) in [
                        ("isBraking", "Obstacle braking"),
                        ("isAvoidingObstacle", "Obstacle avoidance"),
                        ("isAvoidingActiveObstacle", "Moving obstacle avoidance"),
                        ("isNearHorizontalLimit", "Near horizontal limit"),
                        ("isAtAirportAltitudeLimit", "Airport altitude limit"),
                        ("isAtGroundLimit", "Ground limit"),
                        ("isAvoidingObstacleLegacy", "Obstacle avoidance"),
                        (
                            "isLandingConfirmationNeeded",
                            "Landing confirmation required",
                        ),
                        ("isAtDistanceLimit", "Distance limit"),
                        ("isAtAirportBoundary", "Airport boundary"),
                        ("isAtLowAltitudeLimit", "Low altitude limit"),
                        ("isAscentLimitedByObstacle", "Ascent limited by obstacle"),
                    ] {
                        if let Some(value) = entry[field].as_bool() {
                            let prev = vision_previous.insert(field.into(), value);
                            if prev != Some(value) && (value || prev.is_some()) {
                                message(
                                    &mut out,
                                    timestamp_ms,
                                    &format!(
                                        "{label}: {}",
                                        if value { "active" } else { "cleared" }
                                    ),
                                    if value { "warn" } else { "tip" },
                                    "VisionGroup",
                                );
                            }
                        }
                    }
                }
            }
            "GOBusiness" => {
                // Lists are complete active snapshots only when present. An empty list
                // clears them; an absent list leaves the previous state unchanged.
                for (field, severity) in [("tips", "tip"), ("warnings", "warn")] {
                    if let Some(list) = content[field].as_array() {
                        let previous = business_active.entry(field.into()).or_default();
                        let mut next = std::collections::HashSet::new();
                        for m in list {
                            if let Some(text) = m["text"].as_str().filter(|s| !s.trim().is_empty())
                            {
                                let severity = if field == "warnings"
                                    && m["level"].as_u64().unwrap_or(0) < 2
                                {
                                    "tip"
                                } else {
                                    severity
                                };
                                let key = (severity.to_owned(), text.to_owned());
                                if next.insert(key.clone()) && !previous.contains(&key) {
                                    message_event(
                                        &mut out,
                                        timestamp_ms,
                                        text,
                                        severity,
                                        "GOBusiness",
                                        false,
                                    );
                                }
                            }
                        }
                        *previous = next;
                    }
                }
            }
            "AppTip" | "AppWarn" | "AppSeriousWarn" => {
                if let Some(text) = content["message"].as_str() {
                    message(
                        &mut out,
                        timestamp_ms,
                        text,
                        if kind == "AppTip" { "tip" } else { "warn" },
                        &kind,
                    );
                }
            }
            _ => {}
        }
    }
    for battery in &mut out.batteries {
        for frame in frames.iter().rev() {
            let (cycles, life) = if dual {
                let pack = if battery.slot == 1 { &frame.battery1 } else { &frame.battery2 };
                (pack.cycle_count, pack.life)
            } else {
                (frame.battery.cycle_count, frame.battery.life)
            };
            battery.cycle_count = battery.cycle_count.or(cycles.map(i32::from));
            battery.battery_life = battery.battery_life.or(life.map(i32::from));
            if battery.cycle_count.is_some() && battery.battery_life.is_some() {
                break;
            }
        }
    }

    if !has_battery {
        // Cell-only records do not replace the ordinary battery measurements.
        // Normalized frames merge both sources, retaining cell measurement quality.
        out.samples
            .retain(|s| s.kind != "battery" && s.kind != "battery_total");
        previous.retain(|(kind, _), _| kind != "battery" && kind != "battery_total");
    }
    for frame in frames {
        let t = elapsed_ms(frame);
        if !has_battery {
            if dual {
                sample(
                    &mut out,
                    &mut previous,
                    "battery_total",
                    0,
                    t,
                    serde_json::to_value(&frame.battery).unwrap_or_default(),
                    false,
                );
                for (slot, pack) in [(1, &frame.battery1), (2, &frame.battery2)] {
                    if pack.voltage.is_some() || pack.cell_voltages.is_some() {
                        sample(
                            &mut out,
                            &mut previous,
                            "battery",
                            slot,
                            t,
                            serde_json::to_value(pack).unwrap_or_default(),
                            false,
                        );
                    }
                }
            } else {
                sample(
                    &mut out,
                    &mut previous,
                    "battery",
                    1,
                    t,
                    serde_json::to_value(&frame.battery).unwrap_or_default(),
                    false,
                );
            }
        }
        let b = &frame.battery;
        let o = &frame.osd;
        sample(
            &mut out,
            &mut previous,
            "environment",
            0,
            t,
            json!({"windSpeed":o.wind_speed,"windDirection":o.wind_direction,"usefulTime":b.useful_time,"goHomeTime":b.go_home_time,"landTime":b.land_time,"goHomeBattery":b.go_home_battery,"landBattery":b.land_battery,"lowWarning":b.low_warning,"seriousLowWarning":b.serious_low_warning,"altitudeReference":"MSL","homeAltitude":frame.home.altitude}),
            false,
        );
        sample(
            &mut out,
            &mut previous,
            "control",
            0,
            t,
            json!({"modeSwitch":frame.rc.mode_switch,"failSafeAction":frame.rc.fail_safe_action,"controlDevice":o.control_device,"positionSource":o.position_source,"appAileron":frame.app.aileron_normalized,"appElevator":frame.app.elevator_normalized,"appThrottle":frame.app.throttle_normalized,"appRudder":frame.app.rudder_normalized,"rcAileron":frame.rc.aileron_normalized,"rcElevator":frame.rc.elevator_normalized,"rcThrottle":frame.rc.throttle_normalized,"rcRudder":frame.rc.rudder_normalized,"appLatitude":frame.app.latitude,"appLongitude":frame.app.longitude,"directionOfTravel":o.direction_of_travel}),
            false,
        );
        if saw_vision {
            sample(
                &mut out,
                &mut previous,
                "vision",
                0,
                t,
                serde_json::to_value(&frame.vision).unwrap_or_default(),
                false,
            );
        }
    }
    out.capabilities = out
        .samples
        .iter()
        .map(|s| s.kind.clone())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    if saw_adsb && !out.capabilities.iter().any(|k| k == "adsb") {
        out.capabilities.push("adsb".into());
    }
    out.messages.sort_by_key(|m| m.timestamp_ms);
    out
}
