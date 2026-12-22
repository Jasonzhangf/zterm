// @chip:circuit-pure
//! Pure Android session context decision circuits.
//!
//! Migrated from the eight `android/src/contexts/session-*-chips.ts` files.
//! Cold tables flow through requests; production code uses zero handwritten
//! conditional branching.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, Default)]
pub struct AndroidSessionColdPolicy;

pub const DEFAULT_ANDROID_SESSION_COLD_POLICY: AndroidSessionColdPolicy = AndroidSessionColdPolicy;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionValueRequest {
    #[serde(default)]
    pub table: Value,
    #[serde(default)]
    pub input: Value,
}

fn jb(v: &Value, k: &str) -> bool { v.get(k).and_then(Value::as_bool).unwrap_or(false) }
fn ob(v: &Value, k: &str) -> Option<bool> { v.get(k).and_then(Value::as_bool) }
fn ji(v: &Value, k: &str) -> i64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0).floor() as i64 }
fn oi(v: &Value, k: &str) -> Option<i64> { v.get(k).and_then(Value::as_f64).map(|x| x.floor() as i64) }
fn js(v: &Value, k: &str) -> String { v.get(k).and_then(Value::as_str).unwrap_or("").to_string() }
fn os(v: &Value, k: &str) -> Option<String> { v.get(k).and_then(Value::as_str).map(str::to_string) }
fn arr<'a>(v: &'a Value, k: &str) -> &'a [Value] { v.get(k).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) }
fn rb(row: &Value, k: &str, f: bool) -> bool { ob(row, k).map_or(true, |x| x == f) }
fn rs(row: &Value, k: &str, f: &str) -> bool { row.get(k).and_then(Value::as_str).map_or(true, |x| x == f) }
fn pick(table: &[Value], pred: impl Fn(&Value) -> bool) -> Result<Value, String> {
    lut::lookup_unique(table, pred).cloned().map_err(|e| e.to_string())
}
fn out(row: &Value, keys: &[&str]) -> Value {
    let mut m = serde_json::Map::new();
    for k in keys { m.insert((*k).to_string(), row.get(*k).cloned().unwrap_or(Value::Null)); }
    Value::Object(m)
}
fn null_or(v: Option<i64>) -> Value { v.map(Value::from).unwrap_or(Value::Null) }
fn table_of(f: &Value) -> Vec<Value> { f["table"].as_array().cloned().unwrap_or_default() }

// --- buffer helpers ---
fn classify_frame_repair(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let pending = jb(&i, "hasResource") && jb(&i, "hasErrorTruth") && js(&i, "repairStatus") == "pending" && jb(&i, "hasRepairRange");
    let revision = oi(&i, "errorRevision").or(oi(&i, "liveHeadRevision").filter(|x| *x > 0));
    let resolved = revision.is_some();
    let already = revision.map_or(false, |rev| arr(&i, "dispatchedRevisions").iter().any(|v| v.as_f64().map(|x| x as i64) == Some(rev)));
    Ok(json!({"table": r.table, "pending": pending, "resolved": resolved, "already": already, "revision": null_or(revision)}))
}
fn decide_frame_repair(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasPendingRepairRange", jb(&f, "pending")) && rb(x, "hasResolvedRepairRevision", jb(&f, "resolved")) && rb(x, "alreadyDispatchedForRevision", jb(&f, "already")))?;
    Ok(json!({"action": row["action"], "repairRevision": f["revision"]}))
}

fn classify_frame_rejection(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let pending = oi(&i, "pendingRevision").unwrap_or(-1);
    let preserved = jb(&i, "preservePending").then_some(-1).unwrap_or(pending);
    let retained = preserved.max(oi(&i, "errorRevision").unwrap_or(-1));
    let incoming = oi(&i, "incomingRevision");
    let stale = incoming.map_or(false, |x| retained >= 0 && x < retained);
    Ok(json!({"table": r.table, "stale": stale, "already": jb(&i, "repairAlreadyDispatched"), "staleError": js(&i, "rejectionError") == "stale-frame", "canSchedule": jb(&i, "repairEligible") && jb(&i, "hasRepairRange"), "retained": retained}))
}
fn decide_frame_rejection(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "isStaleIncomingRejection", jb(&f, "stale")) && rb(x, "repairAlreadyDispatched", jb(&f, "already")) && rb(x, "isStaleFrameError", jb(&f, "staleError")) && rb(x, "canSchedulePendingRepair", jb(&f, "canSchedule")))?;
    Ok(json!({"status": row["status"], "retainedRevision": f["retained"], "triggerRepairDispatch": row["triggerRepairDispatch"]}))
}

fn classify_post_apply_visible(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let ps = ji(&i, "previousStartIndex").max(0);
    let pe = ji(&i, "previousEndIndex").max(0);
    let pt = ji(&i, "previousTailEndIndex").max(0);
    let nt = ji(&i, "nextTailEndIndex").max(0);
    let ve = ji(&i, "visibleEndIndex").max(0);
    let following = pe > ps && ve >= pt - 1;
    let changed = jb(&i, "hasCurrentVisibleRange") && following && nt != pt;
    Ok(json!({"table": r.table, "current": jb(&i, "hasCurrentVisibleRange"), "changed": changed}))
}
fn decide_post_apply_visible(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasCurrentVisibleRange", jb(&f, "current")) && rb(x, "wasFollowingAndTailChanged", jb(&f, "changed")))?;
    Ok(row["action"].clone())
}

fn classify_full_tail(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let ir = oi(&i, "incomingRevision"); let lr = oi(&i, "localRevision");
    let start = oi(&i, "startIndex"); let end = oi(&i, "endIndex");
    let valid_older = ir.map_or(false, |x| lr.map_or(false, |l| x > 0 && l > 0 && x < l)) && ji(&i, "rawLineCount") > 0;
    let valid_window = start.map_or(false, |s| s >= 0) && end.map_or(false, |e| e > start.unwrap_or(0));
    let chunk_count = oi(&i, "frameChunkCount");
    let fs = oi(&i, "frameStartIndex"); let fe = oi(&i, "frameEndIndex"); let fc = oi(&i, "frameChunkIndex");
    let has_meta = jb(&i, "hasFrameMetadata"); let has_win = jb(&i, "hasFrameWindowMetadata");
    let avs = oi(&i, "availableStartIndex"); let ave = oi(&i, "availableEndIndex");
    let single = chunk_count == Some(1) && (!has_win || (fs == start && fe == end && fc == Some(0)));
    let multi = chunk_count.map_or(false, |c| c > 1) && fs.map_or(false, |x| x >= 0) && fe.map_or(false, |y| y > fs.unwrap_or(0)) && fc.map_or(false, |x| x >= 0 && x < chunk_count.unwrap_or(0)) && oi(&i, "generatedAt").map_or(false, |g| g > 0) && start.map_or(false, |s| s >= fs.unwrap_or(0)) && end.map_or(false, |e| e <= fe.unwrap_or(0)) && chunk_count.unwrap_or(0) <= fe.unwrap_or(0) - fs.unwrap_or(0);
    let s = start.unwrap_or(0); let e = end.unwrap_or(0);
    let multi_shape = chunk_count.map_or(false, |c| c >= 1) && (single || multi);
    let shape = mux::mux2_lazy(valid_window, (), |_| {
        mux::mux2_lazy((!has_meta), (), |_| Some( avs == Some(s) && ave == Some(e)), |_| None).or(mux::mux2_lazy(multi_shape, (), |_| Some( {
            let ws = chunk_count.eq(&Some(1)).then_some(s).unwrap_or(fs.unwrap_or(0));
            let we = chunk_count.eq(&Some(1)).then_some(e).unwrap_or(fe.unwrap_or(0));
            avs == Some(ws) && ave == Some(we)
        }), |_| None)).unwrap_or(false)
    }, |_| false);
    let contiguous = valid_window && ji(&i, "normalizedLineCount") == end.unwrap_or(0) - start.unwrap_or(0) && jb(&i, "normalizedLinesContiguous");
    Ok(json!({"table": r.table, "older": valid_older, "window": valid_window, "shape": shape, "contiguous": contiguous}))
}
fn decide_full_tail(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasValidOlderRevisionAndLines", jb(&f, "older")) && rb(x, "hasValidPayloadWindow", jb(&f, "window")) && rb(x, "frameShapeAndAvailableBoundsValid", jb(&f, "shape")) && rb(x, "linesAreContiguousOverPayloadWindow", jb(&f, "contiguous")))?;
    Ok(row["authoritative"].clone())
}

