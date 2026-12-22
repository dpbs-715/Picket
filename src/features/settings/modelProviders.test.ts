import { describe, expect, it } from 'vitest';
import { getMessages } from '../../i18n/messages';
import {
  editModelEntryInput,
  formatModelDisplayLabel,
  formatTokenCount,
  newModelEntryInput,
  newProviderConnectionInput,
  normalizeCreateProviderConnection,
  normalizeModelEntry,
  providers,
  resolveDefaultTokenLimits,
  validateCreateProviderConnection,
  validateModelEntry,
} from './modelProviders';
import { parseModelTemperature, parseTokenLimit } from './providerConnectionFormUtils';

describe('Provider connection and model form validation rules', () => {
  it.each(providers)('$label starts with empty credentials and shared default token limits', (provider) => {
    const input = newProviderConnectionInput(provider.id);
    expect(input.apiKey).toBe('');
    expect(input.contextWindow).toBe(provider.defaultContextWindow);
    expect(input.maxOutputTokens).toBe(provider.defaultMaxOutputTokens);
    const firstError = provider.id === 'custom'
      ? { field: 'base-url', text: 'Enter a base URL' }
      : provider.needsKey ? { field: 'api-key', text: 'Enter an API key' } : undefined;
    expect(validateCreateProviderConnection(input)).toEqual(firstError);
    expect(validateCreateProviderConnection({ ...input, modelId: ' ' })).toEqual(
      firstError ?? { field: 'model-id', text: 'Enter a model ID' },
    );
    if (provider.needsUrl) {
      expect(validateCreateProviderConnection({ ...input, baseUrl: '' })).toEqual({ field: 'base-url', text: 'Enter a base URL' });
    }
  });

  it('keeps custom examples out of the draft and requires a real endpoint and model ID', () => {
    const custom = newProviderConnectionInput('custom');
    expect(custom).toMatchObject({ connectionName: '', baseUrl: '', modelName: '', modelId: '' });
    const withKey = { ...custom, apiKey: 'placeholder' };
    expect(validateCreateProviderConnection(withKey)).toEqual({ field: 'base-url', text: 'Enter a base URL' });
    expect(validateCreateProviderConnection({ ...withKey, baseUrl: 'https://gateway.example.org/v1' }))
      .toEqual({ field: 'model-id', text: 'Enter a model ID' });
    expect(newProviderConnectionInput('ollama')).toMatchObject({
      baseUrl: 'http://127.0.0.1:11434/v1', modelName: 'Qwen 2.5 Coder', modelId: 'qwen2.5-coder:14b',
    });
  });

  it('uses the default only for blank limits and flags malformed values in the right field', () => {
    const input = newProviderConnectionInput('ollama');
    expect(parseTokenLimit('  ', 8192)).toBe(8192);
    expect(parseTokenLimit(' 256000 ', 8192)).toBe(256000);
    for (const raw of ['+50', '4.3', '2e3', '0', '-1', '99999999999999999999']) {
      const limit = parseTokenLimit(raw, 8192);
      expect(validateCreateProviderConnection({ ...input, contextWindow: limit })?.field).toBe('context-window');
      expect(validateCreateProviderConnection({ ...input, maxOutputTokens: limit })?.field).toBe('max-output-tokens');
    }
  });

  it('returns localized Chinese validation messages when locale is zh', () => {
    const zh = getMessages('zh').modelForm.validation;
    const input = newProviderConnectionInput('custom', 'zh');
    expect(validateCreateProviderConnection({ ...input, baseUrl: '' }, 'zh')).toEqual({ field: 'base-url', text: zh.missingBaseUrl });
    expect(validateCreateProviderConnection({ ...input, baseUrl: 'https://api.example.com/v1' }, 'zh')).toEqual({ field: 'api-key', text: zh.missingApiKey });
    expect(
      validateCreateProviderConnection(
        { ...input, baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', modelId: '' },
        'zh',
      ),
    ).toEqual({ field: 'model-id', text: zh.missingModelId });
  });

  it('requires baseUrl only for ollama and custom, and omits apiKey for ollama', () => {
    expect(providers.filter((provider) => provider.needsUrl).map((provider) => provider.id)).toEqual(['ollama', 'custom']);
    expect(providers.filter((provider) => !provider.needsKey).map((provider) => provider.id)).toEqual(['ollama']);
  });

  it.each(['file:///tmp/key', 'not-a-url', 'https://user:password@example.com/v1'])('rejects unsafe or invalid baseUrl %s', (baseUrl) => {
    expect(validateCreateProviderConnection({ ...newProviderConnectionInput('ollama'), baseUrl })).toBeTruthy();
  });

  it('normalizes provider creation and child model entry cleanly without leaking secrets or URLs', () => {
    expect(normalizeCreateProviderConnection({
      ...newProviderConnectionInput('anthropic'),
      connectionName: '  ',
      modelName: ' ',
      modelId: ' test-model ',
      apiKey: ' placeholder ',
      baseUrl: 'https://irrelevant.example.com',
    })).toEqual({
      provider: 'anthropic',
      connectionName: 'Anthropic',
      baseUrl: '',
      apiKey: 'placeholder',
      modelName: 'test-model',
      modelId: 'test-model',
      apiFormat: 'anthropic-messages',
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
    });
    expect(normalizeCreateProviderConnection({ ...newProviderConnectionInput('ollama'), apiKey: 'must-not-leave-form' }).apiKey).toBe('');

    const conn = {
      id: 'conn-gw',
      name: 'Company Gateway',
      provider: 'custom' as const,
      baseUrl: 'http://127.0.0.1:8317/v1',
      keyHint: 'sk-a…9001',
    };
    const blankChild = newModelEntryInput(conn);
    expect(blankChild.connectionId).toBe('conn-gw');
    expect(blankChild.modelId).toBe('');
    expect(validateModelEntry(conn.provider, blankChild)).toEqual({ field: 'model-id', text: 'Enter a model ID' });

    const editing = editModelEntryInput({
      id: 'model-edit-1',
      connectionId: 'conn-gw',
      name: 'Kimi Proxy',
      provider: 'custom',
      apiFormat: 'anthropic-messages',
      modelId: 'kimi-k2.8',
      baseUrl: 'http://127.0.0.1:8317/v1',
    });
    expect(validateModelEntry('custom', editing)).toBeUndefined();
    expect(normalizeModelEntry('custom', {
      ...editing,
      modelId: 'kimi-k3.1-pro-highspeed',
      contextWindow: 256_000,
      maxOutputTokens: 32_768,
    })).toEqual({
      id: 'model-edit-1',
      connectionId: 'conn-gw',
      name: 'Kimi Proxy',
      modelId: 'kimi-k3.1-pro-highspeed',
      apiFormat: 'anthropic-messages',
      contextWindow: 256_000,
      maxOutputTokens: 32_768,
    });
  });

  it('resolves default token limits and disambiguates duplicate model names with connection names', () => {
    expect(resolveDefaultTokenLimits('custom', 'openai-responses')).toEqual({
      contextWindow: 200_000,
      maxOutputTokens: 32_768,
    });
    expect(validateCreateProviderConnection({ ...newProviderConnectionInput('ollama'), contextWindow: 1024 })?.text)
      .toContain('Context window must be an integer between');
    expect(validateCreateProviderConnection({ ...newProviderConnectionInput('ollama'), maxOutputTokens: 64 })?.text)
      .toContain('Max output tokens must be an integer between');
    expect(validateCreateProviderConnection({ ...newProviderConnectionInput('ollama'), contextWindow: 8_192, maxOutputTokens: 16_384 }))
      .toEqual({ field: 'max-output-tokens', text: 'Max output tokens cannot exceed context window' });
    expect(formatTokenCount(200_000)).toBe('200K');
    expect(formatTokenCount(32_768)).toBe('32K');
    expect(formatTokenCount(1_000_000)).toBe('1M');

    const connections = [
      { id: 'c-work', name: 'Company Gateway', provider: 'openai' as const },
      { id: 'c-personal', name: 'Personal OpenAI', provider: 'openai' as const },
    ];
    const models = [
      { id: 'm1', connectionId: 'c-work', name: 'Fast Model', provider: 'openai' as const, modelId: 'gpt-4.1-mini' },
      { id: 'm2', connectionId: 'c-personal', name: 'Fast Model', provider: 'openai' as const, modelId: 'gpt-4.1-mini' },
      { id: 'm3', connectionId: 'c-work', name: 'Review Model', provider: 'openai' as const, modelId: 'gpt-4.1' },
    ];
    expect(formatModelDisplayLabel(models[0], connections, models)).toBe('Company Gateway / Fast Model');
    expect(formatModelDisplayLabel(models[1], connections, models)).toBe('Personal OpenAI / Fast Model');
    expect(formatModelDisplayLabel(models[2], connections, models)).toBe('Review Model');
  });

  it.each([
    'k3.2-flash', 'moonshotai/kimi-k3.2-flash', 'k3.1-pro', 'k3.1-pro-highspeed',
    'k3', ' Kimi-Code/K3.2-Flash ', 'kimi-for-coding',
  ])('uses the 1M Kimi preset for %s', (modelId) => {
    expect(resolveDefaultTokenLimits('custom', 'openai-responses', modelId)).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 131_072,
    });
  });

  it.each(['k3-256k', 'kimi-k3-256k', 'kimi-for-coding-highspeed'])('keeps %s on the 256K preset', (modelId) => {
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', modelId)).toEqual({
      contextWindow: 262_144,
      maxOutputTokens: 32_768,
    });
  });

  it('does not apply Kimi Code short IDs as family prefixes', () => {
    for (const id of ['k30', 'vendor/k3-other', 'k3.2-flashlight']) {
      expect(resolveDefaultTokenLimits('custom', 'openai-responses', id)).toEqual({
        contextWindow: 200_000,
        maxOutputTokens: 32_768,
      });
    }
  });

  it('auto-matches Kimi model ID presets (including vendor-prefixed IDs) without false prefix hits', () => {
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'kimi-k3.1-pro')).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 131_072,
    });
    expect(resolveDefaultTokenLimits('custom', 'anthropic-messages', 'moonshotai/kimi-k3.1-pro-highspeed')).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 131_072,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'kimi-k2.8')).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 131_072,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'kimi-k2.7-code')).toEqual({
      contextWindow: 262_144,
      maxOutputTokens: 32_768,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'kimi-k2.6')).toEqual({
      contextWindow: 262_144,
      maxOutputTokens: 32_768,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'kimi-k2.5')).toEqual({
      contextWindow: 262_144,
      maxOutputTokens: 32_768,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'kimi-k2-thinking-turbo')).toEqual({
      contextWindow: 262_144,
      maxOutputTokens: 32_768,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'kimi-k2-0905-preview')).toEqual({
      contextWindow: 262_144,
      maxOutputTokens: 16_384,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'kimi-k2-0711-preview')).toEqual({
      contextWindow: 131_072,
      maxOutputTokens: 16_384,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'moonshot-v1-8k-vision-preview')).toEqual({
      contextWindow: 8_192,
      maxOutputTokens: 4_096,
    });
    // Non-matching or partial numeric lookalike falls back cleanly to provider/format default:
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'moonshot-v1-80k')).toEqual({
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    });
  });

  it('auto-matches DeepSeek family presets (V4/Flash, V3.x, R1/Distill, Coder) without false prefix hits', () => {
    expect(resolveDefaultTokenLimits('deepseek', 'openai-completions', 'deepseek-flash')).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 393_216,
    });
    expect(resolveDefaultTokenLimits('deepseek', 'openai-completions', 'deepseek-v4-pro')).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 393_216,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'deepseek/DeepSeek-V4.1-Flash-1017')).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 393_216,
    });
    expect(resolveDefaultTokenLimits('deepseek', 'openai-completions', 'deepseek-reasoner')).toEqual({
      contextWindow: 131_072,
      maxOutputTokens: 65_536,
    });
    expect(resolveDefaultTokenLimits('deepseek', 'openai-completions', 'deepseek-chat')).toEqual({
      contextWindow: 131_072,
      maxOutputTokens: 8_192,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'deepseek-ai/DeepSeek-V3.2-Exp')).toEqual({
      contextWindow: 131_072,
      maxOutputTokens: 65_536,
    });
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'deepseek-v3-0324')).toEqual({
      contextWindow: 131_072,
      maxOutputTokens: 8_192,
    });
    expect(resolveDefaultTokenLimits('ollama', 'openai-completions', 'deepseek-r1-distill-qwen-32b')).toEqual({
      contextWindow: 131_072,
      maxOutputTokens: 32_768,
    });
    expect(resolveDefaultTokenLimits('ollama', 'openai-completions', 'deepseek-r1:8b')).toEqual({
      contextWindow: 131_072,
      maxOutputTokens: 65_536,
    });
    expect(resolveDefaultTokenLimits('ollama', 'openai-completions', 'deepseek-coder-v2:16b')).toEqual({
      contextWindow: 131_072,
      maxOutputTokens: 8_192,
    });
    expect(resolveDefaultTokenLimits('ollama', 'openai-completions', 'deepseek-coder:33b')).toEqual({
      contextWindow: 16_384,
      maxOutputTokens: 4_096,
    });
    // Non-matching lookalike must not falsely match deepseek-v4:
    expect(resolveDefaultTokenLimits('custom', 'openai-completions', 'deepseek-v40')).toEqual({
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    });
    expect(formatTokenCount(393_216)).toBe('384K');
  });

  it('omits blank temperatures and preserves zero and fractional values on create, edit and clear', () => {
    const draft = newProviderConnectionInput('ollama');
    expect(parseModelTemperature('  ')).toBeUndefined();
    expect(normalizeCreateProviderConnection(draft)).not.toHaveProperty('temperature');
    for (const [raw, value] of [['0', 0], [' .25 ', 0.25], ['1', 1], ['2.0', 2]] as const) {
      const input = { ...draft, temperature: parseModelTemperature(raw) };
      expect(validateCreateProviderConnection(input)).toBeUndefined();
      expect(normalizeCreateProviderConnection(input).temperature).toBe(value);
      const edit = editModelEntryInput({
        id: 'm', connectionId: 'c', name: 'Local', provider: 'ollama', modelId: 'local', temperature: value,
      });
      expect(normalizeModelEntry('ollama', edit).temperature).toBe(value);
      expect(normalizeModelEntry('ollama', { ...edit, temperature: undefined })).not.toHaveProperty('temperature');
    }
    for (const raw of ['-1', '2.1', '0x1', 'NaN', 'Infinity', '1abc', '.']) {
      const temperature = parseModelTemperature(raw);
      expect(validateCreateProviderConnection({ ...draft, temperature })?.field).toBe('temperature');
    }
  });

  it('preserves non-off thinkingLevel and strips off when normalizing model inputs', () => {
    const createdHigh = normalizeCreateProviderConnection({
      ...newProviderConnectionInput('anthropic'),
      apiKey: 'sk-ant-test',
      thinkingLevel: 'high',
    });
    expect(createdHigh.thinkingLevel).toBe('high');

    const createdOff = normalizeCreateProviderConnection({
      ...newProviderConnectionInput('anthropic'),
      apiKey: 'sk-ant-test',
      thinkingLevel: 'off',
    });
    expect(createdOff.thinkingLevel).toBeUndefined();

    const edited = editModelEntryInput({
      id: 'm-think',
      connectionId: 'conn-1',
      name: 'Claude Deep',
      provider: 'anthropic',
      apiFormat: 'anthropic-messages',
      modelId: 'claude-sonnet-4-20250514',
      thinkingLevel: 'medium',
    });
    expect(edited.thinkingLevel).toBe('medium');
    expect(normalizeModelEntry('anthropic', edited).thinkingLevel).toBe('medium');
    expect(normalizeModelEntry('anthropic', { ...edited, thinkingLevel: 'off' }).thinkingLevel).toBeUndefined();
  });
});
