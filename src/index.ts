// REMind · Public SDK Entry Point
// Preserves both createMemory() (full 4-layer engine) and createFoundationMemory() (Layer 0).
import { cognition, Cognition } from './cognition/cognition-engine.js';
import {
    CoreMemory,
    FoundationMemory,
    docStore,
    graphStore,
    stores as defaultStores,
    vectorStore,
} from './foundation/foundation-memory.js';
import { MemoryEngine, passthroughGuard, type Layers, type MemoryAPI } from './orchestrator/memory-engine.js';
import { MemGuard } from './security/memguard.js';
import type { Brain, MemGuardHooks, MemoryEngineCore, Stores } from './types.js';

export interface CreateMemoryOptions {
    core?: MemoryEngineCore;
    brain?: Brain;
    guard?: MemGuardHooks;
    stores?: Stores;
}

/**
 * Creates the complete 4-layer REMind engine (Foundation + Cognition + MemGuard + Jobs).
 * Pass `{ guard: passthroughGuard }` only for controlled ablation benchmarks.
 */
export function createMemory(options: CreateMemoryOptions = {}): MemoryEngine {
    const stores = options.stores ?? defaultStores;
    const layers: Layers = {
        core: options.core ?? new CoreMemory(stores),
        brain: options.brain ?? cognition,
        guard: options.guard ?? new MemGuard(),
        stores,
    };
    return new MemoryEngine(layers);
}

/** Creates the Layer 0 Foundation facade directly. */
export function createFoundationMemory(customStores?: Stores): CoreMemory {
    return new CoreMemory(customStores ?? defaultStores);
}

export {
    MemoryEngine,
    passthroughGuard,
    CoreMemory,
    FoundationMemory,
    defaultStores as stores,
    vectorStore,
    graphStore,
    docStore,
    Cognition,
    cognition,
    MemGuard,
};
export type { Layers, MemoryAPI };
export { config, requireConfig } from './config.js';
export { idFor } from './ids.js';
export * from './types.js';
export * from './security/memguard.js';
export * from './cognition/cognition-engine.js';
export * from './foundation/memory-taxonomy.js';

export default createMemory;
