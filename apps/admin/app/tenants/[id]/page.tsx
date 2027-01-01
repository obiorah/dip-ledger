import { Tenant } from '../../../components/tenant';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <Tenant id={(await params).id} />;
}
