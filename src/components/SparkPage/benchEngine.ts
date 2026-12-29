import type { QualityEngineInfo } from "../../api/types";
import { engineLabel, preferRegistryEngine } from "../../shared/llmBackends.js";

/** "TensorFold 1.3.2", from the engine record stored on a benchmark run. */
export function benchEngineLabel(
  engine: QualityEngineInfo | null | undefined,
  registryEngine?: string | null,
): string | null {
  const rec = engine?.record;
  if (!rec) return null;
  return preferRegistryEngine(registryEngine, rec) || engineLabel(rec.backend, rec.engineVersion || rec.gitCommit);
}
