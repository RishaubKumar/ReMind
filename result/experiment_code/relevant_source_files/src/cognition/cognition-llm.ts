// REMind · Cognition LLM Dependency Contract
import { classify, complete, embed } from '../infra/ollama-gateway.js';

export interface CognitionLlm {
    complete(prompt: string, opts?: { temperature?: number }): Promise<string>;
    classify(prompt: string): Promise<string>;
    embed(text: string): Promise<number[]>;
}

export const defaultCognitionLlm: CognitionLlm = {
    complete,
    classify,
    embed,
};
