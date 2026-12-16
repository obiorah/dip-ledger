import { hello } from '@dip-ledger/domain';

export default function Page() {
  return <h1>{hello('web')}</h1>;
}
