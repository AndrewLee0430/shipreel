import { WorkingScreen } from '../../../../components/ux4/WorkingScreen';

// /kits/:id: the UX4 working page (PRD §6 製作中) for one kit; it ends on the list of output files until the results
// page arrives.

export default async function KitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WorkingScreen id={id} />;
}
