import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import { normalizeAppLocale } from '../../../shared/language-protocol';
import { MODEL_GLOBAL_DEFAULTS } from '../../../shared/model-defaults';
import type { ModelThinkingLevel } from '../../../shared/model-protocol';
import type {
  DiscoverRunCommandsCommand,
  GenerateCustomActionCommand,
  PiTaskRequest,
  PiToolResultCommand,
  ProbeEvent,
  ReviewIgnoredOutputCommand,
  RunCustomActionCommand,
  TestConnectionRequest,
} from '../../../shared/pi-protocol';
import { LocalizedSidecarError, getSidecarMessages } from '../i18n';
import { createProbe } from '../probe';
import { classifyProviderError, createIsolatedModelRuntime } from '../providers';
import { SkillRegistry } from '../skills';
import { ToolBridge } from '../tools';
import {
  buildCPushModePrompts,
  buildCustomActionPrompts,
  buildGenerateCustomActionPrompts,
  buildResolveConflictModePrompts,
  parseCustomActionDraft,
  parseCustomActionResult,
} from './custom-actions';
import {
  buildDiscoverRunCommandsPrompts,
  parseDiscoveredRunCommands,
} from './discover-run';
import { buildOutputReviewPrompts } from './output-review';
import {
  resolveAgentExecutionProfile,
  type AgentExecutionProfileId,
} from './profiles';
import {
  createToolLoopGuard,
  type ToolLoopGuardPolicy,
} from './tool-guard';

const TEST_CONNECTION_HTTP_TIMEOUT_MS = 45_000;
const OUTPUT_REVIEW_HTTP_TIMEOUT_MS = 18_000;
const OUTPUT_REVIEW_MAX_TOKENS = 512;
const TASK_HTTP_CEILING_TIMEOUT_MS = 600_000;
const ACTIVITY_HEARTBEAT_INTERVAL_MS = 1_000;
const REASONING_PARAM_ERROR_PATTERN = /\b(reasoning(?:_effort)?|thinking(?:_budget|budget)?|budget_tokens|output_config|thinking_level)\b/i;
const INVALID_PARAM_ERROR_PATTERN = /(unsupported|not\s+support|does\s+not\s+support|unknown|unrecognized|invalid|not\s+allowed|not\s+permitted|unexpected|extra_forbidden|bad\s+request|\b400\b)/i;

export function isUnsupportedThinkingParameterError(message: string): boolean {
  return REASONING_PARAM_ERROR_PATTERN.test(message) && INVALID_PARAM_ERROR_PATTERN.test(message);
}

type AgentTaskCommand =
  | TestConnectionRequest
  | ReviewIgnoredOutputCommand
  | RunCustomActionCommand
  | GenerateCustomActionCommand
  | DiscoverRunCommandsCommand;

export interface TaskRunnerHandle {
  cancel: () => void;
  deliverToolResult?: (result: PiToolResultCommand) => void;
  run: () => Promise<void>;
}

async function prepareAgentTaskConfig(
  command: AgentTaskCommand,
  bridge: ToolBridge,
  registry: SkillRegistry,
): Promise<{
  prompts: { systemPrompt: string; userPrompt: string };
  tools: AgentTool<any>[];
  guardPolicy: ToolLoopGuardPolicy;
}> {
  let profileId: AgentExecutionProfileId;
  let prompts: { systemPrompt: string; userPrompt: string };

  if (command.type === 'reviewIgnoredOutput') {
    profileId = 'reviewIgnoredOutput';
    prompts = buildOutputReviewPrompts(command);
  } else if (command.type === 'testConnection') {
    profileId = 'testConnection';
    prompts = { systemPrompt: 'Reply with OK only.', userPrompt: 'Connection check.' };
  } else if (command.type === 'runCustomAction') {
    const mode = command.mode ?? 'customAction';
    profileId = mode;
    prompts = mode === 'cpush'
      ? await buildCPushModePrompts(command, registry)
      : mode === 'resolveConflict'
        ? buildResolveConflictModePrompts(command)
        : buildCustomActionPrompts(command, registry);
  } else if (command.type === 'discoverRunCommands') {
    profileId = 'discoverRunCommands';
    prompts = buildDiscoverRunCommandsPrompts(command);
  } else {
    profileId = 'generateAction';
    prompts = buildGenerateCustomActionPrompts(command, registry);
  }

  const profile = resolveAgentExecutionProfile(profileId);
  return {
    prompts,
    tools: profile.buildTools(bridge, registry),
    guardPolicy: profile.guardPolicy,
  };
}

