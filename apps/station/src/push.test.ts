import * as Notifications from 'expo-notifications';
import { phonePush } from './push';

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: 'ExponentPushToken[phone]' })),
  AndroidImportance: { HIGH: 4 },
}));
jest.mock('expo-constants', () => ({ expoConfig: { extra: { eas: { projectId: 'project' } } } }));

const mocked = Notifications as jest.Mocked<typeof Notifications>;
const answer = (granted: boolean) => ({ granted }) as Notifications.NotificationPermissionsStatus;

beforeEach(() => jest.clearAllMocks());

describe('NOT-01 the phone asks for notification permission only when it is not given yet', () => {
  it('NOT-01 a permission given before is not asked for again at sign-in', async () => {
    mocked.getPermissionsAsync.mockResolvedValue(answer(true));
    expect(await phonePush.address()).toBe('ExponentPushToken[phone]');
    expect(mocked.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('NOT-01 it asks when the permission is not given, and gives no address if refused', async () => {
    mocked.getPermissionsAsync.mockResolvedValue(answer(false));
    mocked.requestPermissionsAsync.mockResolvedValue(answer(true));
    expect(await phonePush.address()).toBe('ExponentPushToken[phone]');
    expect(mocked.requestPermissionsAsync).toHaveBeenCalledTimes(1);

    mocked.requestPermissionsAsync.mockResolvedValue(answer(false));
    expect(await phonePush.address()).toBeNull();
    expect(mocked.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);
  });
});
