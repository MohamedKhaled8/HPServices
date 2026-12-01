import type { UploadPhase } from './types.ts';

const TRANSITIONS: Record<UploadPhase, UploadPhase[]> = {
  idle: ['checking_folder', 'paused_offline'],
  checking_folder: ['uploading', 'paused_offline', 'error', 'idle'],
  uploading: ['saving_db', 'paused_offline', 'error', 'idle'],
  saving_db: ['success', 'paused_offline', 'error', 'idle'],
  paused_offline: ['checking_folder', 'idle'],
  error: ['checking_folder', 'idle'],
  success: ['idle', 'checking_folder'],
};

export function canTransition(from: UploadPhase, to: UploadPhase): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: UploadPhase, to: UploadPhase): UploadPhase {
  if (!canTransition(from, to)) {
    throw new Error(`Invalid upload transition: ${from} -> ${to}`);
  }
  return to;
}
