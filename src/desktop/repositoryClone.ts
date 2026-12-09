import { Channel } from '@tauri-apps/api/core';
import type { CloneProgress, CloneRepositoryRequest, PickRepositoryRequest } from '../../shared/generated';
import { decodeCloneDestination, decodeCloneProgress, decodeCloneReply } from '../../shared/repository-clone-protocol';
import { invokeDesktop } from './errors';

export const desktopRepositoryClone = {
  async pickDestination(request: PickRepositoryRequest) {
    return decodeCloneDestination(await invokeDesktop('pick_clone_destination', { request }), request.requestId).destination;
  },
  async start(request: CloneRepositoryRequest, receive: (progress: CloneProgress) => void) {
    const onProgress = new Channel<unknown>();
    onProgress.onmessage = (value) => {
      const progress = decodeCloneProgress(value);
      if (progress) receive(progress);
    };
    return decodeCloneReply(await invokeDesktop('clone_remote_repository', { request, onProgress }), request.requestId).outcome;
  },
  async cancel(request: PickRepositoryRequest) {
    return await invokeDesktop('cancel_repository_clone', { request }) === true;
  },
  async reopen(request: PickRepositoryRequest) {
    return decodeCloneReply(await invokeDesktop('reopen_cloned_repository', { request }), request.requestId).outcome;
  },
};
