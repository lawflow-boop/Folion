import type { AiModelOption, AiProviderKey, AiProviderProfile, WorkspaceConfig } from '../types';

export function analysisConfigured(config: Pick<WorkspaceConfig, 'aiEngine' | 'aiApiKey' | 'aiBaseUrl'>, piAvailable = false) {
  if (config.aiEngine === 'pi_cli') return piAvailable;
  if (config.aiEngine !== 'api') return false;
  if (config.aiApiKey.trim()) return true;
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.aiBaseUrl.trim()).hostname);
  } catch { return false; }
}

export const DEFAULT_AI_SYSTEM_PROMPT =
  '你是服务于我方律师的争议解决办案助手。请严格依据本案现有案卷材料回答问题或起草工作稿；严禁编造案卷中不存在的事实、金额、日期或法律、判例；法言法语、条理清晰。';

export interface ProviderPreset {
  label: string;
  baseUrl: string;
  defaultModel: string;
  hint: string;
  fallbackModels: AiModelOption[];
}

export const PROVIDER_PRESETS: Record<AiProviderKey, ProviderPreset> = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-reasoner',
    hint: '填入 API Key 后自动拉取当前可用最新模型（如深度推理 / 通用对话），中文法律逻辑稳定',
    fallbackModels: [
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner（深度推理）', contextTokens: 128_000 },
      { id: 'deepseek-chat', label: 'deepseek-chat（通用对话）', contextTokens: 128_000 },
    ],
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5',
    hint: '支持自动拉取官方或兼容中转可用模型列表（GPT-5 / GPT-4.1 / o3 等）',
    fallbackModels: [
      { id: 'gpt-5', label: 'gpt-5', contextTokens: 400_000 },
      { id: 'gpt-4.1', label: 'gpt-4.1（1M 长上下文）', contextTokens: 1_000_000 },
      { id: 'o3', label: 'o3（深度推理）', contextTokens: 200_000 },
    ],
  },
  anthropic: {
    label: 'Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-6',
    hint: '原生 Anthropic Messages 协议，支持自动拉取 /v1/models 可用列表',
    fallbackModels: [
      { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6', contextTokens: 200_000 },
      { id: 'claude-opus-4-6', label: 'claude-opus-4-6', contextTokens: 200_000 },
    ],
  },
  kimi: {
    label: 'Kimi (月之暗面)',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k2-thinking',
    hint: '长上下文表现出色，支持自动拉取最新 Kimi 可用模型列表',
    fallbackModels: [
      { id: 'kimi-k2-thinking', label: 'kimi-k2-thinking（深度思考 256K）', contextTokens: 256_000 },
      { id: 'kimi-k2-0905-preview', label: 'kimi-k2-0905-preview（256K）', contextTokens: 256_000 },
    ],
  },
  ollama: {
    label: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3:14b',
    hint: '100% 本机运行不出网，自动读取本机已拉取的 Ollama 模型列表，无需 API Key',
    fallbackModels: [
      { id: 'qwen3:14b', label: 'qwen3:14b（本地）', contextTokens: 128_000 },
      { id: 'qwen2.5:14b', label: 'qwen2.5:14b（本地）', contextTokens: 128_000 },
    ],
  },
  custom: {
    label: '自定义兼容接口',
    baseUrl: '',
    defaultModel: '',
    hint: '兼容任意 OpenAI /models 与 /chat/completions 接口（硅基流动、通义千问、OpenRouter、Gemini 兼容网关等）',
    fallbackModels: [],
  },
};

export interface ModelContextSpec {
  contextTokens: number;
  contextLabel: string;
  maxRecommendedChars: number;
  tiers: { chars: number; label: string }[];
}

/**
 * Automatically infer context window tokens & highest safe Chinese character budget for any model ID,
 * prioritizing live `reportedTokens` returned by `/models` when available (#REQ-006).
 */
