import { describe, it, expect } from 'vitest';
import {
  pickSamplingParams,
  extendedBodyParams,
  supportedParametersFor,
  supportedParametersForPlatforms,
  normalizeReasoningEffort,
  EXTENDED_SAMPLING_KEYS,
  REASONING_EFFORTS,
} from '../../lib/sampling-params.js';

describe('pickSamplingParams', () => {
  it('forwards set values and skips undefined/null (#200 explicit-null tolerance)', () => {
    expect(pickSamplingParams({
      seed: 42,
      top_k: 50,
      presence_penalty: 0.5,
      frequency_penalty: null,
      logit_bias: undefined,
      logprobs: true,
      top_logprobs: 5,
    })).toEqual({ seed: 42, top_k: 50, presence_penalty: 0.5, logprobs: true, top_logprobs: 5 });
  });

  it('drops response_format {type:"text"} (the default; some providers 400 on it)', () => {
    expect(pickSamplingParams({ response_format: { type: 'text' } })).toEqual({});
    expect(pickSamplingParams({ response_format: { type: 'json_object' } }))
      .toEqual({ response_format: { type: 'json_object' } });
  });

  it('keeps a full json_schema response_format intact', () => {
    const rf = { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: { type: 'object' } } };
    expect(pickSamplingParams({ response_format: rf })).toEqual({ response_format: rf });
  });

  it('returns {} for an empty body', () => {
    expect(pickSamplingParams({})).toEqual({});
  });
});

describe('extendedBodyParams (per-platform policy)', () => {
  const allSet = {
    top_k: 40, min_p: 0.05, seed: 7, presence_penalty: 1, frequency_penalty: -1,
    repetition_penalty: 1.1, logit_bias: { '50256': -100 }, logprobs: true, top_logprobs: 3,
    response_format: { type: 'json_object' as const },
    reasoning_effort: 'medium' as const,
  };

  it('forwards everything for platforms without a policy', () => {
    const body = extendedBodyParams('siliconflowcn', allSet);
    expect(Object.keys(body).sort()).toEqual([...EXTENDED_SAMPLING_KEYS].sort());
  });

  it('returns {} for undefined options and for options with nothing set', () => {
    expect(extendedBodyParams('zhipu', undefined)).toEqual({});
    expect(extendedBodyParams('zhipu', {})).toEqual({});
  });
  it('returns {} for undefined options and for options with nothing set', () => {
    expect(extendedBodyParams('qiniu', undefined)).toEqual({});
    expect(extendedBodyParams('qiniu', {})).toEqual({});
  });
});

describe('supportedParametersFor / supportedParametersForPlatforms', () => {
  it('advertises the base set when the platform has no droplist', () => {
    const sf = supportedParametersFor('siliconflow');
    expect(sf).toContain('seed');
    expect(sf).toContain('response_format');
  });

  it('appends tool params only for tool-capable models', () => {
    expect(supportedParametersFor('qiniu', { tools: true })).toContain('tools');
    expect(supportedParametersFor('qiniu', { tools: false })).not.toContain('tools');
  });

  it('intersects to the common set across platforms (all policy-free now, so the base set)', () => {
    const both = supportedParametersForPlatforms(['qiniu', 'volcengine']);
    expect(both).toEqual(supportedParametersFor('qiniu'));
    // single platform = its own list
    expect(supportedParametersForPlatforms(['qiniu'])).toEqual(supportedParametersFor('qiniu'));
  });
});