// --- buffer sync ---
fn n0(v: Option<f64>) -> i64 { v.map(|x| x.floor().max(0.0) as i64).unwrap_or(0) }
fn on0(v: &Value, k: &str) -> i64 { n0(v.get(k).and_then(Value::as_f64)) }
fn head_buffer_rows(i: &Value) -> i64 {
    let raw = ji(&i["plannerBuffer"], "rows");
    (raw != 0).then_some(raw).unwrap_or(24).max(1)
}
fn vr_rows(i: &Value) -> i64 {
    let vr = i.get("visibleRange").filter(|v| !v.is_null());
    let from_vr = vr.and_then(|v| v.get("viewportRows")).and_then(Value::as_f64).filter(|x| *x > 0.0).map(|x| x.floor().max(1.0) as i64);
    let from_buf = i["plannerBuffer"].get("rows").and_then(Value::as_f64).filter(|x| *x > 0.0).map(|x| x.floor().max(1.0) as i64);
    from_vr.or(from_buf).unwrap_or(1)
}
fn vr_end(i: &Value) -> i64 {
    let vr = i.get("visibleRange").filter(|v| !v.is_null());
    let direct = vr.and_then(|v| v.get("endIndex")).and_then(Value::as_f64).filter(|x| x.is_finite()).map(|x| x.floor().max(0.0) as i64);
    let dh = i.get("demandHead").and_then(|h| h.get("daemonHeadEndIndex")).and_then(Value::as_f64).filter(|x| *x != 0.0 && !x.is_nan());
    let bt = i["plannerBuffer"].get("bufferTailEndIndex").and_then(Value::as_f64).filter(|x| *x != 0.0 && !x.is_nan());
    let be = i["plannerBuffer"].get("endIndex").and_then(Value::as_f64).filter(|x| *x != 0.0 && !x.is_nan());
    direct.unwrap_or(dh.or(bt).or(be).map(|x| x.floor().max(0.0) as i64).unwrap_or(0))
}
fn tail_target_end(i: &Value) -> i64 {
    i.get("demandHead").and_then(|h| h.get("daemonHeadEndIndex")).and_then(Value::as_f64).filter(|x| x.is_finite())
        .map(|x| x.floor().max(0.0) as i64).unwrap_or(vr_end(i).max(0))
}
fn should_pull_follow(i: &Value) -> bool {
    let vp = vr_rows(i);
    let desired = tail_target_end(i);
    let b = &i["plannerBuffer"];
    let dr = on0(&i["demandHead"], "daemonHeadRevision");
    let lr = on0(b, "revision");
    let ls = on0(b, "startIndex");
    let le = on0(b, "endIndex").max(ls);
    let local_has = le > ls;
    let dist = (desired - le).max(0);
    (!local_has) || dist > vp || le < desired || (local_has && dist == 0 && dr > lr)
}
fn authoritative_available_end(i: &Value) -> Option<i64> {
    let lh = i.get("liveHead").filter(|v| !v.is_null());
    let b = &i["plannerBuffer"];
    let lh_avail = lh.and_then(|h| h.get("availableEndIndex")).and_then(Value::as_f64).filter(|x| x.is_finite()).map(|x| x.floor().max(0.0) as i64);
    let lh_latest = lh.and_then(|h| h.get("latestEndIndex")).and_then(Value::as_f64).filter(|x| *x > 0.0).map(|x| x.floor().max(0.0) as i64);
    let dh = i.get("demandHead");
    let dh_active = on0(&dh.cloned().unwrap_or(Value::Null), "daemonHeadRevision") > 0 || on0(&dh.cloned().unwrap_or(Value::Null), "daemonHeadEndIndex") > 0;
    let daemon = mux::mux2_lazy(dh_active, (), |_| Some( on0(&dh.cloned().unwrap_or(Value::Null), "daemonHeadEndIndex")), |_| None);
    let bt = b.get("bufferTailEndIndex").and_then(Value::as_f64).filter(|x| *x > 0.0).map(|x| x.floor().max(0.0) as i64);
    let be = b.get("endIndex").and_then(Value::as_f64).filter(|x| *x > 0.0).map(|x| x.floor().max(0.0) as i64);
    lh_avail.or(lh_latest).or(daemon).or(bt).or(be)
}
fn needs_reading_repair(i: &Value) -> bool {
    let has_vr = i.get("visibleRange").map_or(false, |v| !v.is_null());
    let active = mux::mux2_lazy(has_vr, (), |_| {
        let vp = vr_rows(i);
        let viewport_end = vr_end(i);
        let avail_start = n0(i.get("liveHead").filter(|v| !v.is_null()).and_then(|h| h.get("availableStartIndex")).and_then(Value::as_f64));
        let req_end = avail_start.max(viewport_end);
        let req_start = avail_start.max(req_end - vp);
        let auth_end = authoritative_available_end(i);
        let vis_start = req_start;
        let vis_end = vis_start.max(auth_end.map_or(req_end, |a| a.min(req_end)));
        let local_start = on0(&i["plannerBuffer"], "startIndex");
        let local_end = on0(&i["plannerBuffer"], "endIndex").max(local_start);
        let gap = arr(&i["plannerBuffer"], "gapRanges").iter().any(|g| {
            let gs = on0(g, "startIndex");
            let ge = on0(g, "endIndex");
            gs < ge && gs < vis_end && ge > vis_start
        });
        vis_end > vis_start && (local_start > vis_start || local_end < vis_end || gap)
    }, |_| false);
    active
}
fn classify_head_pull(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let has_vr = i.get("visibleRange").map_or(false, |v| !v.is_null());
    let active = jb(&i, "isActiveSession"); let live = jb(&i, "isLiveSession");
    let eligible = !has_vr && (active || live) && i.get("liveHead").map_or(false, |v| !v.is_null());
    let passive = live && !active;
    let vp = head_buffer_rows(&i);
    let bootstrap = passive.then_some(vp).unwrap_or(vp * 3);
    let avail = i.get("liveHead").and_then(|h| oi(h, "availableStartIndex")).unwrap_or(0).max(0);
    let req_end = {
        let le = oi(&i, "latestEndIndex").unwrap_or(0);
        let hle = i.get("liveHead").and_then(|h| oi(h, "latestEndIndex")).unwrap_or(0);
        (le > 0).then_some(le).unwrap_or(hle).max(0)
    };
    let passive_tail = (req_end - vp).max(avail);
    let req_start = (req_end - bootstrap).max(avail);
    let tail_gap = passive && arr(&i["plannerBuffer"], "gapRanges").iter().any(|g| ji(g, "startIndex") < req_end && ji(g, "endIndex") > passive_tail);
    let unchanged = eligible && passive && !jb(&i, "revisionResetDetected") && !jb(&i, "localWindowInvalid") && !tail_gap && ji(&i, "latestRevision") <= ji(&i, "localRevision") && ji(&i, "latestEndIndex") <= ji(&i, "localEndIndex");
    let tail_refresh = has_vr && (jb(&i, "revisionResetDetected") || jb(&i, "localWindowInvalid") || jb(&i, "pendingResumeTailRefresh") || should_pull_follow(&i));
    let reading = has_vr && !tail_refresh && needs_reading_repair(&i);
    let reason = jb(&i, "revisionResetDetected").then_some("buffer-head-revision-reset")
        .or(jb(&i, "localWindowInvalid").then_some("buffer-head-invalid-local-window"))
        .or(jb(&i, "pendingResumeTailRefresh").then_some("buffer-head-resume-tail"))
        .unwrap_or("buffer-head-update");
    Ok(json!({"table": r.table, "hasVr": has_vr, "eligible": eligible, "passive": passive, "unchanged": unchanged, "tail": tail_refresh, "reading": reading, "vp": vp, "bootstrap": bootstrap, "reqStart": req_start, "reqEnd": req_end, "reason": reason}))
}
fn decide_head_pull(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasVisibleRange", jb(&f, "hasVr")) && rb(x, "eligibleBootstrap", jb(&f, "eligible")) && rb(x, "isPassiveLiveSession", jb(&f, "passive")) && rb(x, "passiveHeadUnchanged", jb(&f, "unchanged")) && rb(x, "needsTailRefresh", jb(&f, "tail")) && rb(x, "needsReadingRepair", jb(&f, "reading")))?;
    Ok(json!({"action": row["action"], "isPassiveLiveSession": f["passive"], "viewportRows": f["vp"], "bootstrapRows": f["bootstrap"], "requestStartIndex": f["reqStart"], "requestEndIndex": f["reqEnd"], "tailRefreshReason": f["reason"]}))
}

