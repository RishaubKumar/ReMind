// REMind · Structured Logger
// Lightweight logger for tracing memory operations and QNI security decisions.
import { config } from '../config.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_RANK: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
    silent: 50,
};

function currentRank(): number {
    const lvl = (config.logLevel || 'info').toLowerCase() as LogLevel;
    return LEVEL_RANK[lvl] ?? LEVEL_RANK.info;
}

function emit(level: Exclude<LogLevel, 'silent'>, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_RANK[level] < currentRank()) {
        return;
    }
    const entry = {
        ts: new Date().toISOString(),
        level,
        msg: message,
        ...(meta ? { meta } : {}),
    };
    const line = `[REMind:${level.toUpperCase()}] ${entry.ts} ${message}${meta ? ' ' + JSON.stringify(meta) : ''}`;
    if (level === 'error') {
        console.error(line);
    } else if (level === 'warn') {
        console.warn(line);
    } else {
        console.log(line);
    }
}

export const logger = {
    debug: (message: string, meta?: Record<string, unknown>) => emit('debug', message, meta),
    info: (message: string, meta?: Record<string, unknown>) => emit('info', message, meta),
    warn: (message: string, meta?: Record<string, unknown>) => emit('warn', message, meta),
    error: (message: string, meta?: Record<string, unknown>) => emit('error', message, meta),
};
