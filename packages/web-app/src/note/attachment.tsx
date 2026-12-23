import { useTool } from '../lib/data.js';
import { engine } from '../lib/server.js';
import { Dialog, Loading, Trouble } from '../ui/parts.js';

/** What the Engine read in a file: a transcript, a PDF's text, what an image shows. */
export function Extracted({ name, onClose }: { name: string; onClose: () => void }) {
  const read = useTool<{ text: string; media_type: string }>(engine, 'read-embedded', name.includes('/') ? { file_path: name } : { filename: name }, { quiet: true });
  return (
    <Dialog title={name.split('/').pop()!} onClose={onClose} wide>
      <div className="wa-form">
        {read.loading && <Loading>Reading the file. A recording or scan that hasn’t been read before can take a minute.</Loading>}
        {read.error && <Trouble retry={read.reload}>{read.error}</Trouble>}
        {read.data && <pre className="wa-extracted">{read.data.text.trim() || 'The file holds no text.'}</pre>}
      </div>
    </Dialog>
  );
}

const asBase64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
  reader.onerror = () => reject(reader.error ?? new Error(`Couldn’t read ${file.name}`));
  reader.readAsDataURL(file);
});

/** The Engine takes a request of up to 30 MB, and base64 adds a third. */
const LARGEST = 21 * 1024 * 1024;

/** Puts files in the vault's attachment folder; gives the embeds to write for them. */
export async function attach(files: File[]): Promise<string> {
  const refs: string[] = [];
  for (const file of files) {
    if (file.size > LARGEST) throw new Error(`${file.name} is over 21 MB. Put it in the vault’s attachment folder yourself, then embed it with ![[${file.name}]].`);
    // A pasted recording's type can carry its codec: "audio/webm;codecs=opus".
    const { data } = await engine.run<{ ref: string }>('embed-attachment', { filename: file.name || 'pasted', mime: file.type.split(';')[0], data_base64: await asBase64(file) });
    refs.push(`![[${data.ref}]]`);
  }
  return refs.join('\n');
}
