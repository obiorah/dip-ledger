import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import {
  ManagerNumbers,
  MyNumbersForm,
  NumberFields,
  NumbersAskLine,
  numbersToSend,
  typedFrom,
} from '../components/numbers';

const nothing = () => undefined;

it('ONB-01 the ticked box sends the call number twice; unticked, the second field counts', () => {
  const typed = { phone: ' 0803 123 4567 ', whatsapp: '0805 987 6543', same: true };
  expect(numbersToSend(typed)).toEqual({ phone: '0803 123 4567', whatsapp: '0803 123 4567' });
  expect(numbersToSend({ ...typed, same: false }).whatsapp).toBe('0805 987 6543');
  expect(numbersToSend({ phone: '', whatsapp: '', same: false })).toEqual({
    phone: null,
    whatsapp: null,
  });
});

it('ONB-03 stored numbers come back as people type them, with the box as it was', () => {
  const phone = '+2348031234567';
  expect(typedFrom({ phone, whatsapp: phone })).toEqual({
    phone: '0803 123 4567',
    whatsapp: '0803 123 4567',
    same: true,
  });
  // A missing WhatsApp number is not taken for the same one.
  expect(typedFrom({ phone, whatsapp: null }).same).toBe(false);
});

it('ONB-03 a manager must have a number for calls, and WhatsApp may be empty', () => {
  const html = renderToStaticMarkup(
    <NumberFields
      value={{ phone: '', whatsapp: '', same: false }}
      onChange={nothing}
      needed
      of="theirs"
    />,
  );
  expect(html.match(/required=""/g)).toHaveLength(1);
  expect(html).toContain('WhatsApp number (optional)');
  expect(html).toContain('Their WhatsApp number is the same');
});

it('NFR-08 only the person’s own form has the box about offers', () => {
  const numbers = { phone: '+2348031234567', whatsapp: null };
  const mine = renderToStaticMarkup(
    <MyNumbersForm
      numbers={{ ...numbers, marketing: null, ask: null }}
      needed
      act={async () => true}
    />,
  );
  expect(mine).toContain('You may also call or WhatsApp me about offers');
  const managers = renderToStaticMarkup(
    <ManagerNumbers name="Bola" numbers={numbers} onSave={nothing} />,
  );
  expect(managers).not.toContain('offers');
});

it('ONB-03 Home says what is missing in one line that can be put away, and nothing otherwise', () => {
  expect(renderToStaticMarkup(<NumbersAskLine ask={null} onPutAway={nothing} />)).toBe('');
  const html = renderToStaticMarkup(<NumbersAskLine ask="whatsapp" onPutAway={nothing} />);
  expect(html).toContain('Add your WhatsApp number');
  expect(html).toContain('/settings#my-numbers');
  expect(html).toContain('Put away');
});
