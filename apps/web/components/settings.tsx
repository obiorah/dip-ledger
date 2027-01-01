// NOT-02, NOT-07: how a person wants to be told, on the Settings page (moved from Notifications).
import type { NotificationPreference } from '@dip-ledger/contracts';
import { isNotificationType, NOTIFICATION_RULES, SHIFT_ALERTS_TO } from '@dip-ledger/domain';
import type { Me } from '../lib/api';
import type { PushState } from '../lib/push';
import { can } from '../lib/session';

/** NOT-02: the types this person can be told about. */
export function choicesFor(me: Me, preferences: NotificationPreference[]) {
  return preferences.filter(
    ({ type }) =>
      !isNotificationType(type) ||
      ((!NOTIFICATION_RULES[type].forApprovers || can(me, SHIFT_ALERTS_TO)) &&
        (!NOTIFICATION_RULES[type].needs || can(me, NOTIFICATION_RULES[type].needs))),
  );
}

const CHANNEL_NAMES: Record<string, string> = {
  in_app: 'Inbox',
  push: 'Push',
  email: 'Email',
};

/** NOT-07: push messages in the browser that shows this. */
export function PushSwitch({
  state,
  onTurn,
}: {
  state: PushState | null;
  onTurn: (on: boolean) => void;
}) {
  if (state === null || state === 'unavailable') return null;
  return (
    <div className="pushrow">
      <div className="pushrow-text">
        <div className="strong">Push messages in this browser</div>
        <p className="muted">
          {state === 'blocked'
            ? 'This browser blocks push messages from Dip Ledger. Allow notifications in its settings for this site to get them.'
            : state === 'on'
              ? 'This browser gets your push messages, also while Dip Ledger is closed.'
              : 'Get push messages in this browser, also while Dip Ledger is closed.'}
        </p>
      </div>
      {state === 'blocked' ? null : (
        <button
          type="button"
          className={state === 'on' ? 'btn alt' : 'btn'}
          onClick={() => onTurn(state === 'off')}
        >
          {state === 'on' ? 'Turn off here' : 'Turn on here'}
        </button>
      )}
    </div>
  );
}

type Choose = (type: string, channel: string, enabled: boolean) => void;

function Tick({
  name,
  channel,
  enabled,
  locked,
  showChannel,
  onChoose,
}: {
  name: string;
  channel: string;
  enabled: boolean;
  locked: boolean;
  showChannel: boolean;
  onChoose: (enabled: boolean) => void;
}) {
  const channelName = CHANNEL_NAMES[channel] ?? channel;
  return (
    <label className="tick">
      <input
        type="checkbox"
        aria-label={`${name}: ${channelName}`}
        checked={enabled}
        disabled={locked}
        onChange={(event) => onChoose(event.target.checked)}
      />
      {showChannel ? <span>{channelName}</span> : null}
      {locked ? <span className="muted sm">Always on</span> : null}
    </label>
  );
}

/** NOT-02: each type by inbox, push and email; what cannot be turned off is ticked, disabled and "Always on". */
export function PreferenceTable({
  preferences,
  onChoose,
}: {
  preferences: NotificationPreference[];
  onChoose: Choose;
}) {
  const channels = preferences[0]?.channels ?? [];
  return (
    <table className="t">
      <thead>
        <tr>
          <th>Tell me when</th>
          {channels.map(({ channel }) => (
            <th key={channel}>{CHANNEL_NAMES[channel] ?? channel}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {preferences.map(({ type, name, channels: own }) => (
          <tr key={type}>
            <td>{name}</td>
            {own.map(({ channel, enabled, locked }) => (
              <td key={channel}>
                <Tick
                  name={name}
                  channel={channel}
                  enabled={enabled}
                  locked={locked}
                  showChannel={false}
                  onChoose={(on) => onChoose(type, channel, on)}
                />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** NOT-02 on a phone: each type is a block, one 44 px row for each way of telling. */
export function PreferenceBlocks({
  preferences,
  onChoose,
}: {
  preferences: NotificationPreference[];
  onChoose: Choose;
}) {
  return (
    <div className="pref-blocks">
      {preferences.map(({ type, name, channels }) => (
        <div key={type} className="pref-block" role="group" aria-label={name}>
          <div className="strong">{name}</div>
          {channels.map(({ channel, enabled, locked }) => (
            <Tick
              key={channel}
              name={name}
              channel={channel}
              enabled={enabled}
              locked={locked}
              showChannel
              onChoose={(on) => onChoose(type, channel, on)}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
