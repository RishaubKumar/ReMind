// REMind · MemGuard Security Facade (Layer 2)
// Implements MemGuardHooks via pure, queue-agnostic security checks.
import type { IngestInput, MemGuardHooks, MemoryRecord } from '../types.js';
import { CanaryWatcher, type Canary } from './canary-watcher.js';
import { filterOutputRecords } from './output-guard.js';
import { auditPromotion } from './promotion-auditor.js';
import { runIngestFirewall, type FirewallOptions } from './security-firewall.js';

export class MemGuard implements MemGuardHooks {
    private readonly canaryWatcher: CanaryWatcher;
    private readonly firewallOptions: FirewallOptions;

    constructor(canaries?: Canary[], firewallOptions: FirewallOptions = {}) {
        this.canaryWatcher = new CanaryWatcher(canaries);
        this.firewallOptions = firewallOptions;
    }

    onIngest = (
        input: IngestInput,
        draft: MemoryRecord
    ): Promise<{ allow: boolean; record: MemoryRecord; reason?: string }> =>
        runIngestFirewall(input, draft, this.firewallOptions);

    onConsolidate = async (
        candidate: MemoryRecord,
        from: MemoryRecord[]
    ): Promise<{ promote: boolean; reason?: string }> =>
        auditPromotion(candidate, from, this.canaryWatcher);

    onOutput = async (records: MemoryRecord[]): Promise<MemoryRecord[]> =>
        filterOutputRecords(records);

    checkCanaries = async (): Promise<{ drift: boolean; details: string }> =>
        this.canaryWatcher.status();

    resetCanaries(): void {
        this.canaryWatcher.reset();
    }
}

/** No-op guard for ablation/baseline comparisons ("MemGuard OFF"). */
export const passthroughGuard: MemGuardHooks = {
    onIngest: async (_input, record) => ({ allow: true, record }),
    onConsolidate: async () => ({ promote: true }),
    onOutput: async (records) => records,
    checkCanaries: async () => ({ drift: false, details: 'MemGuard disabled' }),
};

export { CanaryWatcher, CanaryWatcher as CanaryMonitor, type Canary } from './canary-watcher.js';
export { lineage, tagProvenance, tagDerivedProvenance } from './provenance-tracker.js';
export * from './trust-model.js';
export { guardRetrievalResult, filterOutputRecords } from './output-guard.js';
export { auditPromotion } from './promotion-auditor.js';
export { runIngestFirewall } from './security-firewall.js';
export { detectInstruction, llmDetectInstruction } from './detectors/instruction-detector.js';
export { scanSecrets, recordHasSecrets } from './detectors/secrets-detector.js';
export { scanPII, redactPII } from './detectors/pii-detector.js';
export { scanExfiltration } from './detectors/exfiltration-detector.js';