fn classify_pull_suppression(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let p = &i["payload"];
    let prs = ji(p, "requestStartIndex").max(0); let pre = ji(p, "requestEndIndex").max(0);
    let pls = ji(p, "localStartIndex").max(0); let ple = ji(p, "localEndIndex").max(0);
    let pkr = ji(p, "knownRevision").max(0);
    let phr = ji(&i["effectiveHead"], "daemonHeadRevision").max(0);
    let phe = ji(&i["effectiveHead"], "daemonHeadEndIndex").max(0);
    let empty = pre <= prs;
    let head_not_advanced = !jb(&i, "revisionResetRequest") && (phr == pkr || phr == 0);
    let covered = head_not_advanced && prs >= pls && pre <= ple;
    let suppress = js(&i, "requestPurpose") == "tail-refresh" && !jb(&i, "hasExplicitOverride") && !jb(&i, "invalidLocalWindow") && js(&i, "sameEndRefreshMode") == "auto" && (empty || covered);
    let pull = i.get("inFlightPull").filter(|v| !v.is_null());
    let (has, expired, age, stale_covered, duplicate, suppress_after) = pull.map(|p| {
        let age = (ji(&i, "nowMs") - ji(p, "startedAt").max(0)).max(0);
        let expired = age >= ji(&i, "pullRequestStaleMs");
        let target = ji(p, "targetEndIndex").max(0);
        let beyond = target > ple;
        let must_reissue = expired && (beyond || !head_not_advanced);
        let covers = covers_request(p, &i["payload"]);
        let stale_cov = expired && !must_reissue && covers;
        let authoritative = jb(&i, "hasLiveHeadEndIndex") || phr > 0 || phe > 0;
        let exact = match_exact(p, &i["payload"], phr);
        let blind = js(&i, "requestPurpose") == "reading-repair" && !authoritative && ji(p, "requestKnownRevision") == pkr && ji(p, "requestLocalStartIndex") == pls && ji(p, "requestLocalEndIndex") == ple;
        let dup = !expired && (exact || blind || (!jb(&i, "revisionResetRequest") && covers));
        (true, expired, age, stale_cov, dup, suppress && !must_reissue)
    }).unwrap_or((false, false, 0, false, false, suppress));
    Ok(json!({"table": r.table, "hasPull": has, "expired": expired, "staleCovered": stale_covered, "duplicate": duplicate, "suppress": suppress_after, "age": age, "prs": prs, "pre": pre, "pls": pls, "ple": ple, "pkr": pkr, "phr": phr, "empty": empty, "covered": covered}))
}
fn pull_sig(v: &Value) -> String { v.get("repairSignature").and_then(Value::as_str).unwrap_or("").to_string() }
fn request_sig(payload: &Value) -> String {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SigRange { start_index: i64, end_index: i64 }
    let ranges: Vec<SigRange> = arr(payload, "missingRanges").iter().map(|r| SigRange {
        start_index: on0(r, "startIndex"),
        end_index: on0(r, "endIndex"),
    }).collect();
    mux::mux2_owned(
        ranges.is_empty(),
        String::new(),
        serde_json::to_string(&ranges).unwrap_or_default(),
    )
}
fn covers_request(pull: &Value, payload: &Value) -> bool {
    let known = on0(payload, "knownRevision");
    let local_start = on0(payload, "localStartIndex");
    let local_end = on0(payload, "localEndIndex");
    let req_start = on0(payload, "requestStartIndex");
    let req_end = on0(payload, "requestEndIndex");
    let req_head = on0(payload, "targetHeadRevision");
    let same_local = ji(pull, "requestKnownRevision") == known && ji(pull, "requestLocalStartIndex") == local_start && ji(pull, "requestLocalEndIndex") == local_end;
    let range_cover = ji(pull, "targetStartIndex") <= req_start && ji(pull, "targetEndIndex") >= req_end;
    let purpose_or_head = js(pull, "purpose") != "tail-refresh" || ji(pull, "targetHeadRevision") == req_head || range_cover;
    same_local && purpose_or_head && pull_sig(pull) == request_sig(payload) && range_cover
}
fn match_exact(pull: &Value, payload: &Value, target_head_rev: i64) -> bool {
    let known = on0(payload, "knownRevision");
    let local_start = on0(payload, "localStartIndex");
    let local_end = on0(payload, "localEndIndex");
    let req_start = on0(payload, "requestStartIndex");
    let req_end = on0(payload, "requestEndIndex");
    ji(pull, "requestKnownRevision") == known && ji(pull, "requestLocalStartIndex") == local_start && ji(pull, "requestLocalEndIndex") == local_end
        && ji(pull, "targetStartIndex") == req_start && ji(pull, "targetEndIndex") == req_end
        && pull_sig(pull) == request_sig(payload) && ji(pull, "targetHeadRevision") == target_head_rev
}
fn decide_pull_suppression(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasInFlightPull", jb(&f, "hasPull")) && rb(x, "pullExpired", jb(&f, "expired")) && rb(x, "staleSettledByCoverage", jb(&f, "staleCovered")) && rb(x, "inFlightDuplicate", jb(&f, "duplicate")) && rb(x, "suppressAfterInFlight", jb(&f, "suppress")))?;
    let decision = js(&row, "decision"); let d = decision.as_str();
    let expire = ["expire-and-drop-covered","expire-and-skip-redundant","expire-and-dispatch"].contains(&d);
    let supersede = ["supersede-and-skip-redundant","supersede-and-dispatch"].contains(&d);
    let logskip = ["expire-and-skip-redundant","supersede-and-skip-redundant","skip-redundant-tail"].contains(&d);
    let dispatch = ["expire-and-dispatch","supersede-and-dispatch","dispatch"].contains(&d);
    Ok(json!({"decision": decision, "pullAgeMs": f["age"], "payloadRequestStart": f["prs"], "payloadRequestEnd": f["pre"], "payloadLocalStart": f["pls"], "payloadLocalEnd": f["ple"], "payloadKnownRevision": f["pkr"], "payloadHeadRevision": f["phr"], "payloadWindowEmpty": f["empty"], "payloadWindowCoveredByLocal": f["covered"], "expireStalePull": expire, "supersedeInFlightPull": supersede, "logSkipCoveredWindow": logskip, "shouldDispatch": dispatch}))
}

fn classify_epoch(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let wait = jb(&i, "hasRevisionResetExpectation") && jb(&i, "hasLowerRevisionPayload") && ji(&i, "localLineCount") > 0 && ji(&i, "incomingLineCount") == 0 && ji(&i, "incomingEndIndex") <= ji(&i, "incomingStartIndex");
    let stale = !jb(&i, "hasRevisionResetExpectation") && ji(&i, "localRevision") > 0 && ji(&i, "incomingRevision") < ji(&i, "localRevision");
    let has_pending_refresh = ob(&i, "pendingSameRevisionRefreshPurpose").unwrap_or(false)
        || os(&i, "pendingSameRevisionRefreshPurpose").map_or(false, |s| !s.trim().is_empty());
    let conflict = jb(&i, "hasSameRevisionOverwrite") && !has_pending_refresh;
    let sparse = ji(&i, "localRevision") > 0 && ji(&i, "incomingRevision") > ji(&i, "localRevision") + 1 && jb(&i, "isSparseWindow");
    let requested = jb(&i, "hasSameRevisionOverwrite") && has_pending_refresh;
    Ok(json!({"table": r.table, "wait": wait, "stale": stale, "conflict": conflict, "sparse": sparse, "requested": requested}))
}
fn decide_epoch(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "waitResetNonEmpty", jb(&f, "wait")) && rb(x, "staleLowerRevision", jb(&f, "stale")) && rb(x, "unrequestedSameRevisionConflict", jb(&f, "conflict")) && rb(x, "revisionGapSparseWindow", jb(&f, "sparse")) && rb(x, "requestedSameRevisionOverwrite", jb(&f, "requested")))?;
    Ok(row["gate"].clone())
}
fn classify_followup(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "follow": jb(&i, "needsFollowTailCatchup"), "dispatched": jb(&i, "dispatchedVisibleNonGapRepair"), "visible": jb(&i, "needsVisibleRangeRepair")}))
}
fn decide_followup(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "needsFollowTailCatchup", jb(&f, "follow")) && rb(x, "dispatchedVisibleNonGapRepair", jb(&f, "dispatched")) && rb(x, "needsVisibleRangeRepair", jb(&f, "visible")))?;
    Ok(row["followup"].clone())
}

