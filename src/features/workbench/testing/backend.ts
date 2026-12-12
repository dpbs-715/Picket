// Browser fixtures override individual operations and can observe the entire command stream.
// This flat test double and its adapter are excluded from the shipping workbench.
import { createElement, useMemo, type ComponentProps } from 'react';
import { Workbench as AppWorkbench } from '../Workbench';
import { browserServices } from '../browserServices';
import { executeCommand, type WorkbenchServices } from '../services';
import type { WorkbenchCommand, WorkbenchCommandReply } from '../commands';
export type { WorkbenchCommand, WorkbenchCommandReply } from '../commands';

type Operations = { [K in keyof WorkbenchServices]: Omit<WorkbenchServices[K], 'execute'> };
export type WorkbenchBackend = Operations['repositories'] & Operations['models'] & Operations['workspace']
  & Operations['actions'] & Operations['runner'] & Operations['skills'] & Operations['updates'] & {
    execute(command: WorkbenchCommand): Promise<WorkbenchCommandReply>;
  };

export const disconnectedBackend: WorkbenchBackend = {
  ...browserServices.models, ...browserServices.skills, ...browserServices.updates,
  execute: (command) => executeCommand(browserServices, command),
};

export function Workbench({ backend = disconnectedBackend, ...props }: Omit<ComponentProps<typeof AppWorkbench>, 'backend'> & { backend?: WorkbenchBackend }) {
  const services = useMemo<WorkbenchServices>(() => ({
    repositories: { ...backend, execute: backend.execute as WorkbenchServices['repositories']['execute'] },
    actions: { ...backend, execute: backend.execute as WorkbenchServices['actions']['execute'] },
    models: { ...backend, execute: backend.execute as WorkbenchServices['models']['execute'] },
    workspace: backend, updates: backend, skills: backend, runner: backend,
  }), [backend]);
  return createElement(AppWorkbench, { ...props, backend: services });
}
