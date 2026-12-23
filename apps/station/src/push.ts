import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';

// NOT-01: push messages on the phone, through Expo's push service. They say what happened and where, never
// amounts or names (NOT-05); the notification itself is read in the app, by the person it is for.

export interface PushMessages {
  /** This app's address for push messages, after asking for permission. null when it was not given. */
  address(): Promise<string | null>;
  /** Calls `listener` with the notification of each message tapped, also the one that started the app. */
  onTapped(listener: (notificationId: string) => void): () => void;
}

/** The server sends to this channel (apps/api, push.service.ts). */
const CHANNEL = 'alerts';

// With the app in front the inbox shows it already.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export const phonePush: PushMessages = {
  async address() {
    // First: Android 13 and later only ask for permission once the app has a channel.
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: 'Alerts',
      importance: Notifications.AndroidImportance.HIGH,
    });
    // Asking again when it was given still opens Android's permission screen for a moment, which takes the
    // keyboard and looked like a stray permission prompt after every sign-in.
    const given = await Notifications.getPermissionsAsync();
    const { granted } = given.granted ? given : await Notifications.requestPermissionsAsync();
    if (!granted) return null;
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)
      ?.eas?.projectId;
    return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  },
  onTapped(listener) {
    const tapped = (response: Notifications.NotificationResponse | null) => {
      const id = response?.notification.request.content.data?.notificationId;
      if (typeof id !== 'string') return;
      listener(id);
      // Or it would count again the next time the app starts.
      Notifications.clearLastNotificationResponse();
    };
    tapped(Notifications.getLastNotificationResponse());
    const subscription = Notifications.addNotificationResponseReceivedListener(tapped);
    return () => subscription.remove();
  },
};
