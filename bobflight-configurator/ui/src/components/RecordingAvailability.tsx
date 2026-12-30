// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import type { OnboardSnapshot } from '../blackbox/onboard';
import type { SdSnapshot } from '../blackbox/sd-card';

type Props = {
  session: OnboardSnapshot | null;
  stale: boolean;
  card: SdSnapshot | null;
  checking: boolean;
  checkFailed: boolean;
};

function describeCard({ card, checking, checkFailed }: Props) {
  if (checking) return 'SD check in progress. Recording suitability is unverified.';
  if (checkFailed) return 'SD check failed. Current card availability is unknown.';
  if (card?.unavailable) {
    return card.detail.split(/\r?\n/).includes('sd unavailable: unsupported board, clock or pin configuration')
      ? 'The controller reported an unsupported SD configuration.'
      : 'SD diagnostics unavailable. Card presence is unknown.';
  }
  if (card?.state === 'error') return 'The last SD check reported an error. Card usability is unknown.';
  if (card?.state !== 'done') return 'SD card detection is unverified.';
  if (!card.filesystem || card.filesystem === 'unknown') return 'Last SD check complete. Filesystem unknown.';
  return `Last SD check suggests ${card.filesystem}. This read-only check cannot verify recording.`;
}

// Mounted only while onboard reports are enabled. An idle poll can follow a
// backend refusal without testing the backend again.
export function RecordingAvailability(props: Props) {
  const { session, stale } = props;
  const unsupported = session?.unavailable &&
    session.raw.split(/\r?\n/).includes('blackbox unavailable: unsupported SD backend');
  const [previousRefusal, setPreviousRefusal] = useState(false);
  useEffect(() => {
    if (!stale && session?.state !== 'idle') setPreviousRefusal(!!unsupported);
  }, [session, stale, unsupported]);

  const recorder = stale ? 'Current recorder status is unverified.'
    : unsupported ? 'The controller reported that SD recording is unsupported.'
    : session?.unavailable ? 'Recorder unavailable on this connection.'
    : !session ? 'Recorder status unknown.'
    : session.state === 'idle' && previousRefusal
      ? 'The controller previously reported unsupported SD recording. Idle does not confirm support.'
    : session.state === 'idle' ? 'Idle means no session is running. It does not confirm recording support.'
    : session.state === 'error' ? 'The recorder reported an error. See the session details below.'
    : session.state === 'done' ? 'The session ended. This alone does not verify a saved log.'
    : 'The session state below describes recording activity only.';

  return (
    <p data-testid="bb-availability" style={{ overflowWrap: 'anywhere' }}>
      <strong>{recorder}</strong>{' '}{describeCard(props)}
    </p>
  );
}
