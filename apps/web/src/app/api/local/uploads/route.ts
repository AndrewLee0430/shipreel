import { NextResponse } from 'next/server';

import { outRoot } from '../../../../lib/deps';
import { pipeline } from '../../../../lib/pipeline';
import { saveUpload, UploadError } from '../../../../lib/uploads';

// POST /api/local/uploads (multipart: `kind` = recording | screenshot | logo, `file`…): validates each file with
// packages/media and returns the chips. Validation takes well under a second per file.

export async function POST(request: Request): Promise<NextResponse> {
  const { MediaError } = await pipeline();
  const form = await request.formData();
  const kind = form.get('kind');
  if (kind !== 'recording' && kind !== 'screenshot' && kind !== 'logo') {
    return NextResponse.json({ error: 'Pick Recording, Screenshots or Logo.' }, { status: 400 });
  }
  const files = form.getAll('file').filter((entry): entry is File => entry instanceof File);
  if (files.length === 0) {
    return NextResponse.json({ error: 'Choose a file first.' }, { status: 400 });
  }
  try {
    const chips = [];
    for (const file of files) {
      chips.push(await saveUpload(file, kind, outRoot()));
    }
    return NextResponse.json({ chips });
  } catch (error) {
    if (error instanceof UploadError || error instanceof MediaError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
