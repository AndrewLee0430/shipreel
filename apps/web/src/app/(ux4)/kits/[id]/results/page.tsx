import { ResultsScreen } from '../../../../../components/ux4/ResultsScreen';

// /kits/:id/results: the UX4 results page (PRD §6 結果頁, S7-W2): versions, the format tabs and the polish bar. The
// working page opens it when the kit is done.

export default async function KitResultsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ResultsScreen id={id} />;
}
