import * as SecureStore from 'expo-secure-store';

// ONB-07: who has seen the walkthrough on this phone, so that it comes once for each person, also
// without a connection. Beside the staff records, and forgotten with them when the phone is removed.

export interface WalkthroughSeen {
  has(userId: string): Promise<boolean>;
  add(userId: string): Promise<void>;
  clear(): Promise<void>;
}

const KEY = 'dipledger.walkthrough';

async function people(): Promise<string[]> {
  const raw = await SecureStore.getItemAsync(KEY);
  if (!raw) return [];
  try {
    const kept: unknown = JSON.parse(raw);
    return Array.isArray(kept) ? kept.filter((each) => typeof each === 'string') : [];
  } catch {
    return [];
  }
}

export const secureWalkthroughSeen: WalkthroughSeen = {
  has: async (userId) => (await people()).includes(userId),
  async add(userId) {
    const known = await people();
    if (!known.includes(userId))
      await SecureStore.setItemAsync(KEY, JSON.stringify([...known, userId]));
  },
  clear: () => SecureStore.deleteItemAsync(KEY),
};

/** For tests and previews. */
export function memoryWalkthroughSeen(...userIds: string[]): WalkthroughSeen {
  const known = new Set(userIds);
  return {
    has: async (userId) => known.has(userId),
    add: async (userId) => void known.add(userId),
    clear: async () => known.clear(),
  };
}
