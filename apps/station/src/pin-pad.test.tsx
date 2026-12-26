import { render, screen } from '@testing-library/react-native';
import { tallness } from './testing/touch';
import { PinEntry } from './pin-pad';

// A 360 dp phone of 800 dp, as the test phone at 360 dp.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 360, height: 800, scale: 2, fontScale: 1 }),
}));

describe('NFR-16 PLT-05 the PIN pad on a short screen', () => {
  it('NFR-16 PLT-05 keys stay 56 dp or taller while the gaps tighten', async () => {
    await render(<PinEntry slots={[{ label: 'PIN', value: '', onChange: () => undefined }]} />);
    for (const name of ['1', '5', '9', '0', 'Delete digit']) {
      const key = screen.getByRole('button', { name });
      expect(tallness(key)).toBeGreaterThanOrEqual(56);
      expect(tallness(key)).toBeLessThan(64);
    }
  });
});
