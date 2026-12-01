// REMind · Cognition Layer Tunables & Thresholds
import { config } from '../config.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_MS = 60 * 1000;
const FAST = config.fastDecay;

// Clustering & deduplication (cosine similarity)
export const MERGE_THRESHOLD = 0.85;
export const DEDUP_THRESHOLD = 0.9;

// Salience & surprise encoding weights
export const SALIENCE_WEIGHTS = { novelty: 0.7, surprise: 0.3 };
export const USE_LLM_SURPRISE = true;

// Bi-temporal supersession
export const SUPERSEDE_SIM_THRESHOLD = 0.6;

// Confidence calibration
export const BASE_CONFIDENCE = 0.5;
export const CONFIDENCE_PER_SOURCE = 0.1;
export const SALIENCE_CONFIDENCE_GAIN = 0.2;

// Ebbinghaus decay & utility forgetting
export const RECENCY_TAU_MS = FAST ? 5 * MIN_MS : 7 * DAY_MS;
export const STABILITY_BASE_MS = FAST ? 2 * MIN_MS : 3 * DAY_MS;
export const FORGET_R = 0.3;

// Tiering boundaries (days since last use)
export const HOT_DAYS = FAST ? 1 / 1440 : 1;
export const WARM_DAYS = FAST ? 10 / 1440 : 14;

// Minimum trust required to participate in cognitive consolidation or supersession
export const COGNITION_MIN_TRUST = 0.5;
