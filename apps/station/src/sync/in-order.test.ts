import { inOrder } from './in-order';

describe('DEV-06 the sync status on screen', () => {
  it('DEV-06 never replaces a newer status with an older one that was read more slowly', async () => {
    const answers: ((value: string) => void)[] = [];
    const shown: string[] = [];
    const emit = inOrder(
      () => new Promise<string>((resolve) => answers.push(resolve)),
      (value) => shown.push(value),
    );
    emit();
    emit();
    answers[1]?.('Online');
    await Promise.resolve();
    answers[0]?.('Syncing');
    await Promise.resolve();
    expect(shown).toEqual(['Online']);

    emit();
    answers[2]?.('Offline');
    await Promise.resolve();
    expect(shown).toEqual(['Online', 'Offline']);
  });
});
