import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  ChatMessage,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ChatToolCall,
  ChatToolChoice,
  ChatToolDefinition,
  Platform,
} from '@freellmapi/shared/types.js';
import { rescueInlineToolCalls } from '../lib/tool-call-rescue.js';
import {
  BaseProvider,
  providerRequestError,
  type CompletionOptions,
  type KeyValidationResult,
  type ProviderHttpError,
} from './base.js';

/**
 * Muse local helper provider.
 *
 * The user's real provider keys live in the Muse Secure Vault and cannot be
 * exported. Each connected platform already has a helper script under
 * ~/workspace/custom-connectors/custom.<slug>/bin/<slug>.py that attaches the
 * credential through a surrogate exchange internally. This provider is a
 * keyless shell around those helpers: gateway model ids look like
 * `<slug>:<upstream-model-id>` and a chat call spawns
 * `<helper> chat <upstream-model-id> <prompt> [--system <text>] --max-tokens N`,
 * then parses the helper's JSON stdout (OpenAI chat completion shape).
 *
 * No key material ever passes through this process, its argv, or the DB.
 */

interface HelperSpec {
  /** Helper script path, relative to the connectors root. */
  script: string;
  /** Whether the helper accepts --system. Others get system folded into the prompt. */
  supportsSystem: boolean;
}

const CONNECTORS_ROOT = process.env.MUSE_CONNECTORS_ROOT
  ?? path.join(os.homedir(), 'workspace', 'custom-connectors');

const HELPERS: Record<string, HelperSpec> = {
  'qiniu': { script: 'custom.qiniu/bin/qiniu.py', supportsSystem: true },
  'xfyun-maas': { script: 'custom.xfyun-maas/bin/xfyun-maas.py', supportsSystem: true },
  'tencent-tokenhub': { script: 'custom.tencent-tokenhub/bin/tencent-tokenhub.py', supportsSystem: true },
  'scnet': { script: 'custom.scnet/bin/scnet.py', supportsSystem: true },
  'volcengine-ark': { script: 'custom.volcengine-ark/bin/volcengine-ark.py', supportsSystem: true },
  'zhipu': { script: 'custom.zhipu/bin/zhipu.py', supportsSystem: true },
  'google-gemini': { script: 'custom.google-gemini/bin/google-gemini.py', supportsSystem: false },
  'modelscope': { script: 'custom.modelscope/bin/modelscope.py', supportsSystem: true },
  'nvidia': { script: 'custom.nvidia/bin/nvidia.py', supportsSystem: true },
  'openrouter': { script: 'custom.openrouter/bin/openrouter.py', supportsSystem: true },
  'kilo': { script: 'custom.kilo/bin/kilo.py', supportsSystem: false },
  'xkiro': { script: 'custom.xkiro/bin/xkiro.py', supportsSystem: true },
  'cloudflare': { script: 'custom.cloudflare/bin/cloudflare.py', supportsSystem: false },
  'amd-radeon': { script: 'custom.amd-radeon/bin/amd-radeon.py', supportsSystem: true },
  'siliconflow': { script: 'custom.siliconflow/bin/siliconflow.py', supportsSystem: true },
  'mistral': { script: 'custom.mistral/bin/mistral.py', supportsSystem: true },
  'voidai': { script: 'custom.voidai/bin/voidai.py', supportsSystem: true },
  'electronhub': { script: 'custom.electronhub/bin/electronhub.py', supportsSystem: true },
  'requesty': { script: 'custom.requesty/bin/requesty.py', supportsSystem: true },
  'antdigital-maas': { script: 'custom.antdigital-maas/bin/antdigital-maas.py', supportsSystem: true },
};

const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TOKENS = 4096;
const MIN_MAX_TOKENS = 1024;
const MAX_MAX_TOKENS = 32_768;

function helperError(message: string, status: number): ProviderHttpError {
  return Object.assign(new Error(message), { status, providerRejection: 'upstream' as const });
}

