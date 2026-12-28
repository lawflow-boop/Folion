import { describe, expect, it } from 'vitest';
import {
  applyModelSelection,
  DEFAULT_AI_SYSTEM_PROMPT,
  inferModelContextSpec,
  PROVIDER_PRESETS,
  switchProviderKeepingProfiles,
} from '../../src/lib/aiModelCatalog';
import { DEFAULT_WORKSPACE_CONFIG } from '../../src/lib/backend';
describe('REQ-006 & REQ-011 aiModelCatalog', () => {
  it('uses updated default prompt and current flagship default models', () => {
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain('严禁编造案卷中不存在的事实、金额、日期或法律、判例');
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain('法言法语、条理清晰');
    expect(PROVIDER_PRESETS.deepseek.defaultModel).toBe('deepseek-reasoner');
    expect(PROVIDER_PRESETS.openai.defaultModel).not.toBe('gpt-4o');
    expect(PROVIDER_PRESETS.anthropic.defaultModel).not.toBe('claude-3-7-sonnet-latest');
  });

  it('infers max safe context budget with live reportedTokens priority', () => {
    const liveSpec = inferModelContextSpec('custom-model', 256_000);
    expect(liveSpec.contextTokens).toBe(256_000);
    expect(liveSpec.contextLabel).toBe('256K');
    expect(liveSpec.maxRecommendedChars).toBe(220_000);
    expect(liveSpec.tiers[0].chars).toBe(220_000);

    const millionSpec = inferModelContextSpec('gpt-4.1');
    expect(millionSpec.contextTokens).toBe(1_000_000);
    expect(millionSpec.maxRecommendedChars).toBe(1_000_000);
  });

  it('preserves per-provider API keys and updates context budget when switching models', () => {
    const start = {
      ...DEFAULT_WORKSPACE_CONFIG,
      aiProvider: 'deepseek' as const,
      aiApiKey: 'sk-ds-secret',
      aiModel: 'deepseek-reasoner',
    };
    const toOpenai = switchProviderKeepingProfiles(start, 'openai');
    expect(toOpenai.aiProvider).toBe('openai');
    expect(toOpenai.aiApiKey).toBe('');
    expect(toOpenai.aiProviderProfiles?.deepseek?.apiKey).toBe('sk-ds-secret');

    const withOpenaiKey = applyModelSelection(
      { ...toOpenai, aiApiKey: 'sk-oa-secret' },
      'gpt-4.1',
      1_000_000
    );
    expect(withOpenaiKey.aiModel).toBe('gpt-4.1');
    expect(withOpenaiKey.contextBudgetChars).toBe(1_000_000);

    const backToDs = switchProviderKeepingProfiles(withOpenaiKey, 'deepseek');
    expect(backToDs.aiApiKey).toBe('sk-ds-secret');
    expect(backToDs.aiModel).toBe('deepseek-reasoner');
    expect(backToDs.aiProviderProfiles?.openai?.apiKey).toBe('sk-oa-secret');
  });
});
