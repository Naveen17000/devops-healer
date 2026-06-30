import type { KnownBlock } from '@slack/types';

/**
 * Block Kit builders for the agent's responses. Kept as pure functions so they
 * are trivial to unit-test and to preview in Slack's Block Kit Builder.
 */

/** A markdown section block. */
function section(text: string): KnownBlock {
  return { type: 'section', text: { type: 'mrkdwn', text } };
}

/** The agent's free-form answer, rendered as markdown. */
export function answerBlocks(text: string): KnownBlock[] {
  return [section(text)];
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
