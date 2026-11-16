import { AnglesScreen } from '../../../../components/ux4/AnglesScreen';

// /angles/:id: the UX4 angles page (PRD §6 角度頁) for one research run.

export default async function AnglesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AnglesScreen id={id} />;
}
