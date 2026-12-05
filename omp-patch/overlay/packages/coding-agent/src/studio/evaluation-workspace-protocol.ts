import { MAX_NAMES } from "../wm-bench/case";
import { SIZE_BENCH_PROBES } from "../size-bench/score";
import type { ModelSizeEvaluationSpec, WorkingMemoryEvaluationSpec } from "./generated/contracts/evaluation-workspace";
import { runtimeText } from "./locale";

export * from "./generated/contracts/evaluation-workspace";

function bounded(value: number | undefined, fallback: number, name: string, min: number, max: number): number {
	const resolved = value === undefined ? fallback : value;
	if (!Number.isSafeInteger(resolved) || resolved < min || resolved > max)
		throw new Error(
			runtimeText(
				`${name} 必须为 ${min} 到 ${max} 之间的整数`,
				`${name} must be an integer between ${min} and ${max}`,
			),
		);
	return resolved;
}

export function calibrationOptions(spec: WorkingMemoryEvaluationSpec): {
	start: number;
	max: number;
	refine: number;
	seed: number;
	maxTokens: number;
	par: number;
};
export function calibrationOptions(spec: ModelSizeEvaluationSpec): {
	probesPerFamily: number;
	par: number;
	probePar: number;
};
export function calibrationOptions(spec: WorkingMemoryEvaluationSpec | ModelSizeEvaluationSpec) {
	if (
		!Array.isArray(spec.models) ||
		!spec.models.length ||
		spec.models.some(model => typeof model !== "string" || !model.trim())
	) {
		throw new Error(runtimeText("请至少选择一个模型", "Select at least one model"));
	}
	if (spec.kind === "wm-bench") {
		const max = bounded(spec.max, MAX_NAMES, "max", 2, MAX_NAMES);
		return {
			start: bounded(spec.start, Math.min(8, max), "start", 2, max),
			max,
			refine: bounded(spec.refine, 2, "refine", 0, 10),
			seed: bounded(spec.seed, 1, "seed", 0, 0xffff_ffff),
			maxTokens: bounded(spec.maxTokens, 32768, "maxTokens", 1, 32768),
			par: bounded(spec.concurrency, 4, "concurrency", 1, 32),
		};
	}
	const cap = Math.min(SIZE_BENCH_PROBES.facts.length, SIZE_BENCH_PROBES.verbatim.length);
	return {
		probesPerFamily: bounded(spec.probes, cap, "probes", 6, cap),
		par: bounded(spec.concurrency, 2, "concurrency", 1, 32),
		probePar: bounded(spec.probeConcurrency, 12, "probeConcurrency", 1, 32),
	};
}