// --- lifecycle ---
fn classify_reuse(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "source": js(&i, "source"), "action": js(&i, "planAction"), "reason": js(&i, "planReason"), "purge": jb(&i, "pendingTransportOpenStale") || js(&i, "planReason") == "orphaned-pending-open"}))
}
fn decide_reuse(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| x.get("source").and_then(Value::as_str).map_or(true, |s| s == js(&f, "source")) && x.get("reuseAction").and_then(Value::as_str).map_or(true, |s| s == js(&f, "action")))?;
    let d = js(&row, "disposition");
    let wait = mux::mux2_lazy((d == "reconnect-wait-existing"), (), |_| Some( (js(&f, "reason") == "pending-open").then_some("Waiting for existing websocket open").unwrap_or("Waiting for existing websocket handshake")), |_| None);
    Ok(json!({"disposition": d, "waitMessage": wait, "purgeStaleOrOrphanedPendingIntent": d == "reconnect-schedule-new" && jb(&f, "purge")}))
}
fn classify_close(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "preserve": jb(&i, "preserveTargetTransport"), "canStop": jb(&i, "socketOpen") && jb(&i, "channelMessageOpen"), "last": ji(&i, "targetSessionCount") <= 1}))
}
fn decide_close(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "preserveTargetTransport", jb(&f, "preserve")) && rb(x, "canSendStopFrame", jb(&f, "canStop")) && rb(x, "isLastTargetSession", jb(&f, "last")))?;
    let kind = js(&row, "stopFrameKind");
    let payload = mux::mux2_lazy((kind == "unsubscribe-body"), (), |_| Some( r#"{"type":"body-subscription","payload":{"version":1,"subscribed":false}}"#.to_string()), |_| None)
        .or(mux::mux2_lazy((kind == "close-session"), (), |_| Some( r#"{"type":"close"}"#.to_string()), |_| None));
    Ok(json!({"stopFramePayload": payload, "markManualClosed": row["markManualClosed"], "shouldCloseSocket": row["shouldCloseSocket"], "shouldCloseControlSocket": row["shouldCloseControlSocket"], "purgeSessionStores": row["purgeSessionStores"]}))
}
fn classify_reconnect(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let next = jb(&i, "resetAttempt").then_some(0).unwrap_or(ji(&i, "existingAttempt"));
    let delay = jb(&i, "immediate").then_some(Some(0)).unwrap_or(oi(&i, "existingNextDelayMs"));
    let ctx = r.table.get("maxReconnectAttempts").and_then(Value::as_f64).map(|x| x.floor() as i64).unwrap_or(0);
    let max = oi(&i, "maxAttempts").unwrap_or(ctx);
    Ok(json!({"table": r.table, "blocked": jb(&i, "isManualClosed") || !jb(&i, "hasTransportHost"), "retryable": jb(&i, "retryable"), "allowed": jb(&i, "autoReconnectAllowed"), "next": next, "delay": delay, "exceeded": next >= max}))
}
fn decide_reconnect(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let slot = f.get("table").cloned().unwrap_or(Value::Null);
    let table = slot.get("table").and_then(Value::as_array).cloned().unwrap_or_default();
    let row = pick(&table, |x| rb(x, "blockedByManualOrHost", jb(&f, "blocked")) && rb(x, "retryable", jb(&f, "retryable")) && rb(x, "autoReconnectAllowed", jb(&f, "allowed")) && rb(x, "exceededMaxAttempts", jb(&f, "exceeded")))?;
    Ok(json!({"action": row["action"], "nextAttempt": f["next"], "nextDelayMs": f["delay"]}))
}

// --- remote window ---
fn classify_transport_poll(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let pending = ob(&i, "probePending") == Some(true);
    let ready = mux::mux2_lazy(jb(&i, "hasTerminalSocket"), (), |_| ji(&i, "terminalSocketReadyState") == 0, |_| jb(&i, "hasTargetSocket") && ji(&i, "targetSocketReadyState") == 0);
    let awaitable = pending || (jb(&i, "hasResource") && ready);
    let remaining = ji(&i, "deadlineMs") - ji(&i, "currentMs");
    let sleep = (remaining > 0).then_some(ji(&i, "pollIntervalMs").max(1).min(remaining.max(1))).unwrap_or(0);
    Ok(json!({"table": r.table, "open": pending.then_some(false).unwrap_or(jb(&i, "hasOpenSocket")), "awaitable": awaitable, "expired": ji(&i, "currentMs") >= ji(&i, "deadlineMs"), "sleep": sleep}))
}
fn decide_transport_poll(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasOpenSocket", jb(&f, "open")) && rb(x, "isResourceAwaitable", jb(&f, "awaitable")) && rb(x, "deadlineExpired", jb(&f, "expired")))?;
    let action = js(&row, "action");
    Ok(json!({"action": action, "sleepMs": (action == "sleep-and-retry").then_some(f["sleep"].clone()).unwrap_or(json!(0))}))
}
fn classify_ice(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let path = os(&i, "wsDiagnosticPath").filter(|x| !x.is_empty()).or(os(&i, "sessionResolvedPath")).unwrap_or_default();
    Ok(json!({"table": r.table, "relayPolicy": os(&i, "requestedIcePolicy").as_deref() == Some("relay"), "directPath": path == "rtc-direct", "allPolicy": os(&i, "requestedIcePolicy").as_deref() == Some("all"), "relayPath": path == "rtc-relay"}))
}
fn decide_ice(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "isExplicitRelayPolicy", jb(&f, "relayPolicy")) && rb(x, "isRtcDirectPath", jb(&f, "directPath")) && rb(x, "isExplicitAllPolicy", jb(&f, "allPolicy")) && rb(x, "isRtcRelayPath", jb(&f, "relayPath")))?;
    Ok(row["routeKey"].clone())
}
fn classify_stream_start(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let sid = js(&i, "rawSessionId").trim().to_string(); let stream = js(&i, "rawStreamId").trim().to_string();
    Ok(json!({"table": r.table, "ids": !sid.is_empty() && !stream.is_empty(), "missingTurn": js(&i, "effectiveIcePolicy") == "relay" && !jb(&i, "hasTurnServerUrl"), "composite": ji(&i, "compositeWindowCount") > 0, "sid": sid, "stream": stream}))
}
fn decide_stream_start(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasRequiredIds", jb(&f, "ids")) && rb(x, "missingRequiredTurnServer", jb(&f, "missingTurn")) && rb(x, "hasCompositeWindows", jb(&f, "composite")))?;
    Ok(json!({"action": row["action"], "targetSessionId": f["sid"], "streamId": f["stream"], "mediaPlan": row["mediaPlan"], "errorMessage": row["errorMessage"]}))
}
fn classify_payload_env(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let typ = os(&i, "parsedJsonType"); let nonempty = typ.as_deref().map_or(false, |x| !x.is_empty());
    Ok(json!({"table": r.table, "isString": jb(&i, "isStringPayload"), "nonEmptyType": nonempty, "mux": nonempty && typ.as_deref().unwrap_or("").starts_with("mux-")}))
}
fn decide_payload_env(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "isStringPayload", jb(&f, "isString")) && rb(x, "hasNonEmptyType", jb(&f, "nonEmptyType")) && rb(x, "isMuxPrefixedType", jb(&f, "mux")))?;
    Ok(row["action"].clone())
}

