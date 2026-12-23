import { render } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { LAST_SEEN_EVERY_MS, useLastSeen } from './last-seen';
import { memoryStaffVault, type StaffVault } from './staff-vault';

function Seen({ vault, now }: { vault: StaffVault; now: () => number }) {
  useLastSeen(vault, now);
  return null;
}

describe('DEV-07 last seen while the app runs', () => {
  afterEach(() => jest.useRealTimers());

  it('DEV-07 records the time at start, on foreground and background, and every 5 minutes, only forward', async () => {
    jest.useFakeTimers();
    const listeners: ((state: AppStateStatus) => void)[] = [];
    // React Native's test setup already mocks AppState; this mount's subscription is caught here.
    jest.mocked(AppState.addEventListener).mockImplementationOnce((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() };
    });
    const vault = memoryStaffVault();
    await vault.setContact({ reachedAt: 1_000, seenAt: 1_000 });
    const clock = { now: 2_000 };
    const seen = async () => {
      await jest.advanceTimersByTimeAsync(0);
      return (await vault.contact())?.seenAt;
    };

    const view = await render(<Seen vault={vault} now={() => clock.now} />);
    expect(await seen()).toBe(2_000);

    clock.now = 3_000;
    listeners.forEach((listener) => listener('background'));
    expect(await seen()).toBe(3_000);

    clock.now = 4_000;
    listeners.forEach((listener) => listener('active'));
    expect(await seen()).toBe(4_000);

    clock.now = 5_000;
    await jest.advanceTimersByTimeAsync(LAST_SEEN_EVERY_MS);
    expect(await seen()).toBe(5_000);

    // Set back: last seen stays where it was.
    clock.now = 1_500;
    await jest.advanceTimersByTimeAsync(LAST_SEEN_EVERY_MS);
    listeners.forEach((listener) => listener('active'));
    expect(await seen()).toBe(5_000);
    expect((await vault.contact())?.reachedAt).toBe(1_000);

    await view.unmount();
  });

  it('DEV-07 records nothing before the device has first reached the server', async () => {
    const vault = memoryStaffVault();
    await render(<Seen vault={vault} now={() => 2_000} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await vault.contact()).toBeNull();
  });
});
