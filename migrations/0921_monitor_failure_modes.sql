-- A service has one current telemetry outage per configured failure mode.
CREATE UNIQUE INDEX svc_monitor_failure_mode_open ON svc_records(
 workspace_id, json_extract(data_json, '$.serviceId'), json_extract(data_json, '$.monitorFailureMode')
)
WHERE kind = 'incident' AND json_extract(data_json, '$.monitorFailureMode') IS NOT NULL
 AND json_extract(data_json, '$.monitorRecovery') IS NULL
 AND COALESCE(json_extract(data_json, '$.adoption.historical'), 0) = 0;
