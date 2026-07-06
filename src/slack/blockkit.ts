import type { KnownBlock } from '@slack/types';

/**
 * Block Kit builders for the agent's responses. Kept as pure functions so they
 * are trivial to unit-test and to preview in Slack's Block Kit Builder.
 */

/** A markdown section block. */
function section(text: string): KnownBlock {
  return { type: 'section', text: { type: 'mrkdwn', text } };
}

// Slack's `markdown` block accepts standard (GitHub-flavored) markdown and lets
// Slack do the translation — so **bold**, headings, tables, fenced code and
// [links](url) from the LLM render correctly instead of leaking raw syntax the
// way a plain `mrkdwn` section would. Hard limit is 12,000 chars per block; we
// chunk on paragraph boundaries a little under that.
const MARKDOWN_LIMIT = 11_500;

/** A markdown block (standard GFM, translated by Slack). */
function markdown(text: string): KnownBlock {
  return { type: 'markdown', text };
}

/** Split long markdown into ≤limit chunks, preferring paragraph then line breaks. */
function chunkMarkdown(text: string, limit = MARKDOWN_LIMIT): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let buf = '';
  const flush = () => {
    if (buf) chunks.push(buf);
    buf = '';
  };
  for (const para of text.split(/\n\n+/)) {
    const piece = buf ? `${buf}\n\n${para}` : para;
    if (piece.length <= limit) {
      buf = piece;
      continue;
    }
    flush();
    if (para.length <= limit) {
      buf = para;
      continue;
    }
    // A single paragraph longer than the limit — hard-wrap it.
    for (let i = 0; i < para.length; i += limit) chunks.push(para.slice(i, i + limit));
  }
  flush();
  return chunks;
}

/**
 * The agent's free-form answer. The LLM emits standard markdown, so we render it
 * through Slack `markdown` blocks (chunked for long replies) rather than a raw
 * mrkdwn section — this is how AI apps like Claude keep formatting intact.
 */
export function answerBlocks(text: string): KnownBlock[] {
  const clean = text.trim() || '_(no response)_';
  return chunkMarkdown(clean).map(markdown);
}

/**
 * A proposed remediation the agent wants the user to confirm. Renders the plan
 * plus Confirm / Dismiss buttons. The `actionPayload` is JSON encoded into the
 * confirm button's value so the action handler knows exactly what to run.
 */
export function remediationProposal(opts: {
  title: string;
  detail: string;
  actionPayload: Record<string, unknown>;
}): KnownBlock[] {
  return [
    section(`:warning: *Proposed remediation: ${opts.title}*\n${opts.detail}`),
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          style: 'primary',
          text: { type: 'plain_text', text: 'Confirm' },
          action_id: 'remediation_confirm',
          value: JSON.stringify(opts.actionPayload),
        },
        {
          type: 'button',
          style: 'danger',
          text: { type: 'plain_text', text: 'Dismiss' },
          action_id: 'remediation_dismiss',
          value: 'dismiss',
        },
      ],
    },
  ];
}

/** An incident alert posted proactively to a channel. */
export function alertBlocks(opts: {
  severity: 'critical' | 'warning';
  title: string;
  system: string;
  detail: string;
}): KnownBlock[] {
  const icon = opts.severity === 'critical' ? ':red_circle:' : ':large_yellow_circle:';
  return [
    section(`${icon} *${opts.title}*\n*System:* ${opts.system}\n${opts.detail}`),
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Diagnose' },
          action_id: 'incident_diagnose',
          value: opts.system,
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Acknowledge' },
          action_id: 'incident_ack',
          value: opts.system,
        },
      ],
    },
  ];
}
