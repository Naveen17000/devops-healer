import type { KnownBlock } from '@slack/types';

/**
 * Presentational pieces for the native Slack Assistant (AI apps) experience —
 * the side-panel conversation Slack renders for assistant-enabled apps, the same
 * surface Claude and other first-class AI apps use.
 *
 * The Assistant instance itself is constructed in app.ts (so it can reuse the
 * agent pipeline); this module owns the copy and starter prompts so they stay in
 * one obvious place.
 */

/** Loading text shown under the app's name while the agent works. */
export const THINKING_STATUS = 'is checking your infrastructure…';

/** Clickable starter prompts shown when a user opens a fresh assistant thread. */
export const SUGGESTED_PROMPTS: { title: string; message: string }[] = [
  {
    title: 'Fleet health',
    message: 'Give me a health summary of all the servers in this workspace.',
  },
  {
    title: 'Diagnose the busiest host',
    message: 'Which server has the highest load right now, and why might that be?',
  },
  {
    title: 'List registered servers',
    message: 'List the servers registered in this workspace with their status.',
  },
  {
    title: 'Check a service',
    message: 'Is nginx running on my servers? Check its status.',
  },
];

/** The greeting posted when an assistant thread starts. Uses a markdown block. */
export function welcomeBlocks(): KnownBlock[] {
  const text = [
    '**DevOps Healer** — your infrastructure copilot.',
    '',
    'I read live metrics and SSH health before I answer, and I **never run a state-changing action without your explicit confirmation**.',
    '',
    'Ask me anything about your servers — or pick a starter below.',
  ].join('\n');
  return [{ type: 'markdown', text }];
}