function textOf(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (typeof part === 'string') return part;
        const p = part as { type?: string; text?: string };
        return p.type === 'text' && typeof p.text === 'string' ? p.text : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

/** Helpers take one system string plus one user prompt. Multi-turn history is
 *  flattened into a labelled transcript so context survives the narrow CLI.
 *  Assistant tool_calls and tool results are rendered as text so the model
 *  can see what it called and what came back on the next turn. */
function flattenMessages(
  messages: ChatMessage[],
  supportsSystem: boolean,
  extraSystem?: string,
): { system?: string; prompt: string } {
  const systemParts: string[] = [];
  const turns: { role: string; text: string }[] = [];
  for (const m of messages) {
    let text = textOf(m.content).trim();
    if (m.role === 'assistant' && m.tool_calls?.length) {
      const calls = m.tool_calls
        .map(c => `<tool_call>{"name": ${JSON.stringify(c.function.name)}, "arguments": ${c.function.arguments || '{}'}}</tool_call>`)
        .join('\n');
      text = text ? `${text}\n${calls}` : calls;
    }
    if (m.role === 'tool') {
      const who = m.name ? `Tool result (${m.name})` : 'Tool result';
      turns.push({ role: 'tool', text: `${who}: ${text}` });
      continue;
    }
    if (!text) continue;
    if (m.role === 'system') systemParts.push(text);
    else turns.push({ role: m.role, text });
  }
  if (extraSystem) systemParts.push(extraSystem);
  const system = systemParts.join('\n\n') || undefined;
  let prompt: string;
  if (turns.length === 1 && turns[0].role === 'user') {
    prompt = turns[0].text;
  } else {
    const label: Record<string, string> = { user: 'User', assistant: 'Assistant', tool: '' };
    prompt = turns.map(t => (label[t.role] ? `${label[t.role]}: ${t.text}` : t.text)).join('\n\n')
      + '\n\nAssistant:';
  }
  if (system && !supportsSystem) {
    return { prompt: `${system}\n\n${prompt}` };
  }
  return { system, prompt };
}

/**
 * Tool calling is emulated: helpers have no native tools parameter, so the
 * tool definitions are injected into the system prompt and the model is told
 * to emit calls as strict JSON, which we parse back into OpenAI tool_calls.
 */
function toolsSystemPrompt(tools: ChatToolDefinition[], toolChoice?: ChatToolChoice): string {
  const defs = tools.map(t => JSON.stringify({
    name: t.function.name,
    description: t.function.description ?? '',
    parameters: t.function.parameters ?? { type: 'object', properties: {} },
  })).join('\n');
  let choiceRule = 'Decide yourself whether a tool is needed. If you can answer directly, just answer in plain text.';
  if (toolChoice === 'required') {
    choiceRule = 'You MUST call at least one tool in this reply.';
  } else if (toolChoice && typeof toolChoice === 'object') {
    choiceRule = `You MUST call the tool "${toolChoice.function.name}" in this reply.`;
  }
  return [
    'You have access to the following tools (functions). Each line is one tool definition as JSON:',
    defs,
    '',
    'Tool calling protocol:',
    `- ${choiceRule}`,
    '- To call tools, reply with ONLY this JSON and nothing else (no markdown fences, no explanation):',
    '  {"tool_calls":[{"name":"<tool name>","arguments":{<arguments matching the tool parameters schema>}}]}',
    '- You may include multiple entries in "tool_calls" to call several tools at once.',
    '- Only call tools listed above, and only with arguments that match their parameters schema.',
    '- Never invent tool results. After a tool runs, its output appears in the conversation as "Tool result (<name>): ...". Use it to continue, then either call more tools the same way or give the final answer in plain text.',
    '- If no tool is needed, reply with the plain-text answer only. Do not output the JSON format in that case.',
  ].join('\n');
}

function toToolCalls(raw: unknown, validNames: Set<string>): ChatToolCall[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const calls: ChatToolCall[] = [];
  for (const entry of raw) {
    const e = entry as { name?: unknown; arguments?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = typeof e?.name === 'string' ? e.name
      : typeof e?.function?.name === 'string' ? e.function.name : null;
    if (!name || !validNames.has(name)) return null;
    let args = e.arguments ?? e.function?.arguments ?? {};
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { /* keep raw string */ }
    }
    calls.push({
      id: `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
      type: 'function',
      function: {
        name,
        arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
      },
    });
  }
  return calls;
}

/** Parse emulated tool calls out of model text. Returns null for plain text. */
function parseEmulatedToolCalls(content: string, tools: ChatToolDefinition[]): ChatToolCall[] | null {
  const validNames = new Set(tools.map(t => t.function.name));
  const text = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  // Primary format: {"tool_calls":[...]} (possibly with prose around it).
  const candidates = [text];
  const start = text.indexOf('{"tool_calls"');
  if (start > 0) candidates.push(text.slice(start));
  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand) as { tool_calls?: unknown };
      const calls = toToolCalls(parsed.tool_calls, validNames);
      if (calls) return calls;
    } catch { /* try next */ }
  }
  // Fallback: known inline dialects (<tool_call>{...}</tool_call>, bare
  // {"name":...,"arguments":...}, function tags, ...) via the shared rescue.
  const rescue = rescueInlineToolCalls(content, validNames);
  if (rescue.calls?.length) {
    return toToolCalls(rescue.calls, validNames);
  }
  return null;
}

function parseHelperJson(stdout: string): Record<string, any> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch { /* fall through to line scan */ }
  const lines = trimmed.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try {
      return JSON.parse(line);
    } catch { /* keep scanning */ }
  }
  return null;
}

interface HelperResult {
  content: string;
  reasoning?: string;
  finishReason: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  upstreamModel?: string;
}

export class MuseHelperProvider extends BaseProvider {
  readonly platform: Platform = 'muse';
  readonly name = 'Muse Helpers';
  override keyless = true;
  override get supportsKeyValidation(): boolean {
    return false;
  }

  async validateKey(_apiKey: string): Promise<KeyValidationResult> {
    return true;
  }

  private resolveModel(modelId: string): { slug: string; upstream: string; spec: HelperSpec } {
    const idx = modelId.indexOf(':');
    if (idx <= 0) {
      throw providerRequestError(`muse model id must look like <provider>:<model>, got "${modelId}"`, 'model');
    }
    const slug = modelId.slice(0, idx);
    const upstream = modelId.slice(idx + 1);
    const spec = HELPERS[slug];
    if (!spec || !upstream) {
      throw providerRequestError(`unknown muse helper provider "${slug}"`, 'model');
    }
    return { slug, upstream, spec };
  }

  private runHelper(
    slug: string,
    spec: HelperSpec,
    upstream: string,
    system: string | undefined,
    prompt: string,
    maxTokens: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<HelperResult> {
    const script = path.join(CONNECTORS_ROOT, spec.script);
    const args = [script, 'chat', upstream, prompt, '--max-tokens', String(maxTokens)];
    if (system && spec.supportsSystem) args.push('--system', system);
    return new Promise((resolve, reject) => {
      const child = spawn('python3', args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const killTimer = setTimeout(() => {
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 5000).unref();
      }, timeoutMs);
      const onAbort = () => child.kill('SIGTERM');
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      child.on('error', err => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        signal?.removeEventListener('abort', onAbort);
        reject(helperError(`muse helper ${slug} failed to start: ${err.message}`, 502));
      });
      child.on('close', code => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        signal?.removeEventListener('abort', onAbort);
        const parsed = parseHelperJson(stdout);
        if (!parsed) {
          const detail = (stderr || stdout).trim().slice(0, 300);
          reject(helperError(
            `muse helper ${slug} returned no JSON (exit ${code})${detail ? `: ${detail}` : ''}`,
            code === null ? 504 : 502,
          ));
          return;
        }
        if (parsed.error) {
          const raw = String(parsed.error);
          const httpMatch = /HTTP\s+(\d{3})/.exec(raw);
          let status = httpMatch ? Number(httpMatch[1]) : 502;
          // Credentials are vault-managed; a helper 401/403 is usually a WAF
          // or transient tier rejection, not a dead key. Mapping it through
          // would bench the model for 24h in the router, so report 502.
          if (status === 401 || status === 403) status = 502;
          const body = typeof parsed.body === 'string' ? parsed.body.slice(0, 300) : '';
          reject(helperError(`muse helper ${slug} upstream error: ${raw}${body ? ` ${body}` : ''}`, status));
          return;
        }
        const choice = parsed.choices?.[0] ?? {};
        const message = choice.message ?? {};
        const content = typeof message.content === 'string' ? message.content : '';
        const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : undefined;
        resolve({
          content,
          reasoning,
          finishReason: choice.finish_reason ?? 'stop',
          usage: parsed.usage,
          upstreamModel: typeof parsed.model === 'string' ? parsed.model : undefined,
        });
      });
    });
  }

  async chatCompletion(
    _apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    const tools = options?.tools?.length && options.tool_choice !== 'none'
      ? options.tools
      : undefined;
    const { slug, upstream, spec } = this.resolveModel(modelId);
    const { system, prompt } = flattenMessages(
      messages,
      spec.supportsSystem,
      tools ? toolsSystemPrompt(tools, options?.tool_choice) : undefined,
    );
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let maxTokens = Math.min(
      Math.max(options?.max_tokens ?? DEFAULT_MAX_TOKENS, MIN_MAX_TOKENS),
      MAX_MAX_TOKENS,
    );
    let result = await this.runHelper(slug, spec, upstream, system, prompt, maxTokens, timeoutMs, options?.signal);
    // Reasoning models can burn the whole budget thinking and return empty
    // content with finish_reason=length. One retry with a bigger budget.
    if (!result.content.trim() && maxTokens < MAX_MAX_TOKENS) {
      maxTokens = Math.min(maxTokens * 4, MAX_MAX_TOKENS);
      result = await this.runHelper(slug, spec, upstream, system, prompt, maxTokens, timeoutMs, options?.signal);
    }
    if (!result.content.trim()) {
      throw helperError(`muse helper ${slug} returned empty content`, 502);
    }
    const usage = result.usage ?? {};
    const toolCalls = tools ? parseEmulatedToolCalls(result.content, tools) : null;
    return {
      id: this.makeId(),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: modelId,
      choices: [{
        index: 0,
        message: toolCalls
          ? { role: 'assistant', content: null, tool_calls: toolCalls }
          : {
            role: 'assistant',
            content: result.content,
            ...(result.reasoning ? { reasoning_content: result.reasoning } : {}),
          },
        finish_reason: toolCalls
          ? 'tool_calls'
          : result.finishReason === 'length' ? 'length' : 'stop',
      } as ChatCompletionResponse['choices'][number]],
      usage: {
        prompt_tokens: usage.prompt_tokens ?? 0,
        completion_tokens: usage.completion_tokens ?? 0,
        total_tokens: usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
      },
    };
  }

  async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    // Helpers are request/response CLIs; run once and emit as a short stream.
    const res = await this.chatCompletion(apiKey, messages, modelId, options);
    const choice = res.choices[0];
    yield {
      id: res.id,
      object: 'chat.completion.chunk',
      created: res.created,
      model: res.model,
      choices: [{
        index: 0,
        delta: choice.message.tool_calls?.length
          ? { role: 'assistant', tool_calls: choice.message.tool_calls }
          : { role: 'assistant', content: choice.message.content as string },
        finish_reason: null,
      }],
    };
    yield {
      id: res.id,
      object: 'chat.completion.chunk',
      created: res.created,
      model: res.model,
      choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }],
      usage: res.usage,
    };
  }
}