describe('reasoning_effort (request-side reasoning control)', () => {
  it('pickSamplingParams forwards the flat field and drops explicit null', () => {
    expect(pickSamplingParams({ reasoning_effort: 'low' })).toEqual({ reasoning_effort: 'low' });
    expect(pickSamplingParams({ reasoning_effort: null })).toEqual({});
  });

  it('tolerates the object form: reasoning:{effort} resolves to reasoning_effort', () => {
    expect(pickSamplingParams({ reasoning: { effort: 'high' } })).toEqual({ reasoning_effort: 'high' });
  });

  it('flat reasoning_effort wins over the object form on conflict', () => {
    expect(pickSamplingParams({ reasoning_effort: 'low', reasoning: { effort: 'high' } }))
      .toEqual({ reasoning_effort: 'low' });
  });

  it('object form without a usable effort is ignored (never forwarded as-is)', () => {
    expect(pickSamplingParams({ reasoning: null })).toEqual({});
    expect(pickSamplingParams({ reasoning: {} })).toEqual({});
    expect(pickSamplingParams({ reasoning: { effort: null } })).toEqual({});
  });

  it('forwarded verbatim on openai-compat platforms without a droplist entry', () => {
    expect(extendedBodyParams('qiniu', { reasoning_effort: 'medium' }).reasoning_effort).toBe('medium');
    expect(extendedBodyParams('siliconflowcn', { reasoning_effort: 'none' }).reasoning_effort).toBe('none');
  });

  it('a request without the knob sends nothing new (default behavior unchanged)', () => {
    expect(extendedBodyParams('qiniu', { seed: 1 })).toEqual({ seed: 1 });
    expect(pickSamplingParams({ seed: 1 })).toEqual({ seed: 1 });
  });

});

describe('reasoning.max_tokens -> thinking_budget (#2028)', () => {
  it('resolves the OpenRouter-style budget into thinking_budget', () => {
    expect(pickSamplingParams({ reasoning: { max_tokens: 4096 } })).toEqual({ thinking_budget: 4096 });
    expect(pickSamplingParams({ reasoning_effort: 'high', reasoning: { max_tokens: 2048 } }))
      .toEqual({ reasoning_effort: 'high', thinking_budget: 2048 });
    expect(pickSamplingParams({ reasoning: { effort: 'low', max_tokens: 0 } }))
      .toEqual({ reasoning_effort: 'low', thinking_budget: 0 });
  });

  it('drops anything but a non-negative integer instead of failing the request', () => {
    for (const bad of [-1, 1.5, '4096', null, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(pickSamplingParams({ reasoning: { max_tokens: bad } })).toEqual({});
    }
  });

  it('is never put on an OpenAI-compatible wire', () => {
    for (const platform of ['qiniu', 'siliconflowcn', 'siliconflow', 'custom']) {
      const wire = extendedBodyParams(platform, { reasoning_effort: 'medium', thinking_budget: 4096 });
      expect(wire).not.toHaveProperty('thinking_budget');
      expect(wire).not.toHaveProperty('reasoning');
    }
  });

  it('is not advertised as a new top-level parameter', () => {
    expect(supportedParametersFor('zhipu')).not.toContain('thinking_budget');
  });
});

describe('reasoning_effort normalization (#619 — off-scale values must not 400)', () => {
  it('passes supported values through untouched, case/whitespace tolerant', () => {
    for (const effort of REASONING_EFFORTS) {
      expect(normalizeReasoningEffort(effort)).toBe(effort);
    }
    expect(normalizeReasoningEffort('  High ')).toBe('high');
  });

  it("clamps 'max' and its spellings to the top of the scale", () => {
    for (const alias of ['max', 'maximum', 'MAX', 'highest', 'ultra', 'xhigh', 'x-high']) {
      expect(normalizeReasoningEffort(alias)).toBe('high');
    }
  });

  it('clamps the other off-scale spellings to their nearest supported value', () => {
    expect(normalizeReasoningEffort('mid')).toBe('medium');
    expect(normalizeReasoningEffort('balanced')).toBe('medium');
    expect(normalizeReasoningEffort('min')).toBe('minimal');
    expect(normalizeReasoningEffort('lowest')).toBe('minimal');
    expect(normalizeReasoningEffort('off')).toBe('none');
    expect(normalizeReasoningEffort('disabled')).toBe('none');
  });

  it("drops model-managed modes and anything unrecognizable instead of failing", () => {
    for (const value of ['auto', 'adaptive', 'default', 'wat', '', 7, null, undefined, {}]) {
      expect(normalizeReasoningEffort(value)).toBeUndefined();
    }
  });

  it('pickSamplingParams clamps rather than forwarding an off-scale value', () => {
    expect(pickSamplingParams({ reasoning_effort: 'max' })).toEqual({ reasoning_effort: 'high' });
    expect(pickSamplingParams({ reasoning: { effort: 'max' } })).toEqual({ reasoning_effort: 'high' });
    expect(pickSamplingParams({ reasoning_effort: 'adaptive' })).toEqual({});
    expect(pickSamplingParams({ reasoning_effort: 'nonsense', seed: 3 })).toEqual({ seed: 3 });
  });
});
