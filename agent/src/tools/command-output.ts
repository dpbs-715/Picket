import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ToolBridge } from './bridge';

const selection = {
  stream: { type: 'string', enum: ['stdout', 'stderr', 'both'], description: 'Defaults to both streams.' },
  head: { type: 'integer', minimum: 0, description: 'First N lines; may combine with tail.' },
  tail: { type: 'integer', minimum: 0, description: 'Last N lines.' },
  offset: { type: 'integer', minimum: 1, description: 'Start at this line (1-based), including for search.' },
  limit: { type: 'integer', minimum: 1, description: 'Number of lines to return from offset.' },
  charOffset: { type: 'integer', minimum: 0, description: 'Skip this many characters within the selected range, e.g. for long JSON lines.' },
  search: { type: 'string', description: 'Find literal text and return numbered matching lines.' },
  context: { type: 'integer', minimum: 0, description: 'Lines to include on each side of a match.' },
};

export const outputSelection = {
  type: 'object', additionalProperties: false, properties: selection,
  description: 'Optional result view: head/tail, offset/limit, or search/context. Long output defaults to a head and tail preview. Read more with read_command_output using outputId.',
};

export function createReadCommandOutputTool(bridge: ToolBridge): AgentTool<any, Record<string, never>> {
  return {
    name: 'read_command_output',
    label: 'Read Command Output',
    description: 'Inspect a previous command in this run without executing it again. Returns redacted text per stream. Use head/tail, a line range, or search/context. Pages contain up to 24000 characters per stream. historyIncomplete means some original bytes were not retained, so missing matches are inconclusive.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['outputId'],
      properties: { outputId: { type: 'string', description: 'ID returned by the command, not a path.' }, ...selection },
    },
    executionMode: 'parallel',
    async execute(_callId, params, signal) {
      const response = await bridge.invokeHostTool('read_command_output', params, signal);
      return { content: [{ type: 'text', text: response.content }], details: {}, isError: response.isError || !response.ok };
    },
  };
}