export function inferModelContextSpec(
  modelId: string,
  reportedTokens?: number | null
): ModelContextSpec {
  const m = (modelId || '').toLowerCase();
  let tokens = reportedTokens && reportedTokens >= 4096 ? reportedTokens : 0;

  if (!tokens) {
    if (
      /1m|1000k|gemini-2|gemini-3|gemini-1\.5|gpt-4\.1|qwen-long|qwen3-max|qwen-max-long/.test(m)
    ) {
      tokens = 1_000_000;
    } else if (/gpt-5/.test(m)) {
      tokens = 400_000;
    } else if (/kimi-k2|256k|moonshot.*256|glm-4\.5/.test(m)) {
      tokens = 256_000;
    } else if (/claude-sonnet-4|claude-opus-4|claude-3|200k|\bo3\b|\bo4/.test(m)) {
      tokens = 200_000;
    } else if (/deepseek|128k|qwen3|qwen2\.5|moonshot-v1-128k|gpt-4o/.test(m)) {
      tokens = 128_000;
    } else if (/64k/.test(m)) {
      tokens = 64_000;
    } else if (/32k|moonshot-v1-32k/.test(m)) {
      tokens = 32_000;
    } else {
      tokens = 128_000;
    }
  }

  // Reserve ~15% headroom for system prompt + model output; ~0.85 Chinese chars/token conservative safety factor
  const maxRecommendedChars =
    tokens >= 1_000_000
      ? 1_000_000
      : tokens >= 400_000
      ? 360_000
      : tokens >= 256_000
      ? 220_000
      : tokens >= 200_000
      ? 180_000
      : tokens >= 128_000
      ? 120_000
      : Math.max(24_000, Math.round((tokens * 0.85) / 1000) * 1000);

  const contextLabel =
    tokens >= 1_000_000
      ? `${Math.round(tokens / 1_000_000)}M`
      : `${Math.round(tokens / 1000)}K`;

  const rawTiers: { chars: number; label: string }[] = [
    {
      chars: maxRecommendedChars,
      label: `最高默认（${Math.round(maxRecommendedChars / 10000)} 万字 · ${contextLabel}）`,
    },
  ];
  const mid = Math.max(30_000, Math.round((maxRecommendedChars * 0.5) / 10_000) * 10_000);
  if (mid < maxRecommendedChars) {
    rawTiers.push({ chars: mid, label: `均衡（${Math.round(mid / 10000)} 万字）` });
  }
  const low = Math.max(20_000, Math.round((maxRecommendedChars * 0.25) / 10_000) * 10_000);
  if (low < mid) {
    rawTiers.push({ chars: low, label: `省额度（${Math.round(low / 10000)} 万字）` });
  }
  if (maxRecommendedChars < 600_000) {
    rawTiers.push({ chars: 600_000, label: '超大窗口（60 万字）' });
  }

  return {
    contextTokens: tokens,
    contextLabel,
    maxRecommendedChars,
    tiers: rawTiers,
  };
}

/**
 * Snapshot current active provider fields into `aiProviderProfiles` and switch to another provider
 * without ever losing previously entered API keys (#REQ-011).
 */
export function switchProviderKeepingProfiles(
  cfg: WorkspaceConfig,
  nextProvider: AiProviderKey
): WorkspaceConfig {
  const profiles: Record<string, AiProviderProfile> = {
    ...(cfg.aiProviderProfiles || {}),
  };
  profiles[cfg.aiProvider] = {
    baseUrl: cfg.aiBaseUrl,
    apiKey: cfg.aiApiKey,
    model: cfg.aiModel,
    cachedModels: profiles[cfg.aiProvider]?.cachedModels || [],
  };
  const savedTarget = profiles[nextProvider];
  const preset = PROVIDER_PRESETS[nextProvider];
  const nextModel = savedTarget?.model || preset.defaultModel;
  const cachedOpt = savedTarget?.cachedModels?.find((m) => m.id === nextModel);
  const ctx = inferModelContextSpec(nextModel, cachedOpt?.contextTokens);

  return {
    ...cfg,
    aiProvider: nextProvider,
    aiBaseUrl: savedTarget?.baseUrl || preset.baseUrl,
    aiApiKey: savedTarget?.apiKey ?? '',
    aiModel: nextModel,
    contextBudgetChars: ctx.maxRecommendedChars,
    aiProviderProfiles: profiles,
  };
}

export function applyModelSelection(
  cfg: WorkspaceConfig,
  modelId: string,
  reportedTokens?: number | null,
  cachedModels?: AiModelOption[]
): WorkspaceConfig {
  const profiles: Record<string, AiProviderProfile> = {
    ...(cfg.aiProviderProfiles || {}),
  };
  const existingModels = cachedModels || profiles[cfg.aiProvider]?.cachedModels || [];
  const match = existingModels.find((m) => m.id === modelId);
  const spec = inferModelContextSpec(modelId, reportedTokens ?? match?.contextTokens);
  profiles[cfg.aiProvider] = {
    baseUrl: cfg.aiBaseUrl,
    apiKey: cfg.aiApiKey,
    model: modelId,
    cachedModels: existingModels,
  };
  return {
    ...cfg,
    aiModel: modelId,
    contextBudgetChars: spec.maxRecommendedChars,
    aiProviderProfiles: profiles,
  };
}