// --- transfer ---
fn classify_image_lane(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let sid = js(&i, "rawSessionId").trim().to_string();
    let nonterm = js(&i, "sessionName") == "__zterm_stream_control__" || js(&i, "pasteTargetKind") == "remote-window" || ob(&i, "clipboardOnly") == Some(true);
    Ok(json!({"table": r.table, "hasTarget": !sid.is_empty(), "hasFile": ji(&i, "fileByteSize") > 0, "nonterm": nonterm, "hasSocket": jb(&i, "hasReadTargetSocket"), "sid": sid}))
}
fn decide_image_lane(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasTargetSession", jb(&f, "hasTarget")) && rb(x, "hasNonEmptyFile", jb(&f, "hasFile")) && rb(x, "isNonTerminalLane", jb(&f, "nonterm")) && rb(x, "hasReadTargetSocket", jb(&f, "hasSocket")))?;
    Ok(json!({"action": row["action"], "targetSessionId": f["sid"], "targetLane": row["targetLane"], "errorMessage": row["errorMessage"]}))
}
fn classify_paste_receipt(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let sent = jb(&i, "pasteSent"); let ft = js(&i, "frameType"); let pr = os(&i, "payloadRequestId"); let exp = js(&i, "expectedRequestId");
    let pasted = sent && ft == "image-pasted" && pr.as_deref() == Some(exp.as_str());
    let ec = js(&i, "errorCode");
    let matching_err = sent && ft == "error" && ["paste_image_failed","paste_image_no_pending","herdr_file_transfer_unsupported"].contains(&ec.as_str()) && (pr.as_deref().map_or(true, |x| x.is_empty()) || pr.as_deref() == Some(exp.as_str()));
    let resolved = os(&i, "errorMessage").filter(|x| !x.is_empty()).or(os(&i, "errorCode").filter(|x| !x.is_empty())).unwrap_or("paste_image_failed".to_string());
    Ok(json!({"table": r.table, "sent": sent, "pasted": pasted, "error": matching_err, "resolved": resolved}))
}
fn decide_paste_receipt(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "pasteSent", jb(&f, "sent")) && rb(x, "isMatchingImagePasted", jb(&f, "pasted")) && rb(x, "isMatchingPasteError", jb(&f, "error")))?;
    Ok(json!({"action": row["action"], "handled": row["handled"], "resolvedErrorMessage": f["resolved"]}))
}
fn classify_paste_recovery(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "session": jb(&i, "sessionExists"), "reopen": jb(&i, "physicalSocketOpen") && jb(&i, "hasRequestReopen"), "reconnect": jb(&i, "hasRequestReconnect")}))
}
fn decide_paste_recovery(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "sessionExists", jb(&f, "session")) && rb(x, "canReopenOverOpenPhysicalSocket", jb(&f, "reopen")) && rb(x, "hasRequestReconnect", jb(&f, "reconnect")))?;
    Ok(json!({"action": row["action"], "reasonMessage": row["reasonMessage"]}))
}
fn classify_http_eligibility(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let host = os(&i, "bridgeHost").unwrap_or_default(); let port = oi(&i, "bridgePort").unwrap_or(0); let valid_port = i.get("bridgePort").and_then(Value::as_f64).map_or(false, |x| x.is_finite() && x > 0.0);
    let path = os(&i, "resolvedPath").unwrap_or_default();
    let reachable = jb(&i, "hasSession") && !host.is_empty() && valid_port && path != "rtc-relay" && path != "rtc-direct" && jb(&i, "hasFetchFn");
    let bracketed = host.contains(':') && !host.starts_with('[');
    let rendered_host = mux::mux2_lazy(bracketed, (), |_| format!("[{host}]"), |_| host.clone());
    let formatted = mux::mux2_lazy(reachable, (), |_| Some( format!("{rendered_host}:{port}")), |_| None).unwrap_or_default();
    Ok(json!({"table": r.table, "reachable": reachable, "exceeds": ji(&i, "totalBytes") > ji(&i, "chunkThresholdBytes"), "formatted": formatted}))
}
fn decide_http_eligibility(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "endpointReachableDirect", jb(&f, "reachable")) && rb(x, "exceedsSingleShotThreshold", jb(&f, "exceeds")))?;
    Ok(json!({"mode": row["mode"], "allowed": row["allowed"], "initialChunked": row["initialChunked"], "formattedHostPort": f["formatted"]}))
}
fn classify_http_response(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let status = ji(&i, "statusCode"); let unsupported = [404,405,501].contains(&status);
    Ok(json!({"table": r.table, "ok": jb(&i, "responseOk"), "final": jb(&i, "isFinalChunk"), "unsupported": unsupported, "retry": status == 409 && ji(&i, "currentRetries") < ji(&i, "maxRetries")}))
}
fn decide_http_response(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "responseOk", jb(&f, "ok")) && rb(x, "isFinalChunk", jb(&f, "final")) && rb(x, "isUnsupportedEndpointStatus", jb(&f, "unsupported")) && rb(x, "isRetryableOffsetConflict", jb(&f, "retry")))?;
    Ok(row["action"].clone())
}

// --- transport failure ---
fn classify_mux_close(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let exp = js(&i, "expectedSessionIdentity").trim().to_string();
    Ok(json!({"table": r.table, "channel": jb(&i, "channelCurrent"), "noBody": js(&i, "code") == "no_body_demand", "trimmed": exp, "hasId": !exp.is_empty(), "reconnect": jb(&i, "shouldReconnectNow")}))
}
fn decide_mux_close(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "channelCurrent", jb(&f, "channel")) && rb(x, "isNoBodyDemand", jb(&f, "noBody")) && rb(x, "hasExpectedIdentity", jb(&f, "hasId")) && rb(x, "shouldReconnectNow", jb(&f, "reconnect")))?;
    let action = js(&row, "action");
    Ok(json!({"action": action, "trimmedExpectedIdentity": f["trimmed"], "triggerTeardown": f["channel"], "markIdleBeforeControlQuery": action == "query-control-sessions" && !jb(&f, "reconnect")}))
}
fn classify_control_status(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let names = i.get("sessionNames").filter(|v| !v.is_null());
    let missing = names.map_or(false, |v| v.as_array().map_or(true, |a| !a.iter().any(|x| x.as_str() == Some(js(&i, "currentSessionName").as_str()))));
    Ok(json!({"table": r.table, "channel": jb(&i, "channelCurrent"), "unavailable": names.is_none(), "missing": missing, "reconnect": jb(&i, "shouldReconnectNow")}))
}
fn decide_control_status(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "channelCurrent", jb(&f, "channel")) && rb(x, "queryUnavailable", jb(&f, "unavailable")) && rb(x, "sessionMissing", jb(&f, "missing")) && rb(x, "shouldReconnectNow", jb(&f, "reconnect")))?;
    Ok(row["outcome"].clone())
}
fn classify_socket_failure(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    let rt = i.get("targetRuntime").filter(|v| !v.is_null());
    let fs = i.get("failedSocket").cloned().unwrap_or(Value::Null);
    let exact = ob(&i, "exactSocketMatch")
        .unwrap_or(rt.map_or(false, |t| t.get("terminalTransport").map_or(false, |v| v == &fs)));
    let session_ids = i.get("sessionIds").or(rt.and_then(|t| t.get("sessionIds")));
    let anchor = mux::mux2_lazy(exact, (), |_| Some( {
            session_ids
                .and_then(Value::as_array)
                .and_then(|a| a.iter().find(|v| v.as_str().map_or(false, |s| !s.trim().is_empty())))
                .cloned()
        }), |_| None)
        .flatten();
    Ok(json!({"table": r.table, "exact": exact, "hasAnchor": anchor.is_some(), "anchor": anchor.unwrap_or(Value::Null)}))
}
fn decide_socket_failure(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "exactSocketMatch", jb(&f, "exact")) && rb(x, "hasAnchorSession", jb(&f, "hasAnchor")))?;
    let route = js(&row, "route");
    Ok(json!({"route": route, "anchorSessionId": (route == "anchored").then_some(f["anchor"].clone()).unwrap_or(Value::Null)}))
}
fn classify_mux_failure(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let state = os(&i, "channelState").unwrap_or_default();
    Ok(json!({"table": r.table, "active": !state.is_empty() && state != "closed", "retryable": jb(&i, "retryable")}))
}
fn decide_mux_failure(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "channelActive", jb(&f, "active")) && rb(x, "retryable", jb(&f, "retryable")))?;
    Ok(row["plan"].clone())
}

