"""Summarize native-session-perf.mjs recordings, including partial baseline traces."""
import argparse
from bisect import bisect_left
from collections import Counter, defaultdict
import json
import math
from pathlib import Path
from statistics import median
import subprocess
from urllib.parse import unquote, urlparse

INPUT = "session-switch-input"
BODY = "conversation-body-commit"
VISIBLE = "conversation-visible-body-commit"
EVENTS = ("Paint", INPUT, BODY, VISIBLE, "Profile", "ProfileChunk")
TIMELINE = ("UpdateLayoutTree", "Layout", "PrePaint", "RunTask", "EventDispatch", "RunMicrotasks", "FireAnimationFrame")


def percentile(values, p=0.95):
    return round(sorted(values)[math.ceil(len(values) * p) - 1], 2) if values else None


def read_trace(directory, renderer_pid):
    marks = defaultdict(list)
    samples, nodes = [], {}
    slices = []
    main_tid = profile_id = clock = None
    with (directory / "renderer-switch.trace.json").open(encoding="utf8") as stream:
        for line in stream:
            if not any(f'"name":"{name}"' in line for name in EVENTS + TIMELINE):
                continue
            event = json.loads(line.strip().rstrip(","))
            if event["pid"] != renderer_pid:
                continue
            name, tid = event["name"], event["tid"]
            if name == "Profile":
                data = event["args"]["data"]
                if data.get("source") == "Internal" and main_tid is None:
                    main_tid, profile_id, clock = tid, event["id"], data["startTime"]
            elif name == "ProfileChunk":
                # Chromium serializes chunks on a helper thread. Profile id, not
                # chunk tid, identifies the JS thread sampled by this stream.
                if clock is None or event["id"] != profile_id:
                    continue
                data = event["args"]["data"]
                profile = data.get("cpuProfile", {})
                nodes.update((node["id"], node) for node in profile.get("nodes", []))
                for node_id, delta in zip(profile.get("samples", []), data.get("timeDeltas", []), strict=True):
                    clock += delta
                    samples.append((clock / 1000, node_id))
            elif name in TIMELINE and event.get("ph") == "X":
                slices.append((tid, event["ts"] / 1000, event["dur"] / 1000, name, event["args"].get("elementCount")))
            elif name in EVENTS:
                marks[name].append((event["ts"] / 1000, tid))
    input_tid = marks[INPUT][0][1]
    if main_tid is not None and input_tid != main_tid:
        raise ValueError("Renderer CPU profile belongs to a different thread than session input")
    return ({name: sorted(t for t, tid in events if tid == input_tid) for name, events in marks.items()}, samples, nodes,
            sorted(row[1:] for row in slices if row[0] == input_tid))


def after(times, start, limit):
    index = bisect_left(times, start)
    return times[index] if index < len(times) and times[index] < limit else None


def symbols(nodes, maps):
    if not maps:
        return {}
    # Resolve only maps with the exact captured asset name. Build stats may
    # contain other versions of the same logical chunk.
    mapping = {path.name[:-4]: str(path.resolve()) for path in maps.rglob("*.js.map")}
    requests = []
    for key, node in nodes.items():
        frame = node["callFrame"]
        asset = Path(unquote(urlparse(frame.get("url", "")).path)).name
        if asset in mapping and frame.get("lineNumber", -1) >= 0:
            requests.append([key, mapping[asset], frame["lineNumber"] + 1, frame.get("columnNumber", 0)])
    js = """
const {readFileSync} = require('node:fs');
const {TraceMap, originalPositionFor} = require('@jridgewell/trace-mapping');
const maps = new Map(), result = {};
for (const [key, path, line, column] of JSON.parse(readFileSync(0, 'utf8'))) {
  if (!maps.has(path)) maps.set(path, new TraceMap(readFileSync(path, 'utf8')));
  const pos = originalPositionFor(maps.get(path), {line, column});
  if (pos.source) result[key] = [pos.source, pos.name, pos.line];
}
process.stdout.write(JSON.stringify(result));
"""
    resolved = subprocess.run(["node", "-e", js], input=json.dumps(requests), text=True,
                              capture_output=True, check=True, cwd=Path(__file__).resolve().parents[1])
    return {int(key): value for key, value in json.loads(resolved.stdout).items()}


