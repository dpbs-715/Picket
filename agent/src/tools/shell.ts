import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ToolBridge } from './bridge';
import { outputSelection } from './command-output';

export function createRunProjectShellTool(bridge: ToolBridge): AgentTool<any, Record<string, never>> {
  return {
    name: 'run_project_shell',
    label: 'Run Isolated Shell',
    description: 'Run an offline Bash text pipeline on explicitly named read-only project file copies or stdin. Only system text commands and private temporary files are available; no network, Git CLI, project toolchain, or direct workspace writes. Results identify kept copies in localKeepInputs without widening write or commit scope. If stdoutTruncated or stderrTruncated is true, use read_command_output with outputId to inspect saved text.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['script'],
      properties: {
        output: outputSelection,
        script: { type: 'string', minLength: 1, maxLength: 8192, description: 'Small Bash pipeline; data tools such as grep, sort, and wc are available. Print the result to stdout. Only $TMPDIR is writable.' },
        inputFiles: { type: 'array', maxItems: 16, uniqueItems: true, items: { type: 'string' }, description: 'Exact repository-relative text files to copy at the same paths in the shell working directory. All other project files are inaccessible.' },
        stdinText: { type: 'string', maxLength: 32768, description: 'Optional plain text to feed the script, such as a prior check’s output.' },
      },
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      if (typeof params?.script !== 'string' || !params.script.trim()) {
        return {
          content: [{ type: 'text', text: 'Isolated Shell requires a non-empty `script`.' }],
          details: {},
          isError: true,
        };
      }
      const response = await bridge.invokeHostTool('run_project_shell', params, signal);
      return { content: [{ type: 'text', text: response.content }], details: {}, isError: response.isError || !response.ok };
    },
  };
}