// --- mux ---
fn classify_open_intent(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let ident = os(&i, "expectedSessionIdentity");
    Ok(json!({"table": r.table, "rex": os(&i, "terminalBackend").as_deref() == Some("rex"), "defined": ident.is_some(), "nonBlank": ident.as_deref().map_or(false, |s| !s.trim().is_empty()), "backend": os(&i, "terminalBackend").map_or(false, |s| !s.is_empty())}))
}
fn decide_open_intent(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "isRexBackend", jb(&f, "rex")) && rb(x, "hasIdentityDefined", jb(&f, "defined")) && rb(x, "isIdentityNonBlank", jb(&f, "nonBlank")) && rb(x, "hasBackendDefined", jb(&f, "backend")))?;
    let outcome = js(&row, "outcome");
    let reason = (outcome == "reject-rex-missing-identity").then_some("missing-identity").or((outcome == "reject-blank-identity").then_some("blank-identity")).or((outcome == "reject-missing-backend").then_some("missing-backend"));
    Ok(json!({"outcome": outcome, "failureReason": reason, "existingOnly": outcome == "admit-exact-existing"}))
}
fn classify_opened(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let resolved = os(&i, "sessionId").map_or(false, |s| !s.is_empty());
    let req = os(&i, "expectedSessionIdentity").is_some() && os(&i, "terminalBackend").map_or(false, |s| !s.is_empty());
    let active = req && os(&i, "currentChannelId").as_deref() == Some(js(&i, "frameChannelId").as_str()) && os(&i, "currentChannelState").as_deref() == Some("opening");
    let matches = req && os(&i, "replyStableId").is_some() && os(&i, "replyStableId") == os(&i, "expectedSessionIdentity");
    Ok(json!({"table": r.table, "resolved": resolved, "requires": req, "active": active, "matches": matches}))
}
fn decide_opened(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasResolvedSession", jb(&f, "resolved")) && rb(x, "requiresExactIdentity", jb(&f, "requires")) && rb(x, "hasActiveExactAttempt", jb(&f, "active")) && rb(x, "exactIdentityMatches", jb(&f, "matches")))?;
    Ok(row["action"].clone())
}
fn classify_ready(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let pid = os(&i, "prioritySessionId").unwrap_or_default();
    let trimmed = pid.trim().to_string(); let ids: Vec<String> = arr(&i, "openingChannelSessionIds").iter().filter_map(Value::as_str).map(str::to_string).collect();
    let matched = (!trimmed.is_empty() && ids.iter().any(|x| x == &trimmed)).then_some(trimmed.clone());
    let first = ids.first().cloned();
    Ok(json!({"table": r.table, "hasPriority": !trimmed.is_empty(), "hasOpening": matched.is_some() || !ids.is_empty(), "first": first, "matched": matched}))
}
fn decide_ready(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "hasPrioritySessionId", jb(&f, "hasPriority")) && rb(x, "hasOpeningChannels", jb(&f, "hasOpening")))?;
    let action = js(&row, "action");
    let resolved = f.get("matched").filter(|v| !v.is_null()).or(f.get("first").filter(|v| !v.is_null())).cloned().unwrap_or(Value::Null);
    let failure = (action == "fail-missing-priority-session").then_some("missing active session for terminal mux channel priority").or((action == "fail-no-opening-channels").then_some("active session is not opening on terminal mux target"));
    Ok(json!({"action": action, "resolvedPrioritySessionId": resolved, "failureMessage": failure}))
}

// --- orchestration ---
fn classify_signal_sweep(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input; let gen = i.get("networkGeneration").filter(|v| !v.is_null()).map(|v| v.as_str().map(str::to_string).unwrap_or(v.to_string())).unwrap_or("unknown".into());
    Ok(json!({"table": r.table, "foreground": js(&i, "source") == "foreground-resume", "changed": ob(&i, "fingerprintChanged") == Some(true), "wake": ob(&i, "connected") == Some(true) || js(&i, "source") == "foreground-resume", "generationFailureMessage": format!("client network generation changed to {gen}")}))
}
fn decide_signal_sweep(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "foreground", jb(&f, "foreground")) && rb(x, "fingerprintChanged", jb(&f, "changed")))?;
    Ok(json!({"mode": row["mode"], "foreground": f["foreground"], "shouldWakeReconnects": f["wake"], "generationFailureMessage": f["generationFailureMessage"]}))
}
fn classify_probe_admission(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "eligible": jb(&i, "hasSocket") && !jb(&i, "isServiceOwned"), "foreground": jb(&i, "foreground"), "connecting": ji(&i, "readyState") == ji(&i, "connectingStateValue"), "stale": ob(&i, "isStaleConnecting") == Some(true), "open": ji(&i, "readyState") == ji(&i, "openStateValue")}))
}
fn decide_probe_admission(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "eligibleClientSocket", jb(&f, "eligible")) && rb(x, "foreground", jb(&f, "foreground")) && rb(x, "isConnecting", jb(&f, "connecting")) && rb(x, "isStaleConnecting", jb(&f, "stale")) && rb(x, "isSocketOpen", jb(&f, "open")))?;
    Ok(row["action"].clone())
}
fn classify_probe_failure(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "bgTimeout": !jb(&i, "foreground") && js(&i, "failureType") == "TargetNetworkProbeError01GenerationTimeout", "native": js(&i, "failureType") == "TargetNetworkProbeError04NativeSnapshot"}))
}
fn decide_probe_failure(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "isInconclusiveBackgroundTimeout", jb(&f, "bgTimeout")) && rb(x, "isNativeSnapshotError", jb(&f, "native")))?;
    Ok(row["action"].clone())
}
fn classify_live_buffer(_: &AndroidSessionColdPolicy, r: SessionValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "activeOrLive": jb(&i, "isActiveOrLive"), "sessionExists": jb(&i, "sessionExists"), "hasLocalWindow": jb(&i, "hasLocalWindow")}))
}
fn decide_live_buffer(_: &AndroidSessionColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick(&table_of(&f), |x| rb(x, "isActiveOrLive", jb(&f, "activeOrLive")) && rb(x, "sessionExists", jb(&f, "sessionExists")) && rb(x, "hasLocalWindow", jb(&f, "hasLocalWindow")))?;
    Ok(json!({"action": row["action"], "accepted": row["accepted"]}))
}