def cpu_summary(nodes, samples, windows, names):
    if not samples:
        return None

    def label(key):
        frame = nodes[key]["callFrame"]
        url = frame.get("url", "")
        path = Path(unquote(urlparse(url).path)).name
        function = frame.get("functionName") or "(anonymous)"
        if key in names:
            source, name, line = names[key]
            return f"{source}:{line} {name or function}"
        return f"{path}:{frame.get('lineNumber', -1) + 1} {function}" if path else function

    index = 0
    callers_of_rect = Counter()
    self_samples, stack_samples, source_samples = Counter(), Counter(), Counter()
    source_time = Counter()
    active = mapped = total = 0
    ordered = sorted(samples)
    for position, (stamp, key) in enumerate(ordered):
        while index < len(windows) and windows[index][1] <= stamp:
            index += 1
        if index >= len(windows):
            break
        if stamp < windows[index][0]:
            continue
        total += 1
        name = label(key)
        if name == "(idle)":
            continue
        active += 1
        mapped += int(key in names)
        self_samples[name] += 1
        stack = []
        while key in nodes:
            stack.append(label(key))
            key = nodes[key].get("parent")
        stack_samples[" ← ".join(stack[:5])] += 1
        if name == "getBoundingClientRect" and len(stack) > 1:
            callers_of_rect[stack[1]] += 1
        # Attribute sampled wall time to the nearest symbolized frame. Keep
        # native/React time explicit when the sample has no product caller.
        next_stamp = ordered[position + 1][0] if position + 1 < len(ordered) else stamp
        owner = next((frame for frame in stack if "/apps/renderer/src/" in frame), name)
        source_time[owner] += max(0, min(windows[index][1], next_stamp) - stamp)
        # Inclusive counts, counted once per source per sample.
        source_samples.update({frame.split(":", 1)[0] for frame in stack if ":" in frame})
    return {"samples": total, "nonIdleSamples": active, "mappedLeafSamples": mapped,
            "topSelf": self_samples.most_common(8), "topStacks": stack_samples.most_common(8),
            "topInclusiveSources": source_samples.most_common(12), "boundingRectCallers": callers_of_rect.most_common(8),
            "sampledCallerMs": [(source, round(ms, 2)) for source, ms in source_time.most_common(12)]}


def memory_summary(directory, phases):
    path = directory / "processes.jsonl"
    if not path.is_file():
        return None
    readings = []
    with path.open(encoding="utf8") as stream:
        origin = json.loads(next(stream))["startedAtUnixMs"]
        for line in stream:
            row = json.loads(line)
            if row["type"] != "sample":
                continue
            values = [p.get("privateWorkingSetBytes") for p in row["processes"]]
            total = sum(values) / (1024 ** 2) if values and None not in values else None
            readings.append((origin + row["atMs"], total, row.get("buildOrTestProcesses")))
    result = {}
    for name, phase in phases.items():
        if "endUnixMs" not in phase or (name != "idle-before" and not name.startswith("memory-round-")):
            continue
        points = [v for t, v, _ in readings if phase["startUnixMs"] <= t <= phase["endUnixMs"]]
        valid = [v for v in points if v is not None]
        result[name] = {"completeSamples": len(valid), "missingSamples": len(points) - len(valid),
                        "peakMiB": round(max(valid), 2) if valid else None,
                        "medianMiB": round(median(valid), 2) if valid else None}
    round_peaks = [v["peakMiB"] for k, v in result.items() if k.startswith("memory-round-")]
    if round_peaks and all(v is not None for v in round_peaks):
        first = result["memory-round-1"]["peakMiB"]
        idle = result["idle-before"]
        peak = max(round_peaks)
        result["roundPeaks"] = {"highestMiB": peak, "aboveFirstPeakMiB": round(peak - first, 2),
                                "aboveIdlePeakMiB": round(peak - idle["peakMiB"], 2) if idle["peakMiB"] is not None else None,
                                "aboveIdleMedianMiB": round(peak - idle["medianMiB"], 2) if idle["medianMiB"] is not None else None}
    result["buildOrTestSamples"] = {}
    for name, phase in phases.items():
        if "endUnixMs" not in phase:
            continue
        observed = [count for t, _, count in readings if phase["startUnixMs"] <= t <= phase["endUnixMs"] and count is not None]
        result["buildOrTestSamples"][name] = {"samples": len(observed), "busy": sum(count > 0 for count in observed)}
    return result


