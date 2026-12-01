// REMind · Cognition Layer Facade (Layer 1)
import type { Brain, ConsolidationReport, PromotionGate, Stores } from '../types.js';
import { consolidate as consolidateFn } from './memory-consolidator.js';
import { decay as decayFn } from './memory-decay-service.js';

export class Cognition implements Brain {
    consolidate(agentId: string, stores: Stores, gate: PromotionGate): Promise<ConsolidationReport> {
        return consolidateFn(agentId, stores, gate);
    }

    decay(agentId: string, stores: Stores): Promise<void> {
        return decayFn(agentId, stores);
    }
}

export const cognition = new Cognition();

export { consolidateFn as consolidate, decayFn as decay };
export * from './cognition-config.js';
export * from './similarity-service.js';
export * from './temporal-manager.js';
export * from './tiering-service.js';
export * from './encoding-service.js';