function runAgentTask(
  command: AgentTaskCommand,
  emit: (event: ProbeEvent) => void,
): TaskRunnerHandle {
  const envelope = { requestId: command.requestId, context: command.context };
  const locale = normalizeAppLocale(command.locale, 'en');
  const msg = getSidecarMessages(locale);
  const bridge = new ToolBridge(envelope, emit);
  let cancelled = false;
  let activeAgent: Agent | undefined;
  let lastActivitySentAt = 0;

  const emitActivity = (force = false) => {
    const now = Date.now();
    if (force || now - lastActivitySentAt >= ACTIVITY_HEARTBEAT_INTERVAL_MS) {
      lastActivitySentAt = now;
      emit({ ...envelope, type: 'activity' });
    }
  };

  return {
    cancel: () => {
      cancelled = true;
      bridge.abortAll('Task cancelled');
      activeAgent?.abort();
    },
    deliverToolResult: (result) => {
      bridge.deliverToolResult(result);
    },
    async run() {
      emit({ ...envelope, type: 'started' });
      let unsubscribe: (() => void) | undefined;
      try {
        if (cancelled) {
          emit({ ...envelope, type: 'cancelled' });
          return;
        }
        const isTest = command.type === 'testConnection';
        const isOutputReview = command.type === 'reviewIgnoredOutput';
        const initialThinkingLevel: ModelThinkingLevel = !isTest && !isOutputReview
          && command.model.thinkingLevel && command.model.thinkingLevel !== 'off'
          ? command.model.thinkingLevel
          : 'off';

        const overrideCatalog = command.type === 'runCustomAction'
          || command.type === 'generateCustomAction'
          ? command.skillOverrides
          : undefined;
        const registry = new SkillRegistry(overrideCatalog, async (skill, path) => {
          const response = await bridge.invokeHostTool('read_skill_override_doc', { skill, path });
          return response.ok && !response.isError ? response.content : null;
        });

        const { prompts, tools, guardPolicy } = await prepareAgentTaskConfig(command, bridge, registry);
        if (cancelled) {
          emit({ ...envelope, type: 'cancelled' });
          return;
        }

        let emittedOutputOrTool = false;
        let currentThinkingLevel: ModelThinkingLevel = initialThinkingLevel;
        let agent!: Agent;

        const setupAgent = (thinkingLevel: ModelThinkingLevel) => {
          unsubscribe?.();
          currentThinkingLevel = thinkingLevel;
          const enableReasoning = thinkingLevel !== 'off';
          const { models, model } = createIsolatedModelRuntime(command.model, locale, { enableReasoning });
          const toolGuard = createToolLoopGuard(guardPolicy);
          agent = new Agent({
            sessionId: command.context.sessionId,
            identity: { attribution: null },
            initialState: {
              model,
              tools,
              thinkingLevel,
              systemPrompt: prompts.systemPrompt,
            },
            beforeToolCall: async (ctx) => {
              if (cancelled || bridge.getSettledOutcome()) {
                return { block: true, reason: 'Run already settled or cancelled by host.' };
              }
              return toolGuard ? toolGuard.beforeToolCall(ctx) : undefined;
            },
            afterToolCall: toolGuard ? (ctx) => toolGuard.afterToolCall(ctx) : undefined,
            finishTurn: async () => (cancelled || bridge.getSettledOutcome() ? { action: 'end' as const } : undefined),
            streamFn: (targetModel, context, options) => models.streamSimple(targetModel, context, {
              ...options,
              maxTokens: isOutputReview ? Math.min(OUTPUT_REVIEW_MAX_TOKENS, targetModel.maxTokens)
                : isTest ? Math.min(MODEL_GLOBAL_DEFAULTS.testConnectionMaxOutputTokens, targetModel.maxTokens)
                  : targetModel.maxTokens,
              ...(!enableReasoning
                && targetModel.api === 'openai-responses'
                && /(?:kimi|k2|k3|\bo1\b|\bo3\b|\bo4\b|gpt-5|reasoner|codex)/i.test(targetModel.id)
                ? { samplingParams: { reasoning: { effort: 'low' } } }
                : {}),
              temperature: isOutputReview ? 0 : isTest ? 0.2 : 0.1,
              maxRetries: isTest || isOutputReview ? 0 : 1,
              timeoutMs: isOutputReview ? OUTPUT_REVIEW_HTTP_TIMEOUT_MS
                : isTest ? TEST_CONNECTION_HTTP_TIMEOUT_MS : TASK_HTTP_CEILING_TIMEOUT_MS,
              cacheRetention: 'none',
              disableContinuation: true,
              onResponse: () => {
                emitActivity(true);
              },
              onProviderStreamEvent: () => {
                emitActivity(false);
              },
            }),
          });
          activeAgent = agent;
          unsubscribe = agent.subscribe((event) => {
            if (event.type === 'message_update') {
              if (event.assistantMessageEvent.type === 'text_delta') {
                emittedOutputOrTool = true;
                lastActivitySentAt = Date.now();
                emit({ ...envelope, type: 'textDelta', delta: event.assistantMessageEvent.delta });
              } else {
                emitActivity(false);
              }
            } else if (
              event.type === 'tool_execution_start'
              || event.type === 'tool_execution_update'
              || event.type === 'tool_execution_end'
            ) {
              emittedOutputOrTool = true;
              emitActivity(true);
            }
          });
        };

        setupAgent(initialThinkingLevel);

        const runPromptTurn = async (promptText: string, allowThinkingFallback = false): Promise<
          | { status: 'cancelled' }
          | { status: 'settled'; settled: NonNullable<ReturnType<ToolBridge['getSettledOutcome']>> }
          | { status: 'ok'; stopReason: string | undefined; rawText: string }
        > => {
          if (cancelled) return { status: 'cancelled' as const };
          try {
            await agent.prompt(promptText);
            await agent.waitForIdle();
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (
              allowThinkingFallback
              && currentThinkingLevel !== 'off'
              && !emittedOutputOrTool
              && !cancelled
              && !bridge.getSettledOutcome()
              && isUnsupportedThinkingParameterError(errorMessage)
            ) {
              setupAgent('off');
              return runPromptTurn(promptText, false);
            }
            throw error;
          }
          if (cancelled) return { status: 'cancelled' as const };
          const settled = bridge.getSettledOutcome();
          if (settled) {
            return { status: 'settled' as const, settled };
          }
          const last = agent.state.messages.findLast((message) => message.role === 'assistant');
          if (!last || last.role !== 'assistant') {
            throw new LocalizedSidecarError(msg.noResponseMessage);
          }
          if (last.stopReason === 'aborted') {
            return { status: 'cancelled' as const };
          }
          if (last.stopReason === 'error') {
            const errorMessage = last.errorMessage ?? msg.providerReturnedError;
            if (
              allowThinkingFallback
              && currentThinkingLevel !== 'off'
              && !emittedOutputOrTool
              && isUnsupportedThinkingParameterError(errorMessage)
            ) {
              setupAgent('off');
              return runPromptTurn(promptText, false);
            }
            throw new Error(errorMessage);
          }
          const rawText = last.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
          const hasThinkingOnly = !rawText.trim() && last.content.some((block) => block.type === 'thinking');
          if (hasThinkingOnly && last.stopReason === 'length') {
            throw new LocalizedSidecarError(msg.thinkingTokensExhausted);
          }
          return { status: 'ok' as const, stopReason: last.stopReason, rawText };
        };

        const wrapLengthTruncation = <T>(stopReason: string | undefined, parseFn: () => T): T => {
          try {
            return parseFn();
          } catch (err) {
            if (stopReason === 'length') {
              throw new LocalizedSidecarError(msg.lengthTruncatedJson);
            }
            throw err;
          }
        };

        const firstTurn = await runPromptTurn(prompts.userPrompt, true);
        if (firstTurn.status === 'cancelled') {
          emit({ ...envelope, type: 'cancelled' });
          return;
        }
        if (firstTurn.status === 'settled') {
          emit({
            ...envelope,
            type: 'customActionCompleted',
            summary: firstTurn.settled.summary || msg.defaultCustomActionSummary,
            links: firstTurn.settled.links,
          });
          return;
        }

        if (command.type === 'reviewIgnoredOutput') {
          emit({ ...envelope, type: 'completed', text: firstTurn.stopReason === 'stop' ? firstTurn.rawText : '' });
        } else if (command.type === 'testConnection') {
          emit({ ...envelope, type: 'completed', text: firstTurn.rawText.trim() || 'OK' });
        } else if (command.type === 'runCustomAction') {
          const result = parseCustomActionResult(firstTurn.rawText, locale);
          emit({ ...envelope, type: 'customActionCompleted', summary: result.summary, links: result.links });
        } else if (command.type === 'discoverRunCommands') {
          const discovered = wrapLengthTruncation(firstTurn.stopReason, () =>
            parseDiscoveredRunCommands(firstTurn.rawText),
          );
          emit({
            ...envelope,
            type: 'runCommandsDiscovered',
            summary: discovered.summary,
            commands: discovered.commands,
          });
        } else {
          const draft = wrapLengthTruncation(firstTurn.stopReason, () =>
            parseCustomActionDraft(firstTurn.rawText, locale),
          );
          emit({ ...envelope, type: 'customActionDrafted', draft });
        }
      } catch (error) {
        if (cancelled) {
          emit({ ...envelope, type: 'cancelled' });
          return;
        }
        const classified = classifyProviderError(error, command.model, locale);
        emit({ ...envelope, type: 'failed', message: classified.message, errorCode: classified.errorCode });
      } finally {
        unsubscribe?.();
      }
    },
  };
}

export function createTaskRunner(command: PiTaskRequest, emit: (event: ProbeEvent) => void): TaskRunnerHandle {
  if (command.type === 'probe') {
    return createProbe(command, emit);
  }
  return runAgentTask(command, emit);
}