def summarize(directory, maps):
    report = json.loads((directory / "report.json").read_text(encoding="utf8"))
    phases = {p["name"]: p for p in report["phases"]}
    pid = next(c["pid"] for c in report["webContents"] if c["type"] == "window")
    marks, samples, nodes, slices = read_trace(directory, pid)
    names = symbols(nodes, maps)
    ordered_samples = sorted(samples)
    inputs, paint = marks[INPUT], marks["Paint"]
    warm = phases["warm-alternating"]
    cold_count = len(phases["cold-sequential"]["steps"])
    steps = warm["steps"]
    events = warm["recording"]["events"]
    start = max(e["atMs"] for e in events if e["event"] == "capture.phase")
    end = warm["recording"]["elapsedMs"]
    # Recorder appends a dispatch span within the same browser click that
    # emitted the trace input marker. Map those clocks before clipping windows.
    dispatch = [e["atMs"] for e in events if e["event"] == "switch.dispatch.start"][-(cold_count + len(steps)):]
    offset = median(stamp - event for stamp, event in zip(inputs, dispatch))
    limits = [stamp + offset for stamp in dispatch] + [end + offset]
    warm_dispatches = [e for e in events if start <= e["atMs"] <= end and e["event"] == "switch.dispatch.start"]
    hits = {e["sequence"] for e in events if start <= e["atMs"] <= end and e["event"] == "conversation.cacheDisplay"}
    durations, hit_durations = defaultdict(list), defaultdict(list)
    after_commit, hit_after_commit = defaultdict(list), defaultdict(list)
    misses = []
    visible_windows = []
    hit_windows, hit_steps, layout_counts, all_updates = [], [], [], []
    for i, stamp in enumerate(inputs[cold_count:], start=cold_count):
        limit = inputs[i + 1] if i + 1 < len(inputs) else limits[i + 1]
        hit = warm_dispatches[i - cold_count]["sequence"] in hits
        timing = {}
        for kind in ("any", BODY, VISIBLE):
            commit = stamp if kind == "any" else after(marks.get(kind, []), stamp, limit)
            painted = after(paint, commit, limit) if commit is not None else None
            if painted is not None:
                durations[kind].append(painted - stamp)
                after_commit[kind].append(painted - commit)
                timing[kind] = {"markMs": round(commit - stamp, 2), "paintMs": round(painted - stamp, 2)}
                if hit:
                    hit_durations[kind].append(painted - stamp)
                    hit_after_commit[kind].append(painted - commit)
                if kind == VISIBLE:
                    visible_windows.append((stamp, painted))
                    if hit:
                        hit_windows.append((stamp, painted))
                        window = [(t, min(d, painted-t), n, c) for t, d, n, c in slices if stamp <= t < painted]
                        updates = [(d, c) for t, d, n, c in window if n == "UpdateLayoutTree"]
                        all_updates.extend(updates)
                        full = sum((count or 0) >= 900 for _, count in updates)
                        layout_counts.append(full)
                        counted = [c for _, c in updates if c is not None]
                        hit_steps.append({"step": i - cold_count + 1, "timing": timing, "updates": len(updates),
                                          "atLeast5ms": sum(d >= 5 for d, _ in updates), "medianElements": median(counted) if counted else None,
                                          "largeUpdates": full, "styleMs": round(sum(d for d, _ in updates), 2),
                                          "timeline": [{"atMs": round(t-stamp, 2), "durationMs": round(d, 2), "event": n,
                                                        **({"elements": c} if c is not None else {})}
                                                       for t, d, n, c in window if d >= 1 and n != "RunTask"]})
                    else:
                        misses.append({"step": i - cold_count + 1, "timing": timing,
                                       "cpu": cpu_summary(nodes, samples, [(stamp, painted)], names)})
    long_time = sum(max(0, min(end, e["values"]["startMs"] + e["values"]["durationMs"])
                        - max(start, e["values"]["startMs"])) for e in events if e["event"] == "longtask")
    detailed = set(sorted(range(len(hit_steps)), key=lambda k: hit_steps[k]["timing"][VISIBLE]["paintMs"], reverse=True)[:3])
    for mark in (BODY, VISIBLE):
        def commit_to_paint(index):
            timing = hit_steps[index]["timing"][mark]
            return timing["paintMs"] - timing["markMs"]
        ranked = sorted((i for i, step in enumerate(hit_steps) if mark in step["timing"]), key=commit_to_paint)
        if ranked:
            detailed.add(ranked[math.ceil(.95 * len(ranked)) - 1])
    for index in sorted(detailed):
        step = hit_steps[index]
        step["cpu"] = cpu_summary(nodes, samples, [hit_windows[index]], names)
        for event in step["timeline"]:
            begin = hit_windows[index][0] + event["atMs"]
            finish = begin + event["durationMs"]
            lo, hi = bisect_left(ordered_samples, (begin,)), bisect_left(ordered_samples, (finish,))
            sampled = cpu_summary(nodes, ordered_samples[lo:hi], [(begin, finish)], names)
            if sampled and sampled["topStacks"]:
                event["topSampledStack"] = sampled["topStacks"][0]
    elements = [c for _, c in all_updates if c is not None]
    slow_elements = [c for d, c in all_updates if c is not None and d >= 5]
    return {"run": directory.name, "status": report["status"], "warmSteps": len(steps),
            "coldReadyMed": round(median(s["readyMs"] for s in phases["cold-sequential"]["steps"]), 2),
            "paintMs": {key: {"n": len(durations[key]), "p50": percentile(durations[key], .5),
                              "p95": percentile(durations[key])} for key in ("any", BODY, VISIBLE)},
            "readyP95Ms": percentile([s["readyMs"] for s in steps]),
            "cacheDisplay": len(hits),
            "cacheHitPaintMs": {key: {"n": len(hit_durations[key]), "p50": percentile(hit_durations[key], .5), "p95": percentile(hit_durations[key])}
                                for key in ("any", BODY, VISIBLE)},
            "markToPaintMs": {key: {"p50": percentile(after_commit[key], .5), "p95": percentile(after_commit[key])} for key in (BODY, VISIBLE)},
            "cacheHitMarkToPaintMs": {key: {"p50": percentile(hit_after_commit[key], .5), "p95": percentile(hit_after_commit[key])} for key in (BODY, VISIBLE)},
            "cacheMissSteps": [i + 1 for i, e in enumerate(warm_dispatches) if e["sequence"] not in hits], "cacheMissTimings": misses,
            "longTaskSharePercent": round(100 * long_time / (end - start), 3),
            "longTaskMs": round(long_time, 1), "warmElapsedMs": round(end - start, 1),
            "cacheHitStyle": {"updates": len(all_updates), "atLeast5ms": sum(d >= 5 for d, _ in all_updates),
                              "totalMs": round(sum(d for d, _ in all_updates), 2), "medianElements": median(elements) if elements else None,
                              "maxElements": max(elements, default=0),
                              "atLeast5msMedianElements": median(slow_elements) if slow_elements else None,
                              "atLeast900ElementsPerStep": layout_counts},
            "cacheHitSteps": hit_steps, "cacheHitCpu": cpu_summary(nodes, samples, hit_windows, names),
            "memory": memory_summary(directory, phases), "inputToVisiblePaintCpu": cpu_summary(nodes, samples, visible_windows, names),
            "reading": report.get("readingRestoration"), "draftRestored": report.get("draftRestored"),
            "focusRetained": report.get("focusRetained"), "errors": report["errors"],
            "counters": {key: value for key, value in report.get("finalCounters", {}).items()
                         if key in {"engines.active", "stores.active", "real.detachedNodes", "real.mountedDocuments"} or key.startswith("markdownHast")}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--maps", type=Path, help="matching production sourcemap directory")
    args = parser.parse_args()
    print(json.dumps(summarize(args.directory, args.maps), indent=2))