// --- generated compile-time chains ---
#[compile_chips(typed)]
pub fn android_session_buffer_frame_repair_preflight_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_buffer_helpers.frame_repair_preflight.chips", "buffer_frame_repair_preflight_facts", "buffer_frame_repair_preflight_plan", [
        Chip::new("classify_session_buffer_helpers.frame_repair_preflight.chips", "buffer_frame_repair_preflight_facts", "classified_session_buffer_helpers.frame_repair_preflight.chips", Effect::Pure, classify_frame_repair),
        Chip::new("decide_session_buffer_helpers.frame_repair_preflight.chips", "classified_session_buffer_helpers.frame_repair_preflight.chips", "buffer_frame_repair_preflight_plan", Effect::Pure, decide_frame_repair),
    ])
}
#[compile_chips(typed)]
pub fn android_session_frame_rejection_disposition_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_buffer_helpers.frame_rejection_disposition.chips", "buffer_frame_rejection_facts", "buffer_frame_rejection_disposition", [
        Chip::new("classify_session_buffer_helpers.frame_rejection_disposition.chips", "buffer_frame_rejection_facts", "classified_session_buffer_helpers.frame_rejection_disposition.chips", Effect::Pure, classify_frame_rejection),
        Chip::new("decide_session_buffer_helpers.frame_rejection_disposition.chips", "classified_session_buffer_helpers.frame_rejection_disposition.chips", "buffer_frame_rejection_disposition", Effect::Pure, decide_frame_rejection),
    ])
}
#[compile_chips(typed)]
pub fn android_session_post_apply_visible_range_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_buffer_helpers.post_apply_visible_range.chips", "buffer_post_apply_visible_range_facts", "buffer_post_apply_visible_range_action", [
        Chip::new("classify_session_buffer_helpers.post_apply_visible_range.chips", "buffer_post_apply_visible_range_facts", "classified_session_buffer_helpers.post_apply_visible_range.chips", Effect::Pure, classify_post_apply_visible),
        Chip::new("decide_session_buffer_helpers.post_apply_visible_range.chips", "classified_session_buffer_helpers.post_apply_visible_range.chips", "buffer_post_apply_visible_range_action", Effect::Pure, decide_post_apply_visible),
    ])
}
#[compile_chips(typed)]
pub fn android_session_full_tail_authority_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_buffer_helpers.full_tail_authority.chips", "buffer_full_tail_authority_facts", "buffer_is_authoritative_full_tail", [
        Chip::new("classify_session_buffer_helpers.full_tail_authority.chips", "buffer_full_tail_authority_facts", "classified_session_buffer_helpers.full_tail_authority.chips", Effect::Pure, classify_full_tail),
        Chip::new("decide_session_buffer_helpers.full_tail_authority.chips", "classified_session_buffer_helpers.full_tail_authority.chips", "buffer_is_authoritative_full_tail", Effect::Pure, decide_full_tail),
    ])
}
#[compile_chips(typed)]
pub fn android_session_buffer_head_pull_plan_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("buffer.head_pull_plan.chips", "buffer_head_snapshot", "buffer_head_pull_plan", [
        Chip::new("classify_buffer.head_pull_plan.chips", "buffer_head_snapshot", "classified_buffer.head_pull_plan.chips", Effect::Pure, classify_head_pull),
        Chip::new("decide_buffer.head_pull_plan.chips", "classified_buffer.head_pull_plan.chips", "buffer_head_pull_plan", Effect::Pure, decide_head_pull),
    ])
}
#[compile_chips(typed)]
pub fn android_session_buffer_pull_suppression_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("buffer.pull_suppression_gate.chips", "pull_request_candidate", "pull_suppression_outcome", [
        Chip::new("classify_buffer.pull_suppression_gate.chips", "pull_request_candidate", "classified_buffer.pull_suppression_gate.chips", Effect::Pure, classify_pull_suppression),
        Chip::new("decide_buffer.pull_suppression_gate.chips", "classified_buffer.pull_suppression_gate.chips", "pull_suppression_outcome", Effect::Pure, decide_pull_suppression),
    ])
}
#[compile_chips(typed)]
pub fn android_session_buffer_sync_epoch_gate_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("buffer.sync_epoch_gate.chips", "resolved_sync_epoch_facts", "sync_epoch_gate_decision", [
        Chip::new("classify_buffer.sync_epoch_gate.chips", "resolved_sync_epoch_facts", "classified_buffer.sync_epoch_gate.chips", Effect::Pure, classify_epoch),
        Chip::new("decide_buffer.sync_epoch_gate.chips", "classified_buffer.sync_epoch_gate.chips", "sync_epoch_gate_decision", Effect::Pure, decide_epoch),
    ])
}
#[compile_chips(typed)]
pub fn android_session_buffer_post_apply_followup_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("buffer.post_apply_followup.chips", "post_apply_gap_facts", "post_apply_followup_action", [
        Chip::new("classify_buffer.post_apply_followup.chips", "post_apply_gap_facts", "classified_buffer.post_apply_followup.chips", Effect::Pure, classify_followup),
        Chip::new("decide_buffer.post_apply_followup.chips", "classified_buffer.post_apply_followup.chips", "post_apply_followup_action", Effect::Pure, decide_followup),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_connect_reuse_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.connect_reuse_disposition.chips", "transport_reuse_plan", "connect_reuse_disposition", [
        Chip::new("classify_session.connect_reuse_disposition.chips", "transport_reuse_plan", "classified_session.connect_reuse_disposition.chips", Effect::Pure, classify_reuse),
        Chip::new("decide_session.connect_reuse_disposition.chips", "classified_session.connect_reuse_disposition.chips", "connect_reuse_disposition", Effect::Pure, decide_reuse),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_close_disposition_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.close_disposition.chips", "session_close_context", "session_close_disposition", [
        Chip::new("classify_session.close_disposition.chips", "session_close_context", "classified_session.close_disposition.chips", Effect::Pure, classify_close),
        Chip::new("decide_session.close_disposition.chips", "classified_session.close_disposition.chips", "session_close_disposition", Effect::Pure, decide_close),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_schedule_reconnect_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.schedule_reconnect_gate.chips", "schedule_reconnect_request", "schedule_reconnect_decision", [
        Chip::new("classify_session.schedule_reconnect_gate.chips", "schedule_reconnect_request", "classified_session.schedule_reconnect_gate.chips", Effect::Pure, classify_reconnect),
        Chip::new("decide_session.schedule_reconnect_gate.chips", "classified_session.schedule_reconnect_gate.chips", "schedule_reconnect_decision", Effect::Pure, decide_reconnect),
    ])
}
#[compile_chips(typed)]
pub fn android_session_remote_window_transport_poll_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_remote_window.transport_poll.chips", "remote_window_transport_poll_facts", "remote_window_transport_poll_plan", [
        Chip::new("classify_session_remote_window.transport_poll.chips", "remote_window_transport_poll_facts", "classified_session_remote_window.transport_poll.chips", Effect::Pure, classify_transport_poll),
        Chip::new("decide_session_remote_window.transport_poll.chips", "classified_session_remote_window.transport_poll.chips", "remote_window_transport_poll_plan", Effect::Pure, decide_transport_poll),
    ])
}
#[compile_chips(typed)]
pub fn android_session_remote_window_media_ice_route_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_remote_window.media_ice_route.chips", "remote_window_media_ice_facts", "remote_window_media_ice_route_key", [
        Chip::new("classify_session_remote_window.media_ice_route.chips", "remote_window_media_ice_facts", "classified_session_remote_window.media_ice_route.chips", Effect::Pure, classify_ice),
        Chip::new("decide_session_remote_window.media_ice_route.chips", "classified_session_remote_window.media_ice_route.chips", "remote_window_media_ice_route_key", Effect::Pure, decide_ice),
    ])
}
#[compile_chips(typed)]
pub fn android_session_remote_window_stream_start_preflight_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_remote_window.stream_start_preflight.chips", "remote_window_stream_start_preflight_facts", "remote_window_stream_start_preflight_plan", [
        Chip::new("classify_session_remote_window.stream_start_preflight.chips", "remote_window_stream_start_preflight_facts", "classified_session_remote_window.stream_start_preflight.chips", Effect::Pure, classify_stream_start),
        Chip::new("decide_session_remote_window.stream_start_preflight.chips", "classified_session_remote_window.stream_start_preflight.chips", "remote_window_stream_start_preflight_plan", Effect::Pure, decide_stream_start),
    ])
}
#[compile_chips(typed)]
pub fn android_session_remote_window_payload_envelope_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_remote_window.payload_envelope.chips", "remote_window_payload_envelope_facts", "remote_window_payload_envelope_action", [
        Chip::new("classify_session_remote_window.payload_envelope.chips", "remote_window_payload_envelope_facts", "classified_session_remote_window.payload_envelope.chips", Effect::Pure, classify_payload_env),
        Chip::new("decide_session_remote_window.payload_envelope.chips", "classified_session_remote_window.payload_envelope.chips", "remote_window_payload_envelope_action", Effect::Pure, decide_payload_env),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_image_paste_lane_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transfer.image_paste_lane.chips", "image_paste_lane_request_facts", "image_paste_lane_plan", [
        Chip::new("classify_session_transfer.image_paste_lane.chips", "image_paste_lane_request_facts", "classified_session_transfer.image_paste_lane.chips", Effect::Pure, classify_image_lane),
        Chip::new("decide_session_transfer.image_paste_lane.chips", "classified_session_transfer.image_paste_lane.chips", "image_paste_lane_plan", Effect::Pure, decide_image_lane),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_target_paste_receipt_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transfer.target_paste_receipt.chips", "target_paste_receipt_frame_facts", "target_paste_receipt_disposition", [
        Chip::new("classify_session_transfer.target_paste_receipt.chips", "target_paste_receipt_frame_facts", "classified_session_transfer.target_paste_receipt.chips", Effect::Pure, classify_paste_receipt),
        Chip::new("decide_session_transfer.target_paste_receipt.chips", "classified_session_transfer.target_paste_receipt.chips", "target_paste_receipt_disposition", Effect::Pure, decide_paste_receipt),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_paste_transport_recovery_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transfer.paste_transport_recovery.chips", "paste_transport_recovery_facts", "paste_transport_recovery_plan", [
        Chip::new("classify_session_transfer.paste_transport_recovery.chips", "paste_transport_recovery_facts", "classified_session_transfer.paste_transport_recovery.chips", Effect::Pure, classify_paste_recovery),
        Chip::new("decide_session_transfer.paste_transport_recovery.chips", "classified_session_transfer.paste_transport_recovery.chips", "paste_transport_recovery_plan", Effect::Pure, decide_paste_recovery),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_http_transfer_eligibility_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transfer.http_eligibility.chips", "direct_http_transfer_endpoint_facts", "direct_http_transfer_eligibility_plan", [
        Chip::new("classify_session_transfer.http_eligibility.chips", "direct_http_transfer_endpoint_facts", "classified_session_transfer.http_eligibility.chips", Effect::Pure, classify_http_eligibility),
        Chip::new("decide_session_transfer.http_eligibility.chips", "classified_session_transfer.http_eligibility.chips", "direct_http_transfer_eligibility_plan", Effect::Pure, decide_http_eligibility),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_http_transfer_response_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transfer.http_response.chips", "direct_http_response_status_facts", "direct_http_response_action", [
        Chip::new("classify_session_transfer.http_response.chips", "direct_http_response_status_facts", "classified_session_transfer.http_response.chips", Effect::Pure, classify_http_response),
        Chip::new("decide_session_transfer.http_response.chips", "classified_session_transfer.http_response.chips", "direct_http_response_action", Effect::Pure, decide_http_response),
    ])
}
#[compile_chips(typed)]
pub fn android_session_mux_channel_close_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.mux_channel_close.chips", "mux_channel_close_signal", "mux_channel_close_disposition", [
        Chip::new("classify_session.mux_channel_close.chips", "mux_channel_close_signal", "classified_session.mux_channel_close.chips", Effect::Pure, classify_mux_close),
        Chip::new("decide_session.mux_channel_close.chips", "classified_session.mux_channel_close.chips", "mux_channel_close_disposition", Effect::Pure, decide_mux_close),
    ])
}
#[compile_chips(typed)]
pub fn android_session_mux_channel_control_status_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.mux_channel_control_status.chips", "control_session_list", "control_status_outcome", [
        Chip::new("classify_session.mux_channel_control_status.chips", "control_session_list", "classified_session.mux_channel_control_status.chips", Effect::Pure, classify_control_status),
        Chip::new("decide_session.mux_channel_control_status.chips", "classified_session.mux_channel_control_status.chips", "control_status_outcome", Effect::Pure, decide_control_status),
    ])
}
#[compile_chips(typed)]
pub fn android_session_target_socket_failure_route_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.target_failure_route.chips", "target_failure_event", "target_failure_route", [
        Chip::new("classify_session.target_failure_route.chips", "target_failure_event", "classified_session.target_failure_route.chips", Effect::Pure, classify_socket_failure),
        Chip::new("decide_session.target_failure_route.chips", "classified_session.target_failure_route.chips", "target_failure_route", Effect::Pure, decide_socket_failure),
    ])
}
#[compile_chips(typed)]
pub fn android_session_target_mux_channel_failure_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.target_mux_channel_failure.chips", "channel_failure_facts", "channel_replay_plan", [
        Chip::new("classify_session.target_mux_channel_failure.chips", "channel_failure_facts", "classified_session.target_mux_channel_failure.chips", Effect::Pure, classify_mux_failure),
        Chip::new("decide_session.target_mux_channel_failure.chips", "classified_session.target_mux_channel_failure.chips", "channel_replay_plan", Effect::Pure, decide_mux_failure),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_mux_open_intent_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.mux_open_intent_admit.chips", "mux_open_intent_facts", "mux_open_intent_admission", [
        Chip::new("classify_session.mux_open_intent_admit.chips", "mux_open_intent_facts", "classified_session.mux_open_intent_admit.chips", Effect::Pure, classify_open_intent),
        Chip::new("decide_session.mux_open_intent_admit.chips", "classified_session.mux_open_intent_admit.chips", "mux_open_intent_admission", Effect::Pure, decide_open_intent),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_mux_channel_opened_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.mux_channel_opened_admit.chips", "mux_channel_opened_frame", "mux_channel_opened_admission", [
        Chip::new("classify_session.mux_channel_opened_admit.chips", "mux_channel_opened_frame", "classified_session.mux_channel_opened_admit.chips", Effect::Pure, classify_opened),
        Chip::new("decide_session.mux_channel_opened_admit.chips", "classified_session.mux_channel_opened_admit.chips", "mux_channel_opened_admission", Effect::Pure, decide_opened),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_mux_ready_dispatch_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session.mux_ready_dispatch_gate.chips", "mux_ready_channel_context", "mux_ready_dispatch_decision", [
        Chip::new("classify_session.mux_ready_dispatch_gate.chips", "mux_ready_channel_context", "classified_session.mux_ready_dispatch_gate.chips", Effect::Pure, classify_ready),
        Chip::new("decide_session.mux_ready_dispatch_gate.chips", "classified_session.mux_ready_dispatch_gate.chips", "mux_ready_dispatch_decision", Effect::Pure, decide_ready),
    ])
}
#[compile_chips(typed)]
pub fn android_session_target_network_signal_sweep_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transport.network_signal_sweep.chips", "target_network_signal_observation", "target_network_signal_sweep_plan", [
        Chip::new("classify_session_transport.network_signal_sweep.chips", "target_network_signal_observation", "classified_session_transport.network_signal_sweep.chips", Effect::Pure, classify_signal_sweep),
        Chip::new("decide_session_transport.network_signal_sweep.chips", "classified_session_transport.network_signal_sweep.chips", "target_network_signal_sweep_plan", Effect::Pure, decide_signal_sweep),
    ])
}
#[compile_chips(typed)]
pub fn android_session_target_network_probe_admission_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transport.network_probe_admission.chips", "target_probe_socket_context", "target_probe_admission_action", [
        Chip::new("classify_session_transport.network_probe_admission.chips", "target_probe_socket_context", "classified_session_transport.network_probe_admission.chips", Effect::Pure, classify_probe_admission),
        Chip::new("decide_session_transport.network_probe_admission.chips", "classified_session_transport.network_probe_admission.chips", "target_probe_admission_action", Effect::Pure, decide_probe_admission),
    ])
}
#[compile_chips(typed)]
pub fn android_session_target_network_probe_failure_route_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transport.network_probe_failure_route.chips", "target_probe_failure_context", "target_probe_failure_route_action", [
        Chip::new("classify_session_transport.network_probe_failure_route.chips", "target_probe_failure_context", "classified_session_transport.network_probe_failure_route.chips", Effect::Pure, classify_probe_failure),
        Chip::new("decide_session_transport.network_probe_failure_route.chips", "classified_session_transport.network_probe_failure_route.chips", "target_probe_failure_route_action", Effect::Pure, decide_probe_failure),
    ])
}
#[compile_chips(typed)]
pub fn android_session_session_live_buffer_admission_chips() -> impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value> {
    StaticChain::bind_chips("session_transport.live_buffer_admission.chips", "session_live_buffer_context", "session_live_buffer_admission", [
        Chip::new("classify_session_transport.live_buffer_admission.chips", "session_live_buffer_context", "classified_session_transport.live_buffer_admission.chips", Effect::Pure, classify_live_buffer),
        Chip::new("decide_session_transport.live_buffer_admission.chips", "classified_session_transport.live_buffer_admission.chips", "session_live_buffer_admission", Effect::Pure, decide_live_buffer),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;
    fn eval(c: &impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value>, table: Value, input: Value) -> Value {
        c.run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, SessionValueRequest { table, input }).unwrap_or_else(|e| panic!("{e}"))
    }
    #[test]
    fn session_chips_match_basic_tables() {
        let out = eval(&android_session_session_live_buffer_admission_chips(), json!([{"isActiveOrLive": true, "sessionExists": true, "hasLocalWindow": true, "action": "admit", "accepted": true}]), json!({"isActiveOrLive": true, "sessionExists": true, "hasLocalWindow": true}));
        assert_eq!(out["accepted"], json!(true));
        let out = eval(&android_session_remote_window_media_ice_route_chips(), json!([{"isExplicitRelayPolicy": true, "isRtcDirectPath": false, "isExplicitAllPolicy": false, "isRtcRelayPath": false, "routeKey": "relay"}]), json!({"requestedIcePolicy": "relay"}));
        assert_eq!(out, json!("relay"));
    }
}
