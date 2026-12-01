// REMind · Compatibility LLM Facade
// Delegates all chat, classification, and embedding calls to OllamaModelGateway.
export {
    OllamaModelGateway,
    OllamaHttpError,
    defaultOllamaGateway,
    complete,
    classify,
    embed,
    type OllamaGatewayOptions,
    type CompleteOptions,
} from './infra/ollama-gateway.js';
